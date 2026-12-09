//! Temporary Google access tokens for identity/quota reads. No credential-store writes.
use super::{files, local::Location};
use crate::{models::now, network, process, ssh};
use anyhow::{Context, Result, ensure};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::Read,
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};

const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
pub(super) const AUTH_EXPIRED_ERROR: &str = "Antigravity 登录已失效，请重新登录";
const INVALID_RESPONSE: &str = "Antigravity 凭据续期响应格式不支持";
const MAX_CACHE_ENTRIES: usize = 64;

#[derive(Deserialize)]
struct Client {
    client_id: String,
    client_secret: String,
}

fn clients() -> &'static [Client] {
    static CLIENTS: OnceLock<Vec<Client>> = OnceLock::new();
    CLIENTS.get_or_init(|| {
        // Installed-app OAuth configurations are public, shared client identifiers;
        // these are not a user's credentials. See the source links in the docs.
        serde_json::from_str(include_str!("../../assets/antigravity-oauth-clients.json"))
            .expect("bundled Antigravity OAuth clients")
    })
}

#[derive(Default)]
struct CachedToken {
    token: String,
    expires_at: i64,
    client: Option<usize>,
}

type Slot = Arc<Mutex<CachedToken>>;
static CACHE: OnceLock<Mutex<HashMap<String, Slot>>> = OnceLock::new();

fn cache_slot(loc: &Location, credential: &Value) -> Result<Slot> {
    let key = crate::models::hash(
        &json!([credential, loc.path, loc.proxy, loc.pre_command, loc.shell]).to_string(),
    );
    let mut cache = CACHE
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| anyhow::anyhow!("Antigravity 凭据续期暂不可用"))?;
    if let Some(slot) = cache.get(&key) {
        return Ok(slot.clone());
    }
    if cache.len() >= MAX_CACHE_ENTRIES {
        cache.retain(|_, slot| {
            slot.try_lock()
                .is_ok_and(|entry| entry.expires_at > now() + 60)
        });
        if cache.len() >= MAX_CACHE_ENTRIES {
            cache.clear();
        }
    }
    let slot = Arc::new(Mutex::new(CachedToken::default()));
    cache.insert(key, slot.clone());
    Ok(slot)
}

pub(super) fn has_refresh_token(credential: &Value) -> bool {
    credential["token"]["refresh_token"]
        .as_str()
        .is_some_and(|s| !s.is_empty())
}

fn valid_token(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= 4096
        && token.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'~' | b'+' | b'/' | b'=' | b'-')
        })
}

fn client_order(credential: &Value, preferred: Option<usize>) -> Vec<usize> {
    let explicit = credential["client_id"]
        .as_str()
        .or_else(|| credential["token"]["client_id"].as_str());
    let claims = credential["id_token"]
        .as_str()
        .filter(|s| s.len() <= 64 * 1024)
        .and_then(|s| s.split('.').nth(1))
        .and_then(|s| URL_SAFE_NO_PAD.decode(s.trim_end_matches('=')).ok())
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok());
    let audience = explicit.or_else(|| claims.as_ref()?.get("aud")?.as_str());
    if let Some(index) = clients()
        .iter()
        .position(|c| Some(c.client_id.as_str()) == audience)
    {
        return vec![index];
    }
    let mut order = Vec::new();
    if let Some(index) = preferred.filter(|i| *i < clients().len()) {
        order.push(index);
    }
    for index in 0..clients().len() {
        if !order.contains(&index) {
            order.push(index);
        }
    }
    order
}

pub(crate) fn access_token(loc: &Location, credential: &Value) -> Result<String> {
    access_token_inner(loc, credential, false)
}

pub(super) fn renew_access_token(loc: &Location, credential: &Value) -> Result<String> {
    access_token_inner(loc, credential, true)
}

fn access_token_inner(loc: &Location, credential: &Value, force: bool) -> Result<String> {
    files::ensure_consumer_auth(credential)?;
    let original = files::access_token(credential);
    if !has_refresh_token(credential) {
        return if force {
            anyhow::bail!(AUTH_EXPIRED_ERROR)
        } else {
            original.map(str::to_owned)
        };
    }
    if let Err(ref error) = original
        && error.to_string().contains("有效期无法确认")
    {
        anyhow::bail!("Antigravity 登录有效期无法确认");
    }
    let slot = cache_slot(loc, credential)?;
    // One refresh per credential at a time; other accounts use independent slots.
    let mut cached = slot
        .lock()
        .map_err(|_| anyhow::anyhow!("Antigravity 凭据续期暂不可用"))?;
    if !force {
        if cached.expires_at > now() + 60 && !cached.token.is_empty() {
            return Ok(cached.token.clone());
        }
        if let Ok(token) = original {
            return Ok(token.to_owned());
        }
    }
    cached.token.clear();
    cached.expires_at = 0;
    let refresh = credential["token"]["refresh_token"].as_str().unwrap_or("");
    ensure!(valid_token(refresh), "Antigravity 续期凭据格式不支持");
    for index in client_order(credential, cached.client) {
        if let Some((token, expires_at)) = exchange(loc, refresh, &clients()[index])? {
            cached.token = token.clone();
            cached.expires_at = expires_at;
            cached.client = Some(index);
            return Ok(token);
        }
    }
    anyhow::bail!(AUTH_EXPIRED_ERROR)
}

fn exchange(loc: &Location, refresh: &str, client: &Client) -> Result<Option<(String, i64)>> {
    let form = [
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh),
        ("client_id", client.client_id.as_str()),
        ("client_secret", client.client_secret.as_str()),
    ];
    let (status, bytes) = if loc.pre_command.trim().is_empty() {
        let mut response = network::client_with_policy(
            &loc.proxy,
            network::ClientPolicy {
                redirects: 0,
                https_only: true,
                connect_timeout: Duration::from_secs(5),
                timeout: Duration::from_secs(10),
                ..Default::default()
            },
        )?
        .post(TOKEN_URL)
        .form(&form)
        .timeout(Duration::from_secs(10))
        .send()
        .map_err(|e| {
            anyhow::anyhow!(if e.is_timeout() {
                "Antigravity 查询超时，请检查网络与代理"
            } else {
                "Antigravity 网络连接失败，请检查代理、DNS 与证书"
            })
        })?;
        let status = response.status().as_u16();
        let mut bytes = Vec::new();
        (&mut response)
            .take(files::LIMIT as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| anyhow::anyhow!(INVALID_RESPONSE))?;
        (status, bytes)
    } else {
        let body: String = reqwest::Url::parse(TOKEN_URL)?
            .query_pairs_mut()
            .extend_pairs(form)
            .finish()
            .query()
            .unwrap_or("")
            .into();
        let config = format!(
            "header = \"Content-Type: application/x-www-form-urlencoded\"\ndata = {}\n",
            serde_json::to_string(&body)?
        );
        let mut cmd = process::cli_command_with_pre_command(
            "curl",
            &[
                "-q",
                "--silent",
                "--proto",
                "=https",
                "--connect-timeout",
                "5",
                "--max-time",
                "10",
                "--max-filesize",
                &files::LIMIT.to_string(),
                "--write-out",
                "\n%{http_code}",
                "--config",
                "-",
                TOKEN_URL,
            ],
            &loc.pre_command,
            if loc.shell.is_empty() {
                ssh::DEFAULT_SHELL
            } else {
                &loc.shell
            },
        );
        network::apply_env(&mut cmd, &loc.proxy);
        cmd.current_dir(std::env::temp_dir());
        let raw = process::run(cmd, config.into_bytes(), Duration::from_secs(12))
            .map_err(|_| anyhow::anyhow!("Antigravity 网络连接失败，请检查代理、DNS 与证书"))?;
        let split = raw
            .iter()
            .rposition(|b| *b == b'\n')
            .context(INVALID_RESPONSE)?;
        let status = std::str::from_utf8(&raw[split + 1..])
            .ok()
            .and_then(|s| s.trim().parse::<u16>().ok())
            .context(INVALID_RESPONSE)?;
        (status, raw[..split].to_vec())
    };
    parse_response(status, &bytes)
}

fn parse_response(status: u16, bytes: &[u8]) -> Result<Option<(String, i64)>> {
    ensure!(bytes.len() <= files::LIMIT, INVALID_RESPONSE);
    if status == 429 {
        anyhow::bail!("Antigravity 查询过于频繁，请稍后重试");
    }
    if !(200..300).contains(&status) {
        let error = serde_json::from_slice::<Value>(bytes).ok();
        if matches!(status, 400 | 401 | 403)
            && error
                .as_ref()
                .and_then(|v| v["error"].as_str())
                .is_some_and(|s| {
                    matches!(
                        s,
                        "invalid_grant" | "invalid_client" | "unauthorized_client"
                    )
                })
        {
            return Ok(None);
        }
        anyhow::bail!("Antigravity 服务暂不可用，请稍后重试");
    }
    let value: Value =
        serde_json::from_slice(bytes).map_err(|_| anyhow::anyhow!(INVALID_RESPONSE))?;
    let token = value["access_token"].as_str().context(INVALID_RESPONSE)?;
    let expires_in = value["expires_in"].as_i64().context(INVALID_RESPONSE)?;
    ensure!(
        valid_token(token)
            && (61..=86400).contains(&expires_in)
            && value["token_type"]
                .as_str()
                .is_none_or(|s| s.eq_ignore_ascii_case("bearer")),
        INVALID_RESPONSE
    );
    Ok(Some((token.to_owned(), now() + expires_in)))
}

/// Embed the same public client configuration/helper in standalone SSH scripts.
pub(crate) fn script(source: &str) -> Vec<u8> {
    source
        .replace(
            "__AIEYES_AGY_OAUTH_HELPER__",
            include_str!("../../../../scripts/agy_oauth.py").trim(),
        )
        .replace(
            "__AIEYES_AGY_MODEL_QUOTA_HELPER__",
            include_str!("../../../../scripts/agy_model_quota.py").trim(),
        )
        .replace(
            "__AIEYES_AGY_OAUTH_CLIENTS__",
            include_str!("../../assets/antigravity-oauth-clients.json").trim(),
        )
        .into_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn native_identity_and_quota_renew_in_memory_and_reject_account_changes() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap().join("store");
        std::fs::create_dir(&root).unwrap();
        let credential = json!({"auth_method":"consumer","token":{
            "access_token":"private-old-access","refresh_token":"private-refresh",
            "expiry":"2001-01-01T00:00:00Z"}});
        let path = super::super::store::primary_token_file(&root);
        let original = credential.to_string();
        std::fs::write(&path, &original).unwrap();
        let curl = dir.path().join("curl");
        std::fs::write(&curl, r#"#!/usr/bin/env python3
import json,pathlib,sys,urllib.parse
root=pathlib.Path(__file__).parent
config=sys.stdin.read()
url=sys.argv[-1]
status=200
if url=='https://oauth2.googleapis.com/token':
    assert 'private-refresh' not in str(sys.argv)
    body=json.loads(next(line[7:] for line in config.splitlines() if line.startswith('data = ')))
    assert urllib.parse.parse_qs(body)['refresh_token']==['private-refresh']
    with (root/'refresh-count').open('a') as f: f.write('refresh\n')
    value={'access_token':'temporary-access','expires_in':3600,'token_type':'Bearer','refresh_token':'never-save'}
elif 'Bearer temporary-access' not in config:
    status=401
    value={'private':'never-return'}
elif url.endswith('/userinfo'):
    value={'id':'native-subject','email':'native@example.test','verified_email':True}
elif url.endswith('fetchLicenses'):
    value={'licenses':[{'tierDisplayName':'Google AI Pro'}]}
elif url.endswith('retrieveUserQuotaSummary'):
    value={'groups':[{'displayName':'Claude and GPT models','buckets':[{'window':'5h','remainingFraction':0.7}]}]}
    if (root/'change-account').exists():
        path=root/'store'/'antigravity-oauth-token'
        current=json.loads(path.read_text())
        current['token']['access_token']='another-access'
        current['token']['refresh_token']='another-grant'
        path.write_text(json.dumps(current))
elif url.endswith('loadCodeAssist'):
    value={'cloudaicompanionProject':'hub-project'}
elif url.endswith('fetchAvailableModels'):
    assert url.startswith('https://daily-cloudcode-pa.googleapis.com/')
    assert 'hub-project' in config
    value={'models':{'gemini-3-flash':{'quotaInfo':{'remainingFraction':0.029,'resetTime':'2026-12-13T04:39:09Z'}}}}
    if (root/'model-unavailable').exists():
        status=503
        value={'private':'never-return'}
else:
    value={}
print(json.dumps(value))
print(status,end='')
"#).unwrap();
        std::fs::set_permissions(&curl, std::fs::Permissions::from_mode(0o700)).unwrap();
        let cli = dir.path().join("agy-fixture");
        std::fs::write(
            &cli,
            format!(
                "#!/bin/sh\ntouch {}\n",
                process::quote(&dir.path().join("cli-started").to_string_lossy())
            ),
        )
        .unwrap();
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o700)).unwrap();
        let loc = Location {
            path: root.to_string_lossy().into_owned(),
            binary: cli.to_string_lossy().into_owned(),
            proxy: Default::default(),
            pre_command: format!(
                "export PATH={}:$PATH",
                process::quote(&dir.path().to_string_lossy())
            ),
            shell: String::new(),
        };
        let identity = super::super::local::resolve_identity(&loc, &credential, true).unwrap();
        assert_eq!(identity.email, "native@example.test");
        let quota = super::super::local::query_active_quota(&loc, &root, &credential).unwrap();
        let groups = quota["command"]["data"]["groups"].as_array().unwrap();
        assert_eq!(groups[0]["name"], "Claude and GPT models");
        assert_eq!(groups[0]["buckets"][0]["remaining_fraction"], 0.7);
        assert_eq!(groups[1]["name"], "Gemini Models");
        assert_eq!(groups[1]["buckets"][0]["remaining_fraction"], 0.029);
        assert_eq!(groups[1]["buckets"][0]["window"], "model");
        assert_eq!(
            groups[1]["buckets"][0]["reset_time"],
            "2026-12-13T04:39:09Z"
        );
        assert!(quota["metadataError"].is_null());
        assert!(!quota.to_string().contains("temporary-access"));
        assert!(!quota.to_string().contains("private-refresh"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        assert!(!dir.path().join("cli-started").exists());
        assert_eq!(
            std::fs::read_to_string(dir.path().join("refresh-count"))
                .unwrap()
                .lines()
                .count(),
            1
        );
        std::fs::write(dir.path().join("model-unavailable"), "").unwrap();
        let partial = super::super::local::query_active_quota(&loc, &root, &credential).unwrap();
        assert_eq!(
            partial["command"]["data"]["groups"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(partial["command"]["data"]["groups"][0], groups[0]);
        assert!(
            partial["metadataError"]
                .as_str()
                .unwrap()
                .contains("Gemini")
        );
        assert!(!partial.to_string().contains("never-return"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        std::fs::remove_file(dir.path().join("model-unavailable")).unwrap();
        std::fs::write(dir.path().join("change-account"), "").unwrap();
        assert!(
            super::super::local::query_active_quota(&loc, &root, &credential)
                .unwrap_err()
                .to_string()
                .contains("账户已变化")
        );
        std::fs::remove_file(dir.path().join("change-account")).unwrap();
        // A server-rejected access token with a future local expiry also renews once.
        let mut live = credential.clone();
        live["token"]["expiry"] = json!("2099-01-01T00:00:00Z");
        std::fs::write(&path, live.to_string()).unwrap();
        let user =
            super::super::local::request_json(&loc, &live, super::super::local::USERINFO_URL, None)
                .unwrap();
        assert_eq!(user["email"], "native@example.test");
        assert_eq!(
            std::fs::read_to_string(dir.path().join("refresh-count"))
                .unwrap()
                .lines()
                .count(),
            2
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), live.to_string());
    }

    #[test]
    fn refresh_response_projects_only_temporary_access_and_expiry() {
        let raw = br#"{"access_token":"temporary-access","expires_in":3600,"token_type":"Bearer","refresh_token":"never-persist","id_token":"never-persist"}"#;
        let (token, expires_at) = parse_response(200, raw).unwrap().unwrap();
        assert_eq!(token, "temporary-access");
        assert!(expires_at > now() + 3500);
        assert!(
            parse_response(
                400,
                br#"{"error":"invalid_grant","error_description":"private"}"#
            )
            .unwrap()
            .is_none()
        );
        assert!(
            !parse_response(500, b"private response")
                .unwrap_err()
                .to_string()
                .contains("private")
        );
        for raw in [
            br#"{"access_token":"bad\ntoken","expires_in":3600}"#.as_slice(),
            br#"{"access_token":"good","expires_in":30}"#.as_slice(),
            br#"{"access_token":"good","expires_in":3600,"token_type":"Basic"}"#.as_slice(),
        ] {
            assert!(parse_response(200, raw).is_err());
        }
    }
}
