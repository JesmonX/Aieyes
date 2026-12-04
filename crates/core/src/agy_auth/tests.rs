use super::{files, local, store};
use crate::models::*;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
#[cfg(unix)]
use std::time::Duration;
use std::{fs, path::PathBuf};

fn make_jwt(sub: &str, email: &str) -> String {
    let header = URL_SAFE_NO_PAD.encode(r#"{"alg":"RS256","typ":"JWT"}"#);
    let payload = URL_SAFE_NO_PAD.encode(
        json!({
            "iss": "https://accounts.google.com",
            "sub": sub,
            "email": email,
            "email_verified": true,
        })
        .to_string(),
    );
    format!("{header}.{payload}.sig")
}

fn make_cred(sub: &str, email: &str, access: &str, refresh: &str) -> Value {
    json!({
        "auth_method": "consumer",
        "id_token": make_jwt(sub, email),
        "id_token_email": email,
        "token": {
            "access_token": access,
            "refresh_token": refresh,
            "token_type": "Bearer",
            "expiry": "2099-01-01T00:00:00Z"
        }
    })
}

fn temp_agy_home() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let base = dunce::canonicalize(dir.path()).unwrap();
    let agy_root = base.join(".gemini/antigravity-cli");
    fs::create_dir_all(&agy_root).unwrap();
    (dir, base, agy_root)
}

#[cfg(unix)]
fn write_mock_agy(dir: &std::path::Path, script_body: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let bin = dir.join("mock-agy");
    fs::write(&bin, script_body).unwrap();
    fs::set_permissions(&bin, fs::Permissions::from_mode(0o755)).unwrap();
    bin
}

#[cfg(unix)]
#[test]
fn end_to_end_enable_adopt_isolated_login_quota_switch_and_remove() {
    let (_tmp, base, agy_root) = temp_agy_home();
    let cred_a = make_cred(
        "sub-a",
        "alice@example.test",
        "ya29.alice-v1",
        "1//refresh-a",
    );
    let cred_b = make_cred("sub-b", "bob@example.test", "ya29.bob-v1", "1//refresh-b");
    let cred_b_json = serde_json::to_string(&cred_b).unwrap();

    // Seed active store with Account A (isolated file mode, never touches host Keychain).
    store::write_active(&agy_root, &cred_a).unwrap();

    // Mock `agy` binary supporting:
    //   --version
    //   usage --json  (checks AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true, mutates access_token to test writeback)
    //   (no args / login) -> waits for Google OAuth selection, then writes Account B into isolated $HOME
    let mock_script = format!(
        r#"#!/usr/bin/env python3
import json, os, pathlib, sys, time

args = sys.argv[1:]
if "--version" in args:
    print("antigravity-cli 1.5.24-test")
    sys.exit(0)

home = pathlib.Path(os.environ["HOME"])
tok_path = home / ".gemini" / "antigravity-cli" / "antigravity-oauth-token"

if "usage" in args and "--json" in args:
    assert os.environ.get("AGY_CLI_FORCE_FILE_TOKEN_STORAGE") == "true", "must force file storage"
    assert tok_path.is_file(), f"missing isolated token at {{tok_path}}"
    raw = json.loads(tok_path.read_text())
    # Simulate CLI token refresh during quota query.
    if raw["token"]["access_token"] == "ya29.bob-v1":
        raw["token"]["access_token"] = "ya29.bob-refreshed"
        tok_path.write_text(json.dumps(raw))
    print(json.dumps({{
        "status": "SUCCESS",
        "command": {{
            "name": "usage",
            "data": {{
                "groups": [
                    {{
                        "name": "Gemini Models",
                        "buckets": [
                            {{"id": "5h", "name": "5h", "window": "5h", "remainingFraction": 0.75, "resetTime": "2099-01-01T05:00:00Z"}}
                        ]
                    }}
                ]
            }}
        }}
    }}))
    sys.exit(0)

# The new CLI waits for Enter on the default Google OAuth option before showing its URL.
assert os.environ.get("AGY_CLI_FORCE_FILE_TOKEN_STORAGE") == "true"
print("Select login method:\n\x1b[36m> 1. Google OAuth\x1b[0m\n  2. API Key", flush=True)
assert input() == ""
print("Please visit: https://accounts.google.com/o/oauth2/auth?client_id=test&state=xyz", flush=True)
time.sleep(0.15)
tok_path.parent.mkdir(parents=True, exist_ok=True)
tok_path.write_text({cred_b_json:?})
time.sleep(0.5)
sys.exit(0)
"#
    );
    let mock_agy = write_mock_agy(&base, &mock_script);

    let mut engine = crate::Engine::open(&base.join("aieyes-data")).unwrap();
    engine
        .store
        .save_settings(&Settings {
            sources: vec![Source {
                id: "agy-src".into(),
                provider: "antigravity".into(),
                name: "Antigravity".into(),
                path: agy_root.to_string_lossy().into(),
                agy_binary: mock_agy.to_string_lossy().into(),
                enabled: true,
                ..Default::default()
            }],
            ..Default::default()
        })
        .unwrap();

    // 1. Enable multi-account vault on source.
    let enabled = engine
        .call("agyAuth.enable", json!({"sourceId": "agy-src"}))
        .unwrap();
    assert_eq!(enabled["enabled"], true);
    let settings = engine.store.settings().unwrap();
    let home_id = settings.sources[0]
        .agy_home_id
        .clone()
        .expect("agy_home_id set after enable");
    assert!(settings.sources[0].account_id.is_empty());

    // 2. Adopt active Account A.
    let adopted = engine
        .call("agyAuth.adopt", json!({"sourceId": "agy-src"}))
        .unwrap();
    let adopted_str = serde_json::to_string(&adopted).unwrap();
    assert!(
        !adopted_str.contains("ya29.alice-v1"),
        "access token must never leak in RPC"
    );
    assert!(
        !adopted_str.contains("1//refresh-a"),
        "refresh token must never leak in RPC"
    );
    let profile_a_id = adopted["profile"]["id"].as_str().unwrap().to_string();
    let account_a_id = adopted["accountId"].as_str().unwrap().to_string();
    assert_eq!(
        adopted["profile"]["identity"]["email"],
        "alice@example.test"
    );

    // 3. Isolated login for Account B — MUST NOT disturb active Account A!
    let login = engine
        .call("agyAuth.login.start", json!({"sourceId": "agy-src"}))
        .unwrap();
    let op_id = login["operationId"].as_str().unwrap().to_string();
    let mut final_login = Value::Null;
    for _ in 0..80 {
        let status = engine
            .call(
                "agyAuth.login.status",
                json!({"sourceId": "agy-src", "operationId": op_id}),
            )
            .unwrap();
        if matches!(
            status["status"].as_str(),
            Some("succeeded" | "failed" | "cancelled")
        ) {
            final_login = status;
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(
        final_login["status"], "succeeded",
        "isolated login failed: {final_login}"
    );
    let profile_b_id = final_login["result"]["profile"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let account_b_id = final_login["accountId"].as_str().unwrap().to_string();
    assert_ne!(profile_a_id, profile_b_id);
    assert_ne!(account_a_id, account_b_id);

    // Active credential MUST still be Account A!
    let active_after_login = store::read_active(&agy_root).unwrap().unwrap();
    assert!(files::same_owner(&active_after_login, &cred_a));

    // Verify zero secret leakage in SQLite settings.
    let saved_settings_json = serde_json::to_string(&engine.store.settings().unwrap()).unwrap();
    assert!(!saved_settings_json.contains("ya29."));
    assert!(!saved_settings_json.contains("1//refresh-"));

    // 4. Query quota for INACTIVE Account B -> verifies isolated HOME + token refresh writeback!
    let quota_b = engine
        .call(
            "agyAuth.quota",
            json!({"sourceId": "agy-src", "profileId": profile_b_id}),
        )
        .unwrap();
    assert_eq!(quota_b["command"]["name"], "usage");
    assert_eq!(
        quota_b["command"]["data"]["groups"][0]["name"],
        "Gemini Models"
    );
    // B's vault credential should now hold the refreshed access_token!
    let stored_b = files::read_profile_credential(&agy_root, &profile_b_id).unwrap();
    assert_eq!(stored_b["token"]["access_token"], "ya29.bob-refreshed");
    // Active store MUST STILL hold Account A untouched!
    let active_after_quota = store::read_active(&agy_root).unwrap().unwrap();
    assert!(files::same_owner(&active_after_quota, &cred_a));

    // 5. Reconcile & check accounts.targets: A is current, B is switchable (canSwitch=true).
    engine
        .call(
            "agyAuth.reconcile",
            json!({"sourceId": "agy-src", "accountId": account_b_id}),
        )
        .unwrap();
    let targets = engine
        .call(
            "accounts.targets",
            json!({"accountKey": format!("antigravity:{account_b_id}")}),
        )
        .unwrap();
    assert_eq!(targets[0]["provider"], "antigravity");
    assert_eq!(targets[0]["current"], false);
    assert_eq!(targets[0]["credential"], true);
    assert_eq!(targets[0]["canSwitch"], true);
    assert_eq!(targets[0]["profileId"], format!("{home_id}:{profile_b_id}"));

    // 6. Simulate Account A refreshing its active token before switch -> verify pre-switch writeback!
    let cred_a_fresh = make_cred(
        "sub-a",
        "alice@example.test",
        "ya29.alice-fresh",
        "1//refresh-a",
    );
    store::write_active(&agy_root, &cred_a_fresh).unwrap();
    let epoch_before = files::query_epoch(&agy_root).ok();

    // 7. 2-phase switch A -> B (fastSwitch=true, no running processes).
    let prepared = engine
        .call(
            "agyAuth.switch.prepare",
            json!({"sourceId": "agy-src", "profileId": profile_b_id}),
        )
        .unwrap();
    assert_eq!(prepared["status"], "prepared");
    assert_eq!(prepared["fastSwitch"], true);
    let switch_op = prepared["operationId"].as_str().unwrap().to_string();

    let committed = engine
        .call(
            "agyAuth.switch.commit",
            json!({"sourceId": "agy-src", "operationId": switch_op, "closeProcesses": true}),
        )
        .unwrap();
    assert_eq!(committed["status"], "succeeded");
    assert_ne!(files::query_epoch(&agy_root).ok(), epoch_before);

    // Active store MUST now be Account B (with its refreshed token)!
    let active_after_switch = store::read_active(&agy_root).unwrap().unwrap();
    assert!(files::same_owner(&active_after_switch, &cred_b));
    assert_eq!(
        active_after_switch["token"]["access_token"],
        "ya29.bob-refreshed"
    );
    // Account A's vault MUST have received the pre-switch fresh token writeback!
    let stored_a_after = files::read_profile_credential(&agy_root, &profile_a_id).unwrap();
    assert_eq!(stored_a_after["token"]["access_token"], "ya29.alice-fresh");

    // 8. profiles.remove rejects removing active profile B, succeeds removing inactive profile A.
    let err = engine
        .call(
            "agyAuth.profiles.remove",
            json!({"sourceId": "agy-src", "profileId": profile_b_id}),
        )
        .unwrap_err()
        .to_string();
    assert_eq!(err, "不能移除日常使用中的账户，请先切换");

    let removed = engine
        .call(
            "agyAuth.profiles.remove",
            json!({"sourceId": "agy-src", "profileId": profile_a_id}),
        )
        .unwrap();
    assert_eq!(removed["removed"], true);
    let list = engine
        .call("agyAuth.profiles.list", json!({"sourceId": "agy-src"}))
        .unwrap();
    assert_eq!(list["profiles"].as_array().unwrap().len(), 1);
    assert_eq!(list["profiles"][0]["id"], profile_b_id);
    assert_eq!(list["profiles"][0]["current"], true);
}

#[test]
fn external_unknown_login_is_auto_backed_up_before_switch_and_non_consumer_rejected() {
    let (_tmp, base, agy_root) = temp_agy_home();
    let loc = local::Location {
        path: agy_root.to_string_lossy().into(),
        binary: "agy".into(),
        proxy: ProxyConfig::default(),
        pre_command: String::new(),
        shell: String::new(),
    };

    local::call(&loc, "enable", &json!({}), &[]).unwrap();

    // Adopt Account A.
    let cred_a = make_cred("sub-a", "alice@example.test", "ya29.a", "1//a");
    store::write_active(&agy_root, &cred_a).unwrap();
    let adopted = local::call(&loc, "adopt", &json!({}), &[]).unwrap();
    let profile_a = adopted["profile"]["id"].as_str().unwrap().to_string();

    // User externally signs into unknown Account C directly in active store.
    let cred_c = make_cred("sub-c", "carol@example.test", "ya29.c", "1//c");
    store::write_active(&agy_root, &cred_c).unwrap();

    // Switch back to A -> C MUST be automatically backed up into the vault before overwriting!
    let prep = local::call(
        &loc,
        "switch.prepare",
        &json!({"profileId": profile_a}),
        &[],
    )
    .unwrap();
    let commit = local::call(
        &loc,
        "switch.commit",
        &json!({"operationId": prep["operationId"], "closeProcesses": true}),
        &[],
    )
    .unwrap();
    assert_eq!(commit["status"], "succeeded");
    let listed = local::call(&loc, "profiles.list", &json!({}), &[]).unwrap();
    let emails: Vec<&str> = listed["profiles"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|p| p["identity"]["email"].as_str())
        .collect();
    assert!(emails.contains(&"alice@example.test"));
    assert!(
        emails.contains(&"carol@example.test"),
        "external account C must be auto-backed up: {emails:?}"
    );

    // Non-consumer auth_method written externally must be rejected cleanly on adopt.
    files::atomic(
        &store::primary_token_file(&agy_root),
        &json!({"auth_method": "adc", "token": {"access_token": "ya29.adc", "refresh_token": "1//adc"}}),
    )
    .unwrap();
    let err = local::call(&loc, "adopt", &json!({}), &[])
        .unwrap_err()
        .to_string();
    assert_eq!(
        err,
        "此登录方式暂不支持多账号切换，目前仅支持个人 Google 账户"
    );
    let _ = base;
}

#[test]
fn enable_preserves_existing_saved_profiles_for_known_accounts() {
    let (_tmp, base, agy_root) = temp_agy_home();
    let loc = local::Location {
        path: agy_root.to_string_lossy().into(),
        binary: "agy".into(),
        proxy: ProxyConfig::default(),
        pre_command: String::new(),
        shell: String::new(),
    };
    let enabled = local::call(&loc, "enable", &json!({}), &[]).unwrap();
    let home_id = enabled["homeId"].as_str().unwrap().to_string();

    let cred_a = make_cred("sub-a", "alice@example.test", "ya29.a", "1//a");
    let cred_b = make_cred("sub-b", "bob@example.test", "ya29.b", "1//b");
    let id_a = files::jwt_identity(&cred_a).unwrap();
    let id_b = files::jwt_identity(&cred_b).unwrap();
    let prof_a = files::save_profile(
        &agy_root,
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "",
        id_a.clone(),
        &cred_a,
    )
    .unwrap();
    let prof_b = files::save_profile(
        &agy_root,
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        "",
        id_b.clone(),
        &cred_b,
    )
    .unwrap();
    store::write_active(&agy_root, &cred_b).unwrap();

    let mut engine = crate::Engine::open(&base.join("aieyes-data")).unwrap();
    engine
        .store
        .save_settings(&Settings {
            sources: vec![Source {
                id: "local-agy".into(),
                provider: "antigravity".into(),
                name: "Antigravity".into(),
                path: agy_root.to_string_lossy().into(),
                account_id: "legacy-a".into(),
                enabled: true,
                ..Default::default()
            }],
            accounts: vec![
                Account {
                    id: "legacy-a".into(),
                    name: "alice@example.test".into(),
                    provider: "antigravity".into(),
                    identity_key: Some(id_a.key),
                    ..Default::default()
                },
                Account {
                    id: "scan-b".into(),
                    name: "bob@example.test".into(),
                    provider: "antigravity".into(),
                    identity_key: Some(id_b.key),
                    ..Default::default()
                },
            ],
            ..Default::default()
        })
        .unwrap();

    engine
        .call("agyAuth.enable", json!({"sourceId": "local-agy"}))
        .unwrap();
    let saved = engine.store.settings().unwrap();
    assert_eq!(
        saved.sources[0].agy_home_id.as_deref(),
        Some(home_id.as_str())
    );
    assert!(saved.sources[0].account_id.is_empty());
    assert!(saved.accounts[0].uses_source(&saved.sources[0]));
    assert!(saved.accounts[1].uses_source(&saved.sources[0]));
    assert!(saved.accounts[0].has_profile(&format!("{home_id}:{}", prof_a.id)));
    assert!(saved.accounts[1].has_profile(&format!("{home_id}:{}", prof_b.id)));
}
