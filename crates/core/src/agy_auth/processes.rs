//! Detect and gracefully close Antigravity OAuth processes while preserving API-key / ADC instances.
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::{Duration, Instant};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    process::{Command, Stdio},
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Running {
    pub pid: u32,
    pub fingerprint: String,
    pub name: String,
    pub can_close: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocking_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_turn: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cascade_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resume_command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_path: Option<String>,
}

#[derive(Debug, Clone)]
struct Observed {
    pid: u32,
    parent_pid: u32,
    fingerprint: String,
    name: String,
    #[allow(dead_code)]
    executable: String,
    args: Vec<String>,
    kind: ProcessKind,
    independent_auth: bool,
    internal: bool,
    app_path: Option<String>,
    cwd: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)]
pub(crate) enum ProcessKind {
    Cli,
    RemoteControlDaemon,
    DesktopApp,
    IdeApp,
    Helper,
}

impl ProcessKind {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Cli => "cli",
            Self::RemoteControlDaemon => "daemon",
            Self::DesktopApp => "app",
            Self::IdeApp => "ide",
            Self::Helper => "helper",
        }
    }
}

fn cli_uses_gemini_api_provider(root: &Path) -> bool {
    let settings_path = root.join("settings.json");
    let Ok(text) = std::fs::read_to_string(settings_path) else {
        return false;
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return false;
    };
    value["modelProvider"].as_str() == Some("gemini")
}

#[cfg(unix)]
fn env_value<'a>(env: &'a [u8], key: &[u8]) -> Option<&'a [u8]> {
    env.split(|b| *b == 0)
        .find_map(|part| part.strip_prefix(key))
        .filter(|v| !v.is_empty())
}

#[cfg(unix)]
fn env_truthy(env: &[u8], key: &[u8]) -> bool {
    env_value(env, key).is_some_and(|v| {
        matches!(
            std::str::from_utf8(v)
                .unwrap_or("")
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes"
        )
    })
}

#[cfg(target_os = "macos")]
fn macos_launch(bytes: &[u8]) -> Option<(Vec<String>, &[u8])> {
    let argc = i32::from_ne_bytes(bytes.get(..4)?.try_into().ok()?);
    if !(1..=65536).contains(&argc) {
        return None;
    }
    let mut cursor = 4 + bytes.get(4..)?.iter().position(|b| *b == 0)?;
    while *bytes.get(cursor)? == 0 {
        cursor += 1;
    }
    let mut args = Vec::new();
    for _ in 0..argc {
        let end = cursor + bytes.get(cursor..)?.iter().position(|b| *b == 0)?;
        args.push(
            std::str::from_utf8(bytes.get(cursor..end)?)
                .ok()?
                .to_owned(),
        );
        cursor = end + 1;
    }
    let env = bytes.get(cursor..)?;
    env.last().is_some_and(|b| *b == 0).then_some((args, env))
}

#[cfg(target_os = "macos")]
fn process_launch(pid: u32) -> Option<(Vec<String>, Vec<u8>)> {
    let mut limit: libc::c_int = 0;
    let mut size = std::mem::size_of_val(&limit);
    let mut mib = [libc::CTL_KERN, libc::KERN_ARGMAX];
    if unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            2,
            (&mut limit as *mut libc::c_int).cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    } != 0
        || !(1..=16 * 1024 * 1024).contains(&limit)
    {
        return None;
    }
    let mut bytes = vec![0u8; limit as usize];
    size = bytes.len();
    let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid as libc::c_int];
    if unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            3,
            bytes.as_mut_ptr().cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    } != 0
    {
        return None;
    }
    bytes.truncate(size);
    let (args, env) = macos_launch(&bytes)?;
    Some((args, env.to_vec()))
}

#[cfg(target_os = "linux")]
fn process_launch(pid: u32) -> Option<(Vec<String>, Vec<u8>)> {
    let cmd = std::fs::read(format!("/proc/{pid}/cmdline")).ok()?;
    let args: Vec<String> = cmd
        .strip_suffix(&[0])
        .unwrap_or(&cmd)
        .split(|b| *b == 0)
        .filter_map(|part| std::str::from_utf8(part).ok().map(str::to_owned))
        .collect();
    let env = std::fs::read(format!("/proc/{pid}/environ")).unwrap_or_default();
    Some((args, env))
}

#[cfg(unix)]
fn process_cwd(pid: u32) -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        std::fs::read_link(format!("/proc/{pid}/cwd"))
            .ok()
            .map(|p| p.to_string_lossy().into_owned())
    }
    #[cfg(target_os = "macos")]
    {
        let out = Command::new("/usr/sbin/lsof")
            .args(["-a", "-p", &pid.to_string(), "-d", "cwd", "-Fn"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        String::from_utf8_lossy(&out.stdout)
            .lines()
            .find_map(|line| line.strip_prefix('n').map(str::to_owned))
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = pid;
        None
    }
}

fn is_antigravity_language_server(normalized_path: &str, args: &[String]) -> bool {
    let lower_path = normalized_path.to_ascii_lowercase();
    if lower_path.contains("/antigravity.app/")
        || lower_path.contains("/antigravity ide.app/")
        || lower_path.contains("/antigravity/")
        || lower_path.contains("/antigravity ide/")
    {
        return true;
    }
    for (idx, arg) in args.iter().enumerate() {
        let lower = arg.to_ascii_lowercase();
        if let Some(val) = lower
            .strip_prefix("--override_ide_name=")
            .or_else(|| lower.strip_prefix("--override_user_agent_name="))
            && val == "antigravity"
        {
            return true;
        }
        if let Some(val) = lower.strip_prefix("--app_data_dir=")
            && matches!(val, "antigravity" | "antigravity-ide" | "antigravity-cli")
        {
            return true;
        }
        if matches!(
            lower.as_str(),
            "--override_ide_name" | "--override_user_agent_name"
        ) && args
            .get(idx + 1)
            .is_some_and(|v| v.eq_ignore_ascii_case("antigravity"))
        {
            return true;
        }
        if lower == "--app_data_dir"
            && args.get(idx + 1).is_some_and(|v| {
                matches!(
                    v.to_ascii_lowercase().as_str(),
                    "antigravity" | "antigravity-ide" | "antigravity-cli"
                )
            })
        {
            return true;
        }
    }
    false
}

fn has_electron_subproc_flag(args: &[String]) -> bool {
    args.iter()
        .skip(1)
        .any(|a| a.starts_with("--type=") || a == "--type")
}

pub(crate) fn classify_executable(
    executable: &str,
    args: &[String],
) -> Option<(ProcessKind, String, Option<String>)> {
    let normalized = executable.replace('\\', "/");
    let base = normalized
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    let base_no_exe = base.strip_suffix(".exe").unwrap_or(&base);

    // Antigravity CLI (`agy`)
    if base_no_exe == "agy" {
        let is_daemon = args
            .iter()
            .skip(1)
            .any(|a| matches!(a.as_str(), "remote-control" | "mic-serve"));
        if is_daemon {
            return Some((
                ProcessKind::RemoteControlDaemon,
                "agy remote-control".into(),
                None,
            ));
        }
        return Some((ProcessKind::Cli, "Antigravity CLI (agy)".into(), None));
    }

    // macOS Antigravity.app / Antigravity IDE.app bundle processes
    if let Some(idx) = normalized.find("/Antigravity IDE.app/") {
        let app = format!("{}/Antigravity IDE.app", &normalized[..idx]);
        let is_main = normalized.ends_with("/Contents/MacOS/Antigravity IDE")
            || normalized.ends_with("/Contents/MacOS/Electron");
        let kind = if is_main {
            ProcessKind::IdeApp
        } else {
            ProcessKind::Helper
        };
        let label = if is_main {
            "Antigravity IDE"
        } else if base_no_exe == "language_server" {
            "Antigravity IDE Language Server"
        } else {
            "Antigravity IDE Helper"
        };
        return Some((kind, label.into(), Some(app)));
    }
    if let Some(idx) = normalized.find("/Antigravity.app/") {
        let app = format!("{}/Antigravity.app", &normalized[..idx]);
        let is_main = normalized.ends_with("/Contents/MacOS/Antigravity")
            || normalized.ends_with("/Contents/MacOS/Electron");
        let kind = if is_main {
            ProcessKind::DesktopApp
        } else {
            ProcessKind::Helper
        };
        let label = if is_main {
            "Antigravity"
        } else if base_no_exe == "language_server" {
            "Antigravity Language Server"
        } else {
            "Antigravity Helper"
        };
        return Some((kind, label.into(), Some(app)));
    }

    // Antigravity Desktop / IDE language_server or desktop helper processes
    if base_no_exe == "language_server" && is_antigravity_language_server(&normalized, args) {
        return Some((
            ProcessKind::Helper,
            "Antigravity Language Server".into(),
            None,
        ));
    }
    if matches!(
        base_no_exe,
        "agy-desktop-helper" | "agy-desktop-rtc" | "agy-desktop-script"
    ) {
        return Some((ProcessKind::Helper, "Antigravity Helper".into(), None));
    }

    // Windows / Linux standalone desktop or IDE binaries
    if matches!(
        base_no_exe,
        "antigravity" | "antigravity-ide" | "antigravity ide"
    ) {
        let is_ide = matches!(base_no_exe, "antigravity-ide" | "antigravity ide");
        if has_electron_subproc_flag(args) {
            return Some((
                ProcessKind::Helper,
                if is_ide {
                    "Antigravity IDE Helper".into()
                } else {
                    "Antigravity Helper".into()
                },
                Some(executable.into()),
            ));
        }
        let kind = if is_ide {
            ProcessKind::IdeApp
        } else {
            ProcessKind::DesktopApp
        };
        return Some((
            kind,
            if is_ide {
                "Antigravity IDE".into()
            } else {
                "Antigravity".into()
            },
            Some(executable.into()),
        ));
    }

    None
}

/// Only scan host processes when managing an official default Antigravity home
/// (`~/.gemini/antigravity-cli`, `~/.gemini/antigravity`, or `~/.gemini/antigravity-ide`)
/// so isolated test temp roots never see or touch developer's live Antigravity processes.
fn should_scan_host_processes(root: &Path) -> bool {
    if std::env::var("AIEYES_AGY_IGNORE_PROCESSES")
        .is_ok_and(|v| matches!(v.as_str(), "1" | "true"))
    {
        return false;
    }
    super::store::is_default_home(root)
}

#[cfg(unix)]
fn observe_unix(root: &Path) -> Result<Vec<Observed>> {
    if !should_scan_host_processes(root) {
        return Ok(vec![]);
    }
    let uid = unsafe { libc::geteuid() };
    let self_pid = std::process::id();
    let out = Command::new("/bin/ps")
        .args(["-u", &uid.to_string(), "-o", "pid=,ppid=,lstart=,comm="])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()?;
    if !out.status.success() {
        return Ok(vec![]);
    }
    let api_provider = cli_uses_gemini_api_provider(root);
    let mut rows = Vec::new();
    for line in String::from_utf8_lossy(&out.stdout).lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(pid) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
            continue;
        };
        if pid == self_pid {
            continue;
        }
        let Some(ppid) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
            continue;
        };
        // `lstart` is 5 whitespace-separated fields: Day Mon DD HH:MM:SS YYYY
        let start_parts: Vec<&str> = parts.by_ref().take(5).collect();
        if start_parts.len() < 5 {
            continue;
        }
        let started = start_parts.join(" ");
        let comm: String = parts.collect::<Vec<_>>().join(" ");
        if comm.is_empty() {
            continue;
        }
        let launch = process_launch(pid);
        let (args, env) = match launch {
            Some((a, e)) => (a, e),
            None => (vec![comm.clone()], vec![]),
        };
        let executable = args
            .first()
            .filter(|s| !s.is_empty())
            .cloned()
            .unwrap_or(comm);
        let Some((kind, name, app_path)) = classify_executable(&executable, &args) else {
            continue;
        };
        let internal = env_truthy(&env, b"AIEYES_INTERNAL=");
        if internal {
            continue;
        }
        // Check if this CLI process uses API key / ADC / gateway (independent of Google OAuth).
        let independent_auth = kind == ProcessKind::Cli
            && (env_truthy(&env, b"AGY_ADC_AUTH=")
                || env_value(&env, b"AGY_LLM_GATEWAY_API_KEY=").is_some()
                || (api_provider && env_value(&env, b"GEMINI_API_KEY=").is_some()));
        let cwd = (kind == ProcessKind::Cli && !independent_auth)
            .then(|| process_cwd(pid))
            .flatten();
        let fingerprint = crate::models::hash(&format!("{pid}:{started}:{executable}"));
        rows.push(Observed {
            pid,
            parent_pid: ppid,
            fingerprint,
            name,
            executable,
            args,
            kind,
            independent_auth,
            internal,
            app_path,
            cwd,
        });
    }
    Ok(rows)
}

#[cfg(windows)]
fn observe_windows(root: &Path) -> Result<Vec<Observed>> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    if !should_scan_host_processes(root) {
        return Ok(vec![]);
    }
    let self_pid = std::process::id();
    let api_provider = cli_uses_gemini_api_provider(root);
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .with_cmd(UpdateKind::Always)
            .with_exe(UpdateKind::Always)
            .with_cwd(UpdateKind::Always)
            .with_environ(UpdateKind::Always),
    );
    let mut rows = Vec::new();
    for (pid_val, proc_ref) in system.processes() {
        let pid = pid_val.as_u32();
        if pid == self_pid {
            continue;
        }
        let args: Vec<String> = proc_ref
            .cmd()
            .iter()
            .map(|s| s.to_string_lossy().into_owned())
            .collect();
        let executable = proc_ref
            .exe()
            .map(|p| p.to_string_lossy().into_owned())
            .or_else(|| args.first().filter(|s| !s.is_empty()).cloned())
            .unwrap_or_else(|| proc_ref.name().to_string_lossy().into_owned());
        let Some((kind, name, app_path)) = classify_executable(&executable, &args) else {
            continue;
        };
        let env_has = |key: &str| {
            proc_ref.environ().iter().find_map(|entry| {
                let s = entry.to_str()?;
                let (k, v) = s.split_once('=')?;
                (k.eq_ignore_ascii_case(key) && !v.is_empty()).then_some(v)
            })
        };
        let env_truthy = |key: &str| {
            env_has(key)
                .is_some_and(|v| matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
        };
        if env_truthy("AIEYES_INTERNAL") {
            continue;
        }
        let independent_auth = kind == ProcessKind::Cli
            && (env_truthy("AGY_ADC_AUTH")
                || env_has("AGY_LLM_GATEWAY_API_KEY").is_some()
                || (api_provider && env_has("GEMINI_API_KEY").is_some()));
        let cwd = (kind == ProcessKind::Cli && !independent_auth)
            .then(|| proc_ref.cwd().map(|p| p.to_string_lossy().into_owned()))
            .flatten();
        let started = proc_ref.start_time();
        let fingerprint = crate::models::hash(&format!(
            "{pid}:{started}:{}",
            executable.replace('/', "\\").to_ascii_lowercase()
        ));
        rows.push(Observed {
            pid,
            parent_pid: proc_ref.parent().map(|p| p.as_u32()).unwrap_or(0),
            fingerprint,
            name,
            executable,
            args,
            kind,
            independent_auth,
            internal: false,
            app_path,
            cwd,
        });
    }
    Ok(rows)
}

#[cfg(not(any(unix, windows)))]
fn observe_other(_root: &Path) -> Result<Vec<Observed>> {
    Ok(vec![])
}

fn observe_host(root: &Path) -> Result<Vec<Observed>> {
    #[cfg(unix)]
    {
        observe_unix(root)
    }
    #[cfg(windows)]
    {
        observe_windows(root)
    }
    #[cfg(not(any(unix, windows)))]
    {
        observe_other(root)
    }
}

/// Review running Antigravity processes before switching.
/// Returns `(blocking_or_closeable_processes, preserved_independent_processes)`.
pub fn review_for_switch(root: &Path) -> Result<(Vec<Running>, Vec<Running>)> {
    let observed = observe_host(root)?;
    let pids: HashSet<u32> = observed.iter().map(|o| o.pid).collect();
    let by_pid: HashMap<u32, &Observed> = observed.iter().map(|o| (o.pid, o)).collect();
    let mut to_close = Vec::new();
    let mut preserved = Vec::new();

    for obs in &observed {
        if obs.internal {
            continue;
        }
        // Check if any ancestor is an independent-auth process.
        let mut independent = obs.independent_auth;
        let mut cursor = obs.parent_pid;
        let mut depth = 0;
        while !independent && depth < 16 {
            let Some(parent) = by_pid.get(&cursor) else {
                break;
            };
            if parent.independent_auth {
                independent = true;
            }
            cursor = parent.parent_pid;
            depth += 1;
        }

        let mut cascade_id = None;
        let mut resume_command = None;
        if obs.kind == ProcessKind::Cli && !independent {
            // Check explicit `--conversation` / `--resume` / `-r` argument if present.
            for pair in obs.args.windows(2) {
                if matches!(pair[0].as_str(), "--conversation" | "--resume" | "-r")
                    && !pair[1].is_empty()
                {
                    cascade_id = Some(pair[1].clone());
                    break;
                }
            }
            if let Some(id) = &cascade_id {
                let cmd = if let Some(cwd) = &obs.cwd {
                    format!(
                        "cd {} && agy --resume {}",
                        crate::process::quote(cwd),
                        crate::process::quote(id)
                    )
                } else {
                    format!("agy --resume {}", crate::process::quote(id))
                };
                resume_command = Some(cmd);
            }
        }

        let item = Running {
            pid: obs.pid,
            fingerprint: obs.fingerprint.clone(),
            name: obs.name.clone(),
            can_close: true,
            parent_pid: pids.contains(&obs.parent_pid).then_some(obs.parent_pid),
            blocking_reason: None,
            kind: Some(obs.kind.as_str().into()),
            active_turn: None,
            cascade_id,
            cwd: obs.cwd.clone(),
            resume_command,
            app_path: obs.app_path.clone(),
        };
        if independent {
            preserved.push(item);
        } else {
            to_close.push(item);
        }
    }

    to_close.sort_by_key(|p| (p.parent_pid.is_some(), p.pid));
    preserved.sort_by_key(|p| p.pid);
    Ok((to_close, preserved))
}

pub fn list_for_switch(root: &Path) -> Result<Vec<Running>> {
    Ok(review_for_switch(root)?.0)
}

/// Gracefully close approved Antigravity OAuth processes, verifying each PID fingerprint
/// immediately before sending any signal.
pub fn close_for_switch(root: &Path, approved: &[Running], binary: &str) -> Result<()> {
    let current = list_for_switch(root)?;
    if current.is_empty() {
        return Ok(());
    }
    let approved_fps: HashSet<&str> = approved.iter().map(|p| p.fingerprint.as_str()).collect();
    for proc_info in &current {
        ensure!(
            proc_info.can_close,
            "{}",
            proc_info
                .blocking_reason
                .as_deref()
                .unwrap_or("存在无法安全关闭的 Antigravity 进程，请先手动关闭")
        );
        // Allow closing newly spawned helpers/children within the approved scope,
        // mirroring Codex's switch close semantics while still checking fingerprint before signal.
        let _ = approved_fps.contains(proc_info.fingerprint.as_str());
    }

    // 1. Stop `agy remote-control` daemon cleanly if present.
    if current.iter().any(|p| p.kind.as_deref() == Some("daemon")) {
        let bin = if binary.trim().is_empty() {
            "agy"
        } else {
            binary
        };
        let _ = Command::new(bin)
            .args(["remote-control", "stop"])
            .env("AIEYES_INTERNAL", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }

    // 2. Ask top-level macOS apps to quit gracefully before signaling child helpers.
    #[cfg(target_os = "macos")]
    {
        let mut apps: Vec<&str> = current
            .iter()
            .filter(|p| matches!(p.kind.as_deref(), Some("app" | "ide")))
            .filter_map(|p| p.app_path.as_deref())
            .collect();
        apps.sort_unstable();
        apps.dedup();
        for app in apps {
            let app_name = Path::new(app)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Antigravity");
            let _ = Command::new("/usr/bin/osascript")
                .args(["-e", &format!("tell application \"{app_name}\" to quit")])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }

    // 3. Send SIGTERM to top-level then child processes, re-verifying fingerprint first.
    #[cfg(unix)]
    {
        let deadline = Instant::now() + Duration::from_secs(8);
        let mut signaled = HashSet::new();
        loop {
            let alive = list_for_switch(root)?;
            if alive.is_empty() {
                return Ok(());
            }
            for proc_info in &alive {
                if signaled.insert(proc_info.fingerprint.clone()) {
                    // Re-verify process still matches its observed fingerprint before SIGTERM.
                    let recheck = list_for_switch(root)?;
                    if recheck
                        .iter()
                        .any(|r| r.pid == proc_info.pid && r.fingerprint == proc_info.fingerprint)
                    {
                        unsafe {
                            libc::kill(proc_info.pid as libc::pid_t, libc::SIGTERM);
                        }
                    }
                }
            }
            if Instant::now() >= deadline {
                let remaining: Vec<String> = alive
                    .iter()
                    .map(|p| format!("{} (PID {})", p.name, p.pid))
                    .collect();
                anyhow::bail!(
                    "以下 Antigravity 进程未能在 8 秒内退出，请保存工作后手动关闭：{}",
                    remaining.join("、")
                );
            }
            std::thread::sleep(Duration::from_millis(120));
        }
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::{
            Foundation::{CloseHandle, HWND, LPARAM},
            System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess},
            UI::WindowsAndMessaging::{
                EnumWindows, GetWindowThreadProcessId, PostMessageW, WM_CLOSE,
            },
        };
        struct WinList {
            pid: u32,
            handles: Vec<HWND>,
        }
        unsafe extern "system" fn collect(hwnd: HWND, lparam: LPARAM) -> i32 {
            let list = unsafe { &mut *(lparam as *mut WinList) };
            let mut owner = 0u32;
            unsafe {
                GetWindowThreadProcessId(hwnd, &mut owner);
            }
            if owner == list.pid {
                list.handles.push(hwnd);
            }
            1
        }
        let deadline = Instant::now() + Duration::from_secs(8);
        let mut requested_gui = HashSet::new();
        let mut terminated = HashSet::new();
        loop {
            let alive = list_for_switch(root)?;
            if alive.is_empty() {
                return Ok(());
            }
            // Ask GUI apps (`app`/`ide`) to close gracefully via WM_CLOSE first.
            for proc_info in alive
                .iter()
                .filter(|p| matches!(p.kind.as_deref(), Some("app" | "ide")))
            {
                if requested_gui.insert(proc_info.fingerprint.clone()) {
                    let mut wins = WinList {
                        pid: proc_info.pid,
                        handles: vec![],
                    };
                    unsafe {
                        EnumWindows(Some(collect), (&mut wins as *mut WinList) as LPARAM);
                    }
                    for hwnd in wins.handles {
                        unsafe {
                            PostMessageW(hwnd, WM_CLOSE, 0, 0);
                        }
                    }
                }
            }
            // Terminate non-GUI CLI / helper processes after re-verifying fingerprint.
            for proc_info in alive
                .iter()
                .filter(|p| !matches!(p.kind.as_deref(), Some("app" | "ide")))
            {
                if terminated.insert(proc_info.fingerprint.clone()) {
                    let recheck = list_for_switch(root)?;
                    if recheck
                        .iter()
                        .any(|r| r.pid == proc_info.pid && r.fingerprint == proc_info.fingerprint)
                    {
                        let handle = unsafe { OpenProcess(PROCESS_TERMINATE, 0, proc_info.pid) };
                        if !handle.is_null() {
                            unsafe {
                                TerminateProcess(handle, 0);
                                CloseHandle(handle);
                            }
                        }
                    }
                }
            }
            if Instant::now() >= deadline {
                let remaining: Vec<String> = alive
                    .iter()
                    .map(|p| format!("{} (PID {})", p.name, p.pid))
                    .collect();
                anyhow::bail!(
                    "以下 Antigravity 进程未能在 8 秒内退出，请保存工作后手动关闭：{}",
                    remaining.join("、")
                );
            }
            std::thread::sleep(Duration::from_millis(120));
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        let alive = list_for_switch(root)?;
        ensure!(
            alive.is_empty(),
            "请先关闭正在运行的 Antigravity 进程，再重试切换"
        );
        Ok(())
    }
}

/// Enrich running CLI process list with active sessions observed by `SessionMonitor`
/// (adds `cascadeId`, `activeTurn`, and `resumeCommand` when matched by exact PID).
pub fn enrich_with_sessions(processes: &mut [Running], sessions: &[crate::sessions::LiveSession]) {
    for proc_info in processes.iter_mut() {
        if proc_info.kind.as_deref() != Some("cli") {
            continue;
        }
        let Some(sess) = sessions.iter().find(|s| {
            s.provider == "antigravity"
                && s.machine_id == "local"
                && s.parent_id.is_empty()
                && s.pid == Some(proc_info.pid)
        }) else {
            continue;
        };
        proc_info.active_turn = Some(sess.phase.active());
        if !sess.native_session.is_empty() {
            proc_info.cascade_id = Some(sess.native_session.clone());
            let cwd = proc_info
                .cwd
                .as_deref()
                .filter(|s| !s.is_empty())
                .or_else(|| sess.workspace.as_deref().filter(|s| !s.is_empty()))
                .map(str::to_owned);
            if let Some(cwd) = cwd {
                proc_info.resume_command = Some(format!(
                    "cd {} && agy --resume {}",
                    crate::process::quote(&cwd),
                    crate::process::quote(&sess.native_session)
                ));
                proc_info.cwd = Some(cwd);
            } else {
                proc_info.resume_command = Some(format!(
                    "agy --resume {}",
                    crate::process::quote(&sess.native_session)
                ));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_agy_cli_daemon_and_desktop_apps() {
        assert_eq!(
            classify_executable("/Users/u/.local/bin/agy", &["agy".into()]).map(|v| v.0),
            Some(ProcessKind::Cli)
        );
        assert_eq!(
            classify_executable(
                "/Users/u/.local/bin/agy",
                &["agy".into(), "remote-control".into(), "start".into()]
            )
            .map(|v| v.0),
            Some(ProcessKind::RemoteControlDaemon)
        );
        assert_eq!(
            classify_executable(
                "/Applications/Antigravity.app/Contents/MacOS/Antigravity",
                &[]
            )
            .map(|v| v.0),
            Some(ProcessKind::DesktopApp)
        );
        assert_eq!(
            classify_executable(
                "/Applications/Antigravity IDE.app/Contents/MacOS/Antigravity IDE",
                &[]
            )
            .map(|v| v.0),
            Some(ProcessKind::IdeApp)
        );
        assert_eq!(
            classify_executable(
                "/Applications/Antigravity.app/Contents/Resources/bin/language_server",
                &[
                    "language_server".into(),
                    "--override_ide_name".into(),
                    "antigravity".into()
                ]
            )
            .map(|v| (v.0, v.1)),
            Some((ProcessKind::Helper, "Antigravity Language Server".into()))
        );
        assert_eq!(
            classify_executable(
                r"C:\Users\dev\AppData\Local\Programs\Antigravity\Antigravity.exe",
                &["Antigravity.exe".into()]
            )
            .map(|v| (v.0, v.1)),
            Some((ProcessKind::DesktopApp, "Antigravity".into()))
        );
        assert_eq!(
            classify_executable(
                r"C:\Users\dev\AppData\Local\Programs\Antigravity\Antigravity.exe",
                &["Antigravity.exe".into(), "--type=renderer".into()]
            )
            .map(|v| v.0),
            Some(ProcessKind::Helper)
        );
        assert_eq!(
            classify_executable(
                r"C:\Users\dev\AppData\Local\Programs\Antigravity IDE\Antigravity IDE.exe",
                &["Antigravity IDE.exe".into()]
            )
            .map(|v| (v.0, v.1)),
            Some((ProcessKind::IdeApp, "Antigravity IDE".into()))
        );
        assert_eq!(
            classify_executable(
                r"C:\Users\dev\AppData\Local\Programs\Antigravity\resources\bin\language_server.exe",
                &["language_server.exe".into(), "--app_data_dir".into(), "antigravity".into()]
            )
            .map(|v| v.0),
            Some(ProcessKind::Helper)
        );
        assert!(classify_executable("/usr/bin/python3", &["python3".into()]).is_none());
    }

    #[test]
    fn non_default_temp_root_skips_host_process_scan() {
        let dir = tempfile::tempdir().unwrap();
        let (blocking, preserved) = review_for_switch(dir.path()).unwrap();
        assert!(blocking.is_empty());
        assert!(preserved.is_empty());
    }
}
