use aieyes_core::{antigravity, import, models::*, store::Store, usage};
use rusqlite::Connection;
use serde_json::{Value, json};

fn varint(mut n: u64) -> Vec<u8> {
    let mut bytes = Vec::new();
    while n >= 128 {
        bytes.push((n as u8 & 127) | 128);
        n >>= 7;
    }
    bytes.push(n as u8);
    bytes
}
fn number(field: u64, value: u64) -> Vec<u8> {
    [varint(field << 3), varint(value)].concat()
}
fn bytes(field: u64, value: &[u8]) -> Vec<u8> {
    [
        varint((field << 3) | 2),
        varint(value.len() as u64),
        value.to_vec(),
    ]
    .concat()
}
fn step(start: u64, end: u64) -> Vec<u8> {
    [
        bytes(1, &number(1, start)),
        bytes(8, &number(1, end)),
        bytes(
            9,
            &[
                number(2, 100),
                number(3, 20),
                number(4, 30),
                number(5, 50),
                number(9, 10),
                bytes(7, b"call"),
            ]
            .concat(),
        ),
        bytes(
            20,
            b"private conversation text must never leave the collector",
        ),
    ]
    .concat()
}
fn source(path: &std::path::Path) -> Source {
    Source {
        id: "source".into(),
        name: "Antigravity · 本机".into(),
        provider: "antigravity".into(),
        account_id: "account".into(),
        path: path.to_string_lossy().into(),
        ..Default::default()
    }
}

#[test]
fn partial_databases_keep_tokens_retry_and_repair_model_without_duplicates() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("conversations");
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("valid.db");
    let db = Connection::open(&path).unwrap();
    db.execute_batch("CREATE TABLE trajectory_meta(cascade_id TEXT); INSERT INTO trajectory_meta VALUES('partial-session'); CREATE TABLE gen_metadata(data BLOB); CREATE TABLE steps(idx INTEGER,status INTEGER,metadata BLOB);").unwrap();
    let stamp = now() as u64 - 100;
    let row = |id: &str, numeric: u64| {
        [
            bytes(1, &number(1, stamp)),
            bytes(8, &number(1, stamp + 10)),
            bytes(
                9,
                &[number(1, numeric), number(2, 100), bytes(7, id.as_bytes())].concat(),
            ),
        ]
        .concat()
    };
    db.execute(
        "INSERT INTO gen_metadata VALUES(?1)",
        [[
            bytes(
                1,
                &[
                    bytes(19, b"known"),
                    bytes(4, &bytes(7, b"known")),
                    bytes(11, &number(2, 250_000_000)),
                    bytes(12, &number(1, 2)),
                ]
                .concat(),
            ),
            number(2, 0),
        ]
        .concat()],
    )
    .unwrap();
    for (index, id, numeric) in [(0, "known", 10), (1, "recoverable", 10), (2, "unknown", 99)] {
        db.execute(
            "INSERT INTO steps VALUES(?1,3,?2)",
            rusqlite::params![index, row(id, numeric)],
        )
        .unwrap();
    }
    db.execute("INSERT INTO steps VALUES(3,3,?1)", [vec![255u8]])
        .unwrap();
    std::fs::write(dir.join("broken.db"), b"not sqlite").unwrap();
    let read = antigravity::read_database_detailed(&path).unwrap();
    assert_eq!(read.events.len(), 3);
    assert_eq!(read.events[0]["requestTiming"]["ttftMs"], 250);
    assert_eq!(read.events[0]["requestTiming"]["streamMs"], 2000);
    assert!(read.events[1]["requestTiming"]["ttftMs"].is_null());
    assert_eq!(read.events[1]["model"], "known");
    assert_eq!(read.events[2]["model"], "antigravity-unknown-99");
    assert_eq!(read.issues.len(), 2);
    let output = std::process::Command::new(if cfg!(windows) { "python" } else { "python3" })
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../scripts/remote_history.py"
        ))
        .arg(&dir)
        .arg("antigravity")
        .output()
        .unwrap();
    let remote: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(remote["partial"], true);
    assert_eq!(remote["failedFiles"], 1);
    assert_eq!(remote["files"][0]["events"], json!(read.events));
    let store = Store::open(&temp.path().join("store")).unwrap();
    let source = source(temp.path());
    let settings = Settings {
        sources: vec![source.clone()],
        ..Default::default()
    };
    store.save_settings(&settings).unwrap();
    store
        .save_prices(&[
            price("known"),
            price("repaired"),
            price("antigravity-unknown-99"),
        ])
        .unwrap();
    let first = antigravity::scan(&store, &settings, &source).unwrap();
    assert_eq!(first["newEvents"], 3);
    assert_eq!(first["partial"], true);
    assert_eq!(first["failedFiles"], 1);
    let second = antigravity::scan(&store, &settings, &source).unwrap();
    assert_eq!(second["newEvents"], 0);
    assert_eq!(second["partial"], true);
    let mut engine = aieyes_core::Engine::open(&temp.path().join("store")).unwrap();
    engine
        .store
        .save_settings(&Settings {
            sources: vec![source.clone()],
            ..Default::default()
        })
        .unwrap();
    let public = engine
        .call("sources.scan", json!({"sourceId":source.id}))
        .unwrap();
    assert_eq!(public[0]["partial"], true);
    assert!(public[0]["issues"].as_array().unwrap().len() >= 2);
    assert!(public[0].get("error").is_none());

    assert_eq!(
        store
            .dashboard(&Filter::default())
            .unwrap()
            .summary
            .priced_tokens,
        200
    );
    db.execute(
        "INSERT INTO gen_metadata VALUES(?1)",
        [[bytes(1, &bytes(19, b"repaired")), number(2, 2)].concat()],
    )
    .unwrap();
    db.execute("DELETE FROM steps WHERE idx=3", []).unwrap();
    std::fs::remove_file(dir.join("broken.db")).unwrap();
    let repaired = antigravity::scan(&store, &settings, &source).unwrap();
    assert_eq!(repaired["newEvents"], 0);
    assert_eq!(repaired["partial"], false);
    let dashboard = store.dashboard(&Filter::default()).unwrap();
    assert_eq!(dashboard.summary.total, 300);
    assert_eq!(dashboard.summary.priced_tokens, 300);
    assert_eq!(
        store
            .db
            .query_row(
                "SELECT COUNT(*) FROM events WHERE model='repaired'",
                [],
                |r| r.get::<_, u64>(0)
            )
            .unwrap(),
        1
    );
    // A late copy with less metadata must not undo the repaired model.
    let event = usage::parse(&source, &mut ParseState::default(), &read.events[2]).unwrap();
    store
        .put_event(&event, &store.prices().unwrap(), &settings)
        .unwrap();
    assert_eq!(
        store
            .db
            .query_row(
                "SELECT COUNT(*) FROM events WHERE model='repaired'",
                [],
                |r| r.get::<_, u64>(0)
            )
            .unwrap(),
        1
    );
}

#[test]
fn executor_full_name_and_unknown_model_allow_incremental_cursor() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("conversations");
    std::fs::create_dir(&dir).unwrap();
    let db = Connection::open(dir.join("session.db")).unwrap();
    db.execute_batch(
        "CREATE TABLE trajectory_meta(cascade_id TEXT);
        INSERT INTO trajectory_meta VALUES('executor-session');
        CREATE TABLE gen_metadata(data BLOB);
        CREATE TABLE executor_metadata(idx INTEGER, data BLOB);
        CREATE TABLE steps(idx INTEGER, status INTEGER, metadata BLOB);",
    )
    .unwrap();
    db.execute(
        "INSERT INTO gen_metadata VALUES(?1)",
        [[bytes(1, &bytes(19, b"gemini-3.5-flash")), number(2, 0)].concat()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO executor_metadata VALUES(0, ?1)",
        [bytes(10, &bytes(1, &bytes(28, b"gemini-3.5-flash-low")))],
    )
    .unwrap();
    // A malformed optional executor row is not a reason to lose usage.
    db.execute("INSERT INTO executor_metadata VALUES(1, ?1)", [vec![255u8]])
        .unwrap();
    let stamp = now() as u64 - 100;
    for (index, numeric) in [(0, 10), (1, 99)] {
        let record = [
            bytes(1, &number(1, stamp)),
            bytes(8, &number(1, stamp + 10)),
            bytes(9, &[number(1, numeric), number(2, 100)].concat()),
        ]
        .concat();
        db.execute(
            "INSERT INTO steps VALUES(?1, 3, ?2)",
            rusqlite::params![index, record],
        )
        .unwrap();
    }
    let read = antigravity::read_database_detailed(&dir.join("session.db")).unwrap();
    assert_eq!(read.events.len(), 2);
    assert_eq!(read.events[0]["model"], "gemini-3.5-flash-low");
    assert_eq!(read.events[1]["model"], "antigravity-unknown-99");
    assert_eq!(read.issues.len(), 1);
    assert_eq!(read.issues[0]["code"], "unknownModel");

    let store = Store::open(&temp.path().join("store")).unwrap();
    let s = source(temp.path());
    let settings = Settings {
        sources: vec![s.clone()],
        ..Default::default()
    };
    store.save_settings(&settings).unwrap();
    let first = antigravity::scan(&store, &settings, &s).unwrap();
    assert_eq!(first["newEvents"], 2);
    assert_eq!(first["partial"], false);
    assert_eq!(first["issues"].as_array().unwrap().len(), 1);
    // Unknown pricing must not keep an unchanged database in the retry queue.
    let second = antigravity::scan(&store, &settings, &s).unwrap();
    assert_eq!(second["newEvents"], 0);
    assert_eq!(second["readBytes"], 0);
    let rescan = import::rescan(&store, &settings, &s).unwrap();
    assert_eq!(rescan["newEvents"], 0);
    assert_eq!(rescan["partial"], false);
    assert!(rescan["readBytes"].as_u64().unwrap() > 0);
}

fn price(model: &str) -> ModelPrice {
    ModelPrice {
        id: model.into(),
        input: Some(0.01),
        output: Some(0.02),
        cache_read: Some(0.001),
        cache_write: Some(0.02),
        ..Default::default()
    }
}

#[test]
fn native_and_ssh_match_wal_incremental_and_standard_import() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("conversations");
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("conversation.db");
    let db = Connection::open(&path).unwrap();
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
        CREATE TABLE trajectory_meta(cascade_id TEXT); INSERT INTO trajectory_meta VALUES('session');
        CREATE TABLE gen_metadata(data BLOB); CREATE TABLE steps(idx INTEGER,status INTEGER,metadata BLOB);").unwrap();
    let metadata = [
        bytes(1, &bytes(19, b"gemini-test")),
        bytes(2, &[varint(0), varint(1)].concat()),
    ]
    .concat();
    db.execute("INSERT INTO gen_metadata VALUES(?1)", [&metadata])
        .unwrap();
    let start = now() as u64 - 100;
    db.execute(
        "INSERT INTO steps VALUES(0,3,?1)",
        [step(start, start + 10)],
    )
    .unwrap();
    db.execute("INSERT INTO steps VALUES(1,1,?1)", [step(start + 20, 0)])
        .unwrap();
    let rows = antigravity::read_database_detailed(&path).unwrap().events;
    assert_eq!(rows.len(), 1);
    assert_eq!(
        rows[0]["tokens"],
        json!({"input":100,"output":20,"cacheRead":50,"cacheWrite":30,"reasoning":10})
    );
    assert_eq!(rows[0]["model"], "gemini-test");
    let output = std::process::Command::new(if cfg!(windows) { "python" } else { "python3" })
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../scripts/remote_history.py"
        ))
        .arg(format!("{}/", dir.display()))
        .arg("antigravity")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let remote: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(remote["files"][0]["events"], json!(rows));
    assert!(!String::from_utf8_lossy(&output.stdout).contains("private conversation"));

    let store = Store::open(&temp.path().join("store")).unwrap();
    let s = source(temp.path());
    let settings = Settings {
        sources: vec![s.clone()],
        ..Default::default()
    };
    store.save_settings(&settings).unwrap();
    store.save_prices(&[price("gemini-test")]).unwrap();
    assert_eq!(
        import::scan(&store, &store.settings().unwrap(), &s).unwrap()["newEvents"],
        1
    );
    assert_eq!(
        import::scan(&store, &store.settings().unwrap(), &s).unwrap()["newEvents"],
        0
    );
    let replay = import::rescan(&store, &store.settings().unwrap(), &s).unwrap();
    assert_eq!(replay["newEvents"], 0);
    assert!(replay["readBytes"].as_u64().unwrap() > 0);
    let d = store.dashboard(&Filter::default()).unwrap();
    assert_eq!(d.summary.total, 200);
    assert!((d.summary.cost - 2.05).abs() < 1e-10);
    let finished = step(start + 20, start + 30);
    // The same stable call ID with updated counters is not counted twice.
    db.execute(
        "UPDATE steps SET status=3,metadata=?1 WHERE idx=1",
        [finished],
    )
    .unwrap();
    assert_eq!(
        import::scan(&store, &store.settings().unwrap(), &s).unwrap()["newEvents"],
        0
    );
    let standard = temp.path().join("standard");
    std::fs::create_dir(&standard).unwrap();
    std::fs::write(standard.join("copy.jsonl"), format!("{}\n", rows[0])).unwrap();
    let copy = Source {
        id: "copy".into(),
        path: standard.to_string_lossy().into(),
        ..s.clone()
    };
    let mut with_copy = store.settings().unwrap();
    with_copy.sources.push(copy.clone());
    store.save_settings(&with_copy).unwrap();
    assert_eq!(
        import::scan(&store, &store.settings().unwrap(), &copy).unwrap()["newEvents"],
        0
    );
    assert_eq!(
        store.dashboard(&Filter::default()).unwrap().summary.total,
        200
    );
    // A new call with unpacked indices and the alternate model field is imported once.
    db.execute(
        "INSERT INTO gen_metadata VALUES(?1)",
        [[bytes(3, &bytes(28, b"claude-test")), number(2, 2)].concat()],
    )
    .unwrap();
    let metadata = [
        bytes(1, &number(1, start + 40)),
        bytes(8, &number(1, start + 50)),
        bytes(9, &[number(2, 10), bytes(7, b"second-call")].concat()),
    ]
    .concat();
    db.execute("INSERT INTO steps VALUES(2,3,?1)", [metadata])
        .unwrap();
    assert_eq!(
        antigravity::read_database_detailed(&path)
            .unwrap()
            .events
            .last()
            .unwrap()["model"],
        "claude-test"
    );
    assert_eq!(
        import::scan(&store, &store.settings().unwrap(), &s).unwrap()["newEvents"],
        1
    );
    assert_eq!(
        import::scan(&store, &store.settings().unwrap(), &s).unwrap()["newEvents"],
        0
    );
    assert_eq!(
        store.dashboard(&Filter::default()).unwrap().summary.total,
        210
    );
}

#[test]
fn legacy_migration_keeps_conflicting_accounts_ids_costs_and_wakeups() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::open(temp.path()).unwrap();
    let legacy = Source {
        provider: "agy".into(),
        name: "agy · 本机".into(),
        ..source(temp.path())
    };
    let other = Source {
        id: "other".into(),
        ..source(temp.path())
    };
    let mut settings = Settings {
        sources: vec![legacy.clone(), other],
        ..Default::default()
    };
    settings.migrate();
    let row = json!({"id":"call","sessionId":"session","timestamp":now(),"model":"gemini-test","tokens":{"input":100}});
    let mut event = usage::parse(&legacy, &mut ParseState::default(), &row).unwrap();
    event.provider = "agy".into();
    event.id = hash(&format!(
        "agy:account:{}",
        event.import_identity.as_ref().unwrap()
    ));
    store
        .db
        .execute(
            "INSERT INTO events VALUES(?1,'agy','account',?2,?3,?4,1.0,100,?5)",
            rusqlite::params![
                event.id,
                event.model,
                event.timestamp,
                serde_json::to_string(&event).unwrap(),
                serde_json::to_string(&price("gemini-test")).unwrap()
            ],
        )
        .unwrap();
    store
        .db
        .execute("INSERT INTO event_sources VALUES(?1,'source')", [&event.id])
        .unwrap();
    store
        .db
        .execute(
            "INSERT OR REPLACE INTO kv VALUES('settings',?1)",
            [serde_json::to_string(&settings).unwrap()],
        )
        .unwrap();
    store
        .db
        .execute(
            "INSERT OR REPLACE INTO kv VALUES('quotaOrder',?1)",
            [json!(["agy:account", "antigravity:account"]).to_string()],
        )
        .unwrap();
    for provider in ["agy", "antigravity"] {
        let payload = json!({"provider":provider,"accountId":"account","sourceId":"source","name":provider,"updatedAt":now(),"windows":[]});
        store
            .db
            .execute(
                "INSERT INTO quotas VALUES(?1,?2)",
                rusqlite::params![format!("{provider}:account"), payload.to_string()],
            )
            .unwrap();
    }
    let wake =
        json!({"task":{"id":"keep-task","sourceId":"source"},"deployment":{"source":legacy}});
    store
        .db
        .execute(
            "INSERT OR REPLACE INTO kv VALUES('wakeup:keep-task',?1)",
            [wake.to_string()],
        )
        .unwrap();
    store
        .db
        .execute("DELETE FROM kv WHERE key='antigravity.migrated.v1'", [])
        .unwrap();
    drop(store);
    let store = Store::open(temp.path()).unwrap();
    let settings = store.settings().unwrap();
    assert!(settings.sources.iter().all(|s| s.provider == "antigravity"));
    assert_ne!(
        settings.sources[0].account_id,
        settings.sources[1].account_id
    );
    assert_eq!(settings.sources[0].id, "source");
    assert_eq!(settings.sources[0].name, "Antigravity · 本机");
    let key = &settings.account_aliases["agy:account"];
    let (id, cost, account): (String, f64, String) = store
        .db
        .query_row("SELECT id,cost,account_id FROM events", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .unwrap();
    assert_eq!(
        id,
        usage::event_id(
            "antigravity",
            "source",
            &account,
            event.import_identity.as_ref().unwrap()
        )
    );
    assert_eq!(cost, 1.0);
    assert_eq!(key, &format!("antigravity:{account}"));
    let copy = Source {
        id: "new-copy".into(),
        ..settings.sources[0].clone()
    };
    for s in [&settings.sources[0], &copy] {
        let event = usage::parse(s, &mut ParseState::default(), &row).unwrap();
        assert!(!store.put_event(&event, &[], &settings).unwrap());
    }
    let raw: String = store
        .db
        .query_row(
            "SELECT value FROM kv WHERE key='wakeup:keep-task'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let wake: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(wake["task"]["id"], "keep-task");
    assert_eq!(wake["deployment"]["source"]["accountId"], account);
    assert_eq!(
        store.quota_order().unwrap(),
        vec![key.clone(), "antigravity:account".into()]
    );
    let quotas: Vec<String> = store
        .db
        .prepare("SELECT payload FROM quotas ORDER BY account_key")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(quotas.len(), 2);
    assert!(
        quotas
            .iter()
            .all(|raw| serde_json::from_str::<Value>(raw).unwrap()["provider"] == "antigravity")
    );
    let before = serde_json::to_value(&settings).unwrap();
    drop(store);
    assert_eq!(
        serde_json::to_value(Store::open(temp.path()).unwrap().settings().unwrap()).unwrap(),
        before
    );
}

#[test]
fn group_estimates_isolate_cost_capacity_and_reject_unknown_models() {
    let temp = tempfile::tempdir().unwrap();
    let store = Store::open(temp.path()).unwrap();
    let source = source(temp.path());
    store
        .save_settings(&Settings {
            sources: vec![source.clone()],
            ..Default::default()
        })
        .unwrap();
    store
        .save_prices(&[
            price("gemini-test"),
            price("gemini-4-argon-trial"),
            price("claude-test"),
            price("unknown"),
        ])
        .unwrap();
    let at = now() - 100;
    let mut q = QuotaSnapshot {
        provider: "antigravity".into(),
        account_id: "account".into(),
        source_id: source.id.clone(),
        origin: "live".into(),
        updated_at: at,
        ..Default::default()
    };
    for group in ["gemini", "claude-gpt", "Gemini 4 Argon"] {
        for minutes in [300, 10080] {
            if group == "Gemini 4 Argon" && minutes == 300 {
                continue;
            }
            q.windows.push(QuotaWindow {
                id: format!("{group}:{minutes}"),
                group_id: group.into(),
                name: format!("{group} {minutes}"),
                window_minutes: Some(minutes),
                used_percent: 10.0,
                resets_at: Some(at + minutes * 60),
                ..Default::default()
            });
        }
    }
    store.quota(&q).unwrap();
    let estimate = store
        .begin_estimate(&q, "gemini:300", vec![source.id.clone()], None)
        .unwrap();
    assert_eq!(
        estimate.quota().unwrap().group_id.as_deref(),
        Some("gemini")
    );
    assert!(
        store
            .begin_estimate(&q, "claude-gpt:300", vec![source.id.clone()], None)
            .is_err()
    );
    for (model, tokens) in [
        ("gemini-test", 100),
        ("claude-test", 900),
        ("gemini-4-argon-trial", 500),
    ] {
        let e=usage::parse(&source,&mut ParseState::default(),&json!({"id":model,"timestamp":at+10,"intervalStart":at+1,"intervalEvidence":"antigravity-step-v1","model":model,"tokens":{"input":tokens}})).unwrap();
        store
            .put_event(&e, &store.prices().unwrap(), &store.settings().unwrap())
            .unwrap();
    }
    q.updated_at += 50;
    for (w, delta) in q.windows.iter_mut().zip([10.0, 2.0, 20.0, 2.0, 5.0]) {
        w.used_percent += delta;
    }
    store.quota(&q).unwrap();
    let done = store.finish_estimate_for(&estimate.id, false).unwrap();
    assert_eq!(done.total_tokens, 100);
    assert_eq!(done.cost, 1.0);
    assert_eq!(done.quota().unwrap().five_hour_value, Some(10.0));
    let isolated_id = done.id.clone();
    let mut legacy = serde_json::to_value(&done).unwrap();
    legacy["cost"] = json!(6.0);
    legacy["totalTokens"] = json!(600);
    legacy["pricedTokens"] = json!(600);
    if let Some(segments) = legacy["segments"].as_array_mut() {
        for segment in segments {
            segment["cost"] = json!(6.0);
        }
    }

    assert!(
        aieyes_core::estimates::eligible(&q, q.windows.last().unwrap()),
        "Argon supports its own weekly valuation"
    );
    assert_eq!(
        store
            .capacity_for_group("antigravity:account", "gemini", now())
            .unwrap()
            .ratio,
        Some(5.0)
    );
    assert_eq!(
        store
            .capacity_for_group("antigravity:account", "claude-gpt", now())
            .unwrap()
            .ratio,
        Some(10.0)
    );
    let argon = store
        .begin_estimate(&q, "Gemini 4 Argon:10080", vec![source.id.clone()], None)
        .unwrap();
    assert_eq!(
        argon.quota().unwrap().group_id.as_deref(),
        Some("Gemini 4 Argon")
    );
    for (model, tokens) in [("gemini-test", 100), ("gemini-4-argon-trial", 500)] {
        let event = usage::parse(&source, &mut ParseState::default(), &json!({"id":format!("argon-window-{model}"),"timestamp":q.updated_at+5,"intervalStart":q.updated_at+1,"intervalEvidence":"antigravity-step-v1","model":model,"tokens":{"input":tokens}})).unwrap();
        store
            .put_event(&event, &store.prices().unwrap(), &store.settings().unwrap())
            .unwrap();
    }
    q.updated_at += 10;
    q.windows.last_mut().unwrap().used_percent += 5.0;
    store.quota(&q).unwrap();
    let argon = store.finish_estimate_for(&argon.id, false).unwrap();
    assert_eq!(argon.total_tokens, 500);
    assert_eq!(argon.cost, 5.0);
    assert_eq!(argon.quota().unwrap().weekly_value, Some(100.0));
    let e = store
        .begin_estimate(&q, "gemini:300", vec![source.id.clone()], None)
        .unwrap();
    let unknown=usage::parse(&source,&mut ParseState::default(),&json!({"id":"unknown","timestamp":q.updated_at+1,"model":"unknown","tokens":{"input":100}})).unwrap();
    store
        .put_event(
            &unknown,
            &store.prices().unwrap(),
            &store.settings().unwrap(),
        )
        .unwrap();
    q.updated_at += 10;
    q.windows[0].used_percent += 10.0;
    store.quota(&q).unwrap();
    let done = store.finish_estimate_for(&e.id, false).unwrap();
    assert_eq!(done.calculation_status, "unmappedGroup");
    assert_eq!(done.quota().unwrap().five_hour_value, None);
    // Simulate an estimate written before Argon was separated from Gemini.
    store
        .db
        .execute(
            "UPDATE estimates SET payload=?1 WHERE id=?2",
            rusqlite::params![legacy.to_string(), isolated_id],
        )
        .unwrap();
    store
        .db
        .execute(
            "DELETE FROM kv WHERE key='history-correction-antigravity-argon-v1'",
            [],
        )
        .unwrap();
    drop(store);
    let store = Store::open(temp.path()).unwrap();
    let repaired = store
        .estimates()
        .unwrap()
        .into_iter()
        .find(|e| e.original_estimate_id.as_deref() == Some(&isolated_id))
        .unwrap();
    assert_eq!(repaired.cost, 1.0);
    assert_eq!(repaired.total_tokens, 100);
    assert_eq!(repaired.quota().unwrap().five_hour_value, Some(10.0));
    let count = store.estimates().unwrap().len();
    drop(store);
    assert_eq!(
        Store::open(temp.path()).unwrap().estimates().unwrap().len(),
        count,
        "Migration is idempotent"
    );
}

#[test]
fn executor_uuid_join_resolves_checkpoints_without_polluting_or_guessing() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("conversations");
    std::fs::create_dir(&dir).unwrap();
    let db_path = dir.join("session.db");
    let db = Connection::open(&db_path).unwrap();
    db.execute_batch(
        "CREATE TABLE trajectory_meta(cascade_id TEXT);
        INSERT INTO trajectory_meta VALUES('uuid-session');
        CREATE TABLE gen_metadata(data BLOB);
        CREATE TABLE executor_metadata(idx INTEGER, data BLOB);
        CREATE TABLE steps(idx INTEGER, status INTEGER, metadata BLOB);",
    )
    .unwrap();

    // `executor_metadata.idx` is a 0-based turn counter (`0..4`), NOT a `steps.idx`.
    // Turn 1 (`idx=1`) intentionally uses `xhigh` while step `idx=1` runs `high` (1532)
    // to ensure turn indices never cross-contaminate step indices.
    for (turn_idx, exec_id, full_model) in [
        (0u64, b"exec-high" as &[u8], b"gemini-4-neon-high" as &[u8]),
        (1, b"exec-xhigh", b"gemini-4-neon-xhigh"),
        (2, b"exec-m467", b"gemini-4-neon-high"),
        (3, b"exec-conflict-a", b"gemini-4-neon-high"),
        (4, b"exec-conflict-b", b"gemini-4-neon-xhigh"),
    ] {
        let row = [
            bytes(9, exec_id),
            bytes(10, &bytes(1, &bytes(28, full_model))),
        ]
        .concat();
        db.execute(
            "INSERT INTO executor_metadata VALUES(?1, ?2)",
            rusqlite::params![turn_idx, row],
        )
        .unwrap();
    }

    // Step 1 uses numeric 1532 under `exec-high`; gen_metadata has truncated prefix.
    db.execute(
        "INSERT INTO gen_metadata VALUES(?1)",
        [[
            bytes(1, &[number(3, 1532), bytes(19, b"gemini-4-neon")].concat()),
            number(2, 1),
            bytes(4, b"exec-high"),
        ]
        .concat()],
    )
    .unwrap();
    // Step 10 uses numeric 1535 under `exec-xhigh`; step 12 is an interrupted turn
    // whose executor_metadata was not flushed, leaving only the `gemini-4-neon` prefix.
    db.execute(
        "INSERT INTO gen_metadata VALUES(?1)",
        [[
            bytes(1, &[number(3, 1535), bytes(19, b"gemini-4-neon")].concat()),
            number(2, 10),
            bytes(4, b"exec-xhigh"),
        ]
        .concat()],
    )
    .unwrap();
    db.execute(
        "INSERT INTO gen_metadata VALUES(?1)",
        [[
            bytes(1, &[number(3, 1535), bytes(19, b"gemini-4-neon")].concat()),
            number(2, 12),
            bytes(4, b"exec-unflushed"),
        ]
        .concat()],
    )
    .unwrap();
    // Step 20 has `f1.19` absent and `f3` stripped (like M465/M467); UUID join recovers it.
    db.execute(
        "INSERT INTO gen_metadata VALUES(?1)",
        [[
            bytes(1, &number(3, 1467)),
            number(2, 20),
            bytes(4, b"exec-m467"),
        ]
        .concat()],
    )
    .unwrap();
    // Numeric 1999 has genuinely conflicting full names in the same DB -> must not guess.
    for (step_idx, exec_id) in [
        (30u64, b"exec-conflict-a" as &[u8]),
        (31, b"exec-conflict-b"),
    ] {
        db.execute(
            "INSERT INTO gen_metadata VALUES(?1)",
            [[
                bytes(1, &[number(3, 1999), bytes(19, b"gemini-4-neon")].concat()),
                number(2, step_idx),
                bytes(4, exec_id),
            ]
            .concat()],
        )
        .unwrap();
    }

    let stamp = now() as u64 - 100;
    for (step_idx, numeric, exec_id) in [
        (1u64, 1532u64, b"exec-high" as &[u8]),
        (5, 1532, b"exec-high"), // checkpoint step absent from gen_metadata
        (10, 1535, b"exec-xhigh"),
        (12, 1535, b"exec-unflushed"), // prefix upgraded via unique numeric identity
        (15, 1535, b"exec-xhigh"),     // checkpoint step with prefix+full in identities
        (20, 1467, b"exec-m467"),      // M467 step without gen_metadata f1.19/f3
        (25, 1050, b"exec-high"),      // auxiliary model sharing turn UUID -> must stay unknown
        (30, 1999, b"exec-conflict-a"),
        (31, 1999, b"exec-conflict-b"),
        (32, 1999, b"exec-conflict-a"), // same model, different effort
    ] {
        let record = [
            bytes(1, &number(1, stamp)),
            bytes(8, &number(1, stamp + 10)),
            bytes(9, &[number(1, numeric), number(2, 100)].concat()),
            bytes(12, exec_id),
        ]
        .concat();
        db.execute(
            "INSERT INTO steps VALUES(?1, 3, ?2)",
            rusqlite::params![step_idx, record],
        )
        .unwrap();
    }

    let read = antigravity::read_database_detailed(&db_path).unwrap();
    let models: Vec<&str> = read
        .events
        .iter()
        .map(|e| e["model"].as_str().unwrap())
        .collect();
    assert_eq!(
        models,
        vec![
            "gemini-4-neon-high",
            "gemini-4-neon-high",
            "gemini-4-neon-xhigh",
            "gemini-4-neon-xhigh",
            "gemini-4-neon-xhigh",
            "gemini-4-neon-high",
            "antigravity-unknown-1050",
            "gemini-4-neon-high",
            "gemini-4-neon-xhigh",
            "gemini-4-neon",
        ]
    );
    assert_eq!(read.issues.len(), 1);
    assert!(read.issues.iter().all(|i| i["code"] == "unknownModel"));
}

#[test]
fn skips_agy_ext_steps_reads_closed_wal_and_scans_isolated_orchestrator_dirs() {
    let dir = tempfile::tempdir().unwrap();
    let agy_home = dir.path().join("antigravity-cli");
    let main_conv = agy_home.join("conversations");
    let prof_a_cli = agy_home
        .join(".aieyes/runtime/aaaa1111aaaa1111aaaa1111aaaa1111/orchestrator/.gemini/antigravity-cli/conversations");
    let prof_a_desk = agy_home
        .join(".aieyes/runtime/aaaa1111aaaa1111aaaa1111aaaa1111/orchestrator-desktop/.gemini/antigravity-aieyes/conversations");
    let prof_b_cli = agy_home
        .join(".aieyes/runtime/bbbb2222bbbb2222bbbb2222bbbb2222/orchestrator/.gemini/antigravity-cli/conversations");
    let data_dir = dir.path().join("aieyes-data");
    let local_desk = data_dir
        .join("agy-orchestrator/desktop/local/home/.gemini/antigravity-aieyes/conversations");
    for d in [
        &main_conv,
        &prof_a_cli,
        &prof_a_desk,
        &prof_b_cli,
        &local_desk,
    ] {
        std::fs::create_dir_all(d).unwrap();
    }

    let stamp = now() as u64 - 30;
    let create_db = |path: &std::path::Path, session: &str, with_ext: bool, tokens: u64| {
        let db = Connection::open(path).unwrap();
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE trajectory_meta(cascade_id TEXT);
             CREATE TABLE gen_metadata(data BLOB);
             CREATE TABLE executor_metadata(idx INTEGER, data BLOB);
             CREATE TABLE steps(idx INTEGER, status INTEGER, metadata BLOB);",
        )
        .unwrap();
        db.execute("INSERT INTO trajectory_meta VALUES(?1)", [session])
            .unwrap();
        let exec_envelope = |exec_id: &[u8], full_name: &[u8]| -> Vec<u8> {
            [
                bytes(9, exec_id),
                bytes(10, &bytes(1, &bytes(28, full_name))),
            ]
            .concat()
        };
        db.execute(
            "INSERT INTO executor_metadata VALUES(0, ?1)",
            [exec_envelope(b"exec-native", b"gemini-4-neon-high")],
        )
        .unwrap();
        db.execute(
            "INSERT INTO gen_metadata VALUES(?1)",
            [[
                bytes(1, &[number(3, 1532), bytes(19, b"gemini-4-neon")].concat()),
                number(2, 1),
                bytes(4, b"exec-native"),
            ]
            .concat()],
        )
        .unwrap();
        let native_step = [
            bytes(1, &number(1, stamp)),
            bytes(8, &number(1, stamp + 5)),
            bytes(
                9,
                &[
                    number(1, 1532),
                    number(2, tokens),
                    number(3, 100),
                    bytes(7, format!("req-native-{session}").as_bytes()),
                ]
                .concat(),
            ),
        ]
        .concat();
        db.execute("INSERT INTO steps VALUES(1, 3, ?1)", [native_step])
            .unwrap();
        if with_ext {
            db.execute(
                "INSERT INTO executor_metadata VALUES(1, ?1)",
                [exec_envelope(b"exec-ext", b"agy-ext-a5893fc0bf64-medium")],
            )
            .unwrap();
            db.execute(
                "INSERT INTO gen_metadata VALUES(?1)",
                [[
                    bytes(1, &[number(3, 2201), bytes(19, b"gpt-6.3-astra")].concat()),
                    number(2, 4),
                    bytes(4, b"exec-ext"),
                ]
                .concat()],
            )
            .unwrap();
            for (idx, req) in [(4u64, b"req-ext-4" as &[u8]), (5, b"req-ext-5")] {
                let ext_step = [
                    bytes(1, &number(1, stamp + 6)),
                    bytes(8, &number(1, stamp + 10)),
                    bytes(
                        9,
                        &[
                            number(1, 2201),
                            number(2, 9999),
                            number(3, 888),
                            bytes(7, req),
                        ]
                        .concat(),
                    ),
                ]
                .concat();
                db.execute(
                    "INSERT INTO steps VALUES(?1, 3, ?2)",
                    rusqlite::params![idx, ext_step],
                )
                .unwrap();
            }
        }
        drop(db);
        // Simulate cleanly closed WAL DB with -wal/-shm removed.
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    };

    create_db(&main_conv.join("main.db"), "sess-main", true, 1000);
    create_db(&prof_a_cli.join("orch-a.db"), "sess-a-cli", false, 2000);
    create_db(&prof_a_desk.join("desk-a.db"), "sess-a-desk", false, 3000);
    create_db(&prof_b_cli.join("orch-b.db"), "sess-b-cli", false, 4000);
    create_db(
        &local_desk.join("desk-local.db"),
        "sess-local-desk",
        false,
        5000,
    );

    // Confirm read_database_detailed opens cleanly-closed WAL DB and skips agy-ext-* steps.
    let read = antigravity::read_database_detailed(&main_conv.join("main.db")).unwrap();
    assert_eq!(read.events.len(), 1);
    assert_eq!(read.events[0]["model"], "gemini-4-neon-high");
    assert!(read.issues.is_empty());

    let store = Store::open(&data_dir).unwrap();
    let settings = Settings {
        sources: vec![Source {
            id: "local-agy".into(),
            provider: "antigravity".into(),
            path: agy_home.to_string_lossy().into(),
            agy_home_id: Some("agyhome1".into()),
            ..Default::default()
        }],
        accounts: vec![
            Account {
                id: "acc-a".into(),
                name: "Google A".into(),
                provider: "antigravity".into(),
                identity_key: Some("google:a".into()),
                connections: vec![AccountConnection {
                    source_id: "local-agy".into(),
                    profile_id: Some("agyhome1:aaaa1111aaaa1111aaaa1111aaaa1111".into()),
                }],
                ..Default::default()
            },
            Account {
                id: "acc-b".into(),
                name: "Google B".into(),
                provider: "antigravity".into(),
                identity_key: Some("google:b".into()),
                connections: vec![AccountConnection {
                    source_id: "local-agy".into(),
                    profile_id: Some("agyhome1:bbbb2222bbbb2222bbbb2222bbbb2222".into()),
                }],
                ..Default::default()
            },
        ],
        ..Default::default()
    };
    store.save_settings(&settings).unwrap();
    store
        .save_prices(&[ModelPrice {
            id: "google/gemini-4-neon".into(),
            input: Some(1.0),
            output: Some(4.0),
            cache_read: Some(0.25),
            ..Default::default()
        }])
        .unwrap();

    let status = antigravity::scan(&store, &settings, &settings.sources[0]).unwrap();
    assert_eq!(status["files"], 5);
    assert_eq!(status["failedFiles"], 0);
    assert_eq!(status["newEvents"], 5);

    // Total input tokens across all 5 native sessions = 1000+2000+3000+4000+5000 = 15000 (no agy-ext tokens!).
    let total = store
        .dashboard(&Filter {
            provider: Some("antigravity".into()),
            ..Default::default()
        })
        .unwrap()
        .summary;
    assert_eq!(total.tokens.input, 15000);
    assert_eq!(total.tokens.output, 500);

    // Account A's estimate must NOT include Account B's isolated session (4000 input + 100 output = 4100).
    let mut q = QuotaSnapshot {
        provider: "antigravity".into(),
        account_id: "acc-a".into(),
        source_id: "local-agy".into(),
        origin: "live".into(),
        updated_at: stamp as i64 - 5,
        windows: vec![QuotaWindow {
            id: "gemini:300".into(),
            group_id: "gemini".into(),
            name: "Gemini 300".into(),
            window_minutes: Some(300),
            used_percent: 10.0,
            resets_at: Some(stamp as i64 + 18000),
            ..Default::default()
        }],
        ..Default::default()
    };
    store.quota(&q).unwrap();
    let est = store
        .begin_estimate(&q, "gemini:300", vec!["local-agy".into()], None)
        .unwrap();
    q.updated_at = stamp as i64 + 20;
    q.windows[0].used_percent = 20.0;
    store.quota(&q).unwrap();
    let done = store.finish_estimate_for(&est.id, false).unwrap();
    assert_eq!(done.calculation_status, "ready");
    // Shared (main 1100 + local_desk 5100) + Account A isolated (2100 + 3100) = 11400 (excludes Account B 4100!)
    assert_eq!(done.total_tokens, 11400);
}
