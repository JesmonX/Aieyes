//! Antigravity multi-account vault files, identity parsing, and cross-process locks.
use crate::{
    codex_auth::files as shared,
    models::{hash, now},
};
use anyhow::{Context, Result, ensure};
use base64::{
    Engine as _,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use chrono::DateTime;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub const LIMIT: usize = 1024 * 1024;
pub const GO_KEYRING_B64_PREFIX: &str = "go-keyring-base64:";

pub use shared::{
    WAKE_LOCK_WAIT, advance_query_epoch, atomic, check_query_epoch, id, lock, lock_named,
    lock_patient, lock_wait, new_id, private_dir, query_epoch, query_lock, read, revision, safe,
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub key: String,
    pub email: String,
    #[serde(default)]
    pub plan: String,
    #[serde(default = "default_auth_method")]
    pub auth_method: String,
}

fn default_auth_method() -> String {
    "consumer".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub identity: Identity,
    pub updated_at: i64,
}

/// Normalize an Antigravity source path to its CLI root (`~/.gemini/antigravity-cli`).
pub fn home_path(path: &str) -> String {
    let trimmed = path.trim().trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return crate::contracts::provider("antigravity")
            .map(|p| p.default_path.into())
            .unwrap_or_else(|| "~/.gemini/antigravity-cli".into());
    }
    for (index, _) in trimmed.match_indices(['/', '\\']).rev() {
        let tail = &trimmed[index + 1..];
        let component = tail.split(['/', '\\']).next().unwrap_or("");
        if component == "conversations" {
            return trimmed[..index.max(1)].into();
        }
    }
    if trimmed.ends_with(".db")
        && let Some(index) = trimmed.rfind(['/', '\\'])
    {
        let parent = &trimmed[..index.max(1)];
        return home_path(parent);
    }
    trimmed.into()
}

pub fn decode_keyring_blob(raw: &[u8]) -> Result<Value> {
    ensure!(raw.len() <= LIMIT, "凭据格式无法识别");
    let utf16_owned;
    let text = if raw.len() >= 2
        && raw.len().is_multiple_of(2)
        && raw[1] == 0
        && matches!(raw[0], b'{' | b'g' | b' ' | b'\t' | b'\r' | b'\n')
    {
        let units: Vec<u16> = raw
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&c| u16::from_le_bytes(c))
            .collect();
        utf16_owned =
            String::from_utf16(&units).map_err(|_| anyhow::anyhow!("凭据格式无法识别"))?;
        utf16_owned.trim_matches(|c: char| c.is_whitespace() || c == '\0')
    } else {
        std::str::from_utf8(raw)
            .map_err(|_| anyhow::anyhow!("凭据格式无法识别"))?
            .trim_matches(|c: char| c.is_whitespace() || c == '\0')
    };
    ensure!(!text.is_empty(), "凭据为空");
    let decoded = if let Some(b64) = text.strip_prefix(GO_KEYRING_B64_PREFIX) {
        STANDARD
            .decode(b64.trim())
            .map_err(|_| anyhow::anyhow!("凭据格式无法识别"))?
    } else {
        text.as_bytes().to_vec()
    };
    let value: Value =
        serde_json::from_slice(&decoded).map_err(|_| anyhow::anyhow!("凭据格式无法识别"))?;
    ensure!(value.is_object(), "凭据格式无法识别");
    Ok(value)
}

pub fn encode_keyring_blob(value: &Value) -> Result<String> {
    ensure!(value.is_object(), "凭据格式无效");
    let bytes = serde_json::to_vec(value)?;
    ensure!(bytes.len() <= LIMIT, "凭据过大");
    Ok(format!("{GO_KEYRING_B64_PREFIX}{}", STANDARD.encode(bytes)))
}

pub fn is_consumer_auth(credential: &Value) -> bool {
    matches!(
        credential.get("auth_method").and_then(Value::as_str),
        None | Some("") | Some("consumer")
    )
}

pub fn ensure_consumer_auth(credential: &Value) -> Result<()> {
    ensure!(
        is_consumer_auth(credential),
        "此登录方式暂不支持多账号切换，目前仅支持个人 Google 账户"
    );
    Ok(())
}

pub fn jwt_identity(credential: &Value) -> Option<Identity> {
    if !is_consumer_auth(credential) {
        return None;
    }
    let token = credential.get("id_token")?.as_str()?;
    let mut parts = token.split('.');
    let _header = parts.next()?;
    let payload = parts.next()?;
    let _sig = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    let decoded = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    let claims: Value = serde_json::from_slice(&decoded).ok()?;
    let iss = claims.get("iss")?.as_str()?;
    if !matches!(iss, "accounts.google.com" | "https://accounts.google.com") {
        return None;
    }
    let verified = claims.get("email_verified")?;
    if verified != &json!(true) && verified != &json!("true") {
        return None;
    }
    let sub = claims.get("sub")?.as_str()?;
    let email = claims.get("email")?.as_str()?;
    if sub.is_empty() || sub.len() > 255 || !valid_email(email) {
        return None;
    }
    Some(Identity {
        key: format!("google:{}", hash(sub)),
        email: email.into(),
        plan: String::new(),
        auth_method: "consumer".into(),
    })
}

pub fn valid_email(email: &str) -> bool {
    let mut parts = email.split('@');
    let Some(local) = parts.next() else {
        return false;
    };
    let Some(domain) = parts.next() else {
        return false;
    };
    if parts.next().is_some()
        || local.is_empty()
        || domain.is_empty()
        || local.len() > 254
        || domain.len() > 254
    {
        return false;
    }
    !email.chars().any(|c| c.is_whitespace() || c.is_control())
}

pub fn expiry_timestamp(raw: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|dt| dt.timestamp())
}

pub fn access_token(credential: &Value) -> Result<&str> {
    ensure_consumer_auth(credential)?;
    if let Some(expiry) = credential["token"]["expiry"].as_str()
        && !expiry.is_empty()
    {
        let expires = expiry_timestamp(expiry).context("Antigravity 登录有效期无法确认")?;
        ensure!(expires > now() + 60, "Antigravity 访问凭据已过期");
    }
    let token = credential["token"]["access_token"].as_str().unwrap_or("");
    ensure!(
        !token.is_empty()
            && token.bytes().all(|b| {
                b.is_ascii_alphanumeric()
                    || matches!(b, b'.' | b'_' | b'~' | b'+' | b'/' | b'=' | b'-')
            }),
        "现有登录缺少有效访问凭据"
    );
    Ok(token)
}

pub fn has_usable_credential(credential: &Value) -> bool {
    if !is_consumer_auth(credential) {
        return false;
    }
    let refresh = credential["token"]["refresh_token"]
        .as_str()
        .is_some_and(|s| !s.trim().is_empty());
    refresh || access_token(credential).is_ok()
}

fn ct_eq(left: &str, right: &str) -> bool {
    let (a, b) = (left.as_bytes(), right.as_bytes());
    if a.is_empty() || a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn same_owner(left: &Value, right: &Value) -> bool {
    if let (Some(a), Some(b)) = (jwt_identity(left), jwt_identity(right)) {
        return a.key == b.key;
    }
    for field in ["access_token", "refresh_token"] {
        let a = left["token"][field].as_str().unwrap_or("");
        let b = right["token"][field].as_str().unwrap_or("");
        if ct_eq(a, b) {
            return true;
        }
    }
    false
}

pub fn freshest(credentials: Vec<Value>) -> Option<Value> {
    credentials.into_iter().max_by_key(|cred| {
        let valid = access_token(cred).is_ok();
        let exp = cred["token"]["expiry"]
            .as_str()
            .and_then(expiry_timestamp)
            .unwrap_or(0);
        let has_refresh = cred["token"]["refresh_token"]
            .as_str()
            .is_some_and(|s| !s.is_empty());
        (valid, exp, has_refresh)
    })
}

pub fn profile_path(root: &Path, profile_id: &str) -> Result<PathBuf> {
    let dir = root.join(".aieyes/accounts").join(id(profile_id)?);
    safe(&dir)?;
    Ok(dir)
}

pub fn runtime_path(root: &Path, profile_id: &str, kind: &str) -> Result<PathBuf> {
    let dir = root
        .join(".aieyes/runtime")
        .join(id(profile_id)?)
        .join(id(kind)?);
    private_dir(&dir)?;
    Ok(dir)
}

pub fn profiles(root: &Path) -> Result<Vec<Profile>> {
    let base = root.join(".aieyes/accounts");
    if !base.exists() {
        return Ok(vec![]);
    }
    safe(&base)?;
    let mut result = Vec::new();
    for entry in fs::read_dir(base)? {
        let path = entry?.path();
        if path.is_dir() && path.join("metadata.json").exists() {
            let p: Profile = serde_json::from_value(read(&path.join("metadata.json"))?)
                .context("Antigravity 账户档案损坏")?;
            id(&p.id)?;
            result.push(p);
        }
    }
    result.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
    Ok(result)
}

pub fn profile(root: &Path, profile_id: &str) -> Result<Profile> {
    let path = profile_path(root, profile_id)?.join("metadata.json");
    let p: Profile = serde_json::from_value(read(&path)?).context("账户档案不存在")?;
    ensure!(p.id == profile_id, "账户档案标识不匹配");
    Ok(p)
}

pub fn read_profile_credential(root: &Path, profile_id: &str) -> Result<Value> {
    let path = profile_path(root, profile_id)?.join("credential.json");
    let value = read(&path)?;
    ensure!(value.is_object(), "已保存凭据格式无效");
    Ok(value)
}

pub fn save_profile(
    root: &Path,
    profile_id: &str,
    name: &str,
    identity: Identity,
    credential: &Value,
) -> Result<Profile> {
    ensure_consumer_auth(credential)?;
    let dir = profile_path(root, profile_id)?;
    private_dir(&dir)?;
    let label = name.trim();
    let p = Profile {
        id: id(profile_id)?.into(),
        name: if label.is_empty() {
            identity.email.clone()
        } else {
            label.into()
        },
        identity,
        updated_at: now(),
    };
    atomic(&dir.join("credential.json"), credential)?;
    atomic(&dir.join("metadata.json"), &serde_json::to_value(&p)?)?;
    Ok(p)
}

/// Update only the credential bytes of an existing profile (e.g. token refresh writeback).
pub fn update_profile_credential(root: &Path, profile_id: &str, credential: &Value) -> Result<()> {
    ensure_consumer_auth(credential)?;
    let dir = profile_path(root, profile_id)?;
    private_dir(&dir)?;
    atomic(&dir.join("credential.json"), credential)
}

/// Read the latest `credential.json` or active credential and return its opaque revision hash.
pub fn credential_revision(credential: &Value) -> String {
    revision(credential)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keyring_blob_roundtrip_preserves_unknown_fields() {
        let original = json!({
            "auth_method": "consumer",
            "id_token_email": "alice@example.test",
            "custom_future_field": {"nested": [1, 2, 3]},
            "token": {
                "access_token": "ya29.test",
                "refresh_token": "1//refresh-test",
                "token_type": "Bearer",
                "expiry": "2099-01-01T00:00:00Z"
            }
        });
        let encoded = encode_keyring_blob(&original).unwrap();
        assert!(encoded.starts_with(GO_KEYRING_B64_PREFIX));
        assert!(!encoded.contains('\n') && !encoded.contains(' '));
        let decoded = decode_keyring_blob(encoded.as_bytes()).unwrap();
        assert_eq!(decoded, original);

        // Windows Credential Manager raw UTF-8 JSON (with optional trailing NUL) and UTF-16LE.
        let mut raw_nul = serde_json::to_vec(&original).unwrap();
        raw_nul.push(0);
        assert_eq!(decode_keyring_blob(&raw_nul).unwrap(), original);
        let utf16: Vec<u8> = serde_json::to_string(&original)
            .unwrap()
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        assert_eq!(decode_keyring_blob(&utf16).unwrap(), original);
    }

    #[test]
    fn same_owner_matches_on_rotated_access_token_via_refresh_token() {
        let old = json!({
            "auth_method": "consumer",
            "token": {"access_token": "ya29.old", "refresh_token": "1//shared"}
        });
        let refreshed = json!({
            "auth_method": "consumer",
            "token": {"access_token": "ya29.new", "refresh_token": "1//shared"}
        });
        let other = json!({
            "auth_method": "consumer",
            "token": {"access_token": "ya29.other", "refresh_token": "1//other"}
        });
        assert!(same_owner(&old, &refreshed));
        assert!(!same_owner(&old, &other));
    }

    #[test]
    fn home_path_strips_conversations_and_db_file() {
        assert_eq!(
            home_path("/Users/u/.gemini/antigravity-cli/conversations"),
            "/Users/u/.gemini/antigravity-cli"
        );
        assert_eq!(
            home_path("/Users/u/.gemini/antigravity-cli/conversations/abc.db"),
            "/Users/u/.gemini/antigravity-cli"
        );
        assert_eq!(
            home_path("/Users/u/.gemini/antigravity-cli/"),
            "/Users/u/.gemini/antigravity-cli"
        );
    }
}
