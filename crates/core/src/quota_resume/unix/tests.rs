use super::*;
use std::{
    cell::Cell,
    os::unix::net::UnixListener,
    sync::{Arc, Mutex, mpsc},
};

const THREAD: &str = "00000000-0000-7000-8000-000000000001";
const TURN: &str = "00000000-0000-7000-8000-000000000002";
const NEW: &str = "00000000-0000-7000-8000-000000000003";
#[cfg(all(target_os = "macos", debug_assertions))]
const NEXT: &str = "00000000-0000-7000-8000-000000000004";

struct State {
    loaded: bool,
    allowed: Value,
    user: &'static str,
    latest: &'static str,
    root_turn: Option<&'static str>,
    status: &'static str,
    error: &'static str,
    model_provider: &'static str,
    originator: &'static str,
    queue: Vec<Value>,
    delivered: Vec<Value>,
}

impl Default for State {
    fn default() -> Self {
        Self {
            loaded: true,
            allowed: json!(false),
            user: "original-user",
            latest: TURN,
            root_turn: None,
            status: "failed",
            error: "usageLimitExceeded",
            model_provider: "openai",
            originator: "codex_cli_rs",
            queue: vec![],
            delivered: vec![],
        }
    }
}

fn serve(root: &Path, state: Arc<Mutex<State>>) -> (mpsc::Sender<()>, std::thread::JoinHandle<()>) {
    let path = root.join("app-server-control");
    std::fs::create_dir_all(&path).unwrap();
    let listener = UnixListener::bind(path.join("app-server-control.sock")).unwrap();
    listener.set_nonblocking(true).unwrap();
    let (stop, exit) = mpsc::channel();
    let worker = std::thread::spawn(move || {
        while let Err(mpsc::TryRecvError::Empty) = exit.try_recv() {
            match listener.accept() {
                Ok((stream, _)) => {
                    stream.set_nonblocking(false).unwrap();
                    stream
                        .set_read_timeout(Some(Duration::from_secs(5)))
                        .unwrap();
                    let mut ws = tungstenite::accept(stream).unwrap();
                    while let Ok(message) = ws.read() {
                        let tungstenite::Message::Text(text) = message else {
                            break;
                        };
                        let msg: Value = serde_json::from_str(&text).unwrap();
                        if msg["id"].is_null() {
                            continue;
                        }
                        let mut state = state.lock().unwrap();
                        let result = match msg["method"].as_str().unwrap() {
                            "initialize" => json!({}),
                            "thread/loaded/list" => {
                                json!({"data":if state.loaded { vec![THREAD] } else { vec![] },"nextCursor":null})
                            }
                            "thread/list" => {
                                assert_eq!(msg["params"]["currentAccountOnly"], true);
                                json!({"data":[{"id":THREAD}]})
                            }
                            "thread/read" => json!({"thread":{
                                "id":THREAD, "source":"cli", "status":{"type":"systemError"},
                                "canAcceptDirectInput":true, "modelProvider":state.model_provider,
                                "originator":state.originator, "ephemeral":false
                            }}),
                            "thread/turns/list" => json!({"data":[{
                                "id":state.latest, "status":state.status, "rootTurnId":state.root_turn,
                                "error":{"codexErrorInfo":state.error}
                            }]}),
                            "account/read" => {
                                json!({"userId":state.user,"account":{"type":"chatgpt"}})
                            }
                            "account/rateLimits/read" => {
                                json!({"accountId":"workspace","ordinaryUsageAllowed":state.allowed})
                            }
                            "thread/queue/list" => json!({"data":state.queue,"nextCursor":null}),
                            "turn/start" => {
                                state.delivered.push(msg["params"].clone());
                                // The socket can drop after the server received the turn.
                                break;
                            }
                            other => panic!("unexpected call {other}"),
                        };
                        ws.send(tungstenite::Message::text(
                            json!({"id":msg["id"],"result":result}).to_string(),
                        ))
                        .unwrap();
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(5));
                }
                Err(e) => panic!("{e}"),
            }
        }
    });
    (stop, worker)
}

#[test]
fn terminal_fallback_never_bypasses_a_loaded_or_unreadable_codex_server() {
    let temp = tempfile::tempdir_in("/tmp").unwrap();
    let source = Source {
        provider: "codex".into(),
        path: temp.path().to_string_lossy().into(),
        ..Default::default()
    };
    let settings = Settings::default();
    let session = crate::sessions::LiveSession {
        native_session: THREAD.into(),
        ..Default::default()
    };
    let state = Arc::new(Mutex::new(State::default()));
    let (stop, worker) = serve(temp.path(), state.clone());
    assert!(!terminal::codex_terminal_available(
        &settings, &source, &session
    ));
    state.lock().unwrap().loaded = false;
    assert!(terminal::codex_terminal_available(
        &settings, &source, &session
    ));
    stop.send(()).unwrap();
    worker.join().unwrap();
    // The socket file is present, but its process has stopped.
    assert!(!terminal::codex_terminal_available(
        &settings, &source, &session
    ));
}

#[test]
fn only_open_panes_can_prove_the_thread_is_displayed() {
    let title = format!("{}...", &THREAD[..29]);
    let rows = parse_panes(&format!(
        "%0\t/dev/ttys010\t0\tcodex\t{title}\n%1\t/dev/ttys011\t1\tcodex\t{THREAD}\n%2\t/dev/ttys012\t0\tzsh\t{THREAD}\n%3\t/dev/ttys013\t0\tcodex\tConversation {THREAD}"
    ));
    assert_eq!(rows.len(), 1);
    assert!(rows[0].shows(THREAD));
    assert!(!rows[0].shows("00000000-0000-7000-8000-110000000001"));
}

#[cfg(all(target_os = "macos", debug_assertions))]
#[test]
fn dev_retries_failed_continuations_without_repeating_the_same_turn() {
    let temporary = tempfile::tempdir_in("/tmp").unwrap();
    let home = temporary.path().join("codex");
    let data = temporary.path().join("data");
    let state = Arc::new(Mutex::new(State {
        status: "completed",
        error: "serverOverloaded",
        model_provider: "custom",
        ..Default::default()
    }));
    let (stop, worker) = serve(&home, state.clone());
    let store = Store::open(&data).unwrap();
    let mut settings = Settings {
        sources: vec![Source {
            id: "codex-fixture".into(),
            path: home.to_string_lossy().into(),
            ..Default::default()
        }],
        ..Default::default()
    };
    let open = parse_panes(&format!("%1\t/dev/ttys001\t0\tcodex\t{THREAD}"));
    let run = |store: &Store, settings: &Settings| {
        reconcile(store, settings, &|| Ok(open.clone()), &Snapshot::default()).unwrap();
    };
    let count = || state.lock().unwrap().delivered.len();
    assert!(!settings.codex_failure_auto_resume);
    state.lock().unwrap().status = "interrupted";
    run(&store, &settings);
    assert_eq!(count(), 0);

    settings.codex_failure_auto_resume = true;
    state.lock().unwrap().status = "completed";
    store.save_settings(&settings).unwrap();
    run(&store, &settings);
    assert_eq!(count(), 0);

    state.lock().unwrap().status = "interrupted";
    run(&store, &settings);
    assert_eq!(count(), 0, "manual stops must stay stopped");
    assert!(!attempted(&store, THREAD, TURN).unwrap());

    state.lock().unwrap().status = "failed";
    state.lock().unwrap().queue.push(json!({"id":"user-input"}));
    run(&store, &settings);
    assert_eq!(count(), 0);
    state.lock().unwrap().queue.clear();

    // A manual stop after discovery must also block the final socket submission.
    let reads = Cell::new(0);
    reconcile(
        &store,
        &settings,
        &|| {
            reads.set(reads.get() + 1);
            if reads.get() > 1 {
                state.lock().unwrap().status = "interrupted";
            }
            Ok(open.clone())
        },
        &Snapshot::default(),
    )
    .unwrap();
    assert!(reads.get() > 1);
    assert_eq!(count(), 0, "recheck manual stops before sending");
    assert!(!attempted(&store, THREAD, TURN).unwrap());
    state.lock().unwrap().status = "failed";

    // A worker with outdated settings must recheck before sending.
    let mut disabled = settings.clone();
    disabled.codex_failure_auto_resume = false;
    store.save_settings(&disabled).unwrap();
    run(&store, &settings);
    assert_eq!(count(), 0);
    store.save_settings(&settings).unwrap();
    run(&store, &settings);
    assert_eq!(count(), 1);
    assert_eq!(
        state.lock().unwrap().delivered[0],
        json!({
            "threadId":THREAD,
            "input":[{"type":"text","text":"继续","text_elements":[]}],
        })
    );

    drop(store);
    let store = Store::open(&data).unwrap();
    run(&store, &settings);
    assert_eq!(count(), 1, "the same failed turn is still deduplicated");
    {
        let mut state = state.lock().unwrap();
        state.latest = NEW;
        state.root_turn = Some(TURN);
        state.status = "failed";
    }
    run(&store, &settings);
    assert_eq!(count(), 2, "the failed continuation triggers another turn");
    run(&store, &settings);
    assert_eq!(count(), 2, "the same failed continuation is deduplicated");

    state.lock().unwrap().latest = NEXT;
    let no_panes = || Ok(vec![]);
    state.lock().unwrap().originator = crate::session_events::CODEX_WORK_ORIGINATOR;
    reconcile(&store, &settings, &no_panes, &Snapshot::default()).unwrap();
    assert_eq!(count(), 2);
    state.lock().unwrap().originator = "Codex Desktop";
    reconcile(&store, &settings, &no_panes, &Snapshot::default()).unwrap();
    assert_eq!(count(), 3, "later failures in the same chain can continue");
    stop.send(()).unwrap();
    worker.join().unwrap();
}

#[test]
fn recovery_rechecks_open_pane_account_turn_and_queue_and_claims_one_send() {
    let temporary = tempfile::tempdir_in("/tmp").unwrap();
    let home = temporary.path().join("codex");
    let data = temporary.path().join("data");
    let state = Arc::new(Mutex::new(State {
        allowed: json!(true),
        ..Default::default()
    }));
    let (stop, worker) = serve(&home, state.clone());
    let store = Store::open(&data).unwrap();
    let settings = Settings {
        quota_auto_resume: true,
        sources: vec![Source {
            id: "codex-fixture".into(),
            path: home.to_string_lossy().into(),
            ..Default::default()
        }],
        ..Default::default()
    };
    store.save_settings(&settings).unwrap();
    let open = parse_panes(&format!("%1\t/dev/ttys001\t0\tcodex\t{THREAD}"));
    let read_panes = || Ok(open.clone());
    let count = || state.lock().unwrap().delivered.len();

    reconcile(&store, &settings, &read_panes, &Snapshot::default()).unwrap();
    state.lock().unwrap().allowed = json!(false);
    state.lock().unwrap().error = "rateLimitExceeded";
    reconcile(&store, &settings, &read_panes, &Snapshot::default()).unwrap();
    state.lock().unwrap().allowed = json!(true);
    state.lock().unwrap().error = "usageLimitExceeded";
    reconcile(&store, &settings, &read_panes, &Snapshot::default()).unwrap();
    assert_eq!(count(), 0, "no previously verified exhaustion");
    state.lock().unwrap().allowed = json!(false);
    reconcile(&store, &settings, &read_panes, &Snapshot::default()).unwrap();

    state.lock().unwrap().allowed = Value::Null;
    reconcile(&store, &settings, &read_panes, &Snapshot::default()).unwrap();
    state.lock().unwrap().allowed = json!(true);
    state.lock().unwrap().user = "other-user-in-the-same-workspace";
    reconcile(&store, &settings, &read_panes, &Snapshot::default()).unwrap();
    state.lock().unwrap().user = "original-user";
    state.lock().unwrap().latest = NEW;
    reconcile(&store, &settings, &read_panes, &Snapshot::default()).unwrap();
    state.lock().unwrap().latest = TURN;
    state
        .lock()
        .unwrap()
        .queue
        .push(json!({"id":"pending-user-input"}));
    reconcile(&store, &settings, &read_panes, &Snapshot::default()).unwrap();
    state.lock().unwrap().queue.clear();

    let reads = Cell::new(0);
    reconcile(
        &store,
        &settings,
        &|| {
            reads.set(reads.get() + 1);
            Ok(if reads.get() == 1 {
                open.clone()
            } else {
                vec![]
            })
        },
        &Snapshot::default(),
    )
    .unwrap();
    assert_eq!(
        count(),
        0,
        "closed pane must block even when the thread remains loaded"
    );

    reconcile(&store, &settings, &read_panes, &Snapshot::default()).unwrap();
    drop(store);
    reconcile(
        &Store::open(&data).unwrap(),
        &settings,
        &read_panes,
        &Snapshot::default(),
    )
    .unwrap();
    assert_eq!(
        count(),
        1,
        "an unacknowledged send must not be repeated on restart"
    );
    let sent = state.lock().unwrap().delivered[0].clone();
    assert_eq!(
        sent,
        json!({"threadId":THREAD,"input":[{"type":"text","text":"继续","text_elements":[]}]})
    );
    stop.send(()).unwrap();
    worker.join().unwrap();
}

#[cfg(all(target_os = "macos", debug_assertions))]
#[test]
fn tick_cleanup_isolates_quota_and_failure_jobs() {
    let dir = tempfile::tempdir().unwrap();
    let store = Store::open(dir.path()).unwrap();
    let mut monitor = SessionMonitor::default();
    let insert_jobs = || {
        store
            .db
            .execute(
                "INSERT OR REPLACE INTO quota_resume_jobs(id,account,attempted,ready_at,payload) VALUES
                    ('quota-q','antigravity:acct',0,?1,'{}'),
                    ('quota-f','',0,?1,'{}')",
                [crate::models::now()],
            )
            .unwrap();
    };
    let exists = |id: &str| -> bool {
        store
            .db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM quota_resume_jobs WHERE id=?1)",
                [id],
                |r| r.get(0),
            )
            .unwrap()
    };

    // With only dev failure auto-resume enabled, pending quota jobs are cleared while failure jobs survive.
    insert_jobs();
    let failure_only = Settings {
        quota_auto_resume: false,
        codex_failure_auto_resume: true,
        ..Settings::default()
    };
    tick(&store, &failure_only, &mut monitor).unwrap();
    assert!(!exists("quota-q"));
    assert!(exists("quota-f"));

    // With only quota auto-resume enabled, pending failure jobs are cleared while quota jobs survive.
    insert_jobs();
    let quota_only = Settings {
        quota_auto_resume: true,
        codex_failure_auto_resume: false,
        ..Settings::default()
    };
    tick(&store, &quota_only, &mut monitor).unwrap();
    assert!(exists("quota-q"));
    assert!(!exists("quota-f"));
}
