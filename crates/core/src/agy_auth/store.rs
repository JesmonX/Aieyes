//! Cross-platform active Antigravity credential store (macOS Keychain, Linux Secret Service / file, Windows Credential Manager).
//!
//! Security invariants:
//! - Secrets are never passed via command-line arguments (`argv`).
//! - On macOS, Keychain writes use `/usr/bin/security -i` (stdin) with `add-generic-password -U`
//!   so existing ACLs (which already trust `/usr/bin/security` via `zalando/go-keyring`) are preserved without prompts.
//! - Non-default/test roots automatically operate in isolated file mode and never touch the host OS keyring.
use super::files;
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};

const KEYRING_SERVICE: &str = "gemini";
const KEYRING_ACCOUNT: &str = "antigravity";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StorageMode {
    Keychain,
    SecretService,
    CredentialManager,
    File,
}

impl StorageMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Keychain => "keychain",
            Self::SecretService => "secret-service",
            Self::CredentialManager => "credential-manager",
            Self::File => "file",
        }
    }
}

/// Derive the user home directory corresponding to an Antigravity CLI root.
pub fn inferred_user_home(root: &Path) -> PathBuf {
    let default_root = crate::store::home().join(".gemini/antigravity-cli");
    if same_path(root, &default_root) {
        return crate::store::home();
    }
    // `<home>/.gemini/antigravity-cli` -> `<home>`
    if root.file_name().is_some_and(|n| n == "antigravity-cli")
        && let Some(gemini) = root.parent()
        && gemini.file_name().is_some_and(|n| n == ".gemini")
        && let Some(home) = gemini.parent()
    {
        return home.to_path_buf();
    }
    root.to_path_buf()
}

fn same_path(a: &Path, b: &Path) -> bool {
    let ca = dunce::canonicalize(a).unwrap_or_else(|_| a.to_path_buf());
    let cb = dunce::canonicalize(b).unwrap_or_else(|_| b.to_path_buf());
    ca == cb
}

fn is_default_home(root: &Path) -> bool {
    let default_root = crate::store::home().join(".gemini/antigravity-cli");
    same_path(root, &default_root)
}

fn env_forces_file() -> bool {
    std::env::var("AIEYES_AGY_FORCE_FILE_STORE")
        .is_ok_and(|v| matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
        || std::env::var("AGY_CLI_FORCE_FILE_TOKEN_STORAGE")
            .is_ok_and(|v| matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
        || std::env::var_os("SSH_CONNECTION").is_some_and(|v| !v.is_empty())
        || std::env::var_os("SSH_TTY").is_some_and(|v| !v.is_empty())
}

/// Primary CLI file-backend token path for a given Antigravity root.
pub fn primary_token_file(root: &Path) -> PathBuf {
    if root.file_name().is_some_and(|n| n == "antigravity-cli")
        && root
            .parent()
            .and_then(|p| p.file_name())
            .is_some_and(|n| n == ".gemini")
    {
        root.join("antigravity-oauth-token")
    } else if root.join(".gemini/antigravity-cli").is_dir() || !root.join("conversations").is_dir()
    {
        // Support tests passing a synthetic HOME root directly.
        if root.join(".gemini").is_dir() {
            root.join(".gemini/antigravity-cli/antigravity-oauth-token")
        } else {
            root.join("antigravity-oauth-token")
        }
    } else {
        root.join("antigravity-oauth-token")
    }
}

/// Legacy CLI file-backend token path (`<home>/.gemini/antigravity-oauth-token`).
pub fn legacy_token_file(root: &Path) -> Option<PathBuf> {
    if root.file_name().is_some_and(|n| n == "antigravity-cli")
        && let Some(gemini) = root.parent()
        && gemini.file_name().is_some_and(|n| n == ".gemini")
    {
        return Some(gemini.join("antigravity-oauth-token"));
    }
    if root.join(".gemini").is_dir() {
        return Some(root.join(".gemini/antigravity-oauth-token"));
    }
    None
}

fn candidate_token_files(root: &Path) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    let primary = primary_token_file(root);
    paths.push(primary.clone());
    if let Some(legacy) = legacy_token_file(root)
        && legacy != primary
    {
        paths.push(legacy);
    }
    // Also check direct child if primary pointed into .gemini/antigravity-cli.
    let direct = root.join("antigravity-oauth-token");
    if !paths.contains(&direct) {
        paths.push(direct);
    }
    paths
}

pub fn storage_mode(root: &Path) -> StorageMode {
    if env_forces_file() || !is_default_home(root) {
        return StorageMode::File;
    }
    #[cfg(target_os = "macos")]
    {
        StorageMode::Keychain
    }
    #[cfg(target_os = "windows")]
    {
        StorageMode::CredentialManager
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if secret_tool_available() {
            StorageMode::SecretService
        } else {
            StorageMode::File
        }
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn secret_tool_available() -> bool {
    std::env::var_os("DBUS_SESSION_BUS_ADDRESS").is_some_and(|v| !v.is_empty())
        && Command::new("secret-tool")
            .arg("--version")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
}

fn read_file_candidates(root: &Path) -> Result<Vec<Value>> {
    let mut values = Vec::new();
    for path in candidate_token_files(root) {
        if !path.is_file() {
            continue;
        }
        files::safe(&path)?;
        let bytes = fs::read(&path).context("无法读取 Antigravity 凭据文件")?;
        values.push(files::decode_keyring_blob(&bytes)?);
    }
    if values.len() > 1
        && values[1..]
            .iter()
            .any(|v| !files::same_owner(&values[0], v))
    {
        anyhow::bail!("发现多个不同的 CLI 登录身份，请在 agy 中确认当前账户");
    }
    Ok(values)
}

/// Read the active Antigravity credential for `root`, checking keyring + file consistency.
pub fn read_active(root: &Path) -> Result<Option<Value>> {
    let file_values = read_file_candidates(root)?;
    let mode = storage_mode(root);
    let keyring_value = match mode {
        StorageMode::File => None,
        StorageMode::Keychain => read_macos_keychain()?,
        StorageMode::SecretService => read_linux_secret_service()?,
        StorageMode::CredentialManager => read_windows_credential()?,
    };
    if let Some(kr) = keyring_value {
        if let Some(first_file) = file_values.first() {
            ensure!(
                files::same_owner(&kr, first_file),
                "系统凭据与 CLI 文件身份不同，请在 agy 中确认当前账户"
            );
        }
        let mut all = vec![kr];
        all.extend(file_values);
        return Ok(files::freshest(all));
    }
    Ok(files::freshest(file_values))
}

/// Atomically write the target Antigravity credential into the active store for `root`
/// and remove any stale fallback files that could create split-brain identity conflicts.
pub fn write_active(root: &Path, credential: &Value) -> Result<()> {
    files::ensure_consumer_auth(credential)?;
    let mode = storage_mode(root);
    match mode {
        StorageMode::File => {
            let primary = primary_token_file(root);
            if let Some(parent) = primary.parent() {
                files::safe(parent)?;
                fs::create_dir_all(parent).context("无法创建 Antigravity 凭据目录")?;
            }
            files::atomic(&primary, credential)?;
            // Clean up legacy/duplicate file locations so `read_active` and `agy_identity.py`
            // never encounter split-brain tokens from previous versions.
            for other in candidate_token_files(root) {
                if other != primary && other.is_file() {
                    files::safe(&other)?;
                    let _ = fs::remove_file(&other);
                }
            }
            Ok(())
        }
        StorageMode::Keychain => {
            write_macos_keychain(credential)?;
            remove_fallback_files(root)?;
            Ok(())
        }
        StorageMode::SecretService => {
            write_linux_secret_service(credential)?;
            remove_fallback_files(root)?;
            Ok(())
        }
        StorageMode::CredentialManager => {
            write_windows_credential(credential)?;
            remove_fallback_files(root)?;
            Ok(())
        }
    }
}

fn remove_fallback_files(root: &Path) -> Result<()> {
    for path in candidate_token_files(root) {
        if path.is_file() {
            files::safe(&path)?;
            let _ = fs::remove_file(&path);
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn read_macos_keychain() -> Result<Option<Value>> {
    let mut cmd = Command::new("/usr/bin/security");
    cmd.args([
        "find-generic-password",
        "-s",
        KEYRING_SERVICE,
        "-a",
        KEYRING_ACCOUNT,
        "-w",
    ]);
    let output = match crate::process::run(cmd, vec![], Duration::from_secs(6)) {
        Ok(bytes) => bytes,
        Err(error) => {
            let text = error.to_string();
            // OSStatus errSecItemNotFound -> security exit code 44.
            if text.contains("（44）") || text.contains("(44)") {
                return Ok(None);
            }
            return Err(anyhow::anyhow!(
                "无法读取 macOS 钥匙串中的 Antigravity 登录凭据，请检查钥匙串解锁状态"
            ));
        }
    };
    if output.iter().all(|b| b.is_ascii_whitespace()) {
        return Ok(None);
    }
    Ok(Some(files::decode_keyring_blob(&output)?))
}

#[cfg(not(target_os = "macos"))]
fn read_macos_keychain() -> Result<Option<Value>> {
    Ok(None)
}

/// Write to macOS Keychain via `/usr/bin/security -i` stdin (zero argv secret exposure,
/// `-U` updates existing item in-place to preserve Trusted Application ACLs without prompts).
#[cfg(target_os = "macos")]
fn write_macos_keychain(credential: &Value) -> Result<()> {
    let encoded = files::encode_keyring_blob(credential)?;
    // Base64 + prefix contains only ASCII [A-Za-z0-9+/=:-], strictly safe for security -i line.
    ensure!(
        encoded
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b':' | b'+' | b'/' | b'=')),
        "钥匙串编码格式无效"
    );
    let line =
        format!("add-generic-password -U -s {KEYRING_SERVICE} -a {KEYRING_ACCOUNT} -w {encoded}\n");
    let mut cmd = Command::new("/usr/bin/security");
    cmd.arg("-i");
    crate::process::run(cmd, line.into_bytes(), Duration::from_secs(10))
        .map_err(|_| anyhow::anyhow!("无法更新 macOS 钥匙串中的 Antigravity 登录凭据"))?;
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn write_macos_keychain(_credential: &Value) -> Result<()> {
    anyhow::bail!("当前平台不支持 macOS 钥匙串")
}

#[cfg(all(unix, not(target_os = "macos")))]
fn read_linux_secret_service() -> Result<Option<Value>> {
    let mut cmd = Command::new("secret-tool");
    cmd.args([
        "lookup",
        "service",
        KEYRING_SERVICE,
        "username",
        KEYRING_ACCOUNT,
    ]);
    let output = match crate::process::run(cmd, vec![], Duration::from_secs(6)) {
        Ok(bytes) => bytes,
        Err(_) => return Ok(None),
    };
    if output.iter().all(|b| b.is_ascii_whitespace()) {
        return Ok(None);
    }
    Ok(Some(files::decode_keyring_blob(&output)?))
}

#[cfg(not(all(unix, not(target_os = "macos"))))]
fn read_linux_secret_service() -> Result<Option<Value>> {
    Ok(None)
}

#[cfg(all(unix, not(target_os = "macos")))]
fn write_linux_secret_service(credential: &Value) -> Result<()> {
    let encoded = files::encode_keyring_blob(credential)?;
    let mut cmd = Command::new("secret-tool");
    cmd.args([
        "store",
        "--label=antigravity",
        "service",
        KEYRING_SERVICE,
        "username",
        KEYRING_ACCOUNT,
    ]);
    crate::process::run(cmd, encoded.into_bytes(), Duration::from_secs(10))
        .map_err(|_| anyhow::anyhow!("无法写入系统凭据库（secret-tool）"))?;
    Ok(())
}

#[cfg(not(all(unix, not(target_os = "macos"))))]
fn write_linux_secret_service(_credential: &Value) -> Result<()> {
    anyhow::bail!("当前平台不支持 Linux Secret Service")
}

#[cfg(target_os = "windows")]
fn read_windows_credential() -> Result<Option<Value>> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    #[repr(C)]
    struct CredentialW {
        flags: u32,
        cred_type: u32,
        target_name: *mut u16,
        comment: *mut u16,
        last_written: [u32; 2],
        credential_blob_size: u32,
        credential_blob: *mut u8,
        persist: u32,
        attribute_count: u32,
        attributes: *mut std::ffi::c_void,
        target_alias: *mut u16,
        user_name: *mut u16,
    }
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn CredReadW(
            target_name: *const u16,
            cred_type: u32,
            flags: u32,
            credential: *mut *mut CredentialW,
        ) -> i32;
        fn CredFree(buffer: *mut std::ffi::c_void);
    }
    let target: Vec<u16> = OsStr::new(&format!("{KEYRING_SERVICE}:{KEYRING_ACCOUNT}"))
        .encode_wide()
        .chain(Some(0))
        .collect();
    let mut ptr: *mut CredentialW = std::ptr::null_mut();
    let ok = unsafe { CredReadW(target.as_ptr(), 1, 0, &mut ptr) };
    if ok == 0 || ptr.is_null() {
        return Ok(None);
    }
    let result = unsafe {
        let cred = &*ptr;
        let slice = if cred.credential_blob.is_null() || cred.credential_blob_size == 0 {
            &[]
        } else {
            std::slice::from_raw_parts(cred.credential_blob, cred.credential_blob_size as usize)
        };
        let parsed = if slice.is_empty() {
            Ok(None)
        } else {
            files::decode_keyring_blob(slice).map(Some)
        };
        CredFree(ptr.cast());
        parsed
    };
    result
}

#[cfg(not(target_os = "windows"))]
fn read_windows_credential() -> Result<Option<Value>> {
    Ok(None)
}

#[cfg(target_os = "windows")]
fn write_windows_credential(credential: &Value) -> Result<()> {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    #[repr(C)]
    struct CredentialW {
        flags: u32,
        cred_type: u32,
        target_name: *mut u16,
        comment: *mut u16,
        last_written: [u32; 2],
        credential_blob_size: u32,
        credential_blob: *mut u8,
        persist: u32,
        attribute_count: u32,
        attributes: *mut std::ffi::c_void,
        target_alias: *mut u16,
        user_name: *mut u16,
    }
    #[link(name = "advapi32")]
    unsafe extern "system" {
        fn CredWriteW(credential: *const CredentialW, flags: u32) -> i32;
    }
    let encoded = files::encode_keyring_blob(credential)?;
    let mut blob = encoded.into_bytes();
    let mut target: Vec<u16> = OsStr::new(&format!("{KEYRING_SERVICE}:{KEYRING_ACCOUNT}"))
        .encode_wide()
        .chain(Some(0))
        .collect();
    let mut user: Vec<u16> = OsStr::new(KEYRING_ACCOUNT)
        .encode_wide()
        .chain(Some(0))
        .collect();
    let cred = CredentialW {
        flags: 0,
        cred_type: 1, // CRED_TYPE_GENERIC
        target_name: target.as_mut_ptr(),
        comment: std::ptr::null_mut(),
        last_written: [0, 0],
        credential_blob_size: u32::try_from(blob.len()).context("凭据过大")?,
        credential_blob: blob.as_mut_ptr(),
        persist: 2, // CRED_PERSIST_LOCAL_MACHINE (matches danieljoos/wincred)
        attribute_count: 0,
        attributes: std::ptr::null_mut(),
        target_alias: std::ptr::null_mut(),
        user_name: user.as_mut_ptr(),
    };
    let ok = unsafe { CredWriteW(&cred, 0) };
    ensure!(
        ok != 0,
        "无法写入 Windows 凭据管理器中的 Antigravity 登录凭据"
    );
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn write_windows_credential(_credential: &Value) -> Result<()> {
    anyhow::bail!("当前平台不支持 Windows 凭据管理器")
}

/// Seed a credential file into an isolated staging HOME (`<home>/.gemini/antigravity-cli/antigravity-oauth-token`)
/// with `0600` permissions for `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true`.
pub fn seed_isolated_home(home: &Path, credential: &Value) -> Result<PathBuf> {
    let dir = home.join(".gemini/antigravity-cli");
    files::private_dir(&dir)?;
    let path = dir.join("antigravity-oauth-token");
    files::atomic(&path, credential)?;
    Ok(path)
}

/// Read back any credential written/refreshed inside an isolated staging HOME.
pub fn read_isolated_home(home: &Path) -> Result<Option<Value>> {
    for rel in [
        ".gemini/antigravity-cli/antigravity-oauth-token",
        ".gemini/antigravity-oauth-token",
    ] {
        let path = home.join(rel);
        if path.is_file() {
            files::safe(&path)?;
            let bytes = fs::read(&path)?;
            if !bytes.iter().all(|b| b.is_ascii_whitespace()) {
                return Ok(Some(files::decode_keyring_blob(&bytes)?));
            }
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn non_default_root_always_uses_isolated_file_mode_and_cleans_legacy_split_brain() {
        let dir = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(dir.path()).unwrap();
        let agy_root = base.join(".gemini/antigravity-cli");
        fs::create_dir_all(&agy_root).unwrap();
        assert_eq!(storage_mode(&agy_root), StorageMode::File);

        let a = json!({
            "auth_method": "consumer",
            "id_token_email": "a@example.test",
            "token": {"access_token": "ya29.a", "refresh_token": "1//a", "expiry": "2099-01-01T00:00:00Z"}
        });
        let b = json!({
            "auth_method": "consumer",
            "id_token_email": "b@example.test",
            "token": {"access_token": "ya29.b", "refresh_token": "1//b", "expiry": "2099-01-01T00:00:00Z"}
        });
        // Seed legacy path with A and write B -> legacy path must be cleaned so no conflict occurs.
        let legacy = base.join(".gemini/antigravity-oauth-token");
        files::atomic(&legacy, &a).unwrap();
        write_active(&agy_root, &b).unwrap();
        assert!(!legacy.exists());
        let active = read_active(&agy_root).unwrap().unwrap();
        assert!(files::same_owner(&active, &b));
    }

    #[test]
    fn split_brain_files_reject_read_until_resolved() {
        let dir = tempfile::tempdir().unwrap();
        let base = fs::canonicalize(dir.path()).unwrap();
        let agy_root = base.join(".gemini/antigravity-cli");
        fs::create_dir_all(&agy_root).unwrap();
        files::atomic(
            &agy_root.join("antigravity-oauth-token"),
            &json!({"auth_method":"consumer","token":{"access_token":"ya29.a","refresh_token":"1//a"}}),
        )
        .unwrap();
        files::atomic(
            &base.join(".gemini/antigravity-oauth-token"),
            &json!({"auth_method":"consumer","token":{"access_token":"ya29.b","refresh_token":"1//b"}}),
        )
        .unwrap();
        let err = read_active(&agy_root).unwrap_err().to_string();
        assert!(err.contains("多个不同"));
    }
}
