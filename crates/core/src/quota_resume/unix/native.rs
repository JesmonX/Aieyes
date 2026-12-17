use crate::{
    models::{QuotaWindow, Source, timestamp},
    sessions::LiveSession,
    store::expand,
};
use rusqlite::OptionalExtension;
use serde_json::Value;
use std::{
    fs::File,
    io::{BufReader, Read, Seek, SeekFrom},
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

pub(super) fn settled_failure(source: &Source, session: &LiveSession) -> Option<Failure> {
    match source.provider.as_str() {
        "codex" => {
            let mut paths: Vec<_> = std::iter::once(&session.path)
                .chain(&session.log_paths)
                .filter_map(|path| cli_path(source, path))
                .filter(|path| {
                    path.extension().is_some_and(|ext| ext == "jsonl")
                        && !path.components().any(|c| c.as_os_str() == ".aieyes")
                })
                .collect();
            paths.sort_unstable();
            paths.dedup();
            let [path] = paths.as_slice() else {
                return None;
            };
            codex_failure(path, session)
        }
        "antigravity" => {
            antigravity_failure(&cli_path(source, &session.path)?, &session.native_session)
        }
        _ => None,
    }
}

/// Standalone Codex TUIs need not be loaded in the shared app-server. Read the
/// settled native turn instead; an intermediate retry/error is not completion.
fn codex_failure(path: &Path, session: &LiveSession) -> Option<Failure> {
    let mut reader = BufReader::new(File::open(path).ok()?);
    let crate::jsonl::LineRecord::Complete {
        parsed: Ok(header), ..
    } = crate::jsonl::read_line(
        &mut reader,
        crate::jsonl::Mode::Session,
        "codex",
        Some(2 * 1024 * 1024),
        None,
    )
    .ok()?
    else {
        return None;
    };
    let meta = &header["payload"];
    if header["type"] != "session_meta"
        || meta["id"] != session.native_session
        || !matches!(meta["source"].as_str(), Some("cli" | "vscode" | "exec"))
        || meta["originator"] == crate::session_events::CODEX_WORK_ORIGINATOR
        || session.client == crate::session_events::CODEX_WORK_ORIGINATOR
        || !meta["parent_thread_id"].is_null()
    {
        return None;
    }
    // The monitor already requires exact interactive-process evidence for an
    // exec transcript resumed in a TUI. Headless and child sessions never get here.
    let body = tail(path)?;
    for line in lines(&body) {
        let row: Value = serde_json::from_slice(line).ok()?;
        let payload = &row["payload"];
        match (row["type"].as_str(), payload["type"].as_str()) {
            (Some("event_msg"), Some("task_complete")) => {
                if !payload["error"].is_object() {
                    return None;
                }
                let turn = payload["turn_id"]
                    .as_str()
                    .filter(|id| super::valid_id(id))?;
                if !session.turn_id.is_empty() && session.turn_id != turn {
                    return None;
                }
                return Some(Failure {
                    id: turn.into(),
                    at: timestamp(&row["timestamp"])?,
                    model: String::new(),
                    reset: None,
                    region: None,
                });
            }
            (Some("event_msg"), Some("task_started" | "user_message" | "turn_aborted"))
            | (Some("response_item" | "turn_context"), _) => return None,
            _ => {}
        }
    }
    None
}

fn antigravity_is_subagent(db: &rusqlite::Connection, id: &str) -> bool {
    db.query_row(
        "SELECT data FROM trajectory_metadata_blob WHERE id='main' LIMIT 1",
        [],
        |r| r.get::<_, Vec<u8>>(0),
    )
    .ok()
    .and_then(|raw| crate::antigravity::parent_conversation_id(&raw))
    .is_some_and(|parent| parent != id)
}

fn antigravity(path: &Path, id: &str) -> Option<Failure> {
    let db = crate::sqlite_ro::open_ro(path).ok()?;
    if antigravity_is_subagent(&db, id) {
        return None;
    }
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

fn antigravity_failure(path: &Path, id: &str) -> Option<Failure> {
    let db = crate::sqlite_ro::open_ro(path).ok()?;
    let cascade_id: String = db
        .query_row("SELECT cascade_id FROM trajectory_meta LIMIT 1", [], |r| {
            r.get(0)
        })
        .ok()?;
    if cascade_id != id || antigravity_is_subagent(&db, id) {
        return None;
    }
    let mut stmt = db
        .prepare("SELECT idx,step_type,status FROM steps ORDER BY idx DESC LIMIT 2048")
        .ok()?;
    let mut recent: Vec<(i64, i64, i64)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .ok()?
        .collect::<rusqlite::Result<_>>()
        .ok()?;
    recent.reverse();
    let &(last_idx, last_kind, last_status) = recent.last()?;
    // Never resume a canceled step, a prompt waiting for input, or an active final step.
    let (phase, _) = crate::session_events::agy_steps(&recent);
    if phase == Some(crate::sessions::Phase::NeedsInput)
        || matches!(last_status, 1 | 2 | 6 | 8 | 11 | 12)
    {
        return None;
    }
    let (metadata, payload): (Vec<u8>, Vec<u8>) = db
        .query_row(
            "SELECT COALESCE(metadata, X''), COALESCE(step_payload, X'') FROM steps WHERE idx=?1",
            [last_idx],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok()?;
    let at = crate::antigravity::step_activity_at(&metadata)? as i64;
    let has_exec_table: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='executor_metadata')",
            [],
            |r| r.get(0),
        )
        .ok()?;
    let exec = if has_exec_table {
        db.query_row(
            "SELECT data FROM executor_metadata ORDER BY idx DESC LIMIT 1",
            [],
            |r| r.get::<_, Vec<u8>>(0),
        )
        .optional()
        .ok()?
        .and_then(|raw| crate::antigravity::executor_termination(&raw))
    } else {
        None
    };
    let failure_id = match exec {
        // ERROR writes step_type=17 at end_idx + 1 (or end_idx), even when an earlier
        // detached background step still reports status=2.
        Some((1, end_idx))
            if last_kind == 17 && (last_idx == end_idx + 1 || last_idx == end_idx) =>
        {
            Some(last_idx.to_string())
        }
        // USER_CANCELED terminates right at end_idx (including while thinking or retrying).
        Some((2, end_idx)) if last_idx == end_idx => None,
        // Normal completion (4) or async yield (12) on this step is not a failure.
        Some((4 | 12, end_idx)) if last_idx == end_idx => None,
        _ => {
            let fallback_failure = !phase.is_some_and(crate::sessions::Phase::active)
                && ((last_kind == 17
                    && (last_status == 7
                        || crate::antigravity::step_is_terminal_error(&payload)
                        || crate::antigravity::step_quota_error(&payload).is_some()))
                    || (last_kind == 2 && last_status == 7));
            fallback_failure.then(|| last_idx.to_string())
        }
    }?;
    Some(Failure {
        id: failure_id,
        at,
        model: String::new(),
        reset: None,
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
    fn codex_requires_a_settled_failed_turn_in_the_original_transcript() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("rollout.jsonl");
        let id = "00000000-0000-7000-8000-000000000001";
        let turn = "00000000-0000-7000-8000-000000000002";
        let header = json!({"type":"session_meta","payload":{"id":id,"source":"cli","originator":"codex_cli_rs"}});
        let failed = json!({"type":"event_msg","timestamp":"2026-12-09T05:11:39Z","payload":{
            "type":"task_complete","turn_id":turn,"error":{
                "message":"exceeded retry limit, last status: 429 Too Many Requests",
                "codex_error_info":{"response_too_many_failed_attempts":{"http_status_code":429}}
            }
        }});
        let session = LiveSession {
            native_session: id.into(),
            turn_id: turn.into(),
            ..Default::default()
        };
        let write = |header: &Value, rows: &[Value]| {
            let mut file = File::create(&path).unwrap();
            writeln!(file, "{header}").unwrap();
            for row in rows {
                writeln!(file, "{row}").unwrap();
            }
        };
        write(&header, std::slice::from_ref(&failed));
        let failure = codex_failure(&path, &session).unwrap();
        assert_eq!(failure.id, turn);
        assert_eq!(failure.at, timestamp(&failed["timestamp"]).unwrap());

        let transient = json!({"type":"event_msg","timestamp":failed["timestamp"],"payload":{"type":"error","turn_id":turn,"will_retry":true}});
        write(&header, &[transient]);
        assert!(codex_failure(&path, &session).is_none());
        for newer in [
            json!({"type":"event_msg","payload":{"type":"task_started","turn_id":turn}}),
            json!({"type":"event_msg","payload":{"type":"user_message"}}),
            json!({"type":"response_item","payload":{"type":"message","role":"user"}}),
            json!({"type":"event_msg","payload":{"type":"task_complete","turn_id":turn}}),
            json!({"type":"event_msg","timestamp":failed["timestamp"],"payload":{"type":"turn_aborted","turn_id":turn}}),
        ] {
            write(&header, &[failed.clone(), newer]);
            assert!(codex_failure(&path, &session).is_none());
        }
        for patch in [
            json!({"id":"other"}),
            json!({"source":{"subagent":{"thread_spawn":{"parent_thread_id":id}}}}),
            json!({"originator":"codex_work_desktop"}),
        ] {
            let mut changed = header.clone();
            changed["payload"]
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            write(&changed, std::slice::from_ref(&failed));
            assert!(codex_failure(&path, &session).is_none());
        }
        let mut cancelled = failed.clone();
        cancelled["payload"] = json!({"type":"turn_aborted","turn_id":turn});
        write(&header, &[cancelled]);
        assert!(codex_failure(&path, &session).is_none());
        // Do not act on a partially appended next turn.
        write(&header, &[failed]);
        File::options()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(b"{\"type\":")
            .unwrap();
        assert!(codex_failure(&path, &session).is_none());
    }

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

    #[test]
    fn agy_settled_failure_distinguishes_terminal_errors_cancellations_retries_and_active_turns() {
        fn varint(mut v: u64, out: &mut Vec<u8>) {
            while v >= 128 {
                out.push(v as u8 | 128);
                v >>= 7;
            }
            out.push(v as u8);
        }
        fn bytes_field(tag: u64, bytes: &[u8]) -> Vec<u8> {
            let mut out = Vec::new();
            varint(tag << 3 | 2, &mut out);
            varint(bytes.len() as u64, &mut out);
            out.extend(bytes);
            out
        }
        fn num_field(tag: u64, value: u64) -> Vec<u8> {
            let mut out = Vec::new();
            varint(tag << 3, &mut out);
            varint(value, &mut out);
            out
        }
        let meta = |ts: u64| bytes_field(1, &num_field(1, ts));
        let exec = |reason: u64, end_idx: u64| {
            let mut out = num_field(1, reason);
            if end_idx > 0 {
                out.extend(num_field(3, end_idx));
            }
            out
        };
        let terminal_error = bytes_field(
            24,
            &[
                bytes_field(3, &bytes_field(1, b"Agent failed")),
                num_field(5, 1),
            ]
            .concat(),
        );
        let retry_error = bytes_field(
            24,
            &bytes_field(3, &bytes_field(2, b"API error (attempt 1): 502")),
        );

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("session.db");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch(
            "CREATE TABLE trajectory_meta(cascade_id TEXT);
             INSERT INTO trajectory_meta VALUES('00000000-0000-7000-8000-000000000009');
             CREATE TABLE steps(idx INTEGER, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);
             CREATE TABLE executor_metadata(idx INTEGER, data BLOB);",
        )
        .unwrap();
        let id = "00000000-0000-7000-8000-000000000009";

        // 1. Normal completion is not a failure.
        db.execute(
            "INSERT INTO steps VALUES(0,14,3,?1,?2),(1,15,3,?1,?2)",
            rusqlite::params![meta(1000), Vec::<u8>::new()],
        )
        .unwrap();
        db.execute("INSERT INTO executor_metadata VALUES(0,?1)", [exec(4, 1)])
            .unwrap();
        assert!(antigravity_failure(&path, id).is_none());

        // 2. Intermediate API retry log (field 5 absent, no executor_metadata) must not interrupt retry loop.
        db.execute(
            "INSERT INTO steps VALUES(2,14,3,?1,?2),(3,17,3,?1,?3)",
            rusqlite::params![meta(1010), Vec::<u8>::new(), retry_error],
        )
        .unwrap();
        assert!(antigravity_failure(&path, id).is_none());

        // 3. User canceling during retry backoff records executor_metadata reason=2 at idx=3.
        db.execute("INSERT INTO executor_metadata VALUES(1,?1)", [exec(2, 3)])
            .unwrap();
        assert!(antigravity_failure(&path, id).is_none());

        // 4. Starting a new turn (idx=4) clears the previous cancellation.
        db.execute(
            "INSERT INTO steps VALUES(4,14,3,?1,?2)",
            rusqlite::params![meta(1020), Vec::<u8>::new()],
        )
        .unwrap();
        assert!(antigravity_failure(&path, id).is_none());

        // 5. Fatal non-quota error records step 17 (field 5=1) at end_idx + 1 and executor reason=1.
        db.execute(
            "INSERT INTO steps VALUES(5,17,3,?1,?2)",
            rusqlite::params![meta(1025), terminal_error],
        )
        .unwrap();
        db.execute("INSERT INTO executor_metadata VALUES(2,?1)", [exec(1, 4)])
            .unwrap();
        let fatal = antigravity_failure(&path, id).unwrap();
        assert_eq!(fatal.id, "5");
        assert_eq!(fatal.at, 1025);

        // 6. Mid-turn canceled tool (132, 6) without matching executor_metadata must not trigger.
        db.execute(
            "INSERT INTO steps VALUES(6,14,3,?1,?2),(7,132,6,?1,?2)",
            rusqlite::params![meta(1030), Vec::<u8>::new()],
        )
        .unwrap();
        assert!(antigravity_failure(&path, id).is_none());

        // 7. Manual cancellation while thinking right after USER_INPUT (14, 3).
        db.execute(
            "INSERT INTO steps VALUES(8,14,3,?1,?2)",
            rusqlite::params![meta(1040), Vec::<u8>::new()],
        )
        .unwrap();
        db.execute("INSERT INTO executor_metadata VALUES(3,?1)", [exec(2, 8)])
            .unwrap();
        assert!(antigravity_failure(&path, id).is_none());

        // 8. Async yield (reason=12) is not a failure.
        db.execute(
            "INSERT INTO steps VALUES(9,132,3,?1,?2)",
            rusqlite::params![meta(1050), Vec::<u8>::new()],
        )
        .unwrap();
        db.execute("INSERT INTO executor_metadata VALUES(4,?1)", [exec(12, 9)])
            .unwrap();
        assert!(antigravity_failure(&path, id).is_none());

        // 9. Waiting for user input (status=9) never triggers even if latest executor_metadata was an error.
        db.execute(
            "INSERT INTO steps VALUES(10,14,3,?1,?2),(11,138,9,?1,?2)",
            rusqlite::params![meta(1060), Vec::<u8>::new()],
        )
        .unwrap();
        assert!(antigravity_failure(&path, id).is_none());

        // 10. Fatal Error 524 at idx=14 while an earlier detached background step (idx=13) is still status=2.
        db.execute(
            "INSERT INTO steps VALUES(12,14,3,?1,?2),(13,132,2,?1,?2),(14,17,3,?3,?4)",
            rusqlite::params![
                meta(1070),
                Vec::<u8>::new(),
                meta(1075),
                bytes_field(
                    24,
                    &[
                        bytes_field(
                            3,
                            &bytes_field(1, b"Agent execution terminated due to error.")
                        ),
                        num_field(5, 1)
                    ]
                    .concat()
                )
            ],
        )
        .unwrap();
        db.execute("INSERT INTO executor_metadata VALUES(5,?1)", [exec(1, 13)])
            .unwrap();
        let err524 = antigravity_failure(&path, id).unwrap();
        assert_eq!(err524.id, "14");
        assert_eq!(err524.at, 1075);

        // Cancellation wins even when the final step still contains a fatal error.
        db.execute(
            "UPDATE executor_metadata SET data=?1 WHERE idx=5",
            [exec(2, 14)],
        )
        .unwrap();
        assert!(antigravity_failure(&path, id).is_none());
        db.execute(
            "UPDATE executor_metadata SET data=?1 WHERE idx=5",
            [exec(1, 13)],
        )
        .unwrap();
        for status in [6, 12] {
            db.execute("UPDATE steps SET status=?1 WHERE idx=14", [status])
                .unwrap();
            assert!(antigravity_failure(&path, id).is_none());
        }

        // Older databases without executor metadata still distinguish errors from cancellation.
        db.execute_batch(
            "DROP TABLE executor_metadata; UPDATE steps SET status=3 WHERE idx IN (13,14);",
        )
        .unwrap();
        assert_eq!(antigravity_failure(&path, id).unwrap().id, "14");
        for status in [6, 12] {
            db.execute("UPDATE steps SET status=?1 WHERE idx=14", [status])
                .unwrap();
            assert!(antigravity_failure(&path, id).is_none());
        }
        db.execute("UPDATE steps SET status=3 WHERE idx=14", [])
            .unwrap();

        // 11. Subagent and workflow failures belong to the parent conversation.
        db.execute_batch("CREATE TABLE trajectory_metadata_blob(id TEXT, data BLOB);")
            .unwrap();
        let parent = b"00000000-0000-7000-8000-000000000001";
        db.execute(
            "INSERT INTO trajectory_metadata_blob VALUES('main', ?1)",
            [bytes_field(5, parent)],
        )
        .unwrap();
        assert!(antigravity_failure(&path, id).is_none());
        let caller = [
            bytes_field(1, parent),
            bytes_field(3, &bytes_field(2, b"run_workflow")),
        ]
        .concat();
        db.execute(
            "UPDATE trajectory_metadata_blob SET data=?1 WHERE id='main'",
            [bytes_field(12, &bytes_field(1, &caller))],
        )
        .unwrap();
        assert!(antigravity_failure(&path, id).is_none());
    }
}
