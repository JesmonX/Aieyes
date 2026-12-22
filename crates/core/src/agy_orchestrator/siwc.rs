//! ChatGPT SIWC (Sign in with ChatGPT) authorization, encrypted storage and
//! model discovery for AGY Orchestrator Codex subscriptions.
use super::*;
use ring::rand::{SecureRandom, SystemRandom};
use std::{
    process::Child,
    sync::{Arc, Mutex, OnceLock, mpsc},
};

const MASTER_KEY_REF: &str = "agy-siwc-master";

struct LoginSession {
    operation_id: String,
    subscription_id: String,
    state: Arc<Mutex<LoginState>>,
    child: Arc<Mutex<Option<Child>>>,
}

#[derive(Clone)]
struct LoginState {
    status: String,
    auth_url: Option<String>,
    error: Option<String>,
    account: Option<Value>,
}

static ACTIVE_LOGIN: OnceLock<Mutex<Option<LoginSession>>> = OnceLock::new();

fn active_login() -> &'static Mutex<Option<LoginSession>> {
    ACTIVE_LOGIN.get_or_init(|| Mutex::new(None))
}

fn generate_hex_key() -> Result<String> {
    let rng = SystemRandom::new();
    let mut bytes = [0u8; 32];
    rng.fill(&mut bytes)
        .map_err(|_| anyhow::anyhow!("无法生成加密密钥"))?;
    let mut hex = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Ok(hex)
}

pub(super) fn master_key(create: bool) -> Result<Option<String>> {
    if let Ok(existing) = credentials::read_agent(MASTER_KEY_REF)
        && existing.len() == 64
        && existing.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Ok(Some(existing));
    }
    if !create {
        return Ok(None);
    }
    let generated = generate_hex_key()?;
    credentials::save_agent(MASTER_KEY_REF, &generated)?;
    Ok(Some(generated))
}

pub(super) fn extract_assets() -> Result<tempfile::TempDir> {
    let tmp = tempfile::tempdir()?;
    fs::create_dir(tmp.path().join("vendor"))?;
    for (name, data) in ASSETS {
        fs::write(tmp.path().join(name), data)?;
    }
    Ok(tmp)
}

fn safe_id(sub_id: &str) -> Result<&str> {
    ensure!(
        !sub_id.is_empty() && sub_id.len() <= 64 && sub_id.bytes().all(|b| b.is_ascii_hexdigit()),
        "Invalid subscription"
    );
    Ok(sub_id)
}

pub(super) fn storage_file(dir: &Path, sub_id: &str) -> Result<std::path::PathBuf> {
    Ok(dir.join("siwc").join(format!("{}.json", safe_id(sub_id)?)))
}

fn meta_file(dir: &Path, sub_id: &str) -> Result<std::path::PathBuf> {
    Ok(dir
        .join("siwc")
        .join(format!("{}.meta.json", safe_id(sub_id)?)))
}

pub(super) fn status_meta(dir: &Path, sub_id: &str) -> Value {
    let Ok(cred) = storage_file(dir, sub_id) else {
        return json!({"status": "disconnected", "sharing": false});
    };
    if !cred.is_file() {
        return json!({"status": "disconnected", "sharing": false});
    }
    if let Ok(path) = meta_file(dir, sub_id)
        && let Ok(raw) = fs::read_to_string(path)
        && let Ok(meta) = serde_json::from_str::<Value>(&raw)
        && meta["status"].is_string()
    {
        return meta;
    }
    json!({"status": "connected", "sharing": true})
}

fn run_helper_sync(proxy: Option<&ProxyConfig>, payload: Value) -> Result<Value> {
    let tmp = extract_assets()?;
    let mut child = node(&tmp.path().join("siwc-helper.cjs"), proxy)?
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("Node.js 22+ required")?;
    if let Some(mut stdin) = child.stdin.take() {
        serde_json::to_writer(&mut stdin, &payload)?;
        stdin.write_all(b"\n")?;
    }
    let mut line = String::new();
    if let Some(stdout) = child.stdout.take() {
        BufReader::new(stdout).read_line(&mut line)?;
    }
    let status = child.wait()?;
    let parsed: Value = serde_json::from_str(line.trim()).unwrap_or(Value::Null);
    if !status.success() || parsed["event"] == "failed" {
        let msg = parsed["error"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or("ChatGPT 订阅请求失败，请检查网络或重新授权。");
        bail!("{msg}");
    }
    Ok(parsed)
}

pub(super) fn discover_models(
    dir: &Path,
    proxy: Option<&ProxyConfig>,
    sub_id: &str,
) -> Result<Vec<Value>> {
    let cred = storage_file(dir, sub_id)?;
    ensure!(cred.is_file(), "请先完成该订阅的 ChatGPT 授权");
    let key = master_key(false)?.context("请先完成该订阅的 ChatGPT 授权")?;
    let response = run_helper_sync(
        proxy,
        json!({
            "action": "models",
            "directory": dir,
            "subscriptionId": sub_id,
            "masterKey": key,
        }),
    )?;
    let rows = response["models"]
        .as_array()
        .cloned()
        .context("ChatGPT 订阅未返回可用模型")?;
    ensure!(!rows.is_empty(), "该订阅未返回可用模型");
    Ok(rows)
}

pub(super) fn logout(dir: &Path, proxy: Option<&ProxyConfig>, sub_id: &str) {
    // Cancel any in-flight login targeting this subscription.
    if let Ok(mut guard) = active_login().lock()
        && guard
            .as_ref()
            .is_some_and(|session| session.subscription_id == sub_id)
        && let Some(session) = guard.take()
    {
        if let Ok(mut child_guard) = session.child.lock()
            && let Some(mut child) = child_guard.take()
        {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Ok(mut st) = session.state.lock() {
            st.status = "cancelled".into();
        }
    }
    if let Ok(cred) = storage_file(dir, sub_id) {
        if cred.is_file()
            && let Ok(Some(key)) = master_key(false)
        {
            let _ = run_helper_sync(
                proxy,
                json!({
                    "action": "logout",
                    "directory": dir,
                    "subscriptionId": sub_id,
                    "masterKey": key,
                }),
            );
        }
        let _ = fs::remove_file(cred);
    }
    if let Ok(meta) = meta_file(dir, sub_id) {
        let _ = fs::remove_file(meta);
    }
}

fn cancel_session(session: LoginSession) {
    if let Ok(mut st) = session.state.lock()
        && st.status == "waiting"
    {
        st.status = "cancelled".into();
    }
    if let Ok(mut child_guard) = session.child.lock()
        && let Some(mut child) = child_guard.take()
    {
        let _ = child.kill();
        let _ = child.wait();
    }
}

pub(super) fn start_login(
    dir: &Path,
    proxy: Option<&ProxyConfig>,
    sub_id: &str,
    reset: bool,
    reconsent: bool,
) -> Result<Value> {
    safe_id(sub_id)?;
    // Replace any prior pending authorization session so no stale callback server lingers.
    if let Ok(mut guard) = active_login().lock()
        && let Some(previous) = guard.take()
    {
        cancel_session(previous);
    }
    let key = master_key(true)?.context("系统凭据库不可用")?;
    let tmp = extract_assets()?;
    let mut child = node(&tmp.path().join("siwc-helper.cjs"), proxy)?
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("Node.js 22+ required")?;
    if let Some(mut stdin) = child.stdin.take() {
        serde_json::to_writer(
            &mut stdin,
            &json!({
                "action": "login",
                "directory": dir,
                "subscriptionId": sub_id,
                "masterKey": key,
                "reset": reset,
                "reconsent": reconsent,
            }),
        )?;
        stdin.write_all(b"\n")?;
    }
    let stdout = child.stdout.take().context("无法启动 ChatGPT 授权服务")?;
    let operation_id = files::new_id();
    let state = Arc::new(Mutex::new(LoginState {
        status: "waiting".into(),
        auth_url: None,
        error: None,
        account: None,
    }));
    let child_slot = Arc::new(Mutex::new(Some(child)));
    let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<String, String>>(1);

    let bg_state = Arc::clone(&state);
    let bg_child = Arc::clone(&child_slot);
    std::thread::spawn(move || {
        let _keep_assets = tmp;
        let mut reader = BufReader::new(stdout);
        let mut sent_ready = false;
        loop {
            let mut line = String::new();
            match reader.read_line(&mut line) {
                Ok(0) => break,
                Ok(_) => {
                    let Ok(msg) = serde_json::from_str::<Value>(line.trim()) else {
                        continue;
                    };
                    match msg["event"].as_str() {
                        Some("auth_url") => {
                            if let Some(url) = msg["url"].as_str() {
                                if let Ok(mut st) = bg_state.lock() {
                                    st.auth_url = Some(url.to_owned());
                                }
                                if !sent_ready {
                                    sent_ready = true;
                                    let _ = ready_tx.send(Ok(url.to_owned()));
                                }
                            }
                        }
                        Some("succeeded") => {
                            if let Ok(mut st) = bg_state.lock() {
                                st.status = "succeeded".into();
                                st.account = msg["status"]["account"]
                                    .is_object()
                                    .then(|| msg["status"]["account"].clone());
                            }
                            if !sent_ready {
                                sent_ready = true;
                                let _ = ready_tx.send(Ok(String::new()));
                            }
                            break;
                        }
                        Some("failed") => {
                            let err = msg["error"]
                                .as_str()
                                .filter(|s| !s.is_empty())
                                .unwrap_or("ChatGPT 授权失败。")
                                .to_owned();
                            if let Ok(mut st) = bg_state.lock()
                                && st.status == "waiting"
                            {
                                st.status = "failed".into();
                                st.error = Some(err.clone());
                            }
                            if !sent_ready {
                                sent_ready = true;
                                let _ = ready_tx.send(Err(err));
                            }
                            break;
                        }
                        _ => {}
                    }
                }
                Err(_) => break,
            }
        }
        if let Ok(mut guard) = bg_child.lock()
            && let Some(mut child) = guard.take()
        {
            let _ = child.wait();
        }
        if let Ok(mut st) = bg_state.lock()
            && st.status == "waiting"
        {
            st.status = "failed".into();
            st.error = Some("ChatGPT 授权服务已退出，请重试。".into());
        }
        if !sent_ready {
            let _ = ready_tx.send(Err(
                "无法生成 ChatGPT 授权链接，请检查网络或代理设置。".into()
            ));
        }
    });

    match ready_rx.recv_timeout(Duration::from_secs(20)) {
        Ok(Ok(url)) => {
            let session = LoginSession {
                operation_id: operation_id.clone(),
                subscription_id: sub_id.to_owned(),
                state: Arc::clone(&state),
                child: Arc::clone(&child_slot),
            };
            if let Ok(mut guard) = active_login().lock() {
                *guard = Some(session);
            }
            let snapshot = state.lock().unwrap().clone();
            Ok(json!({
                "operationId": operation_id,
                "subscriptionId": sub_id,
                "status": snapshot.status,
                "authUrl": snapshot.auth_url.or(Some(url)),
                "account": snapshot.account,
            }))
        }
        Ok(Err(err)) => {
            if let Ok(mut guard) = child_slot.lock()
                && let Some(mut child) = guard.take()
            {
                let _ = child.kill();
                let _ = child.wait();
            }
            bail!("{err}");
        }
        Err(_) => {
            if let Ok(mut guard) = child_slot.lock()
                && let Some(mut child) = guard.take()
            {
                let _ = child.kill();
                let _ = child.wait();
            }
            bail!("获取 ChatGPT 授权链接超时，请检查网络或代理设置。");
        }
    }
}

pub(super) fn login_status(operation_id: &str) -> Value {
    let guard = active_login().lock().unwrap();
    let Some(session) = guard.as_ref() else {
        return json!({"operationId": operation_id, "status": "failed", "error": "授权会话已结束，请重新开始。"});
    };
    if !operation_id.is_empty() && session.operation_id != operation_id {
        return json!({"operationId": operation_id, "status": "failed", "error": "授权会话已过期，请重新开始。"});
    }
    let st = session.state.lock().unwrap().clone();
    json!({
        "operationId": session.operation_id,
        "subscriptionId": session.subscription_id,
        "status": st.status,
        "authUrl": st.auth_url,
        "error": st.error,
        "account": st.account,
    })
}

pub(super) fn cancel_login(operation_id: Option<&str>) -> Value {
    if let Ok(mut guard) = active_login().lock() {
        let matches = guard.as_ref().is_some_and(|session| {
            operation_id.is_none_or(|id| id.is_empty() || session.operation_id == id)
        });
        if matches && let Some(session) = guard.take() {
            cancel_session(session);
        }
    }
    json!({"ok": true, "status": "cancelled"})
}
