use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

fn spawn_multiplex(
    dir: &std::path::Path,
) -> (
    std::process::Child,
    std::process::ChildStdin,
    BufReader<std::process::ChildStdout>,
) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_aieyes-core"))
        .args(["--data-dir"])
        .arg(dir)
        .args(["--no-background-workers", "--multiplex"])
        .env("AIEYES_AUTO_SCAN", "off")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn multiplexed aieyes-core");
    let stdin = child.stdin.take().unwrap();
    let stdout = BufReader::new(child.stdout.take().unwrap());
    (child, stdin, stdout)
}

fn send(stdin: &mut std::process::ChildStdin, msg: &Value) {
    writeln!(stdin, "{msg}").unwrap();
    stdin.flush().unwrap();
}

fn read_reply(stdout: &mut BufReader<std::process::ChildStdout>, expected_id: i64) -> Value {
    let mut line = String::new();
    loop {
        line.clear();
        let n = stdout.read_line(&mut line).unwrap();
        assert!(n > 0, "unexpected EOF waiting for reply {expected_id}");
        let v: Value = serde_json::from_str(&line).unwrap();
        if v.get("id").and_then(Value::as_i64) == Some(expected_id) {
            return v;
        }
    }
}

#[test]
fn multiplex_routes_multiple_lanes_idle_reaps_and_coordinates_updates() {
    let tmp = tempfile::tempdir().unwrap();
    let (mut child, mut stdin, mut stdout) = spawn_multiplex(tmp.path());

    // 1. Multiple logical lanes serve requests cleanly in one OS process.
    send(
        &mut stdin,
        &json!({"jsonrpc":"2.0","id":1,"lane":"main","method":"hello","params":{}}),
    );
    send(
        &mut stdin,
        &json!({"jsonrpc":"2.0","id":2,"lane":"configuration","laneIdleSeconds":1,"method":"settings.get","params":{}}),
    );
    send(
        &mut stdin,
        &json!({"jsonrpc":"2.0","id":3,"lane":"sessions","method":"sessions.list","params":{}}),
    );
    send(
        &mut stdin,
        &json!({"jsonrpc":"2.0","id":4,"lane":"summary","method":"runtime.revisions","params":{}}),
    );

    let mut seen = std::collections::HashMap::new();
    while seen.len() < 4 {
        let mut line = String::new();
        let n = stdout.read_line(&mut line).unwrap();
        assert!(n > 0, "unexpected EOF");
        let v: Value = serde_json::from_str(&line).unwrap();
        if let Some(id) = v.get("id").and_then(Value::as_i64) {
            assert!(
                v.get("error").is_none(),
                "unexpected RPC error for id {id}: {v}"
            );
            seen.insert(id, v);
        }
    }
    assert!(seen[&1]["result"]["contractHash"].is_string());
    assert!(seen[&2]["result"]["version"].is_number());
    assert!(seen[&3]["result"]["sessions"].is_array());
    assert!(seen[&4]["result"].is_object());

    // 2. Idle-reaped lane transparently respawns on subsequent request.
    std::thread::sleep(Duration::from_millis(1200));
    send(
        &mut stdin,
        &json!({"jsonrpc":"2.0","id":5,"lane":"configuration","laneIdleSeconds":1,"method":"settings.get","params":{}}),
    );
    let r5 = read_reply(&mut stdout, 5);
    assert!(r5.get("error").is_none(), "respawned lane failed: {r5}");

    // 3. Explicit lane.close succeeds and allows subsequent lazy reopen.
    send(
        &mut stdin,
        &json!({"jsonrpc":"2.0","id":6,"method":"lane.close","params":{"lane":"configuration"}}),
    );
    let r6 = read_reply(&mut stdout, 6);
    assert_eq!(r6["result"]["closed"], true);
    send(
        &mut stdin,
        &json!({"jsonrpc":"2.0","id":7,"lane":"configuration","method":"settings.get","params":{}}),
    );
    let r7 = read_reply(&mut stdout, 7);
    assert!(r7.get("error").is_none());

    // 4. Update coordination works globally on the single daemon.
    send(
        &mut stdin,
        &json!({"jsonrpc":"2.0","id":8,"method":"operations.prepareUpdate","params":{}}),
    );
    let r8 = read_reply(&mut stdout, 8);
    assert_eq!(r8["result"]["preparing"], true);
    send(
        &mut stdin,
        &json!({"jsonrpc":"2.0","id":9,"method":"operations.resume","params":{}}),
    );
    let r9 = read_reply(&mut stdout, 9);
    assert_eq!(r9["result"]["preparing"], false);

    // 5. Clean shutdown on stdin EOF.
    drop(stdin);
    let start = Instant::now();
    let status = child.wait().unwrap();
    assert!(status.success(), "daemon exit status: {status}");
    assert!(
        start.elapsed() < Duration::from_secs(5),
        "daemon shutdown too slow"
    );
}
