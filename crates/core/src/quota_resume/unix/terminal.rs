use super::{
    native::{self, Failure},
    valid_id,
};
use crate::{
    account_scan::NativeConnection,
    channels::{Session, control},
    models::{QuotaSnapshot, QuotaWindow, Settings, Source, hash, now},
    sessions::{LiveSession, Phase, Snapshot},
    store::Store,
};
use anyhow::Result;
use rusqlite::{OptionalExtension, params};
use serde_json::{Value, json};

const MESSAGE: &str = "继续";
const READY_SECONDS: i64 = 45;

fn enabled(settings: &Settings) -> bool {
    settings.quota_auto_resume && settings.local_device_enabled
}

fn source<'a>(settings: &'a Settings, target: &LiveSession) -> Option<&'a Source> {
    settings.sources.iter().find(|s| {
        s.id == target.source_id
            && s.provider == target.provider
            && s.host_id.is_none()
            && s.subscription.is_none()
            && settings.source_enabled(s)
    })
}

/// Pick a process only when the provider supplied its PID in a hook, the
/// process holds the transcript, or it explicitly opened this session ID.
pub(super) fn exact_session(snapshot: &Snapshot, provider: &str, id: &str) -> Option<LiveSession> {
    let mut matches = snapshot
        .sessions
        .iter()
        .filter(|s| s.provider == provider && s.native_session == id && s.parent_id.is_empty());
    let mut state = matches.next()?;
    let mut target = state.clone();
    for row in matches {
        let zcode_turn =
            provider == "zcode" && !row.turn_id.is_empty() && row.turn_id == state.turn_id;
        let settled = |row: &LiveSession| row.evidence == "database" && row.phase.terminal();
        let newer = if zcode_turn && settled(row) != settled(state) {
            settled(row)
        } else {
            row.event_at > state.event_at
        };
        if newer {
            state = row;
        }
        if row.evidence != "hook" {
            target.log_paths.push(row.path.clone());
            target.log_paths.extend(row.log_paths.iter().cloned());
            if target.evidence == "hook" {
                target.path.clone_from(&row.path);
            }
        }
        if row.exact_process && row.control_process.is_some() {
            if target.exact_process && target.control_process != row.control_process {
                return None;
            }
            target.exact_process = true;
            target.control_process = row.control_process;
            target.pid = row.pid;
            target.process_start = row.process_start;
        }
    }
    target.phase = state.phase;
    target.input_kind.clone_from(&state.input_kind);
    target.background = state.background;
    let process = target.control_process.filter(|_| target.exact_process)?;
    let unique = !snapshot.sessions.iter().any(|s| {
        s.provider == provider
            && s.parent_id.is_empty()
            && s.native_session != id
            && s.control_process == Some(process)
    });
    let idle_notice = provider == "claude" && target.input_kind == "notification";
    (unique
        && target.machine_id == "local"
        && ((!target.phase.active() && target.input_kind.is_empty()) || idle_notice)
        && !target.background)
        .then_some(target)
}

pub(super) fn foreground(session: &LiveSession) -> bool {
    session
        .pid
        .zip(session.process_start)
        .is_some_and(|(pid, start)| {
            let target = crate::sessions::focus_target(pid, start);
            target["status"] == "found" && target["foreground"] == true && target["tty"].is_string()
        })
}

fn login<'a>(
    settings: &'a Settings,
    source: &Source,
    failure: &Failure,
) -> Option<(&'a NativeConnection, &'a crate::models::Account)> {
    let matching = settings.native_connections.iter().filter(|row| {
        row.provider == source.provider
            && row.machine_id == "local"
            && row.source_id.as_deref() == Some(&source.id)
            && row.status == "observed"
            && crate::account_scan::available(settings, row)
    });
    // A Claude env credential can override the OAuth login of this source.
    if source.provider == "claude"
        && matching
            .clone()
            .any(|r| r.kind == "api" && r.selector == "/env")
    {
        return None;
    }
    let mut rows = matching.filter(|r| {
        r.kind == "login"
            && r.has_credential
            && failure
                .region
                .is_none_or(|region| crate::account_scan::zcode_region(&r.base_url) == Some(region))
    });
    let row = rows.next()?;
    if rows.next().is_some() {
        return None;
    }
    let key = row.account_key.as_deref()?;
    let account = settings.accounts.iter().find(|a| {
        a.provider == source.provider
            && !a.archived
            && a.quota_enabled
            && crate::accounts::key(a) == key
    })?;
    (row.identity_key.is_some() && row.identity_key == account.identity_key)
        .then_some((row, account))
}

fn live_sample(q: &QuotaSnapshot, row: &NativeConnection, source: &Source) -> bool {
    q.provider == source.provider
        && (q.source_id == source.id || q.source_id == format!("native-{}", row.id))
        && q.origin == "live"
        && q.error.is_none()
        && q.stale_since.is_none()
        && q.identity
            .as_ref()
            .is_none_or(|i| !i.stale && Some(&i.key) == row.identity_key.as_ref())
        && (source.provider != "antigravity" || q.identity.is_some())
}

fn reached(w: &QuotaWindow, failure: &Failure, provider: &str) -> bool {
    if failure
        .reset
        .is_some_and(|reset| w.resets_at != Some(reset))
    {
        return false;
    }
    // AGY rounds availability fractions and can refuse the next request with
    // a sliver left. The server error identifies the exact blocked window.
    w.used_percent >= 100.0
        || (provider == "antigravity" && failure.reset.is_some() && w.used_percent >= 99.0)
}

fn rolled_over(before: &QuotaWindow, after: &QuotaWindow, observed_at: i64) -> bool {
    before.id == after.id
        && before.window_minutes == after.window_minutes
        && after.used_percent < 100.
        && before
            .resets_at
            .filter(|t| *t > 0 && *t <= observed_at)
            .is_some_and(|reset| {
                after.resets_at.is_some_and(|t| t > reset)
                    || (after.resets_at.unwrap_or(0) == 0 && after.used_percent == 0.)
            })
}

fn recovered(
    store: &Store,
    row: &NativeConnection,
    account: &crate::models::Account,
    source: &Source,
    failure: &Failure,
) -> Result<bool> {
    let key = crate::accounts::key(account);
    let Some(text): Option<String> = store
        .db
        .query_row(
            "SELECT payload FROM quotas WHERE account_key=?1",
            [&key],
            |r| r.get(0),
        )
        .optional()?
    else {
        return Ok(false);
    };
    let latest: QuotaSnapshot = serde_json::from_str(&text)?;
    let observed_at = latest.snapshot_at.unwrap_or(latest.updated_at);
    let freshness = account.quota_refresh_seconds.unwrap_or(300).clamp(60, 3600) as i64 * 2;
    if !live_sample(&latest, row, source)
        || observed_at <= failure.at
        || observed_at > now() + 30
        || now() - observed_at > freshness
    {
        return Ok(false);
    }
    let windows: Vec<_> = latest
        .windows
        .iter()
        .filter(|w| native::relevant(&source.provider, failure, w))
        .collect();
    if windows.is_empty() || windows.iter().any(|w| w.used_percent >= 100.) {
        return Ok(false);
    }
    let mut query = store.db.prepare_cached(
        "SELECT payload FROM quota_history WHERE account_key=?1 AND stamp BETWEEN ?2 AND ?3
         ORDER BY ABS(stamp-?4),id DESC LIMIT 120",
    )?;
    let rows = query.query_map(
        params![
            key,
            failure.at - freshness,
            failure.at + freshness,
            failure.at
        ],
        |r| r.get::<_, String>(0),
    )?;
    for entry in rows {
        let before: QuotaSnapshot = serde_json::from_str(&entry?)?;
        if !live_sample(&before, row, source) || before.plan != latest.plan {
            continue;
        }
        let blocked: Vec<_> = before
            .windows
            .iter()
            .filter(|w| {
                native::relevant(&source.provider, failure, w)
                    && w.resets_at.is_some_and(|reset| reset >= failure.at)
                    && reached(w, failure, &source.provider)
            })
            .collect();
        if !blocked.is_empty() {
            return Ok(blocked.iter().all(|w| {
                windows
                    .iter()
                    .any(|latest| rolled_over(w, latest, observed_at))
            }));
        }
    }
    Ok(false)
}

fn message_target(mut session: LiveSession) -> Session {
    session.phase = Phase::Failed;
    Session {
        key: String::new(),
        state_key: String::new(),
        observed_at: now(),
        path: session.path.clone(),
        log_paths: session.log_paths.clone(),
        process: session.control_process,
        session,
    }
}

fn check_target(store: &Store, target: &Session, failure: &Failure) -> Result<bool> {
    let settings = store.settings()?;
    let Some(source) = source(&settings, &target.session) else {
        return Ok(false);
    };
    let mut session = target.session.clone();
    session.path.clone_from(&target.path);
    session.log_paths.clone_from(&target.log_paths);
    if !enabled(&settings)
        || !foreground(&session)
        || native::failure(source, &session).as_ref() != Some(failure)
    {
        return Ok(false);
    }
    let Some((row, account)) = login(&settings, source, failure) else {
        return Ok(false);
    };
    Ok(recovered(store, row, account, source, failure)?
        && crate::account_scan::same_native_login(store, &settings, source, row)
        && native::failure(source, &session).as_ref() == Some(failure)
        && foreground(&session))
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Ready {
    target: Session,
    turn: String,
}

pub(super) fn reconcile(store: &Store, settings: &Settings, snapshot: &Snapshot) -> Result<()> {
    store.db.execute(
        "DELETE FROM quota_resume_jobs WHERE attempted=0 AND ready_at<?1 AND retry_at<=?2",
        params![now() - READY_SECONDS, now()],
    )?;
    // At most one pass over each session regardless of duplicate observer rows.
    let mut seen = std::collections::HashSet::new();
    for row in &snapshot.sessions {
        if !matches!(
            row.provider.as_str(),
            "claude" | "antigravity" | "kimi" | "zcode"
        ) || !seen.insert((&row.provider, &row.native_session))
            || !snapshot
                .sources
                .iter()
                .any(|s| s.source_id == row.source_id && s.state == "healthy")
        {
            continue;
        }
        let Some(session) = exact_session(snapshot, &row.provider, &row.native_session) else {
            continue;
        };
        let Some(source) = source(settings, &session) else {
            continue;
        };
        let Some(failure) = native::failure(source, &session) else {
            continue;
        };
        if session
            .process_start
            .is_none_or(|start| start as i64 > failure.at)
            || (source.provider != "kimi"
                && !valid_id(&session.native_session)
                && source.provider != "zcode")
        {
            continue;
        }
        let key = format!(
            "quota-{}",
            hash(
                &json!([
                    source.provider,
                    session.native_session,
                    failure.id,
                    failure.at
                ])
                .to_string()
            )
        );
        let done: bool = store.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM quota_resume_jobs WHERE id=?1 AND (attempted=1 OR retry_at>?2))",
            params![key, now()], |r| r.get(0))?;
        let Some((login, account)) = self::login(settings, source, &failure) else {
            continue;
        };
        if done || !recovered(store, login, account, source, &failure)? || !foreground(&session) {
            continue;
        }
        let target = message_target(session);
        let account = crate::accounts::key(account);
        let _operation = crate::operations::enter("quota auto resume")?;
        let outcome = control::tmux_with_claim(&target, MESSAGE, || {
            // Revalidate the current turn and login after preparing the buffer.
            check_target(store, &target, &failure).unwrap_or(false)
                && claim_tmux(store, &key).unwrap_or(false)
        });
        if cfg!(target_os = "macos") && outcome.is_none() {
            let ready = Ready {
                target,
                turn: failure.id,
            };
            store.db.execute(
                "INSERT INTO quota_resume_jobs(id,account,ready_at,payload) VALUES(?1,?2,?3,?4)
                 ON CONFLICT(id) DO UPDATE SET ready_at=excluded.ready_at,payload=excluded.payload
                 WHERE quota_resume_jobs.attempted=0 AND quota_resume_jobs.account=excluded.account",
                params![key, account, now(), serde_json::to_string(&ready)?],
            )?;
        }
    }
    Ok(())
}

fn claim_tmux(store: &Store, id: &str) -> Result<bool> {
    Ok(store.db.execute(
        "INSERT INTO quota_resume_jobs(id,attempted) VALUES(?1,1)
         ON CONFLICT(id) DO UPDATE SET attempted=1,ready_at=0,payload='' WHERE quota_resume_jobs.attempted=0",
        [id],
    )? == 1)
}

pub(crate) fn take_automation(store: &Store) -> Result<Option<Value>> {
    if !cfg!(target_os = "macos")
        || crate::operations::is_preparing()
        || !enabled(&store.settings()?)
    {
        return Ok(None);
    }
    let pending: Option<(String, String, String)> = store
        .db
        .query_row(
            "SELECT id,account,payload FROM quota_resume_jobs
         WHERE attempted=0 AND ready_at>=?1 AND retry_at<=?2 ORDER BY ready_at LIMIT 1",
            params![now() - READY_SECONDS, now()],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((id, account, payload)) = pending else {
        return Ok(None);
    };
    let ready: Ready = serde_json::from_str(&payload)?;
    let settings = store.settings()?;
    let valid = || -> Option<bool> {
        let source = source(&settings, &ready.target.session)?;
        let mut session = ready.target.session.clone();
        session.path.clone_from(&ready.target.path);
        session.log_paths.clone_from(&ready.target.log_paths);
        let failure = native::failure(source, &session)?;
        let (_, login) = login(&settings, source, &failure)?;
        Some(
            failure.id == ready.turn
                && crate::accounts::key(login) == account
                && check_target(store, &ready.target, &failure).ok()?,
        )
    };
    if valid() != Some(true) {
        store.db.execute(
            "UPDATE quota_resume_jobs SET ready_at=0 WHERE id=?1 AND attempted=0",
            [&id],
        )?;
        return Ok(None);
    }
    let lease = crate::channels::random_id()?;
    let _operation = crate::operations::enter("quota auto resume")?;
    let count = store.db.execute(
        "UPDATE quota_resume_jobs SET attempted=1,lease=?1 WHERE id=?2 AND attempted=0 AND payload=?3",
        params![lease, id, payload],
    )?;
    Ok((count == 1)
        .then(|| json!({"id":id,"lease":lease,"text":MESSAGE,"session":ready.target.session})))
}

pub(crate) fn finish_automation(store: &Store, input: &Value) -> Result<Value> {
    let status = input["status"].as_str().unwrap_or("uncertain");
    anyhow::ensure!(
        matches!(status, "submitted" | "uncertain" | "blocked"),
        "Invalid terminal result"
    );
    let count = store.db.execute(
        "UPDATE quota_resume_jobs SET lease='',attempted=?1,ready_at=0,retry_at=?2,payload=''
         WHERE id=?3 AND lease=?4 AND lease<>'' AND attempted=1",
        params![
            i64::from(status != "blocked"),
            now() + READY_SECONDS,
            input["id"].as_str(),
            input["lease"].as_str()
        ],
    )?;
    Ok(json!({"saved":count == 1}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{Account, AccountIdentity, ExtraUsageWallet};

    #[test]
    fn subscription_recovery_requires_the_original_window_to_roll_over() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        let stamp = now();
        for (provider, model, id, group, name, used) in [
            (
                "antigravity",
                "gemini-4-neon-xhigh",
                "Gemini Models:5h",
                "Gemini Models",
                "Gemini · 5h",
                99.8856,
            ),
            ("claude", "claude-sonnet", "five_hour", "", "5h", 100.),
            ("kimi", "kimi-k2.7", "limit_month_code", "", "Monthly", 100.),
            ("zcode", "glm-5", "glm-1", "", "GLM Coding Plan", 100.),
        ] {
            let source = Source {
                provider: provider.into(),
                id: format!("source-{provider}"),
                ..Source::default()
            };
            let account = Account {
                id: "sub".into(),
                provider: provider.into(),
                ..Account::default()
            };
            let row = NativeConnection {
                identity_key: Some("login".into()),
                ..NativeConnection::default()
            };
            let failure = Failure {
                id: "turn".into(),
                at: stamp - 90,
                model: model.into(),
                reset: (provider == "antigravity").then_some(stamp - 40),
                region: None,
            };
            let snapshot = QuotaSnapshot {
                source_id: source.id.clone(),
                provider: provider.into(),
                account_id: account.id.clone(),
                origin: "live".into(),
                identity: Some(AccountIdentity {
                    key: "login".into(),
                    ..AccountIdentity::default()
                }),
                updated_at: stamp - 88,
                windows: vec![QuotaWindow {
                    id: id.into(),
                    group_id: group.into(),
                    name: name.into(),
                    used_percent: used,
                    resets_at: Some(stamp - 40),
                    ..QuotaWindow::default()
                }],
                ..QuotaSnapshot::default()
            };
            store.quota(&snapshot).unwrap();
            let mut after = snapshot.clone();
            after.updated_at = stamp - 30;
            after.extra_usage = Some(ExtraUsageWallet {
                balance: Some("25.00".into()),
                ..ExtraUsageWallet::default()
            });
            store.quota(&after).unwrap();
            assert!(
                !recovered(&store, &row, &account, &source, &failure).unwrap(),
                "{provider}: wallet increased"
            );
            after.updated_at += 1;
            after.windows[0].used_percent = 0.;
            store.quota(&after).unwrap();
            assert!(
                !recovered(&store, &row, &account, &source, &failure).unwrap(),
                "{provider}: no rollover"
            );

            after.updated_at += 1;
            after.windows[0].resets_at = Some(stamp + 18000);
            after.identity.as_mut().unwrap().key = "other-login".into();
            store.quota(&after).unwrap();
            assert!(
                !recovered(&store, &row, &account, &source, &failure).unwrap(),
                "{provider}: another login"
            );

            after.updated_at += 1;
            after.identity.as_mut().unwrap().key = "login".into();
            store.quota(&after).unwrap();
            assert!(
                recovered(&store, &row, &account, &source, &failure).unwrap(),
                "{provider}: subscription rolled over"
            );
        }
    }

    #[test]
    fn automatic_terminal_claim_survives_restart_and_never_releases_uncertain_delivery() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        assert!(claim_tmux(&store, "quota-test").unwrap());
        assert!(!claim_tmux(&Store::open(dir.path()).unwrap(), "quota-test").unwrap());
        assert_eq!(
            finish_automation(
                &store,
                &json!({"id":"quota-test","lease":"bogus","status":"blocked"})
            )
            .unwrap()["saved"],
            false
        );
        assert!(!claim_tmux(&store, "quota-test").unwrap());
    }

    #[test]
    fn closed_or_ambiguous_sessions_cannot_be_used_as_terminal_targets() {
        let process = crate::sessions::ControlProcess { pid: 7, start: 22 };
        let mut session = LiveSession {
            native_session: "original".into(),
            provider: "codex".into(),
            machine_id: "local".into(),
            phase: Phase::Failed,
            ..LiveSession::default()
        };
        let mut snapshot = Snapshot {
            sessions: vec![session.clone()],
            ..Snapshot::default()
        };
        assert!(exact_session(&snapshot, "codex", "original").is_none());
        session.control_process = Some(process);
        session.exact_process = true;
        snapshot.sessions[0] = session.clone();
        assert!(exact_session(&snapshot, "codex", "original").is_some());
        session.native_session = "another".into();
        session.exact_process = false;
        snapshot.sessions.push(session);
        assert!(exact_session(&snapshot, "codex", "original").is_none());
    }
}
