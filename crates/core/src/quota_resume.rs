//! Submit a continuation to a live session after its subscription pool recovers.

use rusqlite::{Connection, Result};

pub(crate) fn setup(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS quota_resume_turns (
            thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, runtime TEXT NOT NULL,
            account TEXT NOT NULL, attempted INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(thread_id, turn_id)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS quota_resume_jobs (
            id TEXT PRIMARY KEY, account TEXT NOT NULL DEFAULT '',
            attempted INTEGER NOT NULL DEFAULT 0, ready_at INTEGER NOT NULL DEFAULT 0,
            retry_at INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL DEFAULT '',
            lease TEXT NOT NULL DEFAULT ''
        ) WITHOUT ROWID;",
    )
}

/// Runs with the desktop host, independently of the panel and session list.
pub fn start(root: &std::path::Path) {
    #[cfg(unix)]
    unix::start(root);
    #[cfg(not(unix))]
    let _ = root;
}

pub(crate) fn take_automation(
    _store: &crate::store::Store,
) -> anyhow::Result<Option<serde_json::Value>> {
    #[cfg(unix)]
    return unix::terminal::take_automation(_store);
    #[cfg(not(unix))]
    Ok(None)
}

pub(crate) fn finish_automation(
    _store: &crate::store::Store,
    _input: &serde_json::Value,
) -> anyhow::Result<serde_json::Value> {
    #[cfg(unix)]
    return unix::terminal::finish_automation(_store, _input);
    #[cfg(not(unix))]
    anyhow::bail!("Desktop automation is unavailable")
}

#[cfg(unix)]
mod unix {
    use crate::{
        channels::codex::{Client, valid_id},
        models::{Settings, Source, hash},
        sessions::{ControlProcess, SessionMonitor, Snapshot},
        store::{Store, expand},
    };
    use anyhow::{Context, Result};
    use rusqlite::params;
    use serde_json::{Value, json};
    use std::{
        collections::{HashMap, HashSet},
        os::unix::fs::MetadataExt,
        path::{Path, PathBuf},
        time::Duration,
    };

    mod native;
    pub(super) mod terminal;

    pub(super) fn start(root: &Path) {
        let root = root.to_path_buf();
        let _ = std::thread::Builder::new()
            .name("aieyes-quota-resume".into())
            .spawn(move || {
                let mut store = None;
                let mut monitor = SessionMonitor::default();
                loop {
                    if store.is_none() {
                        store = Store::open(&root).ok();
                    }
                    if let Some(store) = &store
                        && let Ok(settings) = store.settings()
                    {
                        let _ = tick(store, &settings, &mut monitor);
                    }
                    std::thread::sleep(Duration::from_secs(15));
                }
            });
    }

    #[derive(Clone, Debug, PartialEq, Eq, Hash)]
    struct Pane {
        id: String,
        tty: String,
        title: String,
    }

    enum OpenSession {
        Pane(Pane),
        Process(ControlProcess),
    }

    impl Pane {
        fn shows(&self, thread: &str) -> bool {
            self.title == thread
                || self
                    .title
                    .strip_suffix("...")
                    .is_some_and(|prefix| prefix.len() == 29 && thread.starts_with(prefix))
        }
    }

    fn panes() -> Result<Vec<Pane>> {
        let mut command = crate::process::cli_command("tmux");
        command.args([
            "list-panes",
            "-a",
            "-F",
            "#{pane_id}\t#{pane_tty}\t#{pane_dead}\t#{pane_current_command}\t#{pane_title}",
        ]);
        let output = crate::process::run(command, vec![], Duration::from_secs(2))?;
        Ok(parse_panes(std::str::from_utf8(&output)?))
    }

    fn parse_panes(output: &str) -> Vec<Pane> {
        output
            .lines()
            .filter_map(|line| {
                let fields: Vec<_> = line.split('\t').collect();
                let [id, tty, "0", "codex", title] = fields.as_slice() else {
                    return None;
                };
                let valid_title = valid_id(title)
                    || title.strip_suffix("...").is_some_and(|prefix| {
                        prefix.len() == 29 && valid_id(&format!("{prefix}0000000"))
                    });
                (valid_title && id.starts_with('%') && tty.starts_with("/dev/")).then(|| Pane {
                    id: (*id).into(),
                    tty: (*tty).into(),
                    title: (*title).into(),
                })
            })
            .collect::<HashSet<_>>()
            .into_iter()
            .collect()
    }

    fn source_root(settings: &Settings, source: &Source) -> Option<PathBuf> {
        if source.provider != "codex"
            || source.host_id.is_some()
            || source.subscription.is_some()
            || !settings.source_enabled(source)
        {
            return None;
        }
        let configured = if source.path.trim().is_empty() {
            crate::contracts::provider("codex")?.default_path
        } else {
            &source.path
        };
        expand(&crate::codex_auth::home_path(configured))
            .canonicalize()
            .ok()
    }

    fn runtime(root: &Path) -> Option<String> {
        let socket = root.join("app-server-control/app-server-control.sock");
        let meta = socket.metadata().ok()?;
        Some(hash(&format!(
            "{:?}:{}:{}",
            socket.canonicalize().ok()?,
            meta.dev(),
            meta.ino()
        )))
    }

    fn loaded(client: &mut Client) -> Result<Vec<String>> {
        let response = client.call("thread/loaded/list", json!({}))?;
        anyhow::ensure!(
            response["nextCursor"].is_null(),
            "Incomplete loaded thread list"
        );
        Ok(response["data"]
            .as_array()
            .context("Invalid loaded thread list")?
            .iter()
            .filter_map(Value::as_str)
            .filter(|id| valid_id(id))
            .map(str::to_owned)
            .collect())
    }

    fn is_quota_failure(turn: &Value) -> Option<&str> {
        (turn["status"] == "failed"
            && turn["error"]["codexErrorInfo"] == "usageLimitExceeded"
            && turn["error"]["misalignment"].is_null())
        .then(|| turn["id"].as_str().filter(|id| valid_id(id)))
        .flatten()
    }

    fn account_state(client: &mut Client) -> Result<(String, bool)> {
        let who = client.call("account/read", json!({"refreshToken":false}))?;
        let usage = client.call("account/rateLimits/read", Value::Null)?;
        let user = who["userId"].as_str().filter(|id| !id.is_empty());
        let workspace = usage["accountId"].as_str().filter(|id| !id.is_empty());
        let allowed = usage["ordinaryUsageAllowed"].as_bool();
        if let Some(routed) = who["workspaceRouting"]["chatgptAccountId"].as_str() {
            anyhow::ensure!(
                Some(routed) == workspace,
                "The active workspace changed during the quota read"
            );
        }
        match (who["account"]["type"].as_str(), user, workspace, allowed) {
            (Some("chatgpt"), Some(user), Some(workspace), Some(allowed)) => {
                Ok((hash(&json!([user, workspace]).to_string()), allowed))
            }
            _ => anyhow::bail!("Subscription quota is unavailable for the active account"),
        }
    }

    fn accepts_continuation(thread: &Value) -> bool {
        matches!(
            thread["status"]["type"].as_str(),
            Some("idle" | "systemError")
        ) && matches!(thread["source"].as_str(), Some("cli" | "vscode"))
            && thread["modelProvider"] == "openai"
            && thread["canAcceptDirectInput"] == true
            && thread["ephemeral"] == false
            && thread["parentThreadId"].is_null()
            && thread["attachedToThreadId"].is_null()
    }

    struct Runtime {
        root: PathBuf,
        identity: String,
        client: Client,
        threads: Vec<String>,
    }

    fn tick(store: &Store, settings: &Settings, monitor: &mut SessionMonitor) -> Result<()> {
        if !settings.quota_auto_resume || !settings.local_device_enabled {
            store
                .db
                .execute("DELETE FROM quota_resume_turns WHERE attempted=0", [])?;
            store
                .db
                .execute("DELETE FROM quota_resume_jobs WHERE attempted=0", [])?;
            *monitor = SessionMonitor::default();
            return Ok(());
        }
        if crate::operations::is_preparing() {
            return Ok(());
        }
        let Some(_lock) = crate::quota_queries::try_lock(&store.root.join("quota-resume.lock"))?
        else {
            return Ok(());
        };
        let snapshot = monitor.quota_resume_sessions(settings, store);
        let codex = reconcile(store, settings, &panes, &snapshot);
        let others = terminal::reconcile(store, settings, &snapshot);
        codex.and(others)
    }

    fn reconcile(
        store: &Store,
        settings: &Settings,
        open_panes: &impl Fn() -> Result<Vec<Pane>>,
        snapshot: &Snapshot,
    ) -> Result<()> {
        let first = open_panes().unwrap_or_default();
        if first.is_empty()
            && !snapshot
                .sessions
                .iter()
                .any(|s| s.provider == "codex" && s.exact_process)
        {
            return Ok(());
        }
        let mut seen_sockets = HashSet::new();
        let mut runtimes = Vec::new();
        for source in &settings.sources {
            let Some(root) = source_root(settings, source) else {
                continue;
            };
            let Some(identity) =
                runtime(&root).filter(|identity| seen_sockets.insert(identity.clone()))
            else {
                continue;
            };
            if let Ok(mut client) = Client::open(&root)
                && let Ok(threads) = loaded(&mut client)
            {
                runtimes.push(Runtime {
                    root,
                    identity,
                    client,
                    threads,
                });
            }
        }

        let mut matched = HashMap::<(usize, String), OpenSession>::new();
        for pane in first {
            let mut matches = runtimes
                .iter()
                .enumerate()
                .flat_map(|(index, runtime)| {
                    runtime.threads.iter().map(move |thread| (index, thread))
                })
                .filter(|(_, thread)| pane.shows(thread));
            if let Some((index, thread)) = matches.next()
                && matches.next().is_none()
            {
                matched.insert((index, thread.clone()), OpenSession::Pane(pane));
            }
        }
        for (index, runtime) in runtimes.iter().enumerate() {
            for thread in &runtime.threads {
                let Some(session) = terminal::exact_session(snapshot, "codex", thread) else {
                    continue;
                };
                let same_root = settings.sources.iter().any(|source| {
                    source.id == session.source_id
                        && source_root(settings, source).as_ref() == Some(&runtime.root)
                });
                if same_root
                    && terminal::foreground(&session)
                    && let Some(process) = session.control_process
                {
                    matched.insert((index, thread.clone()), OpenSession::Process(process));
                }
            }
        }

        let mut accounts = HashMap::new();
        for ((index, thread), open_session) in matched {
            let runtime = &mut runtimes[index];
            let Ok(Some(turn_id)) = failed_turn(&mut runtime.client, &thread) else {
                continue;
            };
            let account = accounts
                .entry(index)
                .or_insert_with(|| account_state(&mut runtime.client).ok());
            if let Some((account, allowed)) = account {
                let _ = process_thread(
                    store,
                    runtime,
                    (&thread, &turn_id),
                    &open_session,
                    account,
                    *allowed,
                    open_panes,
                );
            }
        }
        Ok(())
    }

    fn read_thread(client: &mut Client, thread_id: &str) -> Result<Value> {
        Ok(client.call(
            "thread/read",
            json!({"threadId":thread_id,"includeTurns":false}),
        )?["thread"]
            .clone())
    }

    fn failed_turn(client: &mut Client, thread_id: &str) -> Result<Option<String>> {
        // State-db lookup limits this to a non-archived conversation visible to this login.
        let visible = client.call(
            "thread/list",
            json!({"includedThreadIds":[thread_id],"limit":1,"currentAccountOnly":true,"useStateDbOnly":true}),
        )?;
        if visible["data"][0]["id"] != thread_id {
            return Ok(None);
        }
        let thread = read_thread(client, thread_id)?;
        if thread["id"] != thread_id || !accepts_continuation(&thread) {
            return Ok(None);
        }
        Ok(is_quota_failure(&client.latest_turn(thread_id)?).map(str::to_owned))
    }

    fn process_thread(
        store: &Store,
        runtime: &mut Runtime,
        (thread_id, turn_id): (&str, &str),
        open_session: &OpenSession,
        account: &str,
        allowed: bool,
        open_panes: &impl Fn() -> Result<Vec<Pane>>,
    ) -> Result<()> {
        let client = &mut runtime.client;
        if !allowed {
            store.db.execute(
                "INSERT INTO quota_resume_turns(thread_id,turn_id,runtime,account) VALUES(?1,?2,?3,?4)
                 ON CONFLICT(thread_id,turn_id) DO UPDATE SET runtime=excluded.runtime
                 WHERE quota_resume_turns.attempted=0 AND quota_resume_turns.account=excluded.account
                   AND quota_resume_turns.runtime<>excluded.runtime",
                params![thread_id, turn_id, runtime.identity, account],
            )?;
            return Ok(());
        }

        let pending: bool = store.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM quota_resume_turns
                WHERE thread_id=?1 AND turn_id=?2 AND runtime=?3 AND account=?4 AND attempted=0)",
            params![thread_id, turn_id, runtime.identity, account],
            |row| row.get(0),
        )?;
        if !pending {
            return Ok(());
        }
        let queue = client.call("thread/queue/list", json!({"threadId":thread_id,"limit":1}))?;
        if !queue["data"].as_array().is_some_and(Vec::is_empty) || !queue["nextCursor"].is_null() {
            return Ok(());
        }
        let threads = loaded(client)?;
        if self::runtime(&runtime.root).as_deref() != Some(&runtime.identity)
            || !threads.iter().any(|id| id == thread_id)
            || is_quota_failure(&client.latest_turn(thread_id)?) != Some(turn_id)
        {
            return Ok(());
        }
        let thread = read_thread(client, thread_id)?;
        if thread["id"] != thread_id
            || !accepts_continuation(&thread)
            || !match open_session {
                OpenSession::Pane(pane) => {
                    threads
                        .iter()
                        .filter(|id| pane.shows(id))
                        .map(String::as_str)
                        .eq([thread_id])
                        && open_panes()?.contains(pane)
                }
                OpenSession::Process(process) => {
                    let focus = crate::sessions::focus_target(process.pid, process.start);
                    focus["status"] == "found"
                        && focus["foreground"] == true
                        && focus["tty"].is_string()
                }
            }
        {
            return Ok(());
        }

        let _operation = crate::operations::enter("quota auto resume")?;
        let settings = store.settings()?;
        if !settings.quota_auto_resume
            || !settings
                .sources
                .iter()
                .any(|s| source_root(&settings, s).as_ref() == Some(&runtime.root))
        {
            return Ok(());
        }
        if !account_state(client).is_ok_and(|(login, allowed)| allowed && login == account) {
            return Ok(());
        }

        // Claim before writing to the socket. A connection loss can hide a successful
        // submission; restarting Aieyes or a second worker must not send it again.
        let claimed = store.db.execute(
            "UPDATE quota_resume_turns SET attempted=1
             WHERE thread_id=?1 AND turn_id=?2 AND runtime=?3 AND account=?4 AND attempted=0",
            params![thread_id, turn_id, runtime.identity, account],
        )?;
        if claimed == 1 {
            let _ = client.start_turn(thread_id, "继续");
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests;
}
