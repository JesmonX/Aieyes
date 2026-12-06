//! Antigravity authentication, managed multi-account vault, isolated background login,
//! and seamless account switching. Credentials always stay on their owning machine.
pub mod files;
pub mod local;
pub(crate) mod processes;
pub(crate) mod remote;
pub mod store;

use crate::{Engine, models::*, network, process, quota, ssh, store as app_store};
use anyhow::{Context, Result, ensure};
use portable_pty::{CommandBuilder, PtySize};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::PathBuf,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};

// ---------------------------------------------------------------------------
// Legacy single-source interactive check / login (`agyAuth.start/status/...`)
// Kept 100% compatible with existing UI and integration tests.
// ---------------------------------------------------------------------------

#[derive(Default)]
struct Session {
    operation: Option<crate::operations::Context>,
    source: String,
    configuration: String,
    phase: String,
    message: String,
    url: Option<String>,
    observation: Value,
    settings: Option<Settings>,
    auth_revision: Value,
    account_status: Value,
    persisted: bool,
    workspace_confirmation_required: bool,
    workspace_confirmed: bool,
    output_epoch: u64,
    writer: Option<Box<dyn Write + Send>>,
    killer: Option<Box<dyn portable_pty::ChildKiller + Send + Sync>>,
}
type Sessions = HashMap<String, Arc<Mutex<Session>>>;
static SESSIONS: OnceLock<Mutex<Sessions>> = OnceLock::new();
fn sessions() -> &'static Mutex<Sessions> {
    SESSIONS.get_or_init(Default::default)
}

// ---------------------------------------------------------------------------
// Managed multi-account isolated login (`agyAuth.login.*`)
// Runs `agy` in an isolated HOME with `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true`,
// never touching the OS Keychain or active account while signing in a new profile.
// ---------------------------------------------------------------------------

#[derive(Default)]
struct ManagedLoginSession {
    operation: Option<crate::operations::Context>,
    source: String,
    account_id: String,
    status: String,
    message: String,
    error: Option<String>,
    url: Option<String>,
    profile: Option<files::Profile>,
    account_bound: bool,
    bound_account_id: Option<String>,
    account_archived: Option<bool>,
    quota_enabled: Option<bool>,
    status_warning: Option<String>,
    workspace_confirmation_required: bool,
    workspace_confirmed: bool,
    google_oauth_selected: bool,
    verify_requested: bool,
    output_epoch: u64,
    writer: Option<Box<dyn Write + Send>>,
    killer: Option<Box<dyn portable_pty::ChildKiller + Send + Sync>>,
}
type ManagedLoginSessions = HashMap<String, Arc<Mutex<ManagedLoginSession>>>;
static MANAGED_LOGINS: OnceLock<Mutex<ManagedLoginSessions>> = OnceLock::new();
fn managed_logins() -> &'static Mutex<ManagedLoginSessions> {
    MANAGED_LOGINS.get_or_init(Default::default)
}

fn active(phase: &str) -> bool {
    matches!(phase, "checking" | "starting" | "authorizing" | "verifying")
}

fn managed_active(status: &str) -> bool {
    matches!(status, "running" | "awaitingAuthorization" | "verifying")
}

pub fn busy() -> bool {
    sessions()
        .lock()
        .unwrap()
        .values()
        .any(|s| active(&s.lock().unwrap().phase))
        || managed_logins()
            .lock()
            .unwrap()
            .values()
            .any(|s| managed_active(&s.lock().unwrap().status))
}

fn snapshot(id: &str, s: &Session) -> Value {
    json!({"id":id,"sourceId":s.source,"phase":s.phase,"message":s.message,"authUrl":s.url,
        "authenticated":s.phase=="authenticated","identityConfirmed":s.observation["identityConfirmed"].as_bool().unwrap_or(false),
        "identity":s.observation["identity"],"current":s.observation["current"],"credential":s.observation["credential"],
        "metadataError":s.observation["metadataError"],"accountStatus":s.account_status,
        "workspaceConfirmationRequired":s.workspace_confirmation_required})
}

fn managed_snapshot(id: &str, s: &ManagedLoginSession) -> Value {
    json!({
        "operationId": id,
        "sourceId": s.source,
        "status": s.status,
        "message": s.message,
        "error": s.error,
        "authUrl": s.url,
        "workspaceConfirmationRequired": s.workspace_confirmation_required,
        "result": s.profile.as_ref().map(|p| json!({"profile": p})),
        "accountId": s.bound_account_id,
        "accountArchived": s.account_archived,
        "quotaEnabled": s.quota_enabled,
        "statusWarning": s.status_warning,
    })
}

fn authenticated(session: &Arc<Mutex<Session>>, observation: Value) {
    let message = if observation["current"] == false {
        "登录有效，但设备当前身份与此账户不一致"
    } else if observation["identityConfirmed"] == true {
        "登录有效，已确认账户身份"
    } else {
        "登录有效；账户身份暂无法确认"
    };
    let mut s = session.lock().unwrap();
    if s.phase == "cancelled" {
        return;
    }
    s.observation = observation;
    finish_locked(&mut s, "authenticated", message);
}

fn finish(session: &Arc<Mutex<Session>>, phase: &str, message: &str) {
    let mut s = session.lock().unwrap();
    finish_locked(&mut s, phase, message);
}

fn finish_locked(s: &mut Session, phase: &str, message: &str) {
    if s.phase == "cancelled" {
        return;
    }
    s.phase = phase.into();
    s.message = message.into();
    if !active(phase) {
        if let Some(mut killer) = s.killer.take() {
            let _ = killer.kill();
        }
        s.writer = None;
        s.url = None;
        s.workspace_confirmation_required = false;
        s.operation = None;
    }
}

fn finish_managed_locked(
    s: &mut ManagedLoginSession,
    status: &str,
    message: &str,
    error: Option<String>,
) {
    if s.status == "cancelled" {
        return;
    }
    s.status = status.into();
    s.message = message.into();
    s.error = error;
    if !managed_active(status) {
        if let Some(mut killer) = s.killer.take() {
            let _ = killer.kill();
        }
        s.writer = None;
        s.url = None;
        s.workspace_confirmation_required = false;
        s.operation = None;
    }
}

fn saved_snapshot(
    store: &app_store::Store,
    source: &Source,
    id: &str,
    session: &Arc<Mutex<Session>>,
) -> Result<Value> {
    let mut s = session.lock().unwrap();
    if s.phase == "authenticated" {
        ensure!(
            crate::accounts::status_revision(store, source)? == s.auth_revision,
            "登录状态已变化，请重新检查"
        );
        if !s.persisted {
            let committed_revision =
                json!({"session":id,"confirmed":crate::codex_auth::files::new_id()});
            let row = crate::accounts::record_agy_status(
                store,
                s.settings.as_ref().context("登录配置不可用")?,
                source,
                s.observation.clone(),
                &s.auth_revision,
                Some(&committed_revision),
            )?;
            if !row.is_null() {
                s.observation = row.clone();
                s.auth_revision = committed_revision;
            }
            s.account_status = row;
            s.persisted = true;
        }
    }
    Ok(snapshot(id, &s))
}

/// Strip terminal escapes across read boundaries; keep only a bounded recognition window.
#[derive(Default)]
struct TerminalOutput {
    text: String,
    escape: u8,
}
impl TerminalOutput {
    fn push(&mut self, bytes: &[u8]) {
        let mut clean = Vec::new();
        for &b in bytes {
            match self.escape {
                1 => {
                    self.escape = match b {
                        b'[' => 2,
                        b']' => 3,
                        _ => 0,
                    }
                }
                2 => {
                    if (0x40..=0x7e).contains(&b) {
                        self.escape = 0;
                    }
                }
                3 => {
                    if b == 7 {
                        self.escape = 0;
                    } else if b == 27 {
                        self.escape = 4;
                    }
                }
                4 => self.escape = if b == b'\\' { 0 } else { 3 },
                _ if b == 27 => self.escape = 1,
                _ if b >= 32 || b == b'\n' || b == b'\r' || b == b'\t' => clean.push(b),
                _ => {}
            }
        }
        self.text.push_str(&String::from_utf8_lossy(&clean));
        if self.text.len() > 16384 {
            let mut start = self.text.len() - 8192;
            while !self.text.is_char_boundary(start) {
                start += 1;
            }
            self.text.drain(..start);
        }
    }
    fn observe(&self, s: &mut Session) {
        if !s.workspace_confirmed && self.asks_workspace_trust() {
            s.workspace_confirmation_required = true;
            s.message = "CLI 正在询问是否信任临时空目录；点击“确认临时目录”继续授权".into();
        }
        if !s.workspace_confirmation_required
            && let Some(url) = authorization_url(&self.text)
        {
            s.url = Some(url);
            s.message =
                "打开授权网址，完成浏览器登录；若返回授权码，请粘贴到下方并点击「提交授权码」"
                    .into();
        }
    }
    fn observe_managed(&self, s: &mut ManagedLoginSession) -> Result<()> {
        if !s.workspace_confirmed && self.asks_workspace_trust() {
            s.workspace_confirmation_required = true;
            s.message = "CLI 正在询问是否信任临时空目录；点击“确认临时目录”继续授权".into();
        }
        if s.workspace_confirmation_required {
            return Ok(());
        }
        if let Some(url) = authorization_url(&self.text) {
            s.url = Some(url);
            s.status = "awaitingAuthorization".into();
            s.message =
                "打开授权网址，完成浏览器登录；若返回授权码，请粘贴到下方并点击「提交授权码」"
                    .into();
        } else if s.status == "awaitingAuthorization"
            && s.url.is_none()
            && !s.google_oauth_selected
            && self.google_oauth_is_selected()
            && let Some(writer) = s.writer.as_mut()
        {
            // The user has already chosen Google sign-in in Aieyes. Confirm only
            // the CLI's highlighted Google OAuth option, once per login.
            writer.write_all(b"\r")?;
            writer.flush()?;
            s.google_oauth_selected = true;
        }
        Ok(())
    }
    fn google_oauth_is_selected(&self) -> bool {
        self.text
            .rsplit_once("Select login method:")
            .is_some_and(|(_, menu)| menu.lines().any(|line| line.trim() == "> 1. Google OAuth"))
    }
    fn asks_workspace_trust(&self) -> bool {
        let text = self.text.to_ascii_lowercase();
        [
            "trust this folder",
            "trust this directory",
            "trust this workspace",
        ]
        .iter()
        .any(|p| text.contains(p))
    }
}

fn submit_input(s: &mut Session, code: &str, confirm_workspace: bool) -> Result<()> {
    ensure!(s.phase == "authorizing", "当前不在等待授权输入");
    if confirm_workspace {
        ensure!(s.workspace_confirmation_required, "CLI 未请求目录确认");
    } else {
        ensure!(!s.workspace_confirmation_required, "请先确认临时目录");
    }
    ensure!(
        code.len() <= 4096
            && !code.chars().any(char::is_control)
            && (confirm_workspace || !code.is_empty()),
        "授权码格式无效"
    );
    let writer = s.writer.as_mut().context("登录进程已结束，请重试")?;
    writer.write_all(code.as_bytes())?;
    writer.write_all(b"\r")?;
    writer.flush()?;
    if confirm_workspace {
        s.workspace_confirmation_required = false;
        s.workspace_confirmed = true;
    }
    s.output_epoch += 1;
    s.message = "已提交，请完成浏览器授权后验证登录".into();
    Ok(())
}

fn submit_managed_input(
    s: &mut ManagedLoginSession,
    code: &str,
    confirm_workspace: bool,
) -> Result<()> {
    ensure!(
        matches!(s.status.as_str(), "running" | "awaitingAuthorization"),
        "当前不在等待授权输入"
    );
    if confirm_workspace {
        ensure!(s.workspace_confirmation_required, "CLI 未请求目录确认");
    } else {
        ensure!(!s.workspace_confirmation_required, "请先确认临时目录");
    }
    ensure!(
        code.len() <= 4096
            && !code.chars().any(char::is_control)
            && (confirm_workspace || !code.is_empty()),
        "授权码格式无效"
    );
    let writer = s.writer.as_mut().context("登录进程已结束，请重试")?;
    writer.write_all(code.as_bytes())?;
    writer.write_all(b"\r")?;
    writer.flush()?;
    if confirm_workspace {
        s.workspace_confirmation_required = false;
        s.workspace_confirmed = true;
    }
    s.output_epoch += 1;
    s.message = "已提交，正在等待授权完成…".into();
    Ok(())
}

pub fn inspect(source: &Source, settings: &Settings) -> Result<Value> {
    let mut source = source.clone();
    let account = settings
        .accounts
        .iter()
        .find(|a| a.provider == source.provider && a.id == source.account_id);
    source.quota_pre_command = crate::accounts::pre_command(settings, account, &source);
    let before = crate::agy_identity::read_key(&source, settings);
    let value = quota::agy(&source, settings)?;
    ensure!(
        value["command"]["name"] == "usage" && value["command"]["data"]["groups"].is_array(),
        "未取得有效的 Antigravity 登录状态"
    );
    let observation = crate::agy_identity::read(&source, settings);
    if let Some(identity) = &observation.identity {
        ensure!(
            before.as_ref().is_none_or(|key| key == &identity.key),
            "检查期间登录账户已变化，请重新检查"
        );
    }
    Ok(crate::accounts::agy_status(
        account,
        observation.identity.as_ref(),
        observation.metadata_error.as_deref(),
    ))
}

fn command(
    source: &Source,
    settings: &Settings,
    isolated_home: Option<&std::path::Path>,
) -> Result<CommandBuilder> {
    let binary = if source.agy_binary.is_empty() {
        "agy"
    } else {
        &source.agy_binary
    };
    let mut cmd = if let Some(id) = &source.host_id {
        let host = settings
            .hosts
            .iter()
            .find(|h| &h.id == id && h.enabled)
            .context("服务器已暂停")?;
        let mut host = host.clone();
        let account = settings
            .accounts
            .iter()
            .find(|a| a.provider == source.provider && a.id == source.account_id);
        host.pre_command = crate::accounts::pre_command(settings, account, source);
        let extra_env = if let Some(home) = isolated_home {
            format!(
                "export HOME={} AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true\n",
                process::quote(&home.to_string_lossy())
            )
        } else {
            String::new()
        };
        ssh::account_command(
            &host,
            &format!(
                "export AGY_CLI_DISABLE_AUTO_UPDATE=true AIEYES_INTERNAL=1\n{extra_env}aieyes_auth_dir=$(mktemp -d) || exit 1\ntrap 'rmdir \"$aieyes_auth_dir\" 2>/dev/null' EXIT\ncd \"$aieyes_auth_dir\" || exit 1\n{} --log-file /dev/null --prompt-interactive /usage",
                process::quote(binary)
            ),
        )?
    } else {
        let installed = app_store::home().join(".local/bin/agy");
        let path = if binary == "agy" && installed.is_file() {
            installed
        } else {
            app_store::expand(binary)
        };
        let pre = crate::accounts::pre_command(
            settings,
            settings
                .accounts
                .iter()
                .find(|a| a.provider == source.provider && a.id == source.account_id),
            source,
        );
        let mut cmd = process::cli_command_with_pre_command(
            &path.to_string_lossy(),
            &[
                "--log-file",
                if cfg!(windows) { "NUL" } else { "/dev/null" },
                "--prompt-interactive",
                "/usage",
            ],
            &pre,
            ssh::DEFAULT_SHELL,
        );
        network::apply_env(&mut cmd, source.proxy.as_ref().unwrap_or(&settings.proxy));
        if let Some(home) = isolated_home {
            cmd.env("HOME", home);
            cmd.env("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "true");
        }
        cmd
    };
    cmd.env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
    // Login is not a session.
    cmd.env("AIEYES_INTERNAL", "1");
    let mut builder = CommandBuilder::new(cmd.get_program());
    for arg in cmd.get_args() {
        builder.arg(if arg == "-T" {
            std::ffi::OsStr::new("-tt")
        } else {
            arg
        });
    }
    for (key, value) in cmd.get_envs() {
        if let Some(value) = value {
            builder.env(key, value)
        } else {
            builder.env_remove(key)
        }
    }
    builder.env("TERM", "xterm-256color");
    Ok(builder)
}

// Only Google's authorization URLs are exposed; terminal output and pasted codes are never returned.
fn authorization_url(text: &str) -> Option<String> {
    text.split("https://")
        .skip(1)
        .filter_map(|part| {
            let tail: String = part
                .chars()
                .take_while(|c| {
                    !c.is_whitespace() && !c.is_control() && !['<', '>', '"', '\''].contains(c)
                })
                .collect();
            let candidate = format!("https://{tail}");
            let url = reqwest::Url::parse(&candidate).ok()?;
            (matches!(
                url.host_str(),
                Some("accounts.google.com" | "antigravity.google" | "www.antigravity.google")
            ) && url.username().is_empty())
            .then_some(candidate)
        })
        .next()
}

fn open_auth_url(url: &str) -> Result<()> {
    ensure!(
        authorization_url(url).as_deref() == Some(url),
        "授权网址无效"
    );
    #[cfg(target_os = "macos")]
    let mut cmd = std::process::Command::new("open");
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = std::process::Command::new("rundll32.exe");
        c.arg("url.dll,FileProtocolHandler");
        c
    };
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = std::process::Command::new("xdg-open");
    cmd.arg(url);
    process::open_external(cmd).context("无法打开授权网页，请复制网址")?;
    Ok(())
}

fn auth_directory(root: &std::path::Path, nonce: &str) -> Result<PathBuf> {
    for attempt in 0..32 {
        let path = root.join(format!("aieyes-agy-auth-{nonce}-{attempt}"));
        let builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        let builder = {
            use std::os::unix::fs::DirBuilderExt;
            let mut builder = builder;
            builder.mode(0o700);
            builder
        };
        match builder.create(&path) {
            Ok(()) => return Ok(path),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error).context("无法创建 agy 授权临时目录"),
        }
    }
    anyhow::bail!("无法分配独立的 agy 授权临时目录")
}

fn launch(session: Arc<Mutex<Session>>, source: Source, settings: Settings) {
    if let Ok(observation) = inspect(&source, &settings) {
        authenticated(&session, observation);
        return;
    }
    if session.lock().unwrap().phase == "cancelled" {
        return;
    }
    let result = (|| -> Result<()> {
        let dir = auth_directory(&std::env::temp_dir(), &crate::codex_auth::files::new_id())?;
        let outcome = (|| -> Result<()> {
            let pair = portable_pty::native_pty_system()
                .openpty(PtySize {
                    rows: 40,
                    cols: 200,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .context("无法创建 agy 授权伪终端")?;
            let mut builder = command(&source, &settings, None)?;
            builder.cwd(&dir);
            let mut child = pair
                .slave
                .spawn_command(builder)
                .context("无法启动 agy，请检查二进制路径、SSH 与前置命令")?;
            drop(pair.slave);
            {
                let mut s = session.lock().unwrap();
                if s.phase == "cancelled" {
                    let _ = child.kill();
                    return Ok(());
                }
                s.writer = Some(pair.master.take_writer()?);
                s.killer = Some(child.clone_killer());
                s.phase = "authorizing".into();
                s.message =
                    "正在等待 CLI 的授权网址；若浏览器已打开，请完成授权后点击验证登录".into();
            }
            let mut reader = pair.master.try_clone_reader()?;
            let observed = session.clone();
            std::thread::spawn(move || {
                let mut buffer = [0u8; 4096];
                let mut pending = TerminalOutput::default();
                let mut epoch = 0;
                while let Ok(n) = reader.read(&mut buffer) {
                    if n == 0 {
                        break;
                    }
                    let mut s = observed.lock().unwrap();
                    if !active(&s.phase) {
                        break;
                    }
                    if epoch != s.output_epoch {
                        pending = TerminalOutput::default();
                        epoch = s.output_epoch;
                    }
                    pending.push(&buffer[..n]);
                    pending.observe(&mut s);
                }
            });
            let started = Instant::now();
            loop {
                if !active(&session.lock().unwrap().phase) {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                if child.try_wait()?.is_some() {
                    finish(
                        &session,
                        "error",
                        "登录进程已退出；请检查 agy 安装、网络或前置命令，然后重试或验证现有登录",
                    );
                    break;
                }
                if started.elapsed() > Duration::from_secs(300) {
                    finish(&session, "error", "授权等待超过 5 分钟，请重新登录");
                    let _ = child.wait();
                    break;
                }
                std::thread::sleep(Duration::from_millis(150));
            }
            Ok(())
        })();
        let _ = std::fs::remove_dir_all(dir);
        outcome
    })();
    if let Err(error) = result {
        finish(&session, "error", &format!("{error:#}"));
    }
}

/// Spawn isolated `agy` login into `.aieyes/runtime/<op>/login`, auto-detecting credential
/// completion without touching the active OS Keychain or active account.
fn launch_managed_login(
    session: Arc<Mutex<ManagedLoginSession>>,
    op_id: String,
    source: Source,
    settings: Settings,
    loc: local::Location,
    replacement: Option<files::Profile>,
) {
    let result = (|| -> Result<files::Profile> {
        let root = loc.root(true)?;
        let staging_home = files::runtime_path(&root, &op_id, "login")?;
        let work_dir = auth_directory(&std::env::temp_dir(), &op_id)?;
        let outcome = (|| -> Result<files::Profile> {
            let pair = portable_pty::native_pty_system()
                .openpty(PtySize {
                    rows: 40,
                    cols: 200,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .context("无法创建 agy 授权伪终端")?;
            let mut builder = command(&source, &settings, Some(&staging_home))?;
            builder.cwd(&work_dir);
            let mut child = pair
                .slave
                .spawn_command(builder)
                .context("无法启动 agy，请检查二进制路径与前置命令")?;
            drop(pair.slave);
            {
                let mut s = session.lock().unwrap();
                if s.status == "cancelled" {
                    let _ = child.kill();
                    anyhow::bail!("登录已取消");
                }
                s.writer = Some(pair.master.take_writer()?);
                s.killer = Some(child.clone_killer());
                s.status = "awaitingAuthorization".into();
                s.message = "正在独立目录等待授权网址；不会影响当前登录账户".into();
            }
            let mut reader = pair.master.try_clone_reader()?;
            let observed = session.clone();
            std::thread::spawn(move || {
                let mut buffer = [0u8; 4096];
                let mut pending = TerminalOutput::default();
                let mut epoch = 0;
                while let Ok(n) = reader.read(&mut buffer) {
                    if n == 0 {
                        break;
                    }
                    let mut s = observed.lock().unwrap();
                    if !managed_active(&s.status) {
                        break;
                    }
                    if epoch != s.output_epoch {
                        pending = TerminalOutput::default();
                        epoch = s.output_epoch;
                    }
                    pending.push(&buffer[..n]);
                    if pending.observe_managed(&mut s).is_err() {
                        finish_managed_locked(
                            &mut s,
                            "failed",
                            "登录失败",
                            Some("无法选择 Google OAuth 登录方式".into()),
                        );
                        break;
                    }
                }
            });

            let started = Instant::now();
            let saved_profile = loop {
                {
                    let s = session.lock().unwrap();
                    if !managed_active(&s.status) {
                        let _ = child.kill();
                        let _ = child.wait();
                        anyhow::bail!("登录已取消");
                    }
                }
                // Auto-detect credential file written by agy inside the isolated staging HOME!
                if let Ok(Some(cred)) = store::read_isolated_home(&staging_home)
                    && files::has_usable_credential(&cred)
                {
                    {
                        let mut s = session.lock().unwrap();
                        s.status = "verifying".into();
                        s.message = "已收到登录凭据，正在确认 Google 账户身份…".into();
                    }
                    let _ = child.kill();
                    let _ = child.wait();
                    let ident = local::resolve_identity(&loc, &cred, true)?;
                    let _lock = files::lock(&root)?;
                    let p = if let Some(ref orig) = replacement {
                        ensure!(
                            orig.identity.key == ident.key,
                            "重新登录必须使用原 Google 账户"
                        );
                        files::save_profile(&root, &orig.id, &orig.name, ident, &cred)?
                    } else if let Some(existing) = files::profiles(&root)?
                        .into_iter()
                        .find(|p| p.identity.key == ident.key)
                    {
                        files::save_profile(&root, &existing.id, &existing.name, ident, &cred)?
                    } else {
                        files::save_profile(&root, &files::new_id(), "", ident, &cred)?
                    };
                    break p;
                }
                if child.try_wait()?.is_some() {
                    // Check one final time in case agy wrote the token right before exiting.
                    if let Ok(Some(cred)) = store::read_isolated_home(&staging_home)
                        && files::has_usable_credential(&cred)
                    {
                        let ident = local::resolve_identity(&loc, &cred, true)?;
                        let _lock = files::lock(&root)?;
                        let p = if let Some(ref orig) = replacement {
                            ensure!(
                                orig.identity.key == ident.key,
                                "重新登录必须使用原 Google 账户"
                            );
                            files::save_profile(&root, &orig.id, &orig.name, ident, &cred)?
                        } else if let Some(existing) = files::profiles(&root)?
                            .into_iter()
                            .find(|p| p.identity.key == ident.key)
                        {
                            files::save_profile(&root, &existing.id, &existing.name, ident, &cred)?
                        } else {
                            files::save_profile(&root, &files::new_id(), "", ident, &cred)?
                        };
                        break p;
                    }
                    anyhow::bail!(
                        "登录进程已退出，未收到有效凭据；请检查 agy 安装、网络或前置命令"
                    );
                }
                if started.elapsed() > Duration::from_secs(600) {
                    let _ = child.kill();
                    let _ = child.wait();
                    anyhow::bail!("登录等待超过 10 分钟，请重试");
                }
                std::thread::sleep(Duration::from_millis(200));
            };
            Ok(saved_profile)
        })();
        let _ = std::fs::remove_dir_all(&work_dir);
        let stage_parent = root.join(".aieyes/runtime").join(&op_id);
        if files::safe(&stage_parent).is_ok() {
            let _ = std::fs::remove_dir_all(stage_parent);
        }
        outcome
    })();
    let mut s = session.lock().unwrap();
    match result {
        Ok(profile) => {
            s.profile = Some(profile);
            finish_managed_locked(&mut s, "succeeded", "登录已保存", None);
        }
        Err(error) => {
            if managed_active(&s.status) {
                finish_managed_locked(&mut s, "failed", "登录失败", Some(error.to_string()));
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Managed Antigravity backend helpers (mirrors `codex_auth` public surface)
// ---------------------------------------------------------------------------

pub(crate) fn cli_probe_key(
    source: &Source,
    settings: &Settings,
    account: Option<&Account>,
) -> String {
    let host = settings
        .hosts
        .iter()
        .find(|h| Some(&h.id) == source.host_id.as_ref())
        .map(|h| json!([h.target, h.port, h.username, h.shell]));
    let signature = hash(
        &json!([
            source.agy_binary,
            source.path,
            crate::accounts::pre_command(settings, account, source),
            host
        ])
        .to_string(),
    );
    format!("agy-cli-probe:{}:{signature}", source.id)
}

pub fn location(source: &Source, settings: &Settings) -> local::Location {
    local::Location {
        path: files::home_path(&source.path),
        binary: source.agy_binary.clone(),
        pre_command: if source.host_id.is_none() {
            source.quota_pre_command.clone()
        } else {
            String::new()
        },
        shell: ssh::DEFAULT_SHELL.into(),
        proxy: if source.host_id.is_some() {
            ProxyConfig {
                mode: "system".into(),
                url: String::new(),
            }
        } else {
            source
                .proxy
                .clone()
                .unwrap_or_else(|| settings.proxy.clone())
        },
    }
}

pub fn backend(
    source: &Source,
    settings: &Settings,
    method: &str,
    params: &Value,
) -> Result<Value> {
    backend_with_sessions(source, settings, method, params, &[])
}

pub fn backend_with_sessions(
    source: &Source,
    settings: &Settings,
    method: &str,
    params: &Value,
    live_sessions: &[crate::sessions::LiveSession],
) -> Result<Value> {
    ensure!(
        source.machine_binding == MachineBinding::Bound,
        "目录尚未绑定机器"
    );
    ensure!(
        source.host_id.is_some() || settings.local_device_enabled,
        "本机采集已暂停"
    );
    let account = settings.accounts.iter().find(|a| {
        a.provider == source.provider
            && (params["accountId"].as_str().is_some_and(|id| a.id == id)
                || (params["accountId"].as_str().is_none_or(str::is_empty)
                    && (a.id == source.account_id
                        || params["profileId"].as_str().is_some_and(|p| {
                            source
                                .agy_home_id
                                .as_ref()
                                .is_some_and(|home| a.has_profile(&format!("{home}:{p}")))
                        }))))
    });
    let mut configured = source.clone();
    configured.quota_pre_command = crate::accounts::pre_command(settings, account, source);
    let source = &configured;
    if let Some(host) = source.host_id.as_ref() {
        let host = settings
            .hosts
            .iter()
            .find(|h| &h.id == host && h.enabled)
            .context("目标服务器已停用或删除")?;
        remote::call(
            &quota::quota_host(host, source),
            &location(source, settings),
            method,
            params,
        )
    } else {
        local::call(&location(source, settings), method, params, live_sessions)
    }
}

fn source_for_profile<'a, 'b>(
    settings: &'a Settings,
    reference: &'b str,
) -> Result<(&'a Source, &'b str)> {
    let (home, profile) = reference.split_once(':').context("账户档案引用无效")?;
    files::id(profile)?;
    let source = settings
        .sources
        .iter()
        .find(|s| s.agy_home_id.as_deref() == Some(home) && settings.source_enabled(s))
        .context("账户所在 Antigravity 数据源已停用或删除")?;
    Ok((source, profile))
}

pub fn read_quota_at(
    account: &Account,
    settings: &Settings,
    source_id: Option<&str>,
) -> Result<QuotaSnapshot> {
    let mut choices: Vec<_> = account
        .profile_refs()
        .into_iter()
        .filter_map(|r| source_for_profile(settings, r).ok())
        .map(|(s, p)| (s, Some(p)))
        .collect();
    choices.extend(
        settings
            .sources
            .iter()
            .filter(|s| {
                settings.source_enabled(s)
                    && s.provider == account.provider
                    && s.account_id == account.id
                    && s.agy_home_id.is_none()
            })
            .map(|s| (s, None)),
    );
    choices.retain(|(s, _)| source_id.is_none_or(|id| s.id == id));
    choices.sort_by_key(|(s, _)| {
        (
            account.quota_source_id.as_ref() != Some(&s.id),
            s.host_id.is_some(),
        )
    });
    let mut last = anyhow::anyhow!("账户所在机器已停用或未连接");
    for (source, profile) in choices {
        let mut query = source.clone();
        query.account_id = account.id.clone();
        query.name = account.name.clone();
        let result = if let Some(profile) = profile {
            backend(
                source,
                settings,
                "quota",
                &json!({"profileId": profile, "accountId": account.id}),
            )
            .and_then(|value| {
                let mut q = quota::normalize(&query, &value, "live")?;
                if let Ok(identity) =
                    serde_json::from_value::<AccountIdentity>(value["identity"].clone())
                {
                    q.plan = identity.subscription.clone().or(q.plan.take());
                    q.identity = Some(identity);
                }
                q.metadata_error = value["metadataError"].as_str().map(str::to_owned);
                Ok(q)
            })
        } else {
            quota::read(&query, settings)
        };
        match result {
            Ok(q) => return Ok(q),
            Err(e) => last = e,
        }
    }
    Err(last)
}

impl Engine {
    pub(crate) fn agy_auth_call(&mut self, method: &str, params: Value) -> Result<Value> {
        match method {
            "agyAuth.start"
            | "agyAuth.status"
            | "agyAuth.inspect"
            | "agyAuth.verify"
            | "agyAuth.submitCode"
            | "agyAuth.confirmWorkspace"
            | "agyAuth.openUrl"
            | "agyAuth.cancel" => self.legacy_agy_auth_call(method, params),
            _ => self.managed_agy_auth_call(method, params),
        }
    }

    fn managed_agy_auth_call(&mut self, method: &str, mut params: Value) -> Result<Value> {
        let sub = method.strip_prefix("agyAuth.").context("账户操作无效")?;
        if sub == "reconcile" {
            return self.reconcile_agy(params);
        }
        if sub == "login.openUrl" {
            let url = params["url"].as_str().context("缺少登录地址")?;
            open_auth_url(url)?;
            return Ok(json!({"opened": true}));
        }
        let mut settings = self.store.settings()?;
        let initial = serde_json::to_value(&settings)?;
        let source = settings
            .sources
            .iter()
            .find(|s| {
                s.id == params["sourceId"].as_str().unwrap_or("")
                    && s.provider == "antigravity"
                    && settings.source_enabled(s)
            })
            .context("请选择已保存且启用的 Antigravity 来源")?
            .clone();

        if sub == "enable" {
            if source.agy_home_id.is_some() {
                return Ok(json!({"enabled": true}));
            }
            ensure!(
                source.quota_command.is_empty(),
                "请先清空此来源的自定义额度命令"
            );
            ensure!(
                !self.store.wakeups()?.iter().any(|r| r
                    .deployment
                    .as_ref()
                    .is_some_and(|d| d.source.id == source.id)),
                "请先移除此来源已部署的旧唤醒任务，再启用多账户管理"
            );
            let root = files::home_path(&source.path);
            for other in settings.sources.iter().filter(|s| {
                s.provider == "antigravity" && s.id != source.id && s.host_id == source.host_id
            }) {
                let same = if source.host_id.is_some() {
                    files::home_path(&other.path) == root
                } else {
                    std::fs::canonicalize(app_store::expand(&files::home_path(&other.path)))
                        .ok()
                        .zip(std::fs::canonicalize(app_store::expand(&root)).ok())
                        .is_some_and(|(a, b)| a == b)
                };
                ensure!(
                    !same,
                    "此目录已有其他历史来源，请先保留单一来源再启用多账户管理"
                );
            }
            let info = backend(&source, &settings, "enable", &json!({}))?;
            let home = info["homeId"]
                .as_str()
                .context("home 标识缺失")?
                .to_string();
            let s = settings
                .sources
                .iter_mut()
                .find(|s| s.id == source.id)
                .unwrap();
            s.agy_home_id = Some(home.clone());
            s.account_id.clear();
            for a in &mut settings.accounts {
                if a.quota_source_id.as_deref() == Some(&source.id) {
                    a.quota_source_id = None;
                }
            }
            if let Ok(list) = backend(&source, &settings, "profiles.list", &json!({}))
                && let Some(profiles) = list["profiles"].as_array()
            {
                for profile in profiles {
                    let Some(pid) = profile["id"].as_str().filter(|p| files::id(p).is_ok()) else {
                        continue;
                    };
                    let Some(identity) = profile["identity"]["key"]
                        .as_str()
                        .filter(|k| !k.is_empty())
                    else {
                        continue;
                    };
                    let reference = format!("{home}:{pid}");
                    if settings.accounts.iter().any(|a| a.has_profile(&reference)) {
                        continue;
                    }
                    if let Some(account) = settings.accounts.iter_mut().find(|a| {
                        a.provider == "antigravity" && a.identity_key.as_deref() == Some(identity)
                    }) {
                        account.connections.push(AccountConnection {
                            source_id: source.id.clone(),
                            profile_id: Some(reference.clone()),
                        });
                        if account.quota_profile_id.is_none() {
                            account.quota_profile_id = Some(reference);
                        }
                    }
                }
            }
            self.store
                .patch_settings(&initial, &serde_json::to_value(&settings)?, true)?;
            return Ok(json!({"enabled": true}));
        }

        ensure!(
            source.agy_home_id.is_some() || matches!(sub, "profiles.inspect" | "profiles.list"),
            "请先启用此来源的 Antigravity 多账户管理"
        );

        // Managed isolated background login (`agyAuth.login.*`)
        if sub.starts_with("login.") {
            return self.managed_agy_login_call(sub, &source, &settings, params);
        }

        if sub == "profiles.bind" {
            let profile = params["profileId"].as_str().context("请选择账户档案")?;
            let info = backend(&source, &settings, "profiles.list", &json!({}))?;
            let p = info["profiles"]
                .as_array()
                .and_then(|rows| rows.iter().find(|p| p["id"] == profile))
                .context("账户档案不存在")?;
            let reference = format!("{}:{profile}", source.agy_home_id.as_deref().unwrap());
            let identity = p["identity"]["key"].as_str().context("无法确认账户身份")?;
            let email = p["identity"]["email"].as_str().unwrap_or("").trim();
            let requested = params["accountId"].as_str().unwrap_or("");
            let existing = settings
                .accounts
                .iter()
                .position(|a| a.has_profile(&reference));
            if let Some(index) = existing {
                ensure!(
                    requested.is_empty() || settings.accounts[index].id == requested,
                    "此登录已连接其他账户，请在账户页管理或恢复原账户"
                );
            }
            let target = existing.or_else(|| {
                settings.accounts.iter().position(|a| {
                    a.provider == "antigravity"
                        && if requested.is_empty() {
                            a.identity_key.as_deref() == Some(identity)
                        } else {
                            a.id == requested
                        }
                })
            });
            let base = serde_json::to_value(&settings)?;
            let index = if let Some(index) = target {
                let a = &settings.accounts[index];
                if let Some(key) = &a.identity_key {
                    ensure!(key == identity, "只能连接同一个 Google 账户");
                }
                index
            } else {
                ensure!(requested.is_empty(), "目标账户不存在");
                settings.accounts.push(Account {
                    id: format!("antigravity-{}", files::new_id()),
                    name: if email.is_empty() {
                        p["name"]
                            .as_str()
                            .filter(|s| !s.trim().is_empty())
                            .unwrap_or("Antigravity 账户")
                    } else {
                        email
                    }
                    .into(),
                    pending_name: email.is_empty(),
                    provider: "antigravity".into(),
                    ..Default::default()
                });
                settings.accounts.len() - 1
            };
            let a = &mut settings.accounts[index];
            if (a.pending_name || a.name == crate::accounts::default_name("antigravity"))
                && !email.is_empty()
            {
                a.name = email.into();
                a.pending_name = false;
            }
            a.identity_key = Some(identity.into());
            if !a.has_profile(&reference) {
                a.connections.push(AccountConnection {
                    source_id: source.id.clone(),
                    profile_id: Some(reference.clone()),
                });
            }
            if a.quota_profile_id.is_none() {
                a.quota_profile_id = Some(reference);
            }
            let created = target.is_none();
            let account = a.id.clone();
            self.store
                .patch_settings(&base, &serde_json::to_value(settings)?, true)?;
            return Ok(json!({"accountId": account, "created": created}));
        }

        if sub == "profiles.remove" {
            let reference = format!(
                "{}:{}",
                source.agy_home_id.as_deref().unwrap(),
                params["profileId"].as_str().unwrap_or("")
            );
            ensure!(
                !self
                    .store
                    .wakeups()?
                    .iter()
                    .any(|r| r.task.codex_profile_id.as_deref() == Some(&reference)),
                "请先移除引用此档案的唤醒任务"
            );
            let result = backend(&source, &settings, "profiles.remove", &params)?;
            for account in &mut settings.accounts {
                account
                    .connections
                    .retain(|c| c.profile_id.as_deref() != Some(&reference));
                if account.quota_profile_id.as_deref() == Some(&reference) {
                    account.quota_profile_id = account
                        .connections
                        .iter()
                        .find_map(|c| c.profile_id.clone());
                }
                if account.profile_refs().is_empty() && account.connections.is_empty() {
                    account.quota_enabled = false;
                }
            }
            self.store
                .patch_settings(&initial, &serde_json::to_value(&settings)?, true)?;
            return Ok(result);
        }

        if sub == "quota" {
            return backend(&source, &settings, "quota", &params);
        }

        if sub == "switch.commit"
            && source.auto_valuation.as_ref().is_some_and(|a| {
                a.enabled && a.consent_version == crate::automatic::CONSENT_VERSION
            })
        {
            params["captureQuotaBoundary"] = json!(true);
        }

        #[cfg(unix)]
        let live_sessions =
            if source.host_id.is_none() && matches!(sub, "profiles.inspect" | "switch.prepare") {
                self.sessions
                    .quota_resume_sessions(&settings, &self.store, false)
                    .sessions
            } else {
                vec![]
            };
        #[cfg(not(unix))]
        let live_sessions = vec![];

        let backend_method = match sub {
            "profiles.inspect" => "inspect",
            other => other,
        };
        let mut result =
            backend_with_sessions(&source, &settings, backend_method, &params, &live_sessions)?;

        if result["cliAvailable"].is_boolean() {
            let account = settings.accounts.iter().find(|a| {
                a.provider == "antigravity"
                    && (params["accountId"].as_str() == Some(&a.id)
                        || (params["accountId"].as_str().is_none_or(str::is_empty)
                            && source.account_id == a.id))
            });
            let key = cli_probe_key(&source, &settings, account);
            let probe = json!({
                "checkedAt": now(),
                "cliAvailable": result["cliAvailable"],
                "cliError": result["cliError"],
                "cliErrorCode": result["cliErrorCode"],
                "resolvedBinary": result["resolvedBinary"],
            });
            let _ = self.store.db.execute(
                "INSERT INTO kv VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                rusqlite::params![key, probe.to_string()],
            );
        }

        if sub == "switch.commit" && result["status"] == "succeeded" {
            let _ = crate::accounts::record_agy_active_identity(
                &self.store,
                &source.id,
                result["currentIdentity"].as_str(),
                now(),
            );
            if self.finish_automatic_switch(&source, &result).is_err() {
                result["statusWarning"] =
                    json!("账户已切换，旧账户末段证据不足；已保留有效样本，新账户将重新建立基线");
            }
            if crate::accounts::codex_switched(&self.store, &source, &params["operationId"])
                .is_err()
            {
                result["statusWarning"] =
                    json!("账户已切换，设备状态缓存更新失败，请重新检查设备状态");
            }
        }
        if sub == "adopt" {
            let _ = crate::accounts::record_agy_active_identity(
                &self.store,
                &source.id,
                result["profile"]["identity"]["key"].as_str(),
                now(),
            );
        }

        let profile_to_bind = if sub == "adopt" {
            result["profile"]["id"].as_str()
        } else if sub == "switch.commit" && result["status"] == "succeeded" {
            result["profileId"].as_str().filter(|profile| {
                let reference =
                    format!("{}:{profile}", source.agy_home_id.as_deref().unwrap_or(""));
                !settings
                    .accounts
                    .iter()
                    .any(|account| account.has_profile(&reference))
            })
        } else {
            None
        };

        if let Some(profile) = profile_to_bind.map(str::to_owned) {
            match self.managed_agy_auth_call(
                "agyAuth.profiles.bind",
                json!({"sourceId": source.id, "profileId": profile, "accountId": params["accountId"]}),
            ) {
                Ok(bound) => {
                    result["accountId"] = bound["accountId"].clone();
                    result["created"] = bound["created"].clone();
                    if let Some(account) = self
                        .store
                        .settings()?
                        .accounts
                        .iter()
                        .find(|a| Some(a.id.as_str()) == bound["accountId"].as_str())
                    {
                        result["accountArchived"] = json!(account.archived);
                        result["quotaEnabled"] = json!(account.quota_enabled);
                    }
                }
                Err(error) if sub == "switch.commit" => {
                    result["statusWarning"] = json!(format!(
                        "账户已切换，但账户列表关联失败：{error}。请读取当前登录并添加到账户。"
                    ));
                }
                Err(error) => return Err(error),
            }
        }
        Ok(result)
    }

    fn managed_agy_login_call(
        &mut self,
        sub: &str,
        source: &Source,
        settings: &Settings,
        params: Value,
    ) -> Result<Value> {
        if sub == "login.start" {
            ensure!(
                source.host_id.is_none(),
                "SSH 远端服务器暂请通过“登录 / 检查”完成首次授权，再用“读取当前登录账户”加入切换列表"
            );
            let mut map = managed_logins().lock().unwrap();
            map.retain(|_, s| managed_active(&s.lock().unwrap().status));
            let loc = location(source, settings);
            let root = loc.root(true)?;
            let replacement = params["profileId"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(|id| files::profile(&root, id))
                .transpose()?;
            let op_id = files::new_id();
            let account_id = params["accountId"].as_str().unwrap_or("").to_owned();
            let session = Arc::new(Mutex::new(ManagedLoginSession {
                operation: crate::operations::context(),
                source: source.id.clone(),
                account_id,
                status: "running".into(),
                message: "正在启动独立登录会话…".into(),
                ..Default::default()
            }));
            map.insert(op_id.clone(), session.clone());
            let snap = managed_snapshot(&op_id, &session.lock().unwrap());
            let source_clone = source.clone();
            let settings_clone = settings.clone();
            let op_clone = op_id.clone();
            let op_ctx = crate::operations::context();
            std::thread::spawn(move || {
                let _op = crate::operations::inherit(op_ctx);
                launch_managed_login(
                    session,
                    op_clone,
                    source_clone,
                    settings_clone,
                    loc,
                    replacement,
                );
            });
            return Ok(snap);
        }

        let op_id = params["operationId"]
            .as_str()
            .or_else(|| params["id"].as_str())
            .context("缺少登录操作标识")?;
        let session = managed_logins()
            .lock()
            .unwrap()
            .get(op_id)
            .cloned()
            .context("登录会话已结束，请重试")?;
        ensure!(
            session.lock().unwrap().source == source.id,
            "登录会话不属于此目录"
        );

        match sub {
            "login.cancel" => {
                let mut s = session.lock().unwrap();
                finish_managed_locked(&mut s, "cancelled", "已取消此次登录", None);
            }
            "login.submitCode" | "login.confirmWorkspace" => {
                let mut s = session.lock().unwrap();
                let confirm = sub == "login.confirmWorkspace";
                let code = if confirm {
                    ""
                } else {
                    params["code"].as_str().context("请输入授权码")?.trim()
                };
                submit_managed_input(&mut s, code, confirm)?;
            }
            "login.verify" => {
                let mut s = session.lock().unwrap();
                s.verify_requested = true;
                s.message = "正在检查独立目录的授权凭据…".into();
            }
            "login.status" => {}
            _ => anyhow::bail!("未知 Antigravity 登录操作"),
        }

        // Auto-bind profile on first status poll after success.
        let need_bind = {
            let s = session.lock().unwrap();
            if s.status == "succeeded" && !s.account_bound {
                s.profile
                    .as_ref()
                    .map(|p| (p.id.clone(), s.account_id.clone()))
            } else {
                None
            }
        };
        if let Some((pid, requested_account_id)) = need_bind {
            let bind_account = params["accountId"]
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or(&requested_account_id);
            let bind_result = self.managed_agy_auth_call(
                "agyAuth.profiles.bind",
                json!({
                    "sourceId": source.id,
                    "profileId": pid,
                    "accountId": bind_account,
                }),
            );
            let mut s = session.lock().unwrap();
            s.account_bound = true;
            match bind_result {
                Ok(bound) => {
                    s.bound_account_id = bound["accountId"].as_str().map(str::to_owned);
                    if let Ok(latest) = self.store.settings()
                        && let Some(acc) = latest
                            .accounts
                            .iter()
                            .find(|a| Some(a.id.as_str()) == s.bound_account_id.as_deref())
                    {
                        s.account_archived = Some(acc.archived);
                        s.quota_enabled = Some(acc.quota_enabled);
                    }
                }
                Err(error) => {
                    s.status = "failed".into();
                    s.error = Some(format!(
                        "登录已保存，但账户连接失败：{error}。可读取已保存登录并重新添加到账户。"
                    ));
                }
            }
        }
        Ok(managed_snapshot(op_id, &session.lock().unwrap()))
    }

    pub(crate) fn reconcile_agy(&mut self, params: Value) -> Result<Value> {
        let settings = self.store.settings()?;
        let source = settings
            .sources
            .iter()
            .find(|s| {
                params["sourceId"] == s.id
                    && s.provider == "antigravity"
                    && settings.source_enabled(s)
            })
            .context("请选择已启用的 Antigravity 来源")?
            .clone();
        let info = backend(&source, &settings, "status", &json!({}))?;
        let _ = crate::accounts::record_agy_active_identity(
            &self.store,
            &source.id,
            info["currentIdentity"].as_str(),
            now(),
        );
        let accounts: Vec<_> = settings
            .accounts
            .iter()
            .filter(|a| {
                a.provider == "antigravity"
                    && !a.archived
                    && params["accountId"]
                        .as_str()
                        .filter(|id| !id.is_empty())
                        .is_none_or(|id| a.id == id)
            })
            .cloned()
            .collect();
        let mut issues = vec![];
        for account in &accounts {
            let Some(identity) = account.identity_key.as_deref() else {
                continue;
            };
            let stored = info["profiles"]
                .as_array()
                .and_then(|ps| {
                    ps.iter()
                        .find(|p| p["identityKey"] == identity && p["credential"] == true)
                })
                .and_then(|p| p["id"].as_str());
            let current = info["currentIdentity"] == identity && info["currentCredential"] == true;
            if !current && stored.is_none() {
                continue;
            }
            let result = (|| -> Result<()> {
                let _critical = crate::operations::critical()?;
                self.managed_agy_auth_call("agyAuth.enable", json!({"sourceId": source.id}))?;
                if let Some(profile) = stored {
                    self.managed_agy_auth_call(
                        "agyAuth.profiles.bind",
                        json!({"sourceId": source.id, "profileId": profile, "accountId": account.id}),
                    )?;
                } else {
                    self.managed_agy_auth_call(
                        "agyAuth.adopt",
                        json!({"sourceId": source.id, "accountId": account.id}),
                    )?;
                }
                Ok(())
            })();
            if let Err(error) = result {
                issues.push(json!({
                    "accountKey": crate::accounts::key(account),
                    "sourceId": source.id,
                    "message": error.to_string(),
                }));
            }
        }
        let latest_settings = self.store.settings()?;
        for account in latest_settings.accounts.iter().filter(|a| {
            a.provider == "antigravity"
                && !a.archived
                && params["accountId"]
                    .as_str()
                    .filter(|id| !id.is_empty())
                    .is_none_or(|id| a.id == id)
        }) {
            crate::operations::check()?;
            match self.account_call(
                "accounts.status.refresh",
                json!({"accountKey": crate::accounts::key(account), "sourceId": source.id}),
            ) {
                Ok(row) if row["error"].is_string() => issues.push(json!({
                    "accountKey": crate::accounts::key(account),
                    "sourceId": source.id,
                    "message": row["error"],
                })),
                Err(error) => issues.push(json!({
                    "accountKey": crate::accounts::key(account),
                    "sourceId": source.id,
                    "message": error.to_string(),
                })),
                _ => {}
            }
        }
        Ok(json!({
            "settings": self.store.settings()?,
            "targets": self.account_targets(&json!({}))?,
            "issues": issues,
        }))
    }

    fn legacy_agy_auth_call(&mut self, method: &str, params: Value) -> Result<Value> {
        let settings = self.store.settings()?;
        let source = settings
            .sources
            .iter()
            .find(|s| params["sourceId"] == s.id && s.provider == "antigravity")
            .context("请选择 Antigravity 目录")?;
        if !matches!(method, "agyAuth.status" | "agyAuth.cancel") {
            ensure!(
                settings.source_enabled(source),
                "目标机器或 Agent 已暂停或未选择，请在设置中恢复"
            );
        }
        let account = settings
            .accounts
            .iter()
            .find(|a| a.provider == source.provider && a.id == source.account_id);
        let mut runtime_source = source.clone();
        if runtime_source.host_id.is_some() {
            runtime_source.proxy = None;
        }
        let configuration = json!([
            runtime_source,
            source
                .host_id
                .as_ref()
                .and_then(|id| settings.hosts.iter().find(|h| &h.id == id)),
            source.host_id.is_none().then_some(&settings.proxy),
            crate::accounts::pre_command(&settings, account, source)
        ])
        .to_string();
        if method == "agyAuth.inspect" {
            return inspect(source, &settings);
        }
        if method == "agyAuth.start" {
            let mut sessions = sessions().lock().unwrap();
            if let Some((id, s)) = sessions.iter().find(|(_, s)| {
                let s = s.lock().unwrap();
                s.source == source.id && s.configuration == configuration && active(&s.phase)
            }) {
                return saved_snapshot(&self.store, source, id, s);
            }
            sessions.retain(|_, s| {
                let s = s.lock().unwrap();
                s.source != source.id || s.configuration != configuration || active(&s.phase)
            });
            let id = crate::codex_auth::files::new_id();
            let revision = json!({"session":id});
            crate::accounts::codex_switched(&self.store, source, &revision)?;
            let session = Arc::new(Mutex::new(Session {
                operation: crate::operations::context(),
                source: source.id.clone(),
                configuration,
                phase: "checking".into(),
                message: "正在检查现有登录…".into(),
                settings: Some(settings.clone()),
                auth_revision: revision,
                ..Default::default()
            }));
            sessions.insert(id.clone(), session.clone());
            let result = snapshot(&id, &session.lock().unwrap());
            let source = source.clone();
            let operation = crate::operations::context();
            std::thread::spawn(move || {
                let _operation = crate::operations::inherit(operation);
                launch(session, source, settings)
            });
            return Ok(result);
        }
        let id = params["id"].as_str().context("缺少登录会话")?;
        let session = sessions()
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .context("登录会话已结束，请重试")?;
        {
            let s = session.lock().unwrap();
            ensure!(s.source == source.id, "登录会话不属于此目录");
            if s.configuration != configuration {
                drop(s);
                finish(&session, "error", "设备配置已变化，请重新登录");
                return Ok(snapshot(id, &session.lock().unwrap()));
            }
        }
        match method {
            "agyAuth.openUrl" => {
                let url = session
                    .lock()
                    .unwrap()
                    .url
                    .clone()
                    .context("尚未收到授权网址")?;
                open_auth_url(&url)?;
            }
            "agyAuth.cancel" => finish(&session, "cancelled", "已取消此次授权，现有登录保留"),
            "agyAuth.verify" => {
                let mut state = session.lock().unwrap();
                ensure!(
                    !matches!(
                        state.phase.as_str(),
                        "checking" | "starting" | "verifying" | "cancelled"
                    ),
                    "正在检查登录或会话已取消"
                );
                let revision = json!({"session":id,"verifiedAt":now(),"attempt":crate::codex_auth::files::new_id()});
                crate::accounts::codex_switched(&self.store, source, &revision)?;
                state.auth_revision = revision;
                state.settings = Some(settings.clone());
                state.persisted = false;
                state.operation = crate::operations::context();
                state.account_status = Value::Null;
                state.observation = Value::Null;
                finish_locked(&mut state, "verifying", "正在验证登录…");
                drop(state);
                let s = session.clone();
                let source = source.clone();
                let verification_settings = settings.clone();
                let operation = crate::operations::context();
                std::thread::spawn(move || {
                    let _operation = crate::operations::inherit(operation);
                    match inspect(&source, &verification_settings) {
                        Ok(observation) => authenticated(&s, observation),
                        Err(_) => finish(
                            &s,
                            "authorizing",
                            "尚未验证到登录，请完成浏览器授权或检查网络后重试",
                        ),
                    }
                });
            }
            "agyAuth.submitCode" | "agyAuth.confirmWorkspace" => {
                let mut s = session.lock().unwrap();
                let code = if method == "agyAuth.confirmWorkspace" {
                    ""
                } else {
                    params["code"].as_str().context("请输入授权码")?.trim()
                };
                submit_input(&mut s, code, method == "agyAuth.confirmWorkspace")?;
            }
            "agyAuth.status" => {}
            _ => anyhow::bail!("未知 Antigravity 登录操作"),
        }
        saved_snapshot(&self.store, source, id, &session)
    }
}

#[cfg(test)]
#[path = "tests.rs"]
mod managed_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn managed_login_recognizes_only_highlighted_google_oauth() {
        let mut output = TerminalOutput::default();
        output.push(b"Select login method:\r\n\x1b[36");
        output.push(b"m> 1. Google OAuth\x1b[0m\r\n  2. API Key\r\n");
        assert!(output.google_oauth_is_selected());
        output.push(b"Select login method:\r\n  1. Google OAuth\r\n> 2. API Key\r\n");
        assert!(!output.google_oauth_is_selected());
        let mut output = TerminalOutput::default();
        output.push(b"> 1. Google OAuth\r\n");
        assert!(!output.google_oauth_is_selected());
    }

    #[test]
    fn authorization_directory_collisions_preserve_existing_files() {
        let root = tempfile::tempdir().unwrap();
        let old = super::auth_directory(root.path(), "same-clock").unwrap();
        std::fs::write(old.join("keep"), "existing").unwrap();
        let next = super::auth_directory(root.path(), "same-clock").unwrap();
        assert_ne!(old, next);
        assert_eq!(
            std::fs::read_to_string(old.join("keep")).unwrap(),
            "existing"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(next).unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
    }

    #[test]
    fn failed_confirmation_write_keeps_the_prompt_and_cancel_clears_it() {
        struct FailedWriter;
        impl Write for FailedWriter {
            fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
                Err(std::io::ErrorKind::BrokenPipe.into())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let mut s = Session {
            phase: "authorizing".into(),
            workspace_confirmation_required: true,
            writer: Some(Box::new(FailedWriter)),
            ..Default::default()
        };
        assert!(submit_input(&mut s, "", true).is_err());
        assert!(s.workspace_confirmation_required);
        assert!(!s.workspace_confirmed);
        assert_eq!(s.output_epoch, 0);
        finish_locked(&mut s, "cancelled", "Cancelled");
        assert!(!s.workspace_confirmation_required);
        assert!(s.writer.is_none());
    }

    #[test]
    fn terminal_parser_ignores_non_workspace_trust_and_split_control_sequences() {
        let mut s = Session::default();
        let mut output = TerminalOutput::default();
        output.push(b"Do you trust this command?\x1b]");
        output.push(b"0;Yes, I trust this folder\x1b");
        output.push(b"\\\n");
        output.observe(&mut s);
        assert!(!s.workspace_confirmation_required);
        output.push(b"\x1b[3");
        output.push(b"2mYes, I trust this fol");
        output.push(b"der\x1b[0m");
        output.observe(&mut s);
        assert!(s.workspace_confirmation_required);
    }

    #[test]
    fn only_authorization_hosts_are_exposed() {
        assert!(authorization_url("https://evil.example/auth").is_none());
        assert!(authorization_url("https://accounts.google.com.evil.example/auth").is_none());
        assert_eq!(
            authorization_url("Open https://accounts.google.com/o/oauth2/auth?state=xyz\r\n"),
            Some("https://accounts.google.com/o/oauth2/auth?state=xyz".into())
        );
    }
}
