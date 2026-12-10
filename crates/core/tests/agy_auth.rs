#![cfg(unix)]
use aieyes_core::{Engine, models::*};
use serde_json::{Value, json};
use std::{
    os::unix::fs::PermissionsExt,
    time::{Duration, Instant},
};

fn poll(engine: &mut Engine, source: &str, id: &str, phase: &str) -> Value {
    let start = Instant::now();
    loop {
        let result = engine
            .call("agyAuth.status", json!({"sourceId":source,"id":id}))
            .unwrap();
        if result["phase"] == phase {
            return result;
        }
        assert!(start.elapsed() < Duration::from_secs(12), "{result}");
        std::thread::sleep(Duration::from_millis(50));
    }
}
#[test]
fn login_uses_owned_pty_verifies_reuses_and_cancels_without_credentials_in_responses() {
    let root = tempfile::tempdir().unwrap();
    let binary = root.path().join("agy-fixture");
    std::fs::write(
        &binary,
        r##"#!/usr/bin/env python3
import json, pathlib, sys, time
marker=pathlib.Path(__file__).with_suffix('.authenticated')
if '--print' in sys.argv:
    if not marker.exists(): sys.exit(1)
    print(json.dumps({'status':'SUCCESS','command':{'name':'usage','data':{'groups':[]}}}))
else:
    print('Open https://accounts.google.com/o/oauth2/auth?state=fixture',flush=True)
    code=input()
    if code=='fake-authorization-code': marker.touch()
    while True: time.sleep(.1)
"##,
    )
    .unwrap();
    std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::create_dir(root.path().join(".gemini")).unwrap();
    std::fs::write(root.path().join(".gemini/antigravity-oauth-token"),
        r#"{"auth_method":"consumer","id_token_email":"fixture@example.test","token":{"access_token":"fixture-access","expiry":"2099-01-01T00:00:00Z"}}"#).unwrap();
    let curl = root.path().join("curl");
    std::fs::write(
        &curl,
        r#"#!/usr/bin/env python3
import json, pathlib, sys
sys.stdin.read()
if not pathlib.Path(__file__).with_name('agy-fixture.authenticated').exists(): sys.exit(1)
print(json.dumps({'groups': [], 'licenses': []}))
"#,
    )
    .unwrap();
    std::fs::set_permissions(&curl, std::fs::Permissions::from_mode(0o700)).unwrap();
    let mut engine = Engine::open(&root.path().join("data")).unwrap();
    let source = Source {
        id: "agy-auth-test".into(),
        provider: "antigravity".into(),
        agy_binary: binary.to_string_lossy().into(),
        quota_pre_command: format!(
            "export HOME={}\nexport SSH_CONNECTION=fixture\nexport PATH={}:$PATH\nunset GEMINI_API_KEY AGY_ADC_AUTH AGY_LLM_GATEWAY_API_KEY",
            aieyes_core::process::quote(&root.path().to_string_lossy()),
            aieyes_core::process::quote(&root.path().to_string_lossy())
        ),
        path: root.path().to_string_lossy().into(),
        ..Default::default()
    };
    let settings = Settings {
        sources: vec![source.clone()],
        ..Default::default()
    };
    engine.store.save_settings(&settings).unwrap();
    let start = engine
        .call("agyAuth.start", json!({"sourceId":source.id}))
        .unwrap();
    let id = start["id"].as_str().unwrap();
    poll(&mut engine, &source.id, id, "authorizing");
    let result = engine
        .call(
            "agyAuth.submitCode",
            json!({"sourceId":source.id,"id":id,"code":"fake-authorization-code"}),
        )
        .unwrap();
    assert!(!result.to_string().contains("fake-authorization-code"));
    std::thread::sleep(Duration::from_millis(100));
    engine
        .call("agyAuth.verify", json!({"sourceId":source.id,"id":id}))
        .unwrap();
    let result = poll(&mut engine, &source.id, id, "authenticated");
    assert_eq!(result["identityConfirmed"], false);
    let existing = engine
        .call("agyAuth.start", json!({"sourceId":source.id}))
        .unwrap();
    poll(
        &mut engine,
        &source.id,
        existing["id"].as_str().unwrap(),
        "authenticated",
    );
    std::fs::remove_file(binary.with_extension("authenticated")).unwrap();
    let pending = engine
        .call("agyAuth.start", json!({"sourceId":source.id}))
        .unwrap();
    let id = pending["id"].as_str().unwrap();
    poll(&mut engine, &source.id, id, "authorizing");
    let result = engine
        .call("agyAuth.cancel", json!({"sourceId":source.id,"id":id}))
        .unwrap();
    assert_eq!(result["phase"], "cancelled");
    assert!(result["authUrl"].is_null());
}

fn identity_fixture() -> (tempfile::TempDir, Engine, Source) {
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    std::fs::create_dir(dir.join(".gemini")).unwrap();
    let claims = URL_SAFE_NO_PAD.encode(json!({"iss":"https://accounts.google.com","sub":"fixture-subject","email":"account@example.test","email_verified":true}).to_string());
    std::fs::write(dir.join(".gemini/antigravity-oauth-token"), json!({"auth_method":"consumer","id_token":format!("h.{claims}.s"),"token":{"access_token":"fake-private-access","refresh_token":"fake-private-refresh"}}).to_string()).unwrap();
    let binary = dir.join("agy-fixture");
    std::fs::write(&binary, "#!/bin/sh\nprintf '%s\\n' '{\"status\":\"SUCCESS\",\"command\":{\"name\":\"usage\",\"data\":{\"groups\":[{\"name\":\"Gemini\",\"buckets\":[{\"remaining_fraction\":0.7,\"window\":\"5h\"}]}]}}}'\n").unwrap();
    let curl = dir.join("curl");
    std::fs::write(
        &curl,
        r#"#!/usr/bin/env python3
import json, sys
sys.stdin.read()
print(json.dumps({
 'licenses':[{'tierDisplayName':'Google AI Pro'}],
 'groups':[{'displayName':'Gemini','buckets':[{'remainingFraction':0.7,'window':'5h'}]}],
 'paidTier':{'id':'g1-pro-tier','name':'Google AI Pro'}
}))
"#,
    )
    .unwrap();
    for path in [&binary, &curl] {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let source = Source {
        id: format!(
            "agy-identity-{}",
            dir.file_name().unwrap().to_string_lossy()
        ),
        provider: "antigravity".into(),
        account_id: "existing-id".into(),
        agy_binary: binary.to_string_lossy().into(),
        path: dir.join("history-is-not-auth").to_string_lossy().into(),
        quota_pre_command: format!(
            "export HOME={}\nexport SSH_CONNECTION=fixture\nexport PATH={}:$PATH\nunset GEMINI_API_KEY AGY_ADC_AUTH AGY_LLM_GATEWAY_API_KEY",
            aieyes_core::process::quote(&dir.to_string_lossy()),
            aieyes_core::process::quote(&dir.to_string_lossy())
        ),
        ..Default::default()
    };
    let engine = Engine::open(&dir.join("data")).unwrap();
    engine
        .store
        .save_settings(&Settings {
            sources: vec![source.clone()],
            accounts: vec![Account {
                id: "existing-id".into(),
                provider: "antigravity".into(),
                name: "Antigravity 账户".into(),
                ..Default::default()
            }],
            ..Default::default()
        })
        .unwrap();
    (root, engine, source)
}

fn native_fallback_fixture() -> (tempfile::TempDir, Engine, Source) {
    let (root, engine, mut source) = identity_fixture();
    source.account_id.clear();
    let mut settings = engine.store.settings().unwrap();
    let identity = format!("google:{}", hash("fixture-subject"));
    let reference = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    settings.agents = vec![AgentConfiguration {
        provider: "antigravity".into(),
        enabled: true,
        machine_ids: vec!["local".into()],
    }];
    settings.sources = vec![
        source.clone(),
        Source {
            id: "old-source".into(),
            provider: "antigravity".into(),
            path: root.path().join("old-home").to_string_lossy().into(),
            enabled: false,
            agy_home_id: Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".into()),
            ..Default::default()
        },
    ];
    let account = &mut settings.accounts[0];
    account.name = "My existing account".into();
    account.identity_key = Some(identity.clone());
    account.quota_source_id = Some("old-source".into());
    account.quota_profile_id = Some(reference.into());
    account.connections = vec![AccountConnection {
        source_id: "old-source".into(),
        profile_id: Some(reference.into()),
    }];
    settings.native_connections = vec![aieyes_core::account_scan::NativeConnection {
        id: "current-login".into(),
        provider: "antigravity".into(),
        machine_id: "local".into(),
        machine_fingerprint: hash("null"),
        source_id: Some(source.id.clone()),
        source_path: source.path.clone(),
        root: source.path.clone(),
        config_path: format!("native-cli:antigravity:{}", source.path),
        kind: "login".into(),
        account_key: Some("antigravity:existing-id".into()),
        identity_key: Some(identity),
        has_credential: true,
        status: "observed".into(),
        ..Default::default()
    }];
    engine.store.save_settings(&settings).unwrap();
    (root, engine, source)
}

#[test]
fn quota_falls_back_from_unavailable_managed_profile_without_recreating_account() {
    let (root, mut engine, _) = native_fallback_fixture();
    let before = serde_json::to_value(engine.store.settings().unwrap()).unwrap();
    let credential_path = root.path().join(".gemini/antigravity-oauth-token");
    let credential_before = std::fs::read(&credential_path).unwrap();
    let failed = json!({"accountId":"existing-id","provider":"antigravity","name":"My existing account","windows":[],"error":"账户所在机器已停用或未连接","updatedAt":0});
    engine
        .store
        .db
        .execute(
            "INSERT INTO quotas(account_key,payload) VALUES('antigravity:existing-id',?1)",
            [failed.to_string()],
        )
        .unwrap();

    let rows = engine
        .call(
            "quotas.refresh",
            json!({"accountKey":"antigravity:existing-id","dueOnly":true}),
        )
        .unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 1);
    assert!(rows[0]["error"].is_null(), "{rows}");
    assert_eq!(rows[0]["accountId"], "existing-id");
    assert_eq!(rows[0]["name"], "My existing account");
    assert_eq!(rows[0]["sourceId"], "native-current-login");
    assert_eq!(rows[0]["identity"]["email"], "account@example.test");
    assert!((rows[0]["windows"][0]["usedPercent"].as_f64().unwrap() - 30.0).abs() < 1e-6);
    assert!(!rows.to_string().contains("fake-private"));
    assert_eq!(
        serde_json::to_value(engine.store.settings().unwrap()).unwrap(),
        before
    );
    assert_eq!(std::fs::read(credential_path).unwrap(), credential_before);
}

#[test]
fn quota_fallback_respects_requested_source_and_paused_machine() {
    let (_root, mut engine, source) = native_fallback_fixture();
    let restricted = engine
        .call(
            "quotas.refresh",
            json!({"accountKey":"antigravity:existing-id","sourceId":"old-source"}),
        )
        .unwrap();
    assert_eq!(restricted[0]["error"], "账户所在机器已停用或未连接");
    assert_eq!(restricted[0]["windows"], json!([]));

    let current = engine
        .call(
            "quotas.refresh",
            json!({"accountKey":"antigravity:existing-id","sourceId":source.id}),
        )
        .unwrap();
    assert!(current[0]["error"].is_null(), "{current}");
    assert_eq!(current[0]["sourceId"], "native-current-login");

    let mut settings = engine.store.settings().unwrap();
    settings.local_device_enabled = false;
    engine.store.save_settings(&settings).unwrap();
    let paused = engine
        .call(
            "quotas.refresh",
            json!({"accountKey":"antigravity:existing-id"}),
        )
        .unwrap();
    assert_eq!(paused, json!([]), "A paused machine must not be queried");
}

#[test]
fn quota_fallback_rejects_a_native_login_that_changed_identity() {
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    let (root, mut engine, _) = native_fallback_fixture();
    let path = root.path().join(".gemini/antigravity-oauth-token");
    let mut credential: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    let claims = URL_SAFE_NO_PAD.encode(json!({"iss":"https://accounts.google.com","sub":"another-subject","email":"other@example.test","email_verified":true}).to_string());
    credential["id_token"] = json!(format!("h.{claims}.s"));
    std::fs::write(&path, credential.to_string()).unwrap();

    let rows = engine
        .call(
            "quotas.refresh",
            json!({"accountKey":"antigravity:existing-id"}),
        )
        .unwrap();
    assert_eq!(rows[0]["error"], "原生登录账户已变化，正在重新识别");
    assert_eq!(rows[0]["accountId"], "existing-id");
    assert_eq!(rows[0]["windows"], json!([]));
    assert!(rows[0]["identity"].is_null());
    assert_eq!(engine.store.settings().unwrap().accounts.len(), 1);
}

#[test]
fn native_quota_keeps_other_locations_of_the_same_login_as_fallbacks() {
    // A known login can stop being readable between scans. Its other native
    // location must survive deduplication, including an explicit source choice.
    for requested in [None, Some("native-current-login"), Some("source-alias")] {
        let (root, mut engine, source) = native_fallback_fixture();
        let mut settings = engine.store.settings().unwrap();
        let attempts = root.path().join("failed-location-attempts");
        let mut unavailable = source.clone();
        unavailable.id = "unavailable-native-source".into();
        unavailable.path = root
            .path()
            .join("unavailable-home")
            .to_string_lossy()
            .into();
        unavailable.quota_pre_command = format!(
            "printf x >> {}\nexit 1",
            aieyes_core::process::quote(&attempts.to_string_lossy())
        );
        settings.native_connections[0].upstream_identity =
            settings.native_connections[0].identity_key.clone();
        let mut row = settings.native_connections[0].clone();
        row.id = "unavailable-login".into();
        row.source_id = Some(unavailable.id.clone());
        row.source_path = unavailable.path.clone();
        row.root = unavailable.path.clone();
        row.config_path = format!("native-cli:antigravity:{}", unavailable.path);
        settings.sources.push(unavailable);
        settings.native_connections.insert(0, row);
        engine.store.save_settings(&settings).unwrap();
        let before = serde_json::to_value(engine.store.settings().unwrap()).unwrap();
        let requested = requested.map(|id| {
            if id == "source-alias" {
                source.id.as_str()
            } else {
                id
            }
        });

        let rows = engine
            .call(
                "quotas.refresh",
                json!({"accountKey":"antigravity:existing-id","sourceId":requested}),
            )
            .unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert!(rows[0]["error"].is_null(), "{requested:?}: {rows}");
        assert_eq!(rows[0]["sourceId"], "native-current-login");
        assert_eq!(rows[0]["accountId"], "existing-id");
        assert!(!rows[0]["windows"].as_array().unwrap().is_empty());
        assert_eq!(attempts.exists(), requested.is_none());
        assert_eq!(
            serde_json::to_value(engine.store.settings().unwrap()).unwrap(),
            before
        );

        // A successful first choice must not query the remaining copy.
        if requested.is_none() {
            std::fs::remove_file(&attempts).unwrap();
            settings.native_connections.swap(0, 1);
            engine.store.save_settings(&settings).unwrap();
            let rows = engine
                .call(
                    "quotas.refresh",
                    json!({"accountKey":"antigravity:existing-id"}),
                )
                .unwrap();
            assert!(rows[0]["error"].is_null(), "{rows}");
            assert_eq!(rows[0]["sourceId"], "native-current-login");
            assert!(!attempts.exists());
        }
    }
}

#[test]
fn login_persists_identity_before_success_and_retains_it_on_later_query_failure() {
    let (root, mut engine, source) = identity_fixture();
    let start = engine
        .call("agyAuth.start", json!({"sourceId":source.id}))
        .unwrap();
    let id = start["id"].as_str().unwrap();
    let session = poll(&mut engine, &source.id, id, "authenticated");
    let row = &session["accountStatus"];
    assert_eq!(row["accountKey"], "antigravity:existing-id");
    assert_eq!(row["sourceId"], source.id);
    assert_eq!(row["current"], true);
    assert_eq!(row["identity"]["email"], "account@example.test");
    assert_eq!(session["workspaceConfirmationRequired"], false);
    let settings = engine.store.settings().unwrap();
    assert!(settings.accounts[0].identity_key.is_some());
    assert_eq!(settings.accounts[0].name, "account@example.test");
    let mut reader = Engine::open(&root.path().join("data")).unwrap();
    let cached = reader.call("accounts.status.get", json!({})).unwrap();
    assert_eq!(
        cached[0], *row,
        "another connection sees the committed login"
    );

    // Status polling reuses the observation when later quota requests fail.
    std::fs::write(root.path().join("agy-fixture"), "#!/bin/sh\nexit 1\n").unwrap();
    std::fs::write(root.path().join("curl"), "#!/bin/sh\nexit 1\n").unwrap();
    assert_eq!(
        engine
            .call("agyAuth.status", json!({"sourceId":source.id,"id":id}))
            .unwrap()["accountStatus"],
        *row
    );
    let failed = reader
        .call(
            "accounts.status.refresh",
            json!({"accountKey":"antigravity:existing-id","sourceId":source.id}),
        )
        .unwrap();
    assert!(failed["error"].is_string());
    assert_eq!(failed["current"], true);
    assert_eq!(failed["identity"], row["identity"]);
    reader
        .call(
            "quotas.refresh",
            json!({"accountKey":"antigravity:existing-id"}),
        )
        .unwrap();
    assert_eq!(
        reader.call("accounts.status.get", json!({})).unwrap()[0]["identity"],
        row["identity"]
    );
}

#[test]
fn valid_login_supplies_all_three_model_groups_without_rewriting_credentials() {
    let (root, mut engine, source) = identity_fixture();
    let path = root.path().join(".gemini/antigravity-oauth-token");
    let mut credential: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    credential["token"]["expiry"] = json!("2099-01-01T00:00:00Z");
    std::fs::write(&path, credential.to_string()).unwrap();
    std::fs::write(&source.agy_binary, r#"#!/usr/bin/env python3
import json, os, pathlib, sys
assert sys.argv[1:] == ['--log-file', os.devnull, '--print', '/usage', '--output-format', 'json']
assert os.environ['AIEYES_INTERNAL'] == '1'
assert list(pathlib.Path.cwd().iterdir()) == []
groups = [{'name': name, 'buckets': [{'id': name + window, 'window': window, 'remaining_fraction': 0.8} for window in windows]}
          for name, windows in [('Gemini Models', ['5h', 'weekly']), ('Claude and GPT models', ['5h', 'weekly']), ('Gemini 4 Argon', ['weekly'])]]
print(json.dumps({'status':'SUCCESS','command':{'name':'usage','data':{'groups':groups}}, 'private':'fake-private-output'}))
"#).unwrap();
    let rows = engine.call("quotas.refresh", json!({})).unwrap();
    assert!(rows[0]["error"].is_null(), "{rows}");
    assert_eq!(rows[0]["identity"]["email"], "account@example.test");
    assert_eq!(rows[0]["windows"].as_array().unwrap().len(), 5);
    let groups: std::collections::BTreeSet<_> = rows[0]["windows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|w| w["groupName"].as_str().unwrap())
        .collect();
    assert_eq!(groups.len(), 3);
    assert!(!rows.to_string().contains("fake-private"));
    assert_eq!(
        std::fs::read_to_string(path).unwrap(),
        credential.to_string()
    );
}

#[test]
fn expired_credentials_without_refresh_wait_for_explicit_manual_login() {
    let (root, mut engine, source) = identity_fixture();
    let path = root.path().join(".gemini/antigravity-oauth-token");
    let mut credential: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    credential["token"]["expiry"] = json!("2001-01-01T00:00:00Z");
    credential["token"]
        .as_object_mut()
        .unwrap()
        .remove("refresh_token");
    std::fs::write(&path, credential.to_string()).unwrap();
    std::fs::write(
        &source.agy_binary,
        r#"#!/usr/bin/env python3
import json, pathlib, sys, time
root = pathlib.Path(__file__).parent
if '--prompt-interactive' not in sys.argv:
    (root / 'background-cli-started').touch()
    print(json.dumps({'status':'SUCCESS','command':{'name':'usage','data':{'groups':[]}}}))
else:
    path = root / '.gemini/antigravity-oauth-token'
    credential = json.loads(path.read_text())
    credential['token']['expiry'] = '2099-01-01T00:00:00Z'
    path.write_text(json.dumps(credential))
    (root / 'manual-login-started').touch()
    time.sleep(30)
"#,
    )
    .unwrap();
    let rows = engine.call("quotas.refresh", json!({})).unwrap();
    assert!(rows[0]["error"].as_str().unwrap().contains("手动重新登录"));
    engine
        .call(
            "accounts.status.refresh",
            json!({"sourceId":source.id,"accountKey":"antigravity:existing-id"}),
        )
        .unwrap();
    assert!(
        engine
            .call("agyAuth.inspect", json!({"sourceId":source.id}))
            .is_err()
    );
    assert!(!root.path().join("background-cli-started").exists());
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        credential.to_string()
    );

    let start = engine
        .call("agyAuth.start", json!({"sourceId":source.id}))
        .unwrap();
    let id = start["id"].as_str().unwrap();
    poll(&mut engine, &source.id, id, "authorizing");
    for _ in 0..100 {
        if root.path().join("manual-login-started").exists() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    assert!(root.path().join("manual-login-started").exists());
    engine
        .call("agyAuth.verify", json!({"sourceId":source.id,"id":id}))
        .unwrap();
    let authenticated = poll(&mut engine, &source.id, id, "authenticated");
    assert_eq!(authenticated["authenticated"], true);
    assert_eq!(authenticated["identityConfirmed"], true);
}

#[test]
fn superseded_login_cannot_publish_or_cache_its_observation() {
    let (root, mut engine, source) = identity_fixture();
    let start = engine
        .call("agyAuth.start", json!({"sourceId":source.id}))
        .unwrap();
    let id = start["id"].as_str().unwrap();
    engine
        .store
        .db
        .execute(
            "INSERT INTO kv VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            rusqlite::params![
                format!("account-status-revision:{}", source.id),
                json!({"session":"newer-login"}).to_string()
            ],
        )
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
        match engine.call("agyAuth.status", json!({"sourceId":source.id,"id":id})) {
            Err(error) => {
                assert!(error.to_string().contains("登录状态已变化"));
                break;
            }
            Ok(value) => {
                assert_ne!(value["authenticated"], true);
            }
        }
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(50));
    }
    let mut reader = Engine::open(&root.path().join("data")).unwrap();
    assert!(reader.call("accounts.status.get", json!({})).unwrap()[0]["identity"].is_null());
    assert!(
        reader.store.settings().unwrap().accounts[0]
            .identity_key
            .is_none()
    );
}

#[test]
fn workspace_confirmation_is_consumed_once_despite_split_escapes_and_redraws() {
    let root = tempfile::tempdir().unwrap();
    let binary = root.path().join("agy-trust-fixture");
    std::fs::write(
        &binary,
        r#"#!/usr/bin/env python3
import json,pathlib,sys,time
marker=pathlib.Path(__file__).with_suffix('.authenticated')
if '--print' in sys.argv:
    if not marker.exists():sys.exit(1)
    print(json.dumps({'status':'SUCCESS','command':{'name':'usage','data':{'groups':[]}}}))
else:
    for text in ['\x1b[','32mYes, I tru','st this folder\x1b[0m\n']:
        sys.stdout.write(text);sys.stdout.flush();time.sleep(.08)
    assert input()==''
    # Repainting the old trust screen must not request another confirmation.
    print('Yes, I trust this folder',flush=True)
    print('Open https://accounts.google.com/o/oauth2/auth?state=trust-fixture',flush=True)
    if input()=='fake-code':marker.touch()
    while True:time.sleep(.1)
"#,
    )
    .unwrap();
    std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::create_dir(root.path().join(".gemini")).unwrap();
    std::fs::write(root.path().join(".gemini/antigravity-oauth-token"),
        r#"{"auth_method":"consumer","id_token_email":"fixture@example.test","token":{"access_token":"fixture-access","expiry":"2099-01-01T00:00:00Z"}}"#).unwrap();
    let curl = root.path().join("curl");
    std::fs::write(
        &curl,
        r#"#!/usr/bin/env python3
import json, pathlib, sys
sys.stdin.read()
if not pathlib.Path(__file__).with_name('agy-trust-fixture.authenticated').exists(): sys.exit(1)
print(json.dumps({'groups': [], 'licenses': []}))
"#,
    )
    .unwrap();
    std::fs::set_permissions(&curl, std::fs::Permissions::from_mode(0o700)).unwrap();
    let source = Source {
        id: format!(
            "agy-trust-{}",
            root.path().file_name().unwrap().to_string_lossy()
        ),
        provider: "antigravity".into(),
        account_id: "a".into(),
        agy_binary: binary.to_string_lossy().into(),
        quota_pre_command: format!(
            "export HOME={}\nexport SSH_CONNECTION=fixture\nexport PATH={}:$PATH\nunset GEMINI_API_KEY AGY_ADC_AUTH AGY_LLM_GATEWAY_API_KEY",
            aieyes_core::process::quote(&root.path().to_string_lossy()),
            aieyes_core::process::quote(&root.path().to_string_lossy())
        ),
        ..Default::default()
    };
    let mut engine = Engine::open(&root.path().join("data")).unwrap();
    engine
        .store
        .save_settings(&Settings {
            sources: vec![source.clone()],
            accounts: vec![Account {
                id: "a".into(),
                name: "Trust fixture".into(),
                provider: "antigravity".into(),
                ..Default::default()
            }],
            ..Default::default()
        })
        .unwrap();
    let start = engine
        .call("agyAuth.start", json!({"sourceId":source.id}))
        .unwrap();
    let id = start["id"].as_str().unwrap();
    let deadline = Instant::now() + Duration::from_secs(12);
    loop {
        let status = engine
            .call("agyAuth.status", json!({"sourceId":source.id,"id":id}))
            .unwrap();
        if status["workspaceConfirmationRequired"] == true {
            break;
        }
        assert!(Instant::now() < deadline, "{status}");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(
        engine
            .call(
                "agyAuth.submitCode",
                json!({"sourceId":source.id,"id":id,"code":"should-not-be-submitted"})
            )
            .is_err()
    );
    let confirmed = engine
        .call(
            "agyAuth.confirmWorkspace",
            json!({"sourceId":source.id,"id":id}),
        )
        .unwrap();
    assert_eq!(confirmed["workspaceConfirmationRequired"], false);
    loop {
        let status = engine
            .call("agyAuth.status", json!({"sourceId":source.id,"id":id}))
            .unwrap();
        assert_eq!(status["workspaceConfirmationRequired"], false, "{status}");
        if status["authUrl"]
            .as_str()
            .is_some_and(|s| s.ends_with("state=trust-fixture"))
        {
            break;
        }
        assert!(Instant::now() < deadline, "{status}");
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(
        engine
            .call(
                "agyAuth.confirmWorkspace",
                json!({"sourceId":source.id,"id":id})
            )
            .is_err()
    );
    engine
        .call(
            "agyAuth.submitCode",
            json!({"sourceId":source.id,"id":id,"code":"fake-code"}),
        )
        .unwrap();
    std::thread::sleep(Duration::from_millis(100));
    engine
        .call("agyAuth.verify", json!({"sourceId":source.id,"id":id}))
        .unwrap();
    let result = poll(&mut engine, &source.id, id, "authenticated");
    assert_eq!(result["accountStatus"]["authenticated"], true);
    assert_eq!(result["accountStatus"]["identityConfirmed"], false);
    assert_eq!(result["accountStatus"]["current"], Value::Null);
}

#[test]
fn known_identity_binds_once_keeps_ids_and_reports_mismatch_without_secrets() {
    let (root, mut engine, source) = identity_fixture();
    let params = json!({"accountKey":"antigravity:existing-id","sourceId":source.id});
    let row = engine
        .call("accounts.status.refresh", params.clone())
        .unwrap();
    assert_eq!(row["identityConfirmed"], true);
    assert_eq!(row["current"], true);
    assert_eq!(row["identity"]["subscription"], "Google AI Pro");
    let settings = engine.store.settings().unwrap();
    assert_eq!(settings.accounts[0].id, "existing-id");
    assert_eq!(settings.accounts[0].name, "account@example.test");
    assert!(
        settings.accounts[0]
            .identity_key
            .as_ref()
            .unwrap()
            .starts_with("google:")
    );
    let cached = engine.call("accounts.status.get", json!({})).unwrap();
    assert_eq!(
        cached[0]["current"], true,
        "binding must not invalidate its own observation"
    );
    let start = engine
        .call("agyAuth.start", json!({"sourceId":source.id}))
        .unwrap();
    let session = poll(
        &mut engine,
        &source.id,
        start["id"].as_str().unwrap(),
        "authenticated",
    );
    assert_eq!(session["identityConfirmed"], true);
    assert_eq!(session["identity"]["email"], "account@example.test");
    let quota = engine
        .call(
            "quotas.refresh",
            json!({"accountKey":"antigravity:existing-id"}),
        )
        .unwrap();
    assert_eq!(quota[0]["plan"], "Google AI Pro", "{quota}");
    assert_eq!(quota[0]["identity"]["email"], "account@example.test");
    let mut settings = engine.store.settings().unwrap();
    settings.accounts[0].name = "Manual name".into();
    engine.store.save_settings(&settings).unwrap();
    let file = root.path().join(".gemini/antigravity-oauth-token");
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    let claims=URL_SAFE_NO_PAD.encode(json!({"iss":"accounts.google.com","sub":"different-subject","email":"other@example.test","email_verified":true}).to_string());
    let mut credential: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    credential["id_token"] = json!(format!("h.{claims}.s"));
    std::fs::write(file, credential.to_string()).unwrap();
    let row = engine
        .call("accounts.status.refresh", params.clone())
        .unwrap();
    assert_eq!(row["current"], false);
    assert_eq!(row["credential"], false);
    assert_eq!(row["identity"]["email"], "other@example.test");
    assert_eq!(
        engine.store.settings().unwrap().accounts[0].name,
        "Manual name"
    );
    assert_eq!(
        engine.store.settings().unwrap().accounts[0].identity_key,
        settings.accounts[0].identity_key
    );
    let failed = engine
        .call(
            "quotas.refresh",
            json!({"accountKey":"antigravity:existing-id"}),
        )
        .unwrap();
    assert!(failed[0]["error"].as_str().unwrap().contains("身份不一致"));
    let stored: String = engine
        .store
        .db
        .query_row("SELECT payload FROM quotas", [], |r| r.get(0))
        .unwrap();
    let stored: Value = serde_json::from_str(&stored).unwrap();
    assert_eq!(stored["identity"]["email"], "account@example.test");
    for result in [row, cached, session, quota, failed, stored] {
        assert!(!result.to_string().contains("fake-private"));
    }
    let values:Vec<String>=engine.store.db.prepare("SELECT value FROM kv UNION ALL SELECT payload FROM quotas UNION ALL SELECT payload FROM quota_history").unwrap().query_map([],|r|r.get(0)).unwrap().map(Result::unwrap).collect();
    assert!(values.iter().all(|s| !s.contains("fake-private")
        && !s.contains("access_token")
        && !s.contains("refresh_token")));
    // A device configuration edit invalidates the old public identity as well.
    let mut settings = engine.store.settings().unwrap();
    settings.sources[0]
        .quota_pre_command
        .push_str("\nexport EXTRA=changed");
    engine.store.save_settings(&settings).unwrap();
    let cached = engine.call("accounts.status.get", json!({})).unwrap();
    assert!(cached[0]["identity"].is_null());
}

#[test]
fn metadata_failure_preserves_new_quota_and_only_same_identity_subscription() {
    let (root, mut engine, source) = identity_fixture();
    let mut settings = engine.store.settings().unwrap();
    settings.accounts[0].name = "Custom account".into();
    engine.store.save_settings(&settings).unwrap();
    engine.call("quotas.refresh", json!({})).unwrap();
    assert_eq!(
        engine.store.settings().unwrap().accounts[0].name,
        "Custom account"
    );
    std::fs::write(
        root.path().join("curl"),
        r#"#!/usr/bin/env python3
import json, sys
sys.stdin.read()
if sys.argv[-1].endswith('/userinfo'):
    print('{}')
    sys.exit(0)
if not sys.argv[-1].endswith(':retrieveUserQuotaSummary'): sys.exit(22)
print(json.dumps({'groups':[{'displayName':'Gemini','buckets':[{'remainingFraction':0.4,'window':'5h'}]}]}))
"#,
    )
    .unwrap();

    // The CLI is the quota authority; curl now supplies only metadata.
    let binary = root.path().join("agy-fixture");
    let script = std::fs::read_to_string(&binary)
        .unwrap()
        .replace("0.7", "0.4");
    std::fs::write(binary, script).unwrap();

    let rows = engine.call("quotas.refresh", json!({})).unwrap();
    assert!(rows[0]["error"].is_null(), "{rows}");
    assert!(rows[0]["metadataError"].is_string());
    let raw: String = engine
        .store
        .db
        .query_row("SELECT payload FROM quotas", [], |r| r.get(0))
        .unwrap();
    let mut saved: QuotaSnapshot = serde_json::from_str(&raw).unwrap();
    assert_eq!(saved.plan.as_deref(), Some("Google AI Pro"));
    assert!(saved.identity.as_ref().unwrap().stale);
    assert_eq!(saved.windows.len(), 1);
    assert!((saved.windows[0].used_percent - 60.0).abs() < 0.0001);
    let cached = engine.call("accounts.status.get", json!({})).unwrap();
    assert_eq!(cached[0]["identity"]["subscription"], "Google AI Pro");
    assert_eq!(cached[0]["identity"]["stale"], true);
    let history: String = engine
        .store
        .db
        .query_row(
            "SELECT payload FROM quota_history ORDER BY id DESC LIMIT 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&history).unwrap()["plan"],
        "Google AI Pro"
    );

    saved.identity = None;
    saved.plan = None;
    saved.updated_at += 1;
    engine.store.quota(&saved).unwrap();
    let raw: String = engine
        .store
        .db
        .query_row("SELECT payload FROM quotas", [], |r| r.get(0))
        .unwrap();
    assert!(
        serde_json::from_str::<Value>(&raw).unwrap()["identity"].is_null(),
        "unidentified refresh must not reuse another login's metadata"
    );
    assert_eq!(engine.store.settings().unwrap().sources[0].id, source.id);
}

#[test]
fn bound_account_does_not_accept_quota_without_a_confirmed_identity() {
    let (root, mut engine, _) = identity_fixture();
    let initial = engine.call("quotas.refresh", json!({})).unwrap();
    assert!(initial[0]["error"].is_null(), "{initial}");
    assert!(
        engine.store.settings().unwrap().accounts[0]
            .identity_key
            .is_some()
    );
    std::fs::write(
        root.path().join(".gemini/antigravity-oauth-token"),
        r#"{"auth_method":"consumer","id_token_email":"other@example.test","token":{"access_token":"other-private-access","expiry":"2099-01-01T00:00:00Z"}}"#,
    )
    .unwrap();
    std::fs::write(
        root.path().join("curl"),
        r#"#!/usr/bin/env python3
import json, sys
sys.stdin.read()
if sys.argv[-1].endswith('/userinfo'):
    print('{}')
    sys.exit(0)
if not sys.argv[-1].endswith(':retrieveUserQuotaSummary'): sys.exit(22)
print(json.dumps({'groups':[{'displayName':'Gemini','buckets':[{'remainingFraction':0.1,'window':'5h'}]}]}))
"#,
    )
    .unwrap();
    let failed = engine.call("quotas.refresh", json!({})).unwrap();
    assert!(failed[0]["error"].as_str().unwrap().contains("无法确认"));
    assert_eq!(failed[0]["windows"], initial[0]["windows"]);
    assert_eq!(failed[0]["identity"], initial[0]["identity"]);
    assert!(!failed.to_string().contains("other-private-access"));
}
