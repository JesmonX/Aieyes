//! Local Antigravity multi-account vault operations, isolated quota queries, and 2-phase switching.
use super::{
    files::{self, Identity, Profile},
    model_quota,
    oauth::{self, AUTH_EXPIRED_ERROR},
    processes, store,
};
use crate::{
    models::{ProxyConfig, now},
    network, process, ssh,
    store::expand,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

pub const USERINFO_URL: &str = "https://www.googleapis.com/oauth2/v2/userinfo";
pub const LICENSE_URL: &str = "https://aicode.googleapis.com/v1:fetchLicenses";
pub const ASSIST_URL: &str = "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist";
pub const DAILY_QUOTA_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary";
pub const QUOTA_URL: &str =
    "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary";
// Quota-summary capabilities are negotiated by the client family/version.
// A generic `antigravity (...)` agent silently omits Gemini's 5h/weekly buckets.
// Pin the verified CLI protocol profile, also on machines with only the Desktop app.
const USER_AGENT: &str = "antigravity/cli/1.5.27 (aieyes read-only quota)";

pub fn resolve_binary(configured: &str) -> String {
    let configured = configured.trim();
    let binary = if configured.is_empty() {
        "agy"
    } else {
        configured
    };
    if binary == "agy" {
        #[cfg(windows)]
        {
            let mut candidates = Vec::new();
            if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA")
                .filter(|v| !v.is_empty())
                .map(PathBuf::from)
            {
                candidates.push(local_app_data.join("agy").join("bin").join("agy.exe"));
            }
            candidates.push(crate::store::home().join(".local/bin/agy.exe"));
            for candidate in candidates {
                if candidate.is_file() {
                    return candidate.to_string_lossy().into_owned();
                }
            }
            return "agy".into();
        }
        #[cfg(not(windows))]
        {
            let installed = crate::store::home().join(".local/bin/agy");
            if installed.is_file() {
                return installed.to_string_lossy().into_owned();
            }
            return "agy".into();
        }
    }
    expand(binary).to_string_lossy().into_owned()
}

pub fn detect_desktop_client(root: &Path) -> Option<String> {
    if !store::is_default_home(root) {
        return None;
    }
    #[cfg(target_os = "macos")]
    {
        let home = crate::store::home();
        for candidate in [
            PathBuf::from("/Applications/Antigravity.app"),
            home.join("Applications/Antigravity.app"),
            PathBuf::from("/Applications/Antigravity IDE.app"),
            home.join("Applications/Antigravity IDE.app"),
        ] {
            if candidate.is_dir() {
                return Some(candidate.to_string_lossy().into_owned());
            }
        }
    }
    #[cfg(windows)]
    {
        let mut candidates = Vec::new();
        if let Some(local) = std::env::var_os("LOCALAPPDATA")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
        {
            candidates.push(
                local
                    .join("Programs")
                    .join("Antigravity")
                    .join("Antigravity.exe"),
            );
            candidates.push(
                local
                    .join("Programs")
                    .join("Antigravity IDE")
                    .join("Antigravity IDE.exe"),
            );
        }
        if let Some(pf) = std::env::var_os("ProgramFiles")
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
        {
            candidates.push(pf.join("Antigravity").join("Antigravity.exe"));
            candidates.push(pf.join("Antigravity IDE").join("Antigravity IDE.exe"));
        }
        for candidate in candidates {
            if candidate.is_file() {
                return Some(candidate.to_string_lossy().into_owned());
            }
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        for candidate in [
            PathBuf::from("/opt/Antigravity/antigravity"),
            PathBuf::from("/usr/bin/antigravity"),
            PathBuf::from("/usr/local/bin/antigravity"),
            crate::store::home().join(".local/bin/antigravity"),
        ] {
            if candidate.is_file() {
                return Some(candidate.to_string_lossy().into_owned());
            }
        }
    }
    let gemini = crate::store::home().join(".gemini");
    for dir in [gemini.join("antigravity"), gemini.join("antigravity-ide")] {
        if dir.is_dir() {
            return Some(dir.to_string_lossy().into_owned());
        }
    }
    None
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    pub path: String,
    pub binary: String,
    pub proxy: ProxyConfig,
    #[serde(default)]
    pub pre_command: String,
    #[serde(default)]
    pub shell: String,
}

impl Location {
    pub fn root(&self, create: bool) -> Result<PathBuf> {
        let root = expand(&files::home_path(&self.path));
        if create && !root.exists() {
            files::safe(&root)?;
            std::fs::create_dir_all(&root).context("无法创建 Antigravity 目录")?;
        }
        ensure!(root.is_dir(), "Antigravity 目录不存在");
        files::safe(&root)?;
        dunce::canonicalize(root).context("无法读取 Antigravity 目录")
    }

    pub fn resolved_binary(&self) -> String {
        resolve_binary(&self.binary)
    }
}

pub fn inspect_cli(loc: &Location) -> Value {
    let binary = loc.resolved_binary();
    let mut cmd = process::cli_command_with_pre_command(
        &binary,
        &["--version"],
        &loc.pre_command,
        if loc.shell.is_empty() {
            ssh::DEFAULT_SHELL
        } else {
            &loc.shell
        },
    );
    cmd.env("AGY_CLI_DISABLE_AUTO_UPDATE", "true")
        .env("AIEYES_INTERNAL", "1")
        .current_dir(std::env::temp_dir());
    match process::run(cmd, vec![], Duration::from_secs(6)) {
        Ok(bytes) => {
            let version = String::from_utf8_lossy(&bytes)
                .lines()
                .next()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned);
            json!({
                "cliAvailable": true,
                "resolvedBinary": binary,
                "version": version,
            })
        }
        Err(error) => {
            let msg = error.to_string();
            let lower = msg.to_ascii_lowercase();
            let io_kind = error.chain().find_map(|cause| {
                cause
                    .downcast_ref::<std::io::Error>()
                    .map(std::io::Error::kind)
            });
            let (code, human) = if io_kind == Some(std::io::ErrorKind::NotFound)
                || lower.contains("no such file")
                || lower.contains("not found")
            {
                ("notFound", "未找到 agy CLI，请检查安装路径")
            } else if io_kind == Some(std::io::ErrorKind::PermissionDenied)
                || lower.contains("permission denied")
            {
                ("permission", "agy CLI 缺少执行权限")
            } else if lower.contains("timeout")
                || lower.contains("timed out")
                || msg.contains("超时")
            {
                ("timeout", "检查 agy CLI 超时")
            } else {
                ("failed", "无法运行 agy CLI，请检查安装与路径")
            };
            json!({
                "cliAvailable": false,
                "resolvedBinary": binary,
                "cliErrorCode": code,
                "cliError": human,
            })
        }
    }
}

pub fn request_json(
    loc: &Location,
    credential: &Value,
    url: &str,
    body: Option<&Value>,
) -> Result<Value> {
    ensure!(
        matches!(
            url,
            USERINFO_URL
                | LICENSE_URL
                | ASSIST_URL
                | DAILY_QUOTA_URL
                | QUOTA_URL
                | model_quota::ASSIST_URL
                | model_quota::MODELS_URL
        ),
        "Antigravity 查询地址不支持"
    );
    let token = oauth::access_token(loc, credential)?;
    let result = request_json_with_token(loc, &token, url, body);
    if result
        .as_ref()
        .is_err_and(|err| err.to_string() == AUTH_EXPIRED_ERROR)
        && oauth::has_refresh_token(credential)
    {
        let token = oauth::renew_access_token(loc, credential)?;
        return request_json_with_token(loc, &token, url, body);
    }
    result
}

fn request_json_with_token(
    loc: &Location,
    token: &str,
    url: &str,
    body: Option<&Value>,
) -> Result<Value> {
    if !loc.pre_command.trim().is_empty() {
        return request_json_via_curl(loc, token, url, body);
    }
    let client = network::client(&loc.proxy)?;
    let req = if let Some(payload) = body {
        client.post(url).json(payload)
    } else {
        client.get(url)
    };
    let response = req
        .header(reqwest::header::USER_AGENT, USER_AGENT)
        .bearer_auth(token)
        .timeout(Duration::from_secs(10))
        .send()
        .map_err(|e| {
            if e.is_timeout() {
                anyhow::anyhow!("Antigravity 查询超时，请检查网络与代理")
            } else {
                anyhow::anyhow!("Antigravity 网络连接失败，请检查代理、DNS 与证书")
            }
        })?;
    let status = response.status().as_u16();
    match status {
        401 => anyhow::bail!(AUTH_EXPIRED_ERROR),
        403 => anyhow::bail!("Antigravity 拒绝访问，请检查当前账户的服务权限"),
        429 => anyhow::bail!("Antigravity 查询过于频繁，请稍后重试"),
        s if !(200..300).contains(&s) => anyhow::bail!("Antigravity 服务暂不可用，请稍后重试"),
        _ => {}
    }
    let bytes = response
        .bytes()
        .map_err(|_| anyhow::anyhow!("Antigravity 响应读取失败"))?;
    ensure!(bytes.len() <= files::LIMIT, "Antigravity 响应格式不支持");
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|_| anyhow::anyhow!("Antigravity 响应格式不支持"))?;
    ensure!(value.is_object(), "Antigravity 响应格式不支持");
    Ok(value)
}

fn request_json_via_curl(
    loc: &Location,
    token: &str,
    url: &str,
    body: Option<&Value>,
) -> Result<Value> {
    let mut config =
        format!("header = \"Authorization: Bearer {token}\"\nuser-agent = \"{USER_AGENT}\"\n");
    if let Some(payload) = body {
        config.push_str("header = \"Content-Type: application/json\"\n");
        let encoded = serde_json::to_string(&serde_json::to_string(payload)?)?;
        config.push_str(&format!("data = {encoded}\n"));
    }
    let limit = files::LIMIT.to_string();
    let args = [
        "-q",
        "--silent",
        "--proto",
        "=https",
        "--connect-timeout",
        "5",
        "--max-time",
        "10",
        "--max-filesize",
        &limit,
        "--write-out",
        "\n%{http_code}",
        "--config",
        "-",
        url,
    ];
    let mut cmd = process::cli_command_with_pre_command(
        "curl",
        &args,
        &loc.pre_command,
        if loc.shell.is_empty() {
            ssh::DEFAULT_SHELL
        } else {
            &loc.shell
        },
    );
    network::apply_env(&mut cmd, &loc.proxy);
    cmd.current_dir(std::env::temp_dir());
    let bytes = process::run(cmd, config.into_bytes(), Duration::from_secs(12))
        .map_err(|_| anyhow::anyhow!("Antigravity 服务查询失败，请检查登录与网络"))?;
    let bytes = if let Some(index) = bytes.iter().rposition(|b| *b == b'\n')
        && let Ok(tail) = std::str::from_utf8(&bytes[index + 1..])
        && let Ok(status) = tail.trim().parse::<u16>()
    {
        match status {
            401 => anyhow::bail!(AUTH_EXPIRED_ERROR),
            403 => anyhow::bail!("Antigravity 拒绝访问，请检查当前账户的服务权限"),
            429 => anyhow::bail!("Antigravity 查询过于频繁，请稍后重试"),
            s if !(200..300).contains(&s) => anyhow::bail!("Antigravity 服务暂不可用，请稍后重试"),
            _ => {}
        }
        &bytes[..index]
    } else {
        // Legacy fake-curl fixtures emit only the JSON object.
        bytes.as_slice()
    };
    ensure!(bytes.len() <= files::LIMIT, "Antigravity 响应格式不支持");
    let value: Value =
        serde_json::from_slice(bytes).map_err(|_| anyhow::anyhow!("Antigravity 响应格式不支持"))?;
    ensure!(value.is_object(), "Antigravity 响应格式不支持");
    Ok(value)
}

pub fn parse_subscription(value: &Value) -> Option<String> {
    let first = value["licenses"].as_array()?.first()?.as_object()?;
    let tier = first.get("userTier").and_then(Value::as_str);
    if matches!(tier, Some("free-tier" | "g1-free-tier")) {
        return Some("Free".into());
    }
    if let Some(label) = first.get("tierDisplayName").and_then(Value::as_str) {
        let trimmed = label.trim();
        if !trimmed.is_empty() && trimmed.len() <= 120 && !trimmed.chars().any(char::is_control) {
            return Some(trimmed.into());
        }
    }
    match tier {
        Some("g1-pro-tier") => Some("Google AI Pro".into()),
        Some("g1-ultra-tier") => Some("Google AI Ultra".into()),
        _ => None,
    }
}

pub fn resolve_identity(loc: &Location, credential: &Value, fetch_plan: bool) -> Result<Identity> {
    files::ensure_consumer_auth(credential)?;
    oauth::access_token(loc, credential)?;
    let mut ident = if let Some(jwt) = files::jwt_identity(credential) {
        jwt
    } else {
        let user = request_json(loc, credential, USERINFO_URL, None)?;
        let sub = user["id"].as_str().unwrap_or("");
        let email = user["email"].as_str().unwrap_or("");
        ensure!(
            !sub.is_empty()
                && sub.len() <= 255
                && user["verified_email"] == true
                && files::valid_email(email),
            "现有登录未提供可靠的 Google 账户身份"
        );
        Identity {
            key: format!("google:{}", crate::models::hash(sub)),
            email: email.into(),
            plan: String::new(),
            auth_method: "consumer".into(),
        }
    };
    if fetch_plan
        && let Ok(licenses) = request_json(loc, credential, LICENSE_URL, None)
        && let Some(plan) = parse_subscription(&licenses)
    {
        ident.plan = plan;
    }
    Ok(ident)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActiveIdentityState {
    Matched(String),
    NonConsumer,
    SignedOut,
    Unresolved,
}

struct CachedActiveIdentity {
    revision: String,
    observed_at: Instant,
    state: ActiveIdentityState,
}

static ACTIVE_IDENTITY_CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedActiveIdentity>>> =
    OnceLock::new();

fn active_identity_cache() -> &'static Mutex<HashMap<PathBuf, CachedActiveIdentity>> {
    ACTIVE_IDENTITY_CACHE.get_or_init(Default::default)
}

pub fn invalidate_active_identity_cache(root: &Path) {
    let key = dunce::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    if let Ok(mut cache) = active_identity_cache().lock() {
        cache.remove(&key);
    }
}

pub fn active_identity_for_root(root: &Path) -> ActiveIdentityState {
    match store::read_active(root) {
        Err(_) => ActiveIdentityState::Unresolved,
        Ok(None) => ActiveIdentityState::SignedOut,
        Ok(Some(active)) => {
            if !files::is_consumer_auth(&active) {
                return ActiveIdentityState::NonConsumer;
            }
            let profiles = files::profiles(root).unwrap_or_default();
            match match_active_identity(root, Some(&active), &profiles) {
                Some(key) => ActiveIdentityState::Matched(key),
                None => ActiveIdentityState::Unresolved,
            }
        }
    }
}

/// Fast local active-account lookup for the 1-second session/pet-orbit loop.
/// File-backed stores read directly; OS keyrings cache briefly and invalidate
/// immediately whenever `status_revision` changes (e.g. after account switch).
pub fn active_identity_cached(root: &Path, revision: Option<&Value>) -> ActiveIdentityState {
    if store::storage_mode(root) == store::StorageMode::File {
        return active_identity_for_root(root);
    }
    let key = dunce::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let rev = revision.map(Value::to_string).unwrap_or_default();
    if let Ok(cache) = active_identity_cache().lock()
        && let Some(entry) = cache.get(&key)
        && entry.revision == rev
        && entry.observed_at.elapsed() < Duration::from_secs(5)
    {
        return entry.state.clone();
    }
    let state = active_identity_for_root(&key);
    if let Ok(mut cache) = active_identity_cache().lock() {
        cache.insert(
            key,
            CachedActiveIdentity {
                revision: rev,
                observed_at: Instant::now(),
                state: state.clone(),
            },
        );
    }
    state
}

fn match_active_identity(
    root: &Path,
    active: Option<&Value>,
    profiles: &[Profile],
) -> Option<String> {
    let active = active?;
    if let Some(jwt) = files::jwt_identity(active) {
        return Some(jwt.key);
    }
    for p in profiles {
        if let Ok(saved) = files::read_profile_credential(root, &p.id)
            && files::same_owner(active, &saved)
        {
            return Some(p.identity.key.clone());
        }
    }
    None
}

fn operation_path(root: &Path, op: &str) -> Result<PathBuf> {
    Ok(root
        .join(".aieyes/state")
        .join(format!("{}.json", files::id(op)?)))
}

fn snapshot_state(root: &Path) -> Value {
    let active = store::read_active(root)
        .ok()
        .flatten()
        .map(|v| files::credential_revision(&v));
    let profiles = files::profiles(root).ok().map(|rows| {
        rows.into_iter()
            .map(|p| {
                json!({
                    "id": p.id,
                    "cred": files::read_profile_credential(root, &p.id)
                        .ok()
                        .map(|v| files::credential_revision(&v))
                })
            })
            .collect::<Vec<_>>()
    });
    json!({"active": active, "profiles": profiles})
}

fn run_isolated_cli_usage(
    loc: &Location,
    query_home: &Path,
    cred: &Value,
) -> Result<Option<Value>> {
    let binary = loc.resolved_binary();
    let workdir = tempfile::tempdir().context("无法创建临时工作目录")?;
    let shell = if loc.shell.is_empty() {
        ssh::DEFAULT_SHELL
    } else {
        &loc.shell
    };
    let mut cmd = process::cli_command_with_pre_command(
        &binary,
        &[
            "--log-file",
            if cfg!(windows) { "NUL" } else { "/dev/null" },
            "usage",
            "--json",
        ],
        &loc.pre_command,
        shell,
    );
    network::apply_env(&mut cmd, &loc.proxy);
    cmd.env("HOME", query_home)
        .env("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "true")
        .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true")
        .env("AIEYES_INTERNAL", "1")
        .current_dir(workdir.path())
        .stdin(Stdio::null());
    #[cfg(windows)]
    cmd.env("USERPROFILE", query_home);
    match process::run(cmd, vec![], Duration::from_secs(20)) {
        Ok(bytes) if bytes.len() <= files::LIMIT => {
            if let Ok(value) = serde_json::from_slice::<Value>(&bytes)
                && value["status"] == "SUCCESS"
                && value["command"]["name"] == "usage"
                && value["command"]["data"]["groups"].is_array()
            {
                return Ok(Some(value["command"]["data"].clone()));
            }
        }
        Err(ref error)
            if error.chain().any(|cause| {
                cause
                    .downcast_ref::<std::io::Error>()
                    .is_some_and(|io| io.kind() == std::io::ErrorKind::NotFound)
            }) =>
        {
            // Desktop-only installs do not have `agy` CLI; skip fallback spawn and use REST directly.
            return Ok(None);
        }
        Err(_) | Ok(_) => {
            // Legacy CLI / fixture compatibility: only invoke `--print /usage` after
            // proving the existing access token passes Google userinfo (so expired
            // tokens never open an unexpected browser login window).
            if request_json(loc, cred, USERINFO_URL, None).is_ok() {
                let mut fallback = process::cli_command_with_pre_command(
                    &binary,
                    &[
                        "--log-file",
                        if cfg!(windows) { "NUL" } else { "/dev/null" },
                        "--print",
                        "/usage",
                        "--output-format",
                        "json",
                    ],
                    &loc.pre_command,
                    shell,
                );
                network::apply_env(&mut fallback, &loc.proxy);
                fallback
                    .env("HOME", query_home)
                    .env("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "true")
                    .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true")
                    .env("AIEYES_INTERNAL", "1")
                    .current_dir(workdir.path())
                    .stdin(Stdio::null());
                #[cfg(windows)]
                fallback.env("USERPROFILE", query_home);
                if let Ok(bytes) = process::run(fallback, vec![], Duration::from_secs(20))
                    && bytes.len() <= files::LIMIT
                    && let Ok(value) = serde_json::from_slice::<Value>(&bytes)
                    && value["status"] == "SUCCESS"
                    && value["command"]["name"] == "usage"
                    && value["command"]["data"]["groups"].is_array()
                {
                    return Ok(Some(value["command"]["data"].clone()));
                }
            }
        }
    }
    Ok(None)
}

/// Query quota directly for the currently active OS-store/file Antigravity credential
/// (used by local auto-discovered native connections without requiring Python or curl).
pub fn query_active_quota(loc: &Location, root: &Path, cred: &Value) -> Result<Value> {
    files::ensure_consumer_auth(cred)?;
    let access = oauth::access_token(loc, cred).map_err(|err| {
        if err.to_string().contains("过期") {
            anyhow::anyhow!("Antigravity 登录已失效，请点击“登录 / 检查”手动重新登录")
        } else {
            err
        }
    })?;

    // If `agy` CLI is installed, try isolated `/usage` in a scratch HOME so we never
    // mutate host keyring state; desktop-only installs immediately fall through to REST.
    let cli_result = if files::access_token(cred).is_ok_and(|token| token == access) {
        let scratch = tempfile::tempdir().context("无法创建临时目录")?;
        if store::seed_isolated_home(scratch.path(), cred).is_ok() {
            run_isolated_cli_usage(loc, scratch.path(), cred)
                .ok()
                .flatten()
        } else {
            None
        }
    } else {
        None
    };
    if cli_result.is_some() {
        let after_cli = store::read_active(root)?.context("登录账户已变化，请重新检查")?;
        ensure!(
            files::same_owner(cred, &after_cli),
            "登录账户已变化，请重新检查"
        );
    }

    let mut metadata_error: Option<String> = None;
    let assist = match request_json(
        loc,
        cred,
        ASSIST_URL,
        Some(&json!({"metadata": {"ideType": "ANTIGRAVITY"}})),
    ) {
        Ok(v) => v,
        Err(_) => {
            metadata_error = Some("AI Credits 暂不可用；模型组额度仍可查询".into());
            json!({})
        }
    };
    let project = assist["cloudaicompanionProject"]
        .as_str()
        .or_else(|| assist["cloudaicompanion_project"].as_str())
        .filter(|s| !s.is_empty());

    let needs_model_quota = cli_result.is_none();
    let raw_groups = if let Some(data) = cli_result {
        data
    } else {
        let body = project.map_or_else(|| json!({}), |p| json!({"project": p}));
        match request_json(loc, cred, DAILY_QUOTA_URL, Some(&body)) {
            Ok(data) if data["groups"].as_array().is_some_and(|g| !g.is_empty()) => data,
            Err(err) if err.to_string().contains(AUTH_EXPIRED_ERROR) => {
                anyhow::bail!("Antigravity 登录已失效，请点击“登录 / 检查”手动重新登录");
            }
            _ => model_quota::without_gemini_groups(
                request_json(loc, cred, QUOTA_URL, Some(&body)).map_err(|err| {
                    if err.to_string().contains(AUTH_EXPIRED_ERROR) {
                        anyhow::anyhow!("Antigravity 登录已失效，请点击“登录 / 检查”手动重新登录")
                    } else {
                        err
                    }
                })?,
            ),
        }
    };
    let raw_groups = if needs_model_quota {
        model_quota::supplement_or_preserve(loc, cred, raw_groups, &mut metadata_error)
    } else {
        raw_groups
    };
    let groups = project_quota_groups(&raw_groups)?;
    let tiers = project_assist_tiers(&assist);

    let after = store::read_active(root)?.context("登录账户已变化，请重新检查")?;
    ensure!(
        files::same_owner(cred, &after),
        "登录账户已变化，请重新检查"
    );

    Ok(json!({
        "status": "SUCCESS",
        "command": {
            "name": "usage",
            "data": {
                "groups": groups,
                "loadCodeAssist": tiers,
            }
        },
        "metadataError": metadata_error,
    }))
}

fn project_quota_groups(raw: &Value) -> Result<Vec<Value>> {
    let list = raw["groups"]
        .as_array()
        .context("Antigravity 未返回模型组额度")?;
    let mut groups = Vec::with_capacity(list.len());
    for group in list {
        let obj = group.as_object().context("Antigravity 模型组格式不支持")?;
        let buckets_raw = obj
            .get("buckets")
            .and_then(Value::as_array)
            .context("Antigravity 模型组格式不支持")?;
        let name = obj
            .get("displayName")
            .or_else(|| obj.get("display_name"))
            .or_else(|| obj.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("");
        let mut buckets = Vec::with_capacity(buckets_raw.len());
        for bucket in buckets_raw {
            let b = bucket.as_object().context("Antigravity 模型组格式不支持")?;
            buckets.push(json!({
                "id": b.get("bucketId").or_else(|| b.get("bucket_id")).or_else(|| b.get("id")),
                "name": b.get("displayName").or_else(|| b.get("display_name")).or_else(|| b.get("name")),
                "window": b.get("window"),
                "remaining_fraction": b.get("remainingFraction").or_else(|| b.get("remaining_fraction")),
                "remaining_amount": b.get("remainingAmount").or_else(|| b.get("remaining_amount")),
                "disabled": b.get("disabled").and_then(Value::as_bool).unwrap_or(false),
                "reset_time": b.get("resetTime").or_else(|| b.get("reset_time")),
            }));
        }
        groups.push(json!({"id": name, "name": name, "buckets": buckets}));
    }
    Ok(groups)
}

fn project_assist_tiers(assist: &Value) -> Value {
    let mut tiers = serde_json::Map::new();
    for (camel, snake) in [("paidTier", "paid_tier"), ("currentTier", "current_tier")] {
        let Some(tier) = assist
            .get(camel)
            .or_else(|| assist.get(snake))
            .and_then(Value::as_object)
        else {
            continue;
        };
        let mut out = serde_json::Map::new();
        for key in ["id", "name"] {
            if let Some(val) = tier.get(key).and_then(Value::as_str) {
                out.insert(key.into(), json!(val));
            }
        }
        if let Some(credits) = tier
            .get("availableCredits")
            .or_else(|| tier.get("available_credits"))
            .and_then(Value::as_array)
        {
            let projected: Vec<Value> = credits
                .iter()
                .filter_map(Value::as_object)
                .map(|c| {
                    json!({
                        "creditType": c.get("creditType").or_else(|| c.get("credit_type")),
                        "creditAmount": c.get("creditAmount").or_else(|| c.get("credit_amount")),
                    })
                })
                .collect();
            out.insert("availableCredits".into(), json!(projected));
        }
        tiers.insert(camel.into(), Value::Object(out));
    }
    Value::Object(tiers)
}

pub fn query_profile_quota(loc: &Location, root: &Path, profile_id: &str) -> Result<Value> {
    query_profile_quota_impl(loc, root, profile_id, false)
}

fn query_profile_quota_impl(
    loc: &Location,
    root: &Path,
    profile_id: &str,
    lock_held: bool,
) -> Result<Value> {
    let (profile, active_before, cred, epoch, query_home, before_obs) = {
        let _lock = if lock_held {
            None
        } else {
            Some(files::lock(root)?)
        };
        let p = files::profile(root, profile_id)?;
        let all_profiles = files::profiles(root)?;
        let active = store::read_active(root).ok().flatten();
        let active_id = match_active_identity(root, active.as_ref(), &all_profiles);
        let is_current = active_id.as_deref() == Some(p.identity.key.as_str());
        let cred = if is_current && let Some(act) = active {
            act
        } else {
            files::read_profile_credential(root, profile_id)?
        };
        files::ensure_consumer_auth(&cred)?;
        let epoch = files::query_epoch(root)?;
        let query_home = files::runtime_path(root, profile_id, "query")?;
        let obs = json!({"identityKey": active_id.clone().unwrap_or_default(), "stamp": now()});
        (p, active_id, cred, epoch, query_home, obs)
    };

    let _q_lock = files::query_lock(&query_home)?;
    files::check_query_epoch(root, &epoch)?;
    let access = oauth::access_token(loc, &cred)?;
    let cli_ready = files::access_token(&cred).is_ok_and(|token| token == access);
    let cli_result = if cli_ready {
        store::seed_isolated_home(&query_home, &cred)?;
        run_isolated_cli_usage(loc, &query_home, &cred)?
    } else {
        None
    };
    let mut refreshed = cred.clone();
    if cli_ready
        && let Ok(Some(after_seed)) = store::read_isolated_home(&query_home)
        && files::same_owner(&cred, &after_seed)
        && files::credential_revision(&after_seed) != files::credential_revision(&cred)
    {
        refreshed = after_seed.clone();
        // Persist refreshed token back to vault so subsequent reads/switches have a hot access token.
        let lock_ok = if lock_held {
            Ok(None)
        } else {
            files::lock(root).map(Some)
        };
        if let Ok(_lock) = lock_ok
            && files::check_query_epoch(root, &epoch).is_ok()
        {
            let _ = files::update_profile_credential(root, profile_id, &after_seed);
        }
    }

    let mut metadata_error: Option<String> = None;
    let assist = match request_json(
        loc,
        &refreshed,
        ASSIST_URL,
        Some(&json!({"metadata": {"ideType": "ANTIGRAVITY"}})),
    ) {
        Ok(v) => v,
        Err(_) => {
            metadata_error = Some("AI Credits 暂不可用；模型组额度仍可查询".into());
            json!({})
        }
    };
    let project = assist["cloudaicompanionProject"]
        .as_str()
        .or_else(|| assist["cloudaicompanion_project"].as_str())
        .filter(|s| !s.is_empty());

    let needs_model_quota = cli_result.is_none();
    let raw_groups = if let Some(data) = cli_result {
        data
    } else {
        let body = project.map_or_else(|| json!({}), |p| json!({"project": p}));
        // Hub quota summary can omit Gemini; its model catalogue is queried separately below.
        match request_json(loc, &refreshed, DAILY_QUOTA_URL, Some(&body)) {
            Ok(data) if data["groups"].as_array().is_some_and(|g| !g.is_empty()) => data,
            Err(err) if err.to_string().contains(AUTH_EXPIRED_ERROR) => return Err(err),
            _ => model_quota::without_gemini_groups(request_json(
                loc,
                &refreshed,
                QUOTA_URL,
                Some(&body),
            )?),
        }
    };
    let raw_groups = if needs_model_quota {
        model_quota::supplement_or_preserve(loc, &refreshed, raw_groups, &mut metadata_error)
    } else {
        raw_groups
    };
    let groups = project_quota_groups(&raw_groups)?;
    let tiers = project_assist_tiers(&assist);

    let license_plan = request_json(loc, &refreshed, LICENSE_URL, None)
        .ok()
        .and_then(|v| parse_subscription(&v));

    let after_obs = {
        let _lock = if lock_held {
            None
        } else {
            Some(files::lock(root)?)
        };
        files::check_query_epoch(root, &epoch)?;
        let all_profiles = files::profiles(root)?;
        let active_after = store::read_active(root).ok().flatten();
        let active_id_after = match_active_identity(root, active_after.as_ref(), &all_profiles);
        ensure!(
            active_id_after == active_before,
            "日常账户已改变，已丢弃旧查询结果"
        );
        json!({"identityKey": active_id_after.unwrap_or_default(), "stamp": now()})
    };

    let plan = license_plan
        .clone()
        .or_else(|| (!profile.identity.plan.is_empty()).then(|| profile.identity.plan.clone()));
    let identity = json!({
        "key": profile.identity.key,
        "email": profile.identity.email,
        "subscription": plan,
        "checkedAt": now(),
        "stale": license_plan.is_none(),
    });

    Ok(json!({
        "status": "SUCCESS",
        "command": {
            "name": "usage",
            "data": {
                "groups": groups,
                "loadCodeAssist": tiers,
            }
        },
        "identity": identity,
        "metadataError": metadata_error,
        "_aieyesIdentityObservations": [before_obs, after_obs],
    }))
}

pub fn call(
    loc: &Location,
    method: &str,
    params: &Value,
    live_sessions: &[crate::sessions::LiveSession],
) -> Result<Value> {
    let root = loc.root(method == "enable")?;
    match method {
        "home.identity" => files::read(&root.join(".aieyes/state/home.json")),
        "enable" => {
            let _lock = files::lock(&root)?;
            let marker = root.join(".aieyes/state/home.json");
            if marker.exists() {
                return files::read(&marker);
            }
            let info = json!({"homeId": files::new_id(), "version": 1});
            files::atomic(&marker, &info)?;
            Ok(info)
        }
        "status" => {
            let profiles = files::profiles(&root)?;
            let (active, active_error) = match store::read_active(&root) {
                Ok(v) => (v, None),
                Err(e) => (None, Some(e.to_string())),
            };
            let active_id = match_active_identity(&root, active.as_ref(), &profiles);
            let rows: Vec<Value> = profiles
                .iter()
                .map(|p| {
                    let is_current = active_id.as_deref() == Some(p.identity.key.as_str());
                    let cred_ok = if is_current && let Some(act) = active.as_ref() {
                        files::has_usable_credential(act)
                    } else {
                        files::read_profile_credential(&root, &p.id)
                            .is_ok_and(|c| files::has_usable_credential(&c))
                    };
                    json!({
                        "id": p.id,
                        "identityKey": p.identity.key,
                        "credential": cred_ok,
                    })
                })
                .collect();
            Ok(json!({
                "storageMode": store::storage_mode(&root).as_str(),
                "observedAt": now(),
                "currentIdentity": active_id,
                "currentCredential": active.as_ref().is_some_and(files::has_usable_credential),
                "activeError": active_error,
                "profiles": rows,
            }))
        }
        "profiles.list" | "inspect" => {
            let profiles = files::profiles(&root)?;
            let (active, active_error) = match store::read_active(&root) {
                Ok(v) => (v, None),
                Err(e) => (None, Some(e.to_string())),
            };
            let active_id = match_active_identity(&root, active.as_ref(), &profiles);
            let rows: Vec<Value> = profiles
                .iter()
                .map(|p| {
                    json!({
                        "id": p.id,
                        "name": p.name,
                        "identity": p.identity,
                        "updatedAt": p.updated_at,
                        "current": active_id.as_deref() == Some(p.identity.key.as_str()),
                    })
                })
                .collect();
            let mut result = json!({
                "protocolVersion": 1,
                "path": root,
                "observedAt": now(),
                "storageMode": store::storage_mode(&root).as_str(),
                "currentIdentity": active_id,
                "activeError": active_error,
                "profiles": rows,
            });
            if method == "inspect" {
                let (mut running, preserved) = processes::review_for_switch(&root)?;
                processes::enrich_with_sessions(&mut running, live_sessions);
                let cli = inspect_cli(loc);
                let desktop_path = detect_desktop_client(&root);
                let map = result.as_object_mut().unwrap();
                if let Some(cli_obj) = cli.as_object() {
                    map.extend(cli_obj.clone());
                }
                map.insert("desktopAvailable".into(), json!(desktop_path.is_some()));
                if let Some(desktop) = desktop_path {
                    map.insert("desktopPath".into(), json!(desktop));
                }
                map.insert("processes".into(), json!(running));
                map.insert("preservedProcesses".into(), json!(preserved));
            }
            Ok(result)
        }
        "adopt" => {
            let _lock = files::lock(&root)?;
            let active =
                store::read_active(&root)?.context("未找到当前 Antigravity 登录凭据，请先登录")?;
            files::ensure_consumer_auth(&active)?;
            let ident = resolve_identity(loc, &active, true)?;
            let existing = files::profiles(&root)?
                .into_iter()
                .find(|p| p.identity.key == ident.key);
            let pid = existing
                .as_ref()
                .map(|p| p.id.clone())
                .unwrap_or_else(files::new_id);
            let requested_name = params["name"].as_str().unwrap_or("").trim();
            let label = if !requested_name.is_empty() {
                requested_name.to_owned()
            } else if let Some(ex) = existing.as_ref() {
                ex.name.clone()
            } else {
                ident.email.clone()
            };
            // Ensure active credential did not change during network verification.
            let after = store::read_active(&root)?.context("登录状态已变化，请重新读取")?;
            ensure!(
                files::same_owner(&active, &after),
                "登录状态已改变，请重新读取"
            );
            let saved = files::save_profile(&root, &pid, &label, ident, &after)?;
            invalidate_active_identity_cache(&root);
            Ok(json!({"profile": saved}))
        }
        "quota" => query_profile_quota(
            loc,
            &root,
            params["profileId"].as_str().context("请选择账户档案")?,
        ),
        "switch.prepare" => {
            let _lock = files::lock_wait(&root)?;
            let profile_id = params["profileId"]
                .as_str()
                .or_else(|| params["target"]["profileId"].as_str())
                .context("请选择目标账户")?;
            let p = files::profile(&root, profile_id)?;
            let cred = files::read_profile_credential(&root, profile_id)?;
            files::ensure_consumer_auth(&cred)?;
            ensure!(
                files::has_usable_credential(&cred),
                "目标账户凭据已失效，请重新登录"
            );
            let (mut running, preserved) = processes::review_for_switch(&root)?;
            processes::enrich_with_sessions(&mut running, live_sessions);
            let op = files::new_id();
            let record = json!({
                "operationId": op,
                "status": "prepared",
                "profileId": profile_id,
                "target": {
                    "kind": "account",
                    "profileId": profile_id,
                    "name": p.name,
                    "identity": p.identity,
                },
                "revision": files::revision(&snapshot_state(&root)),
                "processes": running,
                "preservedProcesses": preserved,
                "fastSwitch": running.is_empty(),
                "expiresAt": now() + 120,
            });
            files::atomic(&operation_path(&root, &op)?, &record)?;
            Ok(record)
        }
        "switch.commit" => {
            let _lock = files::lock_wait(&root)?;
            let op = params["operationId"].as_str().context("缺少切换操作标识")?;
            let op_file = operation_path(&root, op)?;
            let mut record = files::read(&op_file)?;
            if record["status"] == "succeeded" {
                return Ok(record);
            }
            ensure!(
                record["status"] == "prepared"
                    && record["expiresAt"].as_i64().unwrap_or(0) >= now(),
                "切换检查已过期，请重新检查"
            );
            ensure!(
                record["revision"] == files::revision(&snapshot_state(&root)),
                "凭据或配置已更新，请重新检查后切换"
            );
            let profile_id = record["profileId"]
                .as_str()
                .context("目标档案缺失")?
                .to_owned();
            let target_profile = files::profile(&root, &profile_id)?;
            let target_cred = files::read_profile_credential(&root, &profile_id)?;
            files::ensure_consumer_auth(&target_cred)?;
            ensure!(
                files::has_usable_credential(&target_cred),
                "目标账户凭据已失效，请重新登录"
            );

            let running: Vec<processes::Running> =
                serde_json::from_value(record["processes"].clone())?;
            ensure!(
                running.is_empty() || params["closeProcesses"] == true,
                "Antigravity 正在运行，尚未授权关闭"
            );
            files::advance_query_epoch(&root)?;
            if params["closeProcesses"] == true && !running.is_empty() {
                processes::close_for_switch(&root, &running, &loc.resolved_binary())?;
            }
            ensure!(
                processes::list_for_switch(&root)?.is_empty(),
                "Antigravity 仍在运行或已重新启动，尚未切换"
            );

            // Pre-switch writeback: preserve latest refreshed token of the outgoing active login.
            let old = store::read_active(&root).ok().flatten();
            let mut prev_identity: Option<String> = None;
            let mut prev_profile_id: Option<String> = None;
            if let Some(old_cred) = &old
                && files::is_consumer_auth(old_cred)
            {
                let all_profiles = files::profiles(&root)?;
                let matched_id = match_active_identity(&root, Some(old_cred), &all_profiles);
                let existing_id = matched_id
                    .as_deref()
                    .and_then(|key| all_profiles.iter().find(|p| p.identity.key == key))
                    .map(|p| p.id.clone());
                if let Some(existing_id) = existing_id {
                    prev_identity = matched_id;
                    let _ = files::update_profile_credential(&root, &existing_id, old_cred);
                    prev_profile_id = Some(existing_id);
                } else if let Ok(ident) = resolve_identity(loc, old_cred, false) {
                    prev_identity = Some(ident.key.clone());
                    let backup_id = files::new_id();
                    if files::save_profile(&root, &backup_id, "", ident, old_cred).is_ok() {
                        prev_profile_id = Some(backup_id);
                    }
                }
            }

            if params["captureQuotaBoundary"] == true
                && let Some(prev_pid) = prev_profile_id.as_deref()
                && let Ok(boundary) = query_profile_quota_impl(loc, &root, prev_pid, true)
            {
                record["previousQuota"] = boundary;
                record["previousQuotaAt"] = json!(now());
            }

            record["switchStartedAt"] = json!(now());
            record["previousIdentity"] = json!(prev_identity);
            record["currentIdentity"] = json!(target_profile.identity.key);
            record["status"] = json!("committing");
            files::atomic(&op_file, &record)?;

            store::write_active(&root, &target_cred)?;
            invalidate_active_identity_cache(&root);
            let readback = store::read_active(&root)?;
            ensure!(
                readback
                    .as_ref()
                    .is_some_and(|rb| files::same_owner(rb, &target_cred)),
                "切换后凭据校验失败，请重新检查"
            );

            let resume_sessions: Vec<Value> = running
                .iter()
                .filter_map(|p| {
                    p.resume_command.as_ref().map(|cmd| {
                        json!({
                            "pid": p.pid,
                            "cascadeId": p.cascade_id,
                            "cwd": p.cwd,
                            "command": cmd,
                        })
                    })
                })
                .collect();
            let mut relaunch_apps: Vec<String> = running
                .iter()
                .filter(|p| matches!(p.kind.as_deref(), Some("app" | "ide")))
                .filter_map(|p| p.app_path.clone())
                .collect();
            relaunch_apps.sort();
            relaunch_apps.dedup();

            record["status"] = json!("succeeded");
            record["switchedAt"] = json!(now());
            record["resumeSessions"] = json!(resume_sessions);
            record["relaunchApps"] = json!(relaunch_apps);
            record["message"] = json!(if resume_sessions.is_empty() {
                "Antigravity 账户已切换"
            } else {
                "Antigravity 账户已切换，可直接恢复先前会话"
            });
            files::atomic(&op_file, &record)?;
            Ok(record)
        }
        "profiles.remove" => {
            let _lock = files::lock(&root)?;
            let profile_id = params["profileId"].as_str().context("请选择账户")?;
            let p = files::profile(&root, profile_id)?;
            let profiles = files::profiles(&root)?;
            let active = store::read_active(&root).ok().flatten();
            ensure!(
                match_active_identity(&root, active.as_ref(), &profiles).as_deref()
                    != Some(p.identity.key.as_str()),
                "不能移除日常使用中的账户，请先切换"
            );
            let path = files::profile_path(&root, &p.id)?;
            files::safe(&path)?;
            std::fs::remove_dir_all(path)?;
            let runtime = root.join(".aieyes/runtime").join(&p.id);
            if runtime.exists() {
                files::safe(&runtime)?;
                std::fs::remove_dir_all(runtime)?;
            }
            Ok(json!({"removed": true}))
        }
        _ => anyhow::bail!("未知 Antigravity 账户操作"),
    }
}
