use crate::{
    models::{QuotaWindow, Source, timestamp},
    sessions::LiveSession,
    store::expand,
};
use rusqlite::OptionalExtension;
use serde_json::Value;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Failure {
    pub id: String,
    pub at: i64,
    pub model: String,
    pub reset: Option<i64>,
    /// ZCode keeps its global and mainland subscriptions on separate routes.
    pub region: Option<&'static str>,
}

pub(super) fn cli_path(source: &Source, path: &str) -> Option<PathBuf> {
    let configured = if source.path.trim().is_empty() {
        crate::contracts::provider(&source.provider)?.default_path
    } else {
        &source.path
    };
    let root = expand(configured).canonicalize().ok()?;
    let path = Path::new(path).canonicalize().ok()?;
    (path.starts_with(root) && path.is_file()).then_some(path)
}

pub(super) fn failure(source: &Source, session: &LiveSession) -> Option<Failure> {
    match source.provider.as_str() {
        "antigravity" => antigravity(&cli_path(source, &session.path)?, &session.native_session),
        "zcode" => zcode(
            &crate::zcode::database(&source.path)?,
            &session.native_session,
        ),
        "claude" | "kimi" => {
            // Claude may be projected from its hook and transcript. Re-read the
            // native transcript so helper hooks and newer user input cannot arm a retry.
            let mut paths: Vec<_> = std::iter::once(&session.path)
                .chain(&session.log_paths)
                .filter_map(|path| cli_path(source, path))
                .filter(|path| !path.components().any(|c| c.as_os_str() == ".aieyes"))
                .filter(|p| {
                    if source.provider == "claude" {
                        p.file_stem().and_then(|s| s.to_str()) == Some(&session.native_session)
                    } else {
                        p.file_name().is_some_and(|p| p == "wire.jsonl")
                            && crate::native_agents::session_id(p) == session.native_session
                            && crate::native_agents::kimi_parent(p).is_none()
                    }
                })
                .collect();
            paths.sort_unstable();
            paths.dedup();
            let [path] = paths.as_slice() else {
                return None;
            };
            if source.provider == "claude" {
                claude_failure(source, path, session)
            } else {
                kimi_failure(path)
            }
        }
        _ => None,
    }
}

fn antigravity(path: &Path, id: &str) -> Option<Failure> {
    let db = crate::sqlite_ro::open_ro(path).ok()?;
    let (idx, kind, metadata, payload): (i64, u64, Vec<u8>, Vec<u8>) = db
        .query_row(
            "SELECT idx,step_type,metadata,step_payload FROM steps
         WHERE (SELECT cascade_id FROM trajectory_meta LIMIT 1)=?1
         ORDER BY idx DESC LIMIT 1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .ok()?;
    if kind != 17 {
        return None;
    }
    let (model, reset) = crate::antigravity::step_quota_error(&payload)?;
    Some(Failure {
        id: idx.to_string(),
        at: crate::antigravity::step_activity_at(&metadata)? as i64,
        model,
        reset: Some(reset),
        region: None,
    })
}

fn zcode(path: &Path, id: &str) -> Option<Failure> {
    let db = crate::sqlite_ro::open_ro(path).ok()?;
    // Require the latest settled user turn and its last failed model request.
    // A user message may be recorded before the turn starts.
    let (turn, completed, route, model, code, native): (String, i64, String, String, Option<String>, Option<String>) = db.query_row(
        "WITH latest AS (
            SELECT * FROM turn_usage WHERE session_id=?1 ORDER BY started_at DESC, rowid DESC LIMIT 1
         ), last_message AS (
            SELECT id,data FROM message WHERE session_id=?1 ORDER BY sequence DESC LIMIT 1
         ), last_request AS (
            SELECT * FROM model_usage WHERE session_id=?1 ORDER BY started_at DESC, rowid DESC LIMIT 1
         )
         SELECT t.turn_id,t.completed_at,r.provider_id,r.model_id,r.error_code,
            CAST(json_extract(m.data,'$.error.data.attribution.providerErrorCode') AS TEXT)
         FROM latest t,last_message m,last_request r
         JOIN session s ON s.id=?1
         WHERE t.status='error' AND r.status='error' AND r.turn_id=t.turn_id AND r.assistant_message_id=m.id
           AND s.parent_id IS NULL AND s.time_archived IS NULL
           AND json_extract(m.data,'$.role')='assistant'
           AND json_type(m.data,'$.error')='object'",
        [id],
        |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?)),
    ).optional().ok()??;
    let region = match route.as_str() {
        "account:zai-individual-coding-plan" | "account:zai-team-coding-plan" => "global",
        "account:bigmodel-individual-coding-plan" | "account:bigmodel-team-coding-plan" => "cn",
        _ => return None,
    };
    if !matches!(code.as_deref(), Some("1308" | "1310"))
        && !matches!(native.as_deref(), Some("1308" | "1310"))
    {
        return None;
    }
    Some(Failure {
        id: turn,
        at: completed / 1000,
        model,
        reset: None,
        region: Some(region),
    })
}

fn tail(path: &Path) -> Option<Vec<u8>> {
    const LIMIT: u64 = 2 * 1024 * 1024;
    let mut file = File::open(path).ok()?;
    let length = file.metadata().ok()?.len();
    let offset = length.saturating_sub(LIMIT);
    file.seek(SeekFrom::Start(offset)).ok()?;
    let mut data = Vec::new();
    file.take(LIMIT).read_to_end(&mut data).ok()?;
    // Encountering a truncated write is an unknown state; try on the next poll.
    if !data.ends_with(b"\n") {
        return None;
    }
    if offset > 0 {
        let boundary = data.iter().position(|b| *b == b'\n')? + 1;
        data.drain(..boundary);
    }
    Some(data)
}

fn lines(body: &[u8]) -> impl Iterator<Item = &[u8]> {
    body.rsplit(|b| *b == b'\n').filter(|l| !l.is_empty())
}

fn claude_failure(source: &Source, path: &Path, session: &LiveSession) -> Option<Failure> {
    let site = crate::session_hooks::target(source);
    let settings: Value = serde_json::from_reader(File::open(&site.config).ok()?).ok()?;
    // Claude's default wait can itself continue after buying credits.
    if settings["autoContinueAtUsageLimit"] != false {
        return None;
    }
    let hook_path = crate::session_hooks::event_root(source).join(format!(
        "{}.jsonl",
        crate::models::hash(&session.native_session)
    ));
    let hook = tail(&hook_path)?;
    let (_, start) = session.pid.zip(session.process_start)?;
    let mut idle = false;
    let mut failure = None;
    for line in lines(&hook) {
        let row: crate::session_events::Event = serde_json::from_slice(line).ok()?;
        if row.session != session.native_session
            || row.process_start != start
            || Some(row.pid) != session.pid
        {
            return None;
        }
        match row.kind.as_str() {
            "Notification" if row.notification == "idle_prompt" => idle = true,
            "Notification" if row.notification.starts_with("quota_auto_resume_") => return None,
            "UserPromptSubmit" | "SessionStart" | "SessionEnd" | "PreToolUse"
            | "PermissionRequest" | "Elicitation" => return None,
            "StopFailure" if idle && row.subscription_exhausted && !row.turn.is_empty() => {
                failure = Some(Failure {
                    id: row.turn,
                    at: (row.at / 1000) as i64,
                    model: String::new(),
                    reset: None,
                    region: None,
                });
                break;
            }
            "Stop" | "StopFailure" => return None,
            _ => {}
        }
    }
    let mut failure = failure?;
    let body = tail(path)?;
    for line in lines(&body) {
        let row: Value = serde_json::from_slice(line).ok()?;
        if row["sessionId"] != session.native_session || row["isSidechain"] == true {
            continue;
        }
        if matches!(row["type"].as_str(), Some("user" | "assistant"))
            && timestamp(&row["timestamp"]).is_some_and(|at| at > failure.at)
        {
            return None;
        }
        if row["type"] == "assistant"
            && row["isApiErrorMessage"] != true
            && let Some(model) = row["message"]["model"].as_str()
        {
            failure.model = model.to_owned();
            break;
        }
        if row["type"] == "user" {
            break;
        }
    }
    Some(failure)
}

fn kimi_failure(path: &Path) -> Option<Failure> {
    let body = tail(path)?;
    let mut terminal = None;
    for line in lines(&body) {
        let row: Value = serde_json::from_slice(line).ok()?;
        match row["type"].as_str() {
            Some("turn.ended") if terminal.is_none() => terminal = Some(kimi(&row)?),
            Some("llm.request") if terminal.is_some() && row["kind"] == "loop" => {
                if row["provider"] != "managed:kimi-code" {
                    return None;
                }
                let mut failure = terminal?;
                failure.model = row["model"].as_str()?.to_owned();
                return Some(failure);
            }
            Some(
                "turn.prompt"
                | "turn.steer"
                | "llm.request"
                | "interaction.request"
                | "forked"
                | "turn.ended",
            ) => return None,
            _ => {}
        }
    }
    None
}

fn kimi(row: &Value) -> Option<Failure> {
    if !matches!(row["reason"].as_str(), Some("failed" | "error")) {
        return None;
    }
    let mut error = &row["error"];
    for _ in 0..=8 {
        if error["name"] == "APIProviderQuotaExhaustedError"
            || error["details"]["kind"] == "quota_exhausted"
            || error["code"] == "exceeded_current_quota_error"
        {
            return Some(Failure {
                id: row["turnId"].as_u64()?.to_string(),
                at: i64::try_from(row["time"].as_u64()? / 1000).ok()?,
                model: String::new(),
                reset: None,
                region: None,
            });
        }
        error = error.get("cause")?;
    }
    None
}

pub(super) fn relevant(provider: &str, failure: &Failure, window: &QuotaWindow) -> bool {
    match provider {
        "claude" => match window.id.as_str() {
            "five_hour" | "seven_day" => true,
            "seven_day_sonnet" => failure.model.is_empty() || failure.model.contains("sonnet"),
            "seven_day_opus" => failure.model.is_empty() || failure.model.contains("opus"),
            id if id.starts_with("limits:") => {
                let family = id
                    .trim_start_matches("limits:")
                    .split_whitespace()
                    .next()
                    .unwrap_or("");
                failure.model.is_empty() || failure.model.contains(family)
            }
            _ => false,
        },
        "antigravity" => {
            crate::antigravity::group_for_model(&failure.model).is_some_and(|group| match group {
                "gemini" => window.group_id == "Gemini Models",
                "claude-gpt" => window.group_id == "Claude and GPT models",
                "gemini-4-argon" => window.group_id.to_ascii_lowercase().contains("argon"),
                _ => false,
            })
        }
        "kimi" => matches!(
            window.id.as_str(),
            "limit_5h" | "limit_7d" | "limit_month_total" | "limit_month_code"
        ),
        "zcode" => window.name == "GLM Coding Plan",
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;

    #[test]
    fn kimi_checks_the_managed_route_and_latest_turn() {
        let mut journal = tempfile::NamedTempFile::new().unwrap();
        let req = json!({"type":"llm.request","kind":"loop","provider":"managed:kimi-code","model":"kimi-k2.7"});
        let error = json!({"type":"turn.ended","turnId":9,"time":200_000,"reason":"failed",
            "error":{"cause":{"name":"APIProviderQuotaExhaustedError"}}});
        writeln!(journal, "{req}\n{error}").unwrap();
        assert_eq!(kimi_failure(journal.path()).unwrap().id, "9");

        let mut req = req;
        req["provider"] = json!("custom");
        writeln!(journal, "{{\"type\":\"turn.prompt\"}}\n{req}\n{error}").unwrap();
        assert!(kimi_failure(journal.path()).is_none());
        req["provider"] = json!("managed:kimi-code");
        let generic = json!({"type":"turn.ended","turnId":10,"time":200_000,"reason":"failed",
            "error":{"code":"provider.rate_limit","details":{"statusCode":429}}});
        writeln!(journal, "{{\"type\":\"turn.prompt\"}}\n{req}\n{generic}").unwrap();
        assert!(kimi_failure(journal.path()).is_none());
        writeln!(journal, "{{\"type\":\"turn.prompt\"}}\n{req}\n{error}").unwrap();
        writeln!(journal, "{{\"type\":\"turn.prompt\"}}").unwrap();
        assert!(kimi_failure(journal.path()).is_none());
    }

    #[test]
    fn claude_requires_subscription_failure_and_an_idle_prompt_in_the_same_process() {
        let temp = tempfile::tempdir().unwrap();
        let source = Source {
            provider: "claude".into(),
            path: temp.path().display().to_string(),
            ..Source::default()
        };
        let site = crate::session_hooks::target(&source);
        std::fs::write(site.config, br#"{"autoContinueAtUsageLimit":false}"#).unwrap();
        let root = crate::session_hooks::event_root(&source);
        std::fs::create_dir_all(&root).unwrap();
        let id = "test-session";
        let journal = root.join(format!("{}.jsonl", crate::models::hash(id)));
        let transcript = temp.path().join("test-session.jsonl");
        let assistant = json!({"type":"assistant","sessionId":id,"timestamp":"1970-01-01T00:00:09.000Z","message":{"model":"claude-opus-4-6"}});
        std::fs::write(&transcript, format!("{assistant}\n")).unwrap();
        let mut session = LiveSession {
            native_session: id.into(),
            pid: Some(4),
            process_start: Some(5),
            ..LiveSession::default()
        };
        let raw = json!({"session_id":id,"prompt_id":"failed-prompt","error":"rate_limit",
            "last_assistant_message":"You've hit your limit · resets 2pm"});
        let mut stop = crate::session_events::hook("claude", "StopFailure", &raw, 10_000);
        stop.pid = 4;
        stop.process_start = 5;
        let idle = json!({"kind":"Notification","notification":"idle_prompt","at":16_000,"session":id,"pid":4,"processStart":5});
        let failure_row = serde_json::to_string(&stop).unwrap();
        assert!(!failure_row.contains("resets 2pm"));
        std::fs::write(&journal, format!("{failure_row}\n")).unwrap();
        assert!(claude_failure(&source, &transcript, &session).is_none());
        std::fs::write(&journal, format!("{failure_row}\n{idle}\n")).unwrap();
        assert_eq!(
            claude_failure(&source, &transcript, &session)
                .unwrap()
                .model,
            "claude-opus-4-6"
        );
        session.process_start = Some(11);
        assert!(claude_failure(&source, &transcript, &session).is_none());
    }

    #[test]
    fn zcode_requires_coding_plan_provider_code_and_latest_assistant_error() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("db.sqlite");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch(r#"
          CREATE TABLE session (id TEXT, parent_id TEXT, time_archived INTEGER);
          CREATE TABLE message (id TEXT, session_id TEXT, sequence INTEGER, data TEXT);
          CREATE TABLE turn_usage (session_id TEXT, turn_id TEXT, status TEXT, started_at INTEGER, completed_at INTEGER);
          CREATE TABLE model_usage (session_id TEXT, turn_id TEXT, assistant_message_id TEXT, provider_id TEXT,
             model_id TEXT, started_at INTEGER, status TEXT, error_code TEXT);
          INSERT INTO session VALUES('s',NULL,NULL);
          INSERT INTO turn_usage VALUES('s','t','error',1000,2000);
          INSERT INTO model_usage VALUES('s','t','a','account:zai-individual-coding-plan','glm-5',1000,'error',NULL);
          INSERT INTO message VALUES('a','s',2,'{"role":"assistant","error":{"data":{"attribution":{"providerErrorCode":"1310"}}}}');
        "#).unwrap();
        assert_eq!(zcode(&path, "s").unwrap().region, Some("global"));
        db.execute("UPDATE model_usage SET provider_id='custom'", [])
            .unwrap();
        assert!(zcode(&path, "s").is_none());
        db.execute(
            "UPDATE model_usage SET provider_id='account:bigmodel-individual-coding-plan'",
            [],
        )
        .unwrap();
        assert_eq!(zcode(&path, "s").unwrap().region, Some("cn"));
        db.execute(
            "INSERT INTO message VALUES('b','s',3,?1)",
            [r#"{"role":"user"}"#],
        )
        .unwrap();
        assert!(zcode(&path, "s").is_none());
    }

    #[test]
    fn agy_checks_the_final_error_step_even_when_status_looks_complete() {
        fn varint(mut v: u64, out: &mut Vec<u8>) {
            while v >= 128 {
                out.push(v as u8 | 128);
                v >>= 7;
            }
            out.push(v as u8);
        }
        fn field(tag: u64, bytes: &[u8]) -> Vec<u8> {
            let mut out = Vec::new();
            varint(tag << 3 | 2, &mut out);
            varint(bytes.len() as u64, &mut out);
            out.extend(bytes);
            out
        }
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("test.db");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE trajectory_meta(cascade_id TEXT);
            INSERT INTO trajectory_meta VALUES('s');
            CREATE TABLE steps(idx INTEGER, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);").unwrap();
        let mut metadata = vec![8];
        varint(1796011720, &mut metadata);
        let metadata = field(1, &metadata);
        let status = |reason| {
            json!({"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{
            "@type":"type.googleapis.com/google.rpc.ErrorInfo","domain":"cloudcode-pa.googleapis.com","reason":reason,
            "metadata":{"model":"gemini-4-neon-xhigh","quotaResetTimeStamp":"2026-11-30T10:10:44Z"}
        }]}}).to_string()
        };
        let payload = |reason| field(24, &field(3, &field(5, status(reason).as_bytes())));
        db.execute(
            "INSERT INTO steps VALUES(1424,17,3,?1,?2)",
            rusqlite::params![metadata, payload("QUOTA_EXHAUSTED")],
        )
        .unwrap();
        let failure = antigravity(&path, "s").unwrap();
        assert_eq!(failure.id, "1424");
        assert_eq!(failure.reset, Some(1796033444));
        db.execute(
            "UPDATE steps SET step_payload=?1",
            [payload("MODEL_CAPACITY_EXHAUSTED")],
        )
        .unwrap();
        assert!(antigravity(&path, "s").is_none());
        db.execute(
            "INSERT INTO steps VALUES(1425,14,3,?1,?2)",
            rusqlite::params![metadata, Vec::<u8>::new()],
        )
        .unwrap();
        assert!(antigravity(&path, "s").is_none());
    }
}
