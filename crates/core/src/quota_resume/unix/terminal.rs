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

fn quota_enabled(settings: &Settings) -> bool {
    settings.quota_auto_resume && settings.local_device_enabled
}

fn failure_enabled(settings: &Settings) -> bool {
    super::failure_resume_enabled(settings)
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
    let mut background = state.background;
    for row in matches {
        if provider == "antigravity" && row.evidence == "hook" && row.background {
            background = true;
        }
        let zcode_turn =
            provider == "zcode" && !row.turn_id.is_empty() && row.turn_id == state.turn_id;
        let settled = |row: &LiveSession| row.evidence == "database" && row.phase.terminal();
        // AGY does not emit a Stop hook on manual cancellation, and on a fatal error while
        // a background task is running it emits Stop(failed=true, fullyIdle=false). When the
        // database records an explicit ERROR/USER_CANCELED termination at the final step,
        // the main prompt is idle unless a newer turn started or it is waiting for input.
        let agy_settled = |db: &LiveSession, other: &LiveSession| {
            provider == "antigravity"
                && db.evidence == "database"
                && matches!(db.phase, Phase::Interrupted | Phase::Failed)
                && other.evidence == "hook"
                && other.phase != Phase::NeedsInput
                && (db.phase == Phase::Interrupted
                    || other.turn_started_at <= db.event_at.saturating_add(2_000))
        };
        let newer = if zcode_turn && settled(row) != settled(state) {
            settled(row)
        } else if agy_settled(row, state) {
            true
        } else if agy_settled(state, row) {
            false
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
    target.turn_id.clone_from(&state.turn_id);
    target.event_at = state.event_at;
    target.turn_started_at = state.turn_started_at;
    target.input_kind.clone_from(&state.input_kind);
    target.background = if provider == "antigravity"
        && state.evidence == "database"
        && matches!(state.phase, Phase::Interrupted | Phase::Failed)
    {
        false
    } else if provider == "antigravity" {
        background
    } else {
        state.background
    };
    let process = target.control_process.filter(|_| target.exact_process)?;
    let subagents: std::collections::HashSet<&str> = snapshot
        .sessions
        .iter()
        .filter(|s| s.provider == provider && !s.parent_id.is_empty())
        .map(|s| s.native_session.as_str())
        .collect();
    let unique = !subagents.contains(id)
        && !snapshot.sessions.iter().any(|s| {
            s.provider == provider
                && s.parent_id.is_empty()
                && !subagents.contains(s.native_session.as_str())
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

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    #[default]
    Quota,
    Failure,
}

pub(super) fn codex_terminal_available(
    settings: &Settings,
    source: &Source,
    session: &LiveSession,
) -> bool {
    if source.provider != "codex" {
        return true;
    }
    let Some(root) = super::source_root(settings, source) else {
        return false;
    };
    if !root
        .join("app-server-control/app-server-control.sock")
        .exists()
    {
        return true;
    }
    // A loaded thread belongs to the socket adapter, including its queued input
    // and approval checks. An unavailable socket is not evidence that it is idle.
    super::Client::open(&root)
        .and_then(|mut client| super::loaded(&mut client))
        .is_ok_and(|threads| !threads.contains(&session.native_session))
}

fn check_target(
    store: &Store,
    target: &Session,
    failure: &Failure,
    mode: Mode,
    is_foreground: &impl Fn(&LiveSession) -> bool,
) -> Result<bool> {
    let settings = store.settings()?;
    let Some(source) = source(&settings, &target.session) else {
        return Ok(false);
    };
    let mut session = target.session.clone();
    session.path.clone_from(&target.path);
    session.log_paths.clone_from(&target.log_paths);
    match mode {
        Mode::Failure => Ok(failure_enabled(&settings)
            && matches!(source.provider.as_str(), "codex" | "antigravity")
            && (source.provider != "codex"
                || !super::attempted(store, &session.native_session, &failure.id)?)
            && codex_terminal_available(&settings, source, &session)
            && is_foreground(&session)
            && native::dev_failure(source, &session).as_ref() == Some(failure)
            && is_foreground(&session)),
        Mode::Quota => {
            if !quota_enabled(&settings)
                || !is_foreground(&session)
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
                && is_foreground(&session))
        }
    }
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Ready {
    target: Session,
    turn: String,
    #[serde(default)]
    mode: Mode,
}

fn valid_session_failure(source: &Source, session: &LiveSession, failure: &Failure) -> bool {
    !session
        .process_start
        .is_none_or(|start| start as i64 > failure.at)
        && (source.provider == "kimi"
            || source.provider == "zcode"
            || valid_id(&session.native_session))
}

fn job_key(source: &Source, session: &LiveSession, failure: &Failure) -> String {
    if source.provider == "codex" {
        return super::failure_job_id(&session.native_session, &failure.id);
    }
    format!(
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
    )
}

fn job_done(store: &Store, key: &str) -> Result<bool> {
    Ok(store.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM quota_resume_jobs WHERE id=?1 AND (attempted=1 OR retry_at>?2))",
        params![key, now()],
        |r| r.get(0),
    )?)
}

#[allow(clippy::too_many_arguments)]
fn dispatch(
    store: &Store,
    session: LiveSession,
    failure: Failure,
    mode: Mode,
    key: &str,
    account: &str,
    is_foreground: &impl Fn(&LiveSession) -> bool,
    deliver_tmux: &impl Fn(&Session, &str, &mut dyn FnMut() -> bool) -> Option<control::Outcome>,
) -> Result<()> {
    let target = message_target(session);
    let _operation = crate::operations::enter(match mode {
        Mode::Quota => "quota auto resume",
        Mode::Failure => "session auto resume",
    })?;
    let mut claim = || {
        // Revalidate the current turn and login/settings after preparing the buffer.
        check_target(store, &target, &failure, mode, is_foreground).unwrap_or(false)
            && claim_tmux(store, key, &target, &failure.id).unwrap_or(false)
    };
    let outcome = deliver_tmux(&target, MESSAGE, &mut claim);
    if cfg!(target_os = "macos") && outcome.is_none() {
        let ready = Ready {
            target,
            turn: failure.id,
            mode,
        };
        let sql = match mode {
            Mode::Quota => {
                "INSERT INTO quota_resume_jobs(id,account,ready_at,payload) VALUES(?1,?2,?3,?4)
                 ON CONFLICT(id) DO UPDATE SET ready_at=excluded.ready_at,payload=excluded.payload
                 WHERE quota_resume_jobs.attempted=0 AND quota_resume_jobs.account=excluded.account"
            }
            Mode::Failure => {
                "INSERT INTO quota_resume_jobs(id,account,ready_at,payload) VALUES(?1,?2,?3,?4)
                 ON CONFLICT(id) DO UPDATE SET account=excluded.account,ready_at=excluded.ready_at,payload=excluded.payload
                 WHERE quota_resume_jobs.attempted=0"
            }
        };
        store.db.execute(
            sql,
            params![key, account, now(), serde_json::to_string(&ready)?],
        )?;
    }
    Ok(())
}

pub(super) fn reconcile(store: &Store, settings: &Settings, snapshot: &Snapshot) -> Result<()> {
    reconcile_with(
        store,
        settings,
        snapshot,
        &foreground,
        &|target, text, claim| control::tmux_with_claim(target, text, claim),
    )
}

fn reconcile_with(
    store: &Store,
    settings: &Settings,
    snapshot: &Snapshot,
    is_foreground: &impl Fn(&LiveSession) -> bool,
    deliver_tmux: &impl Fn(&Session, &str, &mut dyn FnMut() -> bool) -> Option<control::Outcome>,
) -> Result<()> {
    let quota_on = quota_enabled(settings);
    let failure_on = failure_enabled(settings);
    if !quota_on && !failure_on {
        return Ok(());
    }
    store.db.execute(
        "DELETE FROM quota_resume_jobs WHERE attempted=0 AND ready_at<?1 AND retry_at<=?2",
        params![now() - READY_SECONDS, now()],
    )?;
    // At most one pass over each session regardless of duplicate observer rows.
    let mut seen = std::collections::HashSet::new();
    for row in &snapshot.sessions {
        let eligible = (quota_on
            && matches!(
                row.provider.as_str(),
                "claude" | "antigravity" | "kimi" | "zcode"
            ))
            || (failure_on && matches!(row.provider.as_str(), "codex" | "antigravity"));
        if !eligible
            || !seen.insert((&row.provider, &row.native_session))
            || !snapshot
                .sources
                .iter()
                // A bounded listing (e.g. AGY's 256-session cap) degrades the
                // source, not every observed session. Each target is re-read
                // and its exact live foreground process revalidated below.
                .any(|s| {
                    s.source_id == row.source_id
                        && matches!(s.state.as_str(), "healthy" | "degraded")
                })
        {
            continue;
        }
        let Some(session) = exact_session(snapshot, &row.provider, &row.native_session) else {
            continue;
        };
        let Some(source) = source(settings, &session) else {
            continue;
        };
        if failure_on
            && matches!(source.provider.as_str(), "codex" | "antigravity")
            && let Some(failure) = native::dev_failure(source, &session)
            && valid_session_failure(source, &session, &failure)
        {
            let key = job_key(source, &session, &failure);
            if !job_done(store, &key)? && is_foreground(&session) {
                dispatch(
                    store,
                    session,
                    failure,
                    Mode::Failure,
                    &key,
                    "",
                    is_foreground,
                    deliver_tmux,
                )?;
            }
            continue;
        }
        if !quota_on {
            continue;
        }
        let Some(failure) = native::failure(source, &session) else {
            continue;
        };
        if !valid_session_failure(source, &session, &failure) {
            continue;
        }
        let key = job_key(source, &session, &failure);
        let Some((login, account)) = self::login(settings, source, &failure) else {
            continue;
        };
        if job_done(store, &key)?
            || !recovered(store, login, account, source, &failure)?
            || !is_foreground(&session)
        {
            continue;
        }
        dispatch(
            store,
            session,
            failure,
            Mode::Quota,
            &key,
            &crate::accounts::key(account),
            is_foreground,
            deliver_tmux,
        )?;
    }
    Ok(())
}

fn unclaimed(store: &Store, target: &Session, turn: &str) -> Result<bool> {
    Ok(target.session.provider != "codex"
        || !super::attempted(store, &target.session.native_session, turn)?)
}

fn claim_tmux(store: &Store, id: &str, target: &Session, turn: &str) -> Result<bool> {
    let tx = store.write_transaction()?;
    if !unclaimed(store, target, turn)? {
        return Ok(false);
    }
    let claimed = store.db.execute(
        "INSERT INTO quota_resume_jobs(id,attempted) VALUES(?1,1)
         ON CONFLICT(id) DO UPDATE SET attempted=1,ready_at=0,payload='' WHERE quota_resume_jobs.attempted=0",
        [id],
    )? == 1;
    tx.commit()?;
    Ok(claimed)
}

pub(crate) fn take_automation(store: &Store) -> Result<Option<Value>> {
    take_automation_with(store, &foreground)
}

fn take_automation_with(
    store: &Store,
    is_foreground: &impl Fn(&LiveSession) -> bool,
) -> Result<Option<Value>> {
    let settings = store.settings()?;
    if !cfg!(target_os = "macos")
        || crate::operations::is_preparing()
        || (!quota_enabled(&settings) && !failure_enabled(&settings))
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
    let valid = || -> Option<bool> {
        let source = source(&settings, &ready.target.session)?;
        let mut session = ready.target.session.clone();
        session.path.clone_from(&ready.target.path);
        session.log_paths.clone_from(&ready.target.log_paths);
        match ready.mode {
            Mode::Failure => {
                let failure = native::dev_failure(source, &session)?;
                Some(
                    account.is_empty()
                        && failure.id == ready.turn
                        && check_target(
                            store,
                            &ready.target,
                            &failure,
                            Mode::Failure,
                            is_foreground,
                        )
                        .ok()?,
                )
            }
            Mode::Quota => {
                let failure = native::failure(source, &session)?;
                let (_, login) = login(&settings, source, &failure)?;
                Some(
                    failure.id == ready.turn
                        && crate::accounts::key(login) == account
                        && check_target(store, &ready.target, &failure, Mode::Quota, is_foreground)
                            .ok()?,
                )
            }
        }
    };
    if valid() != Some(true) {
        store.db.execute(
            "UPDATE quota_resume_jobs SET ready_at=0 WHERE id=?1 AND attempted=0",
            [&id],
        )?;
        return Ok(None);
    }
    let lease = crate::channels::random_id()?;
    let _operation = crate::operations::enter(match ready.mode {
        Mode::Quota => "quota auto resume",
        Mode::Failure => "session auto resume",
    })?;
    let tx = store.write_transaction()?;
    if !unclaimed(store, &ready.target, &ready.turn)? {
        return Ok(None);
    }
    let count = store.db.execute(
        "UPDATE quota_resume_jobs SET attempted=1,lease=?1 WHERE id=?2 AND attempted=0 AND payload=?3",
        params![lease, id, payload],
    )?;
    tx.commit()?;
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
        let target = message_target(LiveSession::default());
        assert!(claim_tmux(&store, "quota-test", &target, "turn").unwrap());
        assert!(
            !claim_tmux(
                &Store::open(dir.path()).unwrap(),
                "quota-test",
                &target,
                "turn"
            )
            .unwrap()
        );
        assert_eq!(
            finish_automation(
                &store,
                &json!({"id":"quota-test","lease":"bogus","status":"blocked"})
            )
            .unwrap()["saved"],
            false
        );
        assert!(!claim_tmux(&store, "quota-test", &target, "turn").unwrap());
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

    #[test]
    fn codex_terminal_target_uses_the_newest_observed_turn() {
        let hook = LiveSession {
            native_session: "session".into(),
            provider: "codex".into(),
            machine_id: "local".into(),
            evidence: "hook".into(),
            phase: Phase::Complete,
            turn_id: "previous".into(),
            event_at: 1000,
            exact_process: true,
            control_process: Some(crate::sessions::ControlProcess { pid: 7, start: 1 }),
            ..Default::default()
        };
        let log = LiveSession {
            evidence: "log".into(),
            phase: Phase::Failed,
            turn_id: "latest".into(),
            event_at: 2000,
            turn_started_at: 1500,
            ..hook.clone()
        };
        for sessions in [vec![hook.clone(), log.clone()], vec![log, hook]] {
            let target = exact_session(
                &Snapshot {
                    sessions,
                    ..Default::default()
                },
                "codex",
                "session",
            )
            .unwrap();
            assert_eq!(target.turn_id, "latest");
            assert_eq!(target.event_at, 2000);
            assert_eq!(target.turn_started_at, 1500);
        }
    }

    #[test]
    fn antigravity_settled_db_overrides_stale_working_hook_unless_background_or_retry() {
        let process = crate::sessions::ControlProcess {
            pid: 42,
            start: 100,
        };
        let id = "00000000-0000-7000-8000-000000000010";
        let make_db = |phase: Phase| LiveSession {
            native_session: id.into(),
            provider: "antigravity".into(),
            machine_id: "local".into(),
            evidence: "database".into(),
            path: "/tmp/a.db".into(),
            phase,
            event_at: 1_000_000,
            ..LiveSession::default()
        };
        let make_hook = |background: bool, turn_started_at: u64, phase: Phase| LiveSession {
            native_session: id.into(),
            provider: "antigravity".into(),
            machine_id: "local".into(),
            evidence: "hook".into(),
            path: "/tmp/hook.jsonl".into(),
            phase,
            background,
            event_at: 1_000_400,
            turn_started_at,
            pid: Some(42),
            process_start: Some(100),
            control_process: Some(process),
            exact_process: true,
            ..LiveSession::default()
        };

        // Both row orderings resolve manual cancel over a stale PreInvocation working hook.
        for sessions in [
            vec![
                make_hook(false, 1_000_200, Phase::Working),
                make_db(Phase::Interrupted),
            ],
            vec![
                make_db(Phase::Interrupted),
                make_hook(false, 1_000_200, Phase::Working),
            ],
        ] {
            let found = exact_session(
                &Snapshot {
                    sessions,
                    ..Snapshot::default()
                },
                "antigravity",
                id,
            )
            .expect("canceled DB should settle stale working hook");
            assert_eq!(found.phase, Phase::Interrupted);
            assert_eq!(found.path, "/tmp/a.db");
            assert_eq!(found.control_process, Some(process));
        }

        // Normal turn waiting on a background task (DB is Unknown, not Failed/Interrupted) stays blocked.
        for sessions in [
            vec![
                make_hook(true, 1_000_200, Phase::Working),
                make_db(Phase::Unknown),
            ],
            vec![
                make_db(Phase::Unknown),
                make_hook(true, 1_000_200, Phase::Working),
            ],
        ] {
            assert!(
                exact_session(
                    &Snapshot {
                        sessions,
                        ..Snapshot::default()
                    },
                    "antigravity",
                    id
                )
                .is_none()
            );
        }

        // Fatal error (e.g. Error 524) while a background task is running emits Stop(failed=true, fullyIdle=false),
        // leaving hook.background=true; the settled DB failure still allows resuming the dead main prompt.
        for sessions in [
            vec![
                make_hook(true, 1_000_200, Phase::Working),
                make_db(Phase::Failed),
            ],
            vec![
                make_db(Phase::Failed),
                make_hook(true, 1_000_200, Phase::Working),
            ],
        ] {
            let found = exact_session(
                &Snapshot {
                    sessions,
                    ..Snapshot::default()
                },
                "antigravity",
                id,
            )
            .expect("fatal DB error should override Stop(failed=true, fullyIdle=false)");
            assert_eq!(found.phase, Phase::Failed);
            assert!(!found.background);
        }

        // A subagent sharing the same agy control process never breaks uniqueness for its parent,
        // and the subagent itself cannot be targeted even if its hook row lacks parent_id.
        let sub_id = "00000000-0000-7000-8000-000000000019";
        let sub_db = LiveSession {
            native_session: sub_id.into(),
            provider: "antigravity".into(),
            machine_id: "local".into(),
            evidence: "database".into(),
            path: "/tmp/sub.db".into(),
            parent_id: "parent-hash".into(),
            phase: Phase::Failed,
            event_at: 990_000,
            ..LiveSession::default()
        };
        let sub_hook = LiveSession {
            native_session: sub_id.into(),
            provider: "antigravity".into(),
            machine_id: "local".into(),
            evidence: "hook".into(),
            path: "/tmp/sub-hook.jsonl".into(),
            phase: Phase::Failed,
            event_at: 990_100,
            pid: Some(42),
            process_start: Some(100),
            control_process: Some(process),
            exact_process: true,
            ..LiveSession::default()
        };
        let with_subagent = Snapshot {
            sessions: vec![
                make_hook(false, 1_000_200, Phase::Failed),
                make_db(Phase::Failed),
                sub_db,
                sub_hook,
            ],
            ..Snapshot::default()
        };
        assert!(exact_session(&with_subagent, "antigravity", id).is_some());
        assert!(exact_session(&with_subagent, "antigravity", sub_id).is_none());

        // A later retry turn started after a failed DB step keeps the session active.
        let mut retry_hook = make_hook(false, 1_010_000, Phase::Working);
        retry_hook.event_at = 1_010_000;
        for sessions in [
            vec![retry_hook.clone(), make_db(Phase::Failed)],
            vec![make_db(Phase::Failed), retry_hook],
        ] {
            assert!(
                exact_session(
                    &Snapshot {
                        sessions,
                        ..Snapshot::default()
                    },
                    "antigravity",
                    id
                )
                .is_none()
            );
        }
    }

    #[cfg(all(target_os = "macos", debug_assertions))]
    #[test]
    fn dev_codex_without_an_app_server_uses_the_terminal_and_shares_turn_claims() {
        use std::cell::Cell;
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path().join("codex");
        std::fs::create_dir_all(&home).unwrap();
        let path = home.join("rollout.jsonl");
        let id = "00000000-0000-7000-8000-000000000021";
        let turn = "00000000-0000-7000-8000-000000000022";
        let at = now() - 10;
        let write = |turn: &str| {
            std::fs::write(&path, format!("{}\n{}\n",
            json!({"type":"session_meta","payload":{"id":id,"source":"cli","originator":"codex_cli_rs"}}),
            json!({"type":"event_msg","timestamp":at,"payload":{"type":"task_complete","turn_id":turn,
                "error":{"message":"exceeded retry limit, last status: 429 Too Many Requests",
                    "codex_error_info":{"response_too_many_failed_attempts":{"http_status_code":429}}}}})
        )).unwrap()
        };
        write(turn);
        let settings = Settings {
            codex_failure_auto_resume: true,
            sources: vec![Source {
                id: "codex-local".into(),
                provider: "codex".into(),
                path: home.to_string_lossy().into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let data = temp.path().join("data");
        let store = Store::open(&data).unwrap();
        store.save_settings(&settings).unwrap();
        let process = crate::sessions::ControlProcess {
            pid: 42,
            start: (at - 30) as u64,
        };
        let mut snapshot = Snapshot {
            sources: vec![crate::sessions::SourceHealth {
                source_id: "codex-local".into(),
                state: "healthy".into(),
                ..Default::default()
            }],
            sessions: vec![LiveSession {
                provider: "codex".into(),
                source_id: "codex-local".into(),
                native_session: id.into(),
                turn_id: turn.into(),
                path: path.to_string_lossy().into(),
                machine_id: "local".into(),
                phase: Phase::Failed,
                evidence: "log".into(),
                pid: Some(process.pid),
                process_start: Some(process.start),
                control_process: Some(process),
                exact_process: true,
                ..Default::default()
            }],
            ..Default::default()
        };
        let sent = Cell::new(0);
        let foreground = |_: &LiveSession| true;
        let tmux = |_: &Session, _: &str, claim: &mut dyn FnMut() -> bool| {
            if claim() {
                sent.set(sent.get() + 1);
            }
            Some(control::Outcome::submitted("ok", json!({})))
        };
        reconcile_with(&store, &settings, &snapshot, &foreground, &tmux).unwrap();
        assert_eq!(sent.get(), 1);
        assert!(
            super::super::attempted(&store, id, turn).unwrap(),
            "socket adapter must see the terminal claim"
        );
        drop(store);
        let store = Store::open(&data).unwrap();
        reconcile_with(&store, &settings, &snapshot, &foreground, &tmux).unwrap();
        assert_eq!(sent.get(), 1);

        let next = "00000000-0000-7000-8000-000000000023";
        write(next);
        snapshot.sessions[0].turn_id = next.into();
        let no_tmux = |_: &Session, _: &str, _: &mut dyn FnMut() -> bool| None;
        reconcile_with(&store, &settings, &snapshot, &foreground, &no_tmux).unwrap();
        let job = take_automation_with(&store, &foreground).unwrap().unwrap();
        assert_eq!(job["text"], "继续");
        assert!(super::super::attempted(&store, id, next).unwrap());
        finish_automation(
            &store,
            &json!({"id":job["id"],"lease":job["lease"],"status":"blocked"}),
        )
        .unwrap();
        assert!(!super::super::attempted(&store, id, next).unwrap());
        assert!(take_automation_with(&store, &foreground).unwrap().is_none());
        store
            .db
            .execute(
                "UPDATE quota_resume_jobs SET retry_at=0 WHERE id=?1",
                [job["id"].as_str().unwrap()],
            )
            .unwrap();
        reconcile_with(&store, &settings, &snapshot, &foreground, &no_tmux).unwrap();
        // A socket submission while the automation job waits wins the same turn.
        store
            .db
            .execute(
                "INSERT INTO quota_resume_turns VALUES(?1,?2,'socket','',1)",
                params![id, next],
            )
            .unwrap();
        assert!(take_automation_with(&store, &foreground).unwrap().is_none());
        reconcile_with(&store, &settings, &snapshot, &foreground, &tmux).unwrap();
        assert_eq!(sent.get(), 1);
    }

    #[cfg(all(target_os = "macos", debug_assertions))]
    #[test]
    fn dev_antigravity_resumes_failures_but_not_manual_cancels() {
        use std::cell::RefCell;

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
        let fatal_payload = bytes_field(
            24,
            &[
                bytes_field(3, &bytes_field(1, br#"agent executor error: generating and executing: Error 429, Message: {"error":{"message":"Too many concurrent sessions, please retry later","type":"new_api_error","code":"user_session_limit"}}, Status: 429 Too Many Requests"#)),
                num_field(5, 1),
            ]
            .concat(),
        );

        let temp = tempfile::tempdir().unwrap();
        let agy_home = temp.path().join("antigravity-cli");
        let conv_dir = agy_home.join("conversations");
        std::fs::create_dir_all(&conv_dir).unwrap();
        let db_path = conv_dir.join("session.db");
        let session_id = "00000000-0000-7000-8000-000000000011";
        let base_ts = (now() - 30) as u64;
        let db = rusqlite::Connection::open(&db_path).unwrap();
        db.execute_batch(
            "CREATE TABLE trajectory_meta(cascade_id TEXT);
             CREATE TABLE steps(idx INTEGER, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB);
             CREATE TABLE executor_metadata(idx INTEGER, data BLOB);",
        )
        .unwrap();
        db.execute("INSERT INTO trajectory_meta VALUES(?1)", [session_id])
            .unwrap();
        db.execute(
            "INSERT INTO steps VALUES(0,14,3,?1,?2),(1,17,3,?3,?4)",
            rusqlite::params![
                meta(base_ts),
                Vec::<u8>::new(),
                meta(base_ts + 2),
                fatal_payload
            ],
        )
        .unwrap();
        db.execute("INSERT INTO executor_metadata VALUES(0,?1)", [exec(1, 0)])
            .unwrap();

        let data_dir = temp.path().join("data");
        let store = Store::open(&data_dir).unwrap();
        let source = Source {
            id: "agy-local".into(),
            provider: "antigravity".into(),
            path: agy_home.to_string_lossy().into(),
            ..Source::default()
        };
        let mut settings = Settings {
            sources: vec![source],
            ..Settings::default()
        };
        let process = crate::sessions::ControlProcess {
            pid: 99,
            start: base_ts - 10,
        };
        let make_snapshot =
            |db_phase: Phase, hook_phase: Phase, ts_sec: u64, start: u64| Snapshot {
                sources: vec![crate::sessions::SourceHealth {
                    source_id: "agy-local".into(),
                    provider: "antigravity".into(),
                    machine_id: "local".into(),
                    state: "healthy".into(),
                    ..Default::default()
                }],
                sessions: vec![
                    LiveSession {
                        source_id: "agy-local".into(),
                        provider: "antigravity".into(),
                        machine_id: "local".into(),
                        native_session: session_id.into(),
                        evidence: "hook".into(),
                        path: temp.path().join("hook.jsonl").to_string_lossy().into(),
                        phase: hook_phase,
                        event_at: ts_sec * 1000 + 300,
                        turn_started_at: ts_sec * 1000 + 200,
                        pid: Some(99),
                        process_start: Some(start),
                        control_process: Some(crate::sessions::ControlProcess { pid: 99, start }),
                        exact_process: true,
                        ..LiveSession::default()
                    },
                    LiveSession {
                        source_id: "agy-local".into(),
                        provider: "antigravity".into(),
                        machine_id: "local".into(),
                        native_session: session_id.into(),
                        evidence: "database".into(),
                        path: db_path.to_string_lossy().into(),
                        phase: db_phase,
                        event_at: ts_sec * 1000,
                        ..LiveSession::default()
                    },
                ],
                ..Snapshot::default()
            };

        let sent = RefCell::new(Vec::<String>::new());
        let tmux_send = |_target: &Session, text: &str, claim: &mut dyn FnMut() -> bool| {
            if claim() {
                sent.borrow_mut().push(text.to_owned());
                Some(control::Outcome::submitted("ok", json!({})))
            } else {
                Some(control::Outcome::blocked("not claimed"))
            }
        };
        let always_fg = |_: &LiveSession| true;

        // Disabled by default.
        let mut snap = make_snapshot(Phase::Failed, Phase::Failed, base_ts + 2, process.start);
        snap.sources[0].state = "degraded".into();
        snap.sources[0].error = Some("近期会话过多，显示最近 256 个".into());
        reconcile_with(&store, &settings, &snap, &always_fg, &tmux_send).unwrap();
        assert_eq!(sent.borrow().len(), 0);

        // Worker with outdated settings must recheck persisted store settings before claiming.
        settings.codex_failure_auto_resume = true;
        let mut disabled = settings.clone();
        disabled.codex_failure_auto_resume = false;
        store.save_settings(&disabled).unwrap();
        reconcile_with(&store, &settings, &snap, &always_fg, &tmux_send).unwrap();
        assert_eq!(sent.borrow().len(), 0);

        // Stale session (process started after the failure) is ignored.
        store.save_settings(&settings).unwrap();
        let restarted = make_snapshot(Phase::Failed, Phase::Failed, base_ts + 2, base_ts + 5);
        reconcile_with(&store, &settings, &restarted, &always_fg, &tmux_send).unwrap();
        assert_eq!(sent.borrow().len(), 0);

        // Fatal error delivers once via tmux and survives store restart without duplicating.
        reconcile_with(&store, &settings, &snap, &always_fg, &tmux_send).unwrap();
        assert_eq!(*sent.borrow(), vec!["继续"]);
        drop(store);
        let store = Store::open(&data_dir).unwrap();
        reconcile_with(&store, &settings, &snap, &always_fg, &tmux_send).unwrap();
        assert_eq!(sent.borrow().len(), 1);

        // A failed continuation triggers another turn.
        db.execute(
            "INSERT INTO steps VALUES(2,14,3,?1,?2),(3,17,3,?3,?4)",
            rusqlite::params![
                meta(base_ts + 5),
                Vec::<u8>::new(),
                meta(base_ts + 6),
                fatal_payload
            ],
        )
        .unwrap();
        db.execute("INSERT INTO executor_metadata VALUES(1,?1)", [exec(1, 2)])
            .unwrap();
        let snap2 = make_snapshot(Phase::Failed, Phase::Failed, base_ts + 6, process.start);
        reconcile_with(&store, &settings, &snap2, &always_fg, &tmux_send).unwrap();
        assert_eq!(sent.borrow().len(), 2);
        reconcile_with(&store, &settings, &snap2, &always_fg, &tmux_send).unwrap();
        assert_eq!(sent.borrow().len(), 2);

        // Manual interrupt stays stopped even with a stale working hook.
        db.execute(
            "INSERT INTO steps VALUES(4,14,3,?1,?2)",
            rusqlite::params![meta(base_ts + 10), Vec::<u8>::new()],
        )
        .unwrap();
        db.execute("INSERT INTO executor_metadata VALUES(2,?1)", [exec(2, 4)])
            .unwrap();
        let cancel_snap = make_snapshot(
            Phase::Interrupted,
            Phase::Working,
            base_ts + 10,
            process.start,
        );
        let no_tmux = |_target: &Session, _text: &str, _claim: &mut dyn FnMut() -> bool| None;
        reconcile_with(&store, &settings, &cancel_snap, &always_fg, &tmux_send).unwrap();
        assert_eq!(sent.borrow().len(), 2);
        reconcile_with(&store, &settings, &cancel_snap, &always_fg, &no_tmux).unwrap();
        assert!(take_automation_with(&store, &always_fg).unwrap().is_none());

        // Queue a real failure, then cancel before the automation worker takes it.
        db.execute(
            "INSERT INTO steps VALUES(5,17,3,?1,?2)",
            rusqlite::params![meta(base_ts + 11), fatal_payload],
        )
        .unwrap();
        db.execute("INSERT INTO executor_metadata VALUES(3,?1)", [exec(1, 4)])
            .unwrap();
        let failed_snap = make_snapshot(Phase::Failed, Phase::Failed, base_ts + 11, process.start);
        reconcile_with(&store, &settings, &failed_snap, &always_fg, &no_tmux).unwrap();
        assert_eq!(
            store
                .db
                .query_row(
                    "SELECT COUNT(*) FROM quota_resume_jobs WHERE ready_at>0 AND attempted=0",
                    [],
                    |row| row.get::<_, i64>(0),
                )
                .unwrap(),
            1
        );
        db.execute("INSERT INTO executor_metadata VALUES(4,?1)", [exec(2, 5)])
            .unwrap();
        assert!(take_automation_with(&store, &always_fg).unwrap().is_none());

        // A later genuine failure can still use macOS terminal automation.
        db.execute(
            "INSERT INTO steps VALUES(6,14,3,?1,?2),(7,17,3,?3,?4)",
            rusqlite::params![
                meta(base_ts + 15),
                Vec::<u8>::new(),
                meta(base_ts + 16),
                fatal_payload
            ],
        )
        .unwrap();
        db.execute("INSERT INTO executor_metadata VALUES(5,?1)", [exec(1, 6)])
            .unwrap();
        let automation_snap =
            make_snapshot(Phase::Failed, Phase::Failed, base_ts + 16, process.start);
        reconcile_with(&store, &settings, &automation_snap, &always_fg, &no_tmux).unwrap();

        let job = take_automation_with(&store, &always_fg)
            .unwrap()
            .expect("a genuine failure should queue macOS terminal automation");
        assert_eq!(job["text"], "继续");
        assert!(job["id"].as_str().unwrap().starts_with("quota-"));

        // Blocked automation releases the claim with a retry delay; submitted claims permanently.
        assert_eq!(
            finish_automation(
                &store,
                &json!({"id":job["id"],"lease":job["lease"],"status":"blocked"})
            )
            .unwrap()["saved"],
            true
        );
        // Immediately within retry window it is not re-taken.
        assert!(take_automation_with(&store, &always_fg).unwrap().is_none());

        // Clear retry_at to simulate retry delay elapsing; next reconcile repopulates payload & ready_at.
        store
            .db
            .execute(
                "UPDATE quota_resume_jobs SET retry_at=0 WHERE id=?1",
                [job["id"].as_str().unwrap()],
            )
            .unwrap();
        reconcile_with(&store, &settings, &automation_snap, &always_fg, &no_tmux).unwrap();
        let retry_job = take_automation_with(&store, &always_fg)
            .unwrap()
            .expect("blocked job should retry after delay");
        assert_eq!(
            finish_automation(
                &store,
                &json!({"id":retry_job["id"],"lease":retry_job["lease"],"status":"submitted"})
            )
            .unwrap()["saved"],
            true
        );
        // Same failed turn is deduplicated after restart.
        drop(store);
        let store = Store::open(&data_dir).unwrap();
        reconcile_with(&store, &settings, &automation_snap, &always_fg, &no_tmux).unwrap();
        assert!(take_automation_with(&store, &always_fg).unwrap().is_none());
    }
}
