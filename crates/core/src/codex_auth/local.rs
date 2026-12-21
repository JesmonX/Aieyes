use super::{
    files::{self, Profile},
    processes,
    rpc::Rpc,
};
use crate::{
    models::{ProxyConfig, now},
    store::expand,
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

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
    fn rpc(&self, root: &Path, managed: bool) -> Result<Rpc> {
        Rpc::start_with_pre_command(
            &self.binary,
            root,
            &self.proxy,
            managed,
            &self.pre_command,
            &self.shell,
        )
    }
    pub fn root(&self) -> Result<PathBuf> {
        let root = expand(&self.path);
        ensure!(root.is_dir(), "Codex 目录不存在");
        files::safe(&root)?;
        // PowerShell/cmd launchers cannot reliably use verbatim Windows paths as cwd.
        dunce::canonicalize(root).context("无法读取 Codex 目录")
    }
}
fn layout(root: &Path, profile: &str, kind: &str) -> Result<PathBuf> {
    let dir = root
        .join(".aieyes/codex")
        .join(files::id(profile)?)
        .join(kind);
    files::private_dir(&dir)?;
    Ok(dir)
}
fn current(root: &Path) -> Option<String> {
    files::read(&root.join("auth.json"))
        .ok()
        .and_then(|v| files::identity(&v).ok())
        .map(|v| v.key)
}

/// Read the installed subscription identity without probing the CLI or saved profiles.
pub(crate) fn session_subscription(
    root: &Path,
    model_provider: Option<&str>,
    subscription_observed: bool,
) -> Result<Option<String>> {
    if mode(root)? != "file"
        || (!subscription_observed
            && crate::codex_api::direct::selected_model_provider(root, model_provider)?["kind"]
                != "account")
    {
        return Ok(None);
    }
    Ok(current(root))
}
fn authority(root: &Path, profile: &Profile) -> Result<PathBuf> {
    let path = root.join("auth.json");
    if path.exists() {
        let auth = files::read(&path)?;
        if auth["auth_mode"] != "apikey" && files::identity(&auth)?.key == profile.identity.key {
            return Ok(path);
        }
    }
    Ok(files::profile_path(root, &profile.id)?.join("auth.json"))
}
fn read_authority(root: &Path, profile: &Profile) -> Result<Value> {
    let value = files::read(&authority(root, profile)?)?;
    ensure!(
        files::identity(&value)?.key == profile.identity.key,
        "账户身份改变，已停止操作"
    );
    Ok(value)
}
fn config(root: &Path) -> Result<toml::Value> {
    let path = root.join("config.toml");
    files::safe(&path)?;
    let text = match std::fs::read_to_string(path) {
        Ok(v) => v,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(_) => anyhow::bail!("无法读取 Codex 配置"),
    };
    toml::from_str(&text).map_err(|_| anyhow::anyhow!("Codex 配置格式无效"))
}
fn mode(root: &Path) -> Result<String> {
    let c = config(root)?;
    ensure!(
        c.get("profile").is_none(),
        "请先移除 home 配置的默认 profile，避免认证策略歧义"
    );
    Ok(c.get("cli_auth_credentials_store")
        .and_then(|v| v.as_str())
        .unwrap_or("file")
        .into())
}
fn policy(root: &Path, auth: &Value) -> Result<()> {
    let c = config(root)?;
    ensure!(
        c.get("forced_login_method")
            .and_then(|v| v.as_str())
            .is_none_or(|v| v == "chatgpt"),
        "此 home 限制了登录方式"
    );
    let identity = files::identity(auth)?;
    ensure!(
        c.get("forced_chatgpt_workspace_id")
            .and_then(|v| v.as_str())
            .is_none_or(|v| v == identity.workspace),
        "此 home 限制了 ChatGPT 工作区"
    );
    Ok(())
}
fn file_mode(root: &Path) -> Result<()> {
    ensure!(
        mode(root)? == "file",
        "此 home 使用 keyring/auto 或其他认证存储，不能直接切换 auth.json；请先自行配置文件登录"
    );
    Ok(())
}
fn inspect(loc: &Location, root: &Path, runtime: bool) -> Result<Value> {
    let stored = current(root);
    let selected = crate::codex_api::direct::selected(root)?;
    let active = (selected["kind"] == "account")
        .then(|| stored.clone())
        .flatten();
    let rows = files::profiles(root)?.into_iter().map(|p| {
        let is_current = active.as_deref() == Some(&p.identity.key);
        json!({"id":p.id,"name":p.name,"identity":p.identity,"updatedAt":p.updated_at,"current":is_current})
    }).collect::<Vec<_>>();
    if !runtime {
        return Ok(
            json!({"protocolVersion":1,"path":root,"observedAt":now(),"storageMode":mode(root)?,"currentIdentity":active,"storedIdentity":stored,"selected":selected,"profiles":rows}),
        );
    }
    let mut result =
        super::rpc::inspect_cli(&loc.binary, root, &loc.proxy, &loc.pre_command, &loc.shell);
    result.as_object_mut().unwrap().extend(json!({"protocolVersion":1,"path":root,"storageMode":mode(root)?,"currentIdentity":active,"storedIdentity":stored,"selected":selected,"profiles":rows,"processes":processes::list(root)?}).as_object().unwrap().clone());
    Ok(result)
}
fn status(root: &Path) -> Result<Value> {
    let mode = mode(root)?;
    let path = root.join("auth.json");
    let stored = if path.exists() {
        files::identity(&files::read(&path)?).ok().map(|v| v.key)
    } else {
        None
    };
    let selected = crate::codex_api::direct::selected(root)?;
    let active = (selected["kind"] == "account")
        .then(|| stored.clone())
        .flatten();
    let rows = files::profiles(root)?
        .into_iter()
        .map(|p| {
            let credential = read_authority(root, &p).is_ok();
            json!({"id":p.id,"identityKey":p.identity.key,"credential":credential})
        })
        .collect::<Vec<_>>();
    Ok(
        json!({"storageMode":mode,"observedAt":now(),"currentIdentity":active,"currentCredential":active.is_some(),"storedIdentity":stored,"storedCredential":stored.is_some(),"selected":selected,"profiles":rows}),
    )
}
fn snapshot(root: &Path) -> Value {
    json!({"config":config(root).ok().map(|v|crate::models::hash(&v.to_string())),"auth": files::read(&root.join("auth.json")).ok().map(|v| files::revision(&v)),"profiles":files::profiles(root).ok().map(|v| v.into_iter().map(|p| json!({"id":p.id,"auth":files::read(&files::profile_path(root,&p.id).unwrap().join("auth.json")).ok().map(|v| files::revision(&v))})).collect::<Vec<_>>())})
}
fn operation(root: &Path, id: &str) -> Result<PathBuf> {
    Ok(root
        .join(".aieyes/state")
        .join(format!("{}.json", files::id(id)?)))
}
fn update_operation(root: &Path, id: &str, value: &Value) -> Result<()> {
    files::atomic(&operation(root, id)?, value)
}
fn cancelled(root: &Path, id: &str) -> bool {
    root.join(".aieyes/state")
        .join(format!("{id}.cancel"))
        .exists()
}

/// Recover a refreshed credential before ever seeding a managed directory again.
pub(super) fn recover(root: &Path) -> Result<()> {
    let journal = root.join(".aieyes/state/refresh.json");
    if !journal.exists() {
        return Ok(());
    }
    let record = files::read(&journal)?;
    let p = files::profile(
        root,
        record["profileId"].as_str().context("续期恢复记录无效")?,
    )?;
    let stage = layout(root, &p.id, "managed")?.join("auth.json");
    let next = files::read(&stage)?;
    ensure!(
        files::identity(&next)?.key == p.identity.key,
        "续期恢复身份冲突，请重新登录"
    );
    let target = if record["current"] == true {
        root.join("auth.json")
    } else {
        files::profile_path(root, &p.id)?.join("auth.json")
    };
    let original = files::read(&target)?;
    let original_rev = files::revision(&original);
    let next_rev = files::revision(&next);
    ensure!(
        original_rev == record["revision"].as_str().unwrap_or("") || original_rev == next_rev,
        "凭据在续期期间被外部修改；已保留两份结果，请重新登录解除冲突"
    );
    if record["current"] == true {
        ensure!(
            processes::list(root)?.is_empty(),
            "续期待恢复，请先关闭此位置的 Codex"
        );
    }
    files::atomic(&target, &next)?;
    files::save_profile(root, &p.id, &p.name, &next)?;
    std::fs::remove_file(journal)?;
    // Refresh credentials are never seeded into the read-only query home.
    Ok(())
}
fn renew(loc: &Location, root: &Path, p: &Profile) -> Result<Value> {
    let _critical = crate::operations::critical()?;
    recover(root)?;
    let target = authority(root, p)?;
    let is_current = target == root.join("auth.json");
    if is_current {
        ensure!(
            processes::list(root)?.is_empty(),
            "当前账户由运行中的 Codex 续期；暂时显示缓存额度"
        );
    }
    let auth = read_authority(root, p)?;
    let managed = layout(root, &p.id, "managed")?;
    files::atomic(&managed.join("auth.json"), &auth)?;
    files::atomic(
        &root.join(".aieyes/state/refresh.json"),
        &json!({"profileId":p.id,"current":is_current,"revision":files::revision(&auth)}),
    )?;
    let result = (|| -> Result<()> {
        let mut rpc = loc.rpc(&managed, true)?;
        rpc.call("account/read", json!({"refreshToken":true}), &mut |_| {
            Ok(None)
        })?;
        Ok(())
    })();
    // The refresh could succeed even when its RPC response was lost.
    recover(root)?;
    result?;
    read_authority(root, p)
}
fn quota(loc: &Location, root: &Path, profile: &str) -> Result<Value> {
    let observation = || -> Result<Value> {
        let selected = crate::codex_api::direct::selected(root)?;
        let identity = if selected["kind"] == "account" {
            current(root).unwrap_or_default()
        } else {
            String::new()
        };
        Ok(json!({"identityKey":identity,"stamp":now()}))
    };
    let (epoch, before) = {
        let _lease = files::lock(root)?;
        (files::query_epoch(root)?, observation()?)
    };
    let mut result = quota_read(loc, root, profile)?;
    let _lease = files::lock(root)?;
    files::check_query_epoch(root, &epoch)?;
    let after = observation()?;
    ensure!(
        before["identityKey"] == after["identityKey"],
        "日常账户已改变，已丢弃旧查询结果"
    );
    result
        .as_object_mut()
        .context("额度查询结果无效")?
        .insert("_aieyesIdentityObservations".into(), json!([before, after]));
    Ok(result)
}
fn quota_read(loc: &Location, root: &Path, profile: &str) -> Result<Value> {
    let (p, active_before, auth, epoch, query) = {
        let _lock = files::lock(root)?;
        file_mode(root)?;
        recover(root)?;
        let p = files::profile(root, profile)?;
        let auth = read_authority(root, &p)?;
        (
            p,
            current(root),
            auth,
            files::query_epoch(root)?,
            layout(root, profile, "query")?,
        )
    };
    let _query_lock = files::query_lock(&query)?;
    let attempt = |auth: &Value| -> Result<Value> {
        files::check_query_epoch(root, &epoch)?;
        let mut rpc = loc.rpc(&query, false)?;
        rpc.guard_query(root, &epoch)?;
        rpc.login_external(auth)?;
        let mut quota = rpc.quota(auth, &mut || read_authority(root, &p))?;
        files::check_query_epoch(root, &epoch)?;
        ensure!(
            current(root) == active_before,
            "日常账户已改变，已丢弃旧查询结果"
        );
        if let (Some(row), Some(end)) = (
            quota.as_object_mut(),
            files::subscription_expires_at(
                &read_authority(root, &p).unwrap_or_else(|_| auth.clone()),
            ),
        ) {
            row.insert("subscriptionExpiresAt".into(), json!(end));
        }
        Ok(quota)
    };
    match attempt(&auth) {
        Ok(value) => Ok(value),
        Err(first) => {
            files::check_query_epoch(root, &epoch)?;
            let latest = read_authority(root, &p)?;
            if files::revision(&latest) != files::revision(&auth) {
                return attempt(&latest);
            }
            // No copied refresh token may race the currently running CLI.
            if active_before.as_deref() == Some(&p.identity.key)
                && !processes::list(root)?.is_empty()
            {
                return Err(first);
            }
            if !["认证已失效", "接口不兼容"]
                .iter()
                .any(|v| first.to_string().contains(v))
            {
                return Err(first);
            }
            let lock = files::lock_named(root, "凭据续期")?;
            files::check_query_epoch(root, &epoch)?;
            let fresh = renew(loc, root, &p)?;
            drop(lock);
            match attempt(&fresh) {
                Ok(value) => Ok(value),
                Err(second) => {
                    if !second.to_string().contains("接口不兼容") {
                        return Err(second);
                    }
                    // The legacy file-auth fallback can rotate credentials, so keep its lease.
                    let _lock = files::lock(root)?;
                    files::check_query_epoch(root, &epoch)?;
                    ensure!(
                        current(root).as_deref() != Some(&p.identity.key)
                            || processes::list(root)?.is_empty(),
                        "当前账户暂时显示缓存额度"
                    );
                    let _critical = crate::operations::critical()?;
                    let managed = layout(root, profile, "managed")?;
                    files::atomic(&managed.join("auth.json"), &fresh)?;
                    files::atomic(
                        &root.join(".aieyes/state/refresh.json"),
                        &json!({"profileId":p.id,"current":current(root).as_deref()==Some(&p.identity.key),"revision":files::revision(&fresh)}),
                    )?;
                    let result = (|| -> Result<Value> {
                        let mut rpc = loc.rpc(&managed, true)?;
                        rpc.call("account/rateLimits/read", Value::Null, &mut |_| Ok(None))
                    })();
                    recover(root)?;
                    result
                }
            }
        }
    }
}
// The worker takes ownership of the location, login snapshot and held file lock.
#[allow(clippy::too_many_arguments)]
fn login(
    loc: Location,
    root: PathBuf,
    op: String,
    name: String,
    device: bool,
    replacement: Option<Profile>,
    before: Value,
    _lock: crate::file_lock::FileLock,
) {
    let profile = files::new_id();
    let result = (|| -> Result<Value> {
        let managed = layout(&root, &profile, "managed")?;
        let mut rpc = loc.rpc(&managed, true)?;
        let auth = rpc.call(
            "account/login/start",
            json!({"type":if device {"chatgptDeviceCode"} else {"chatgpt"}}),
            &mut |_| Ok(None),
        )?;
        let url = auth["authUrl"]
            .as_str()
            .or(auth["verificationUrl"].as_str())
            .context("此 CLI 未提供登录地址，请升级 CLI")?;
        let parsed = reqwest::Url::parse(url).context("登录地址无效")?;
        ensure!(
            parsed.scheme() == "https"
                && parsed.host_str().is_some_and(|v| v == "auth.openai.com"
                    || v == "chatgpt.com"
                    || v == "auth0.openai.com"),
            "CLI 返回了不受支持的登录地址"
        );
        update_operation(
            &root,
            &op,
            &json!({"operationId":op,"status":"awaitingAuthorization","authUrl":url,"userCode":auth["userCode"],"startedAt":now()}),
        )?;
        let deadline = Instant::now() + Duration::from_secs(600);
        loop {
            if cancelled(&root, &op) {
                let _ = rpc.call(
                    "account/login/cancel",
                    json!({"loginId":auth["loginId"]}),
                    &mut |_| Ok(None),
                );
                anyhow::bail!("登录已取消");
            }
            ensure!(Instant::now() < deadline, "登录等待超时，请重试");
            match rpc.receive(Duration::from_millis(250)) {
                Ok(v)
                    if v["method"] == "account/login/completed"
                        && v["params"]["loginId"] == auth["loginId"] =>
                {
                    ensure!(v["params"]["success"] == true, "登录未成功，请重试");
                    break;
                }
                Ok(_) => {}
                Err(e) if e.to_string().contains("超时") => {}
                Err(e) => return Err(e),
            }
        }
        let account = rpc.call("account/read", json!({"refreshToken":false}), &mut |_| {
            Ok(None)
        })?;
        ensure!(account["account"]["type"] == "chatgpt", "需要 ChatGPT 登录");
        drop(rpc);
        let auth = files::read(&managed.join("auth.json"))?;
        let identity = files::identity(&auth)?;
        policy(&root, &auth)?;
        {
            let mut verify = loc.rpc(&layout(&root, &profile, "query")?, false)?;
            verify.login_external(&auth)?;
            verify.quota(&auth, &mut || Ok(auth.clone()))?;
        }
        let p = if let Some(p) = replacement {
            ensure!(
                p.identity.key == identity.key,
                "重新登录必须使用原用户与工作区"
            );
            ensure!(
                snapshot(&root) == before,
                "授权期间凭据已改变，原凭据已保留，请重试"
            );
            if current(&root).as_deref() == Some(&p.identity.key) {
                ensure!(
                    processes::list(&root)?.is_empty(),
                    "请关闭日常 Codex 后重新授权"
                );
            }
            let original = read_authority(&root, &p)?;
            files::atomic(&layout(&root, &p.id, "managed")?.join("auth.json"), &auth)?;
            files::atomic(
                &root.join(".aieyes/state/refresh.json"),
                &json!({"profileId":p.id,"current":current(&root).as_deref()==Some(&p.identity.key),"revision":files::revision(&original)}),
            )?;
            recover(&root)?;
            files::save_profile(&root, &p.id, &name, &auth)?
        } else {
            ensure!(
                !files::profiles(&root)?
                    .iter()
                    .any(|p| p.identity.key == identity.key),
                "此用户与工作区已有档案，请使用重新登录"
            );
            files::save_profile(&root, &profile, &name, &auth)?
        };
        Ok(json!({"profile":p}))
    })();
    let stage = root.join(".aieyes/codex").join(&profile);
    if files::safe(&stage).is_ok() {
        let _ = std::fs::remove_dir_all(stage);
    }
    let final_state = match result {
        Ok(v) => json!({"operationId":op,"status":"succeeded","result":v,"finishedAt":now()}),
        Err(e) => {
            json!({"operationId":op,"status":if cancelled(&root,&op){"cancelled"}else{"failed"},"error":e.to_string(),"finishedAt":now()})
        }
    };
    let _ = update_operation(&root, &op, &final_state);
}
pub fn call(loc: &Location, method: &str, params: &Value) -> Result<Value> {
    let root = loc.root()?;
    match method {
        "home.identity" => files::read(&root.join(".aieyes/state/home.json")),
        "enable" => {
            let _lock = files::lock(&root)?;
            file_mode(&root)?;
            let marker = root.join(".aieyes/state/home.json");
            if marker.exists() {
                return files::read(&marker);
            }
            let info = json!({"homeId":files::new_id(),"version":1});
            files::atomic(&marker, &info)?;
            Ok(info)
        }
        "status" => status(&root),
        "inspect" | "list" => inspect(loc, &root, true),
        "profiles.list" => inspect(loc, &root, false),
        "model.list" => {
            let (p, auth, path, epoch) = {
                let _lock = files::lock(&root)?;
                file_mode(&root)?;
                recover(&root)?;
                let p = files::profile(
                    &root,
                    params["profileId"].as_str().context("请选择账户档案")?,
                )?;
                let auth = read_authority(&root, &p)?;
                let path = layout(&root, &p.id, "query")?;
                (p, auth, path, files::query_epoch(&root)?)
            };
            let _query_lock = files::query_lock(&path)?;
            let mut rpc = loc.rpc(&path, false)?;
            rpc.guard_query(&root, &epoch)?;
            let mut info = rpc.login_external(&auth)?;
            info["models"] = rpc.call("model/list", json!({"includeHidden":false}), &mut |_| {
                Ok(None)
            })?;
            files::check_query_epoch(&root, &epoch)?;
            ensure!(
                read_authority(&root, &p).is_ok(),
                "账户身份改变，已丢弃旧查询结果"
            );
            Ok(info)
        }
        "quota" => quota(
            loc,
            &root,
            params["profileId"].as_str().context("请选择账户档案")?,
        ),
        "login.status" => {
            let op = params["operationId"].as_str().context("缺少操作标识")?;
            let mut state = files::read(&operation(&root, op)?)?;
            if matches!(
                state["status"].as_str(),
                Some("running" | "awaitingAuthorization")
            ) && files::lock(&root).is_ok()
            {
                state = json!({"operationId":op,"status":"failed","error":"登录进程已退出，请重新登录"});
                update_operation(&root, op, &state)?;
            }
            Ok(state)
        }
        "login.cancel" => {
            let op = params["operationId"].as_str().context("缺少操作标识")?;
            files::read(&operation(&root, op)?)?;
            files::atomic(
                &root
                    .join(".aieyes/state")
                    .join(format!("{}.cancel", files::id(op)?)),
                &json!(true),
            )?;
            Ok(json!({"cancelRequested":true}))
        }
        "login.start" => {
            let lock = files::lock_named(&root, "账户登录")?;
            file_mode(&root)?;
            let replacement = params["profileId"]
                .as_str()
                .map(|id| files::profile(&root, id))
                .transpose()?;
            let journal = root.join(".aieyes/state/refresh.json");
            if let Some(p) = &replacement {
                if current(&root).as_deref() == Some(&p.identity.key) {
                    ensure!(
                        processes::list(&root)?.is_empty(),
                        "请先关闭日常 Codex，再重新登录"
                    );
                }
                if journal.exists() {
                    ensure!(
                        files::read(&journal)?["profileId"] == p.id,
                        "请先重新登录发生续期冲突的账户"
                    );
                }
            } else {
                recover(&root)?;
            }
            let before = snapshot(&root);
            let name = params["name"].as_str().unwrap_or("").trim().to_string();
            ensure!(name.chars().count() <= 100, "账户名称不能超过 100 字");
            let op = files::new_id();
            update_operation(
                &root,
                &op,
                &json!({"operationId":op,"status":"running","startedAt":now()}),
            )?;
            let copy = op.clone();
            let loc = loc.clone();
            let device = params["deviceCode"] == true;
            let operation = crate::operations::context();
            std::thread::spawn(move || {
                let _context = crate::operations::inherit(operation);
                login(loc, root, copy, name, device, replacement, before, lock)
            });
            Ok(json!({"operationId":op,"status":"running"}))
        }
        "adopt" => {
            let _lock = files::lock(&root)?;
            file_mode(&root)?;
            recover(&root)?;
            let auth = files::read(&root.join("auth.json"))?;
            let ident = files::identity(&auth)?;
            if let Some(existing) = files::profiles(&root)?
                .into_iter()
                .find(|p| p.identity.key == ident.key)
            {
                return Ok(json!({"profile":existing}));
            }
            let query = layout(&root, "verify", "query")?;
            let mut rpc = loc.rpc(&query, false)?;
            rpc.login_external(&auth)?;
            policy(&root, &auth)?;
            rpc.quota(&auth, &mut || Ok(auth.clone()))?;
            ensure!(
                files::revision(&files::read(&root.join("auth.json"))?) == files::revision(&auth),
                "登录状态已改变，请重新读取"
            );
            let p = files::save_profile(
                &root,
                &files::new_id(),
                params["name"].as_str().unwrap_or(""),
                &auth,
            )?;
            Ok(json!({"profile":p}))
        }
        "switch.prepare" => {
            let _lock = files::lock_wait(&root)?;
            file_mode(&root)?;
            recover(&root)?;
            let mut target = params
                .get("target")
                .cloned()
                .unwrap_or_else(|| json!({"kind":"account","profileId":params["profileId"]}));
            if target["kind"] == "account" {
                let p = files::profile(
                    &root,
                    target["profileId"].as_str().context("请选择目标账户")?,
                )?;
                policy(&root, &read_authority(&root, &p)?)?;
                target["name"] = json!(p.name);
            }
            let target = crate::codex_api::direct::prepare(&root, &target)?;
            let op = files::new_id();
            let (running, preserved) = processes::review_for_switch_at(&root)?;
            let record = json!({"operationId":op,"status":"prepared","profileId":target["profileId"],"target":target,
                "revision":files::revision(&snapshot(&root)),"processes":running,"preservedProcesses":preserved,"expiresAt":now()+120});
            update_operation(&root, &op, &record)?;
            Ok(record)
        }
        "switch.commit" => {
            let _lock = files::lock_wait(&root)?;
            file_mode(&root)?;
            let op = params["operationId"].as_str().context("缺少切换操作标识")?;
            let mut record = files::read(&operation(&root, op)?)?;
            if record["status"] == "succeeded" {
                return Ok(record);
            }
            let target = record["target"].clone();
            ensure!(target.is_object(), "切换检查版本已更新，请重新检查");
            let auth_revision = || {
                files::read(&root.join("auth.json"))
                    .ok()
                    .map(|a| files::revision(&a))
            };
            if record["status"] == "committing" {
                ensure!(
                    json!(auth_revision()) == record["targetRevision"]
                        && record["targetConfigRevision"]
                            == crate::codex_api::direct::prepare(
                                &root,
                                &json!({"kind":"account"})
                            )?["configRevision"],
                    "上次切换未完成，请重新检查当前登录方式"
                );
                record["status"] = json!("succeeded");
                record["switchedAt"] = json!(now());
                update_operation(&root, op, &record)?;
                return Ok(record);
            }
            ensure!(
                record["status"] == "prepared"
                    && record["expiresAt"].as_i64().unwrap_or(0) >= now(),
                "切换检查已过期，请重新检查"
            );
            ensure!(
                record["revision"] == files::revision(&snapshot(&root)),
                "凭据或配置已更新，请重新检查后切换"
            );
            let validated = crate::codex_api::direct::prepare(&root, &target)?;
            ensure!(
                validated["configRevision"] == target["configRevision"],
                "Codex 配置已变化，请重新检查"
            );
            files::advance_query_epoch(&root)?;
            let auth = if target["kind"] == "account" {
                let profile = target["profileId"].as_str().context("目标档案缺失")?;
                let p = files::profile(&root, profile)?;
                let auth = read_authority(&root, &p)?;
                policy(&root, &auth)?;
                let query = layout(&root, profile, "switch-query")?;
                let mut rpc = loc.rpc(&query, false)?;
                rpc.login_external(&auth)?;
                rpc.quota(&auth, &mut || Ok(auth.clone()))?;
                Some(auth)
            } else {
                None
            };
            ensure!(
                record["revision"] == files::revision(&snapshot(&root)),
                "验证期间凭据已改变，请重新检查后切换"
            );
            let running: Vec<processes::Running> =
                serde_json::from_value(record["processes"].clone())?;
            ensure!(
                running.is_empty() || params["closeProcesses"] == true,
                "Codex / ChatGPT 正在运行，尚未授权关闭"
            );
            if params["closeProcesses"] == true {
                processes::close_for_switch_at(&root, &running)?;
            }
            ensure!(
                processes::list_for_switch_at(&root)?.is_empty(),
                "Codex / ChatGPT 已重新启动，尚未切换"
            );
            ensure!(
                record["revision"] == files::revision(&snapshot(&root)),
                "关闭进程期间凭据或配置已更新，请重新检查"
            );
            let old = files::read(&root.join("auth.json")).ok();
            if let Some(old) = &old
                && let Ok(ident) = files::identity(old)
            {
                let prior = files::profiles(&root)?
                    .into_iter()
                    .find(|p| p.identity.key == ident.key);
                files::save_profile(
                    &root,
                    &prior
                        .as_ref()
                        .map(|p| p.id.clone())
                        .unwrap_or_else(files::new_id),
                    prior
                        .as_ref()
                        .map(|p| p.name.as_str())
                        .unwrap_or("之前的 ChatGPT"),
                    old,
                )?;
            }
            let before = config(&root)?;
            // Capture after the old processes have flushed, while this home's
            // credential lease is still held. Failure must not prevent switching.
            if params["captureQuotaBoundary"] == true
                && let Some(old) = old.as_ref()
            {
                let boundary = (|| -> Result<Value> {
                    let query = layout(&root, "switch-boundary", "query")?;
                    let mut rpc = loc.rpc(&query, false)?;
                    rpc.login_external(old)?;
                    rpc.quota(old, &mut || Ok(old.clone()))
                })();
                if let Ok(quota) = boundary {
                    record["previousQuota"] = quota;
                    record["previousQuotaAt"] = json!(now());
                }
            }
            record["switchStartedAt"] = json!(now());
            record["previousIdentity"] = json!(
                old.as_ref()
                    .and_then(|a| files::identity(a).ok())
                    .map(|i| i.key)
            );
            record["currentIdentity"] = json!(
                auth.as_ref()
                    .and_then(|a| files::identity(a).ok())
                    .map(|i| i.key)
            );
            record["status"] = json!("committing");
            record["targetRevision"] = json!(auth.as_ref().or(old.as_ref()).map(files::revision));
            update_operation(&root, op, &record)?;
            let written = crate::codex_api::direct::select(&root, &target)?;
            record["targetConfigRevision"] = json!(written);
            let applied = (|| -> Result<()> {
                update_operation(&root, op, &record)?;
                if params["closeProcesses"] == true {
                    processes::close_for_switch_at(&root, &running)?;
                }
                ensure!(
                    processes::list_for_switch_at(&root)?.is_empty(),
                    "仍有 Codex / ChatGPT 进程，尚未授权关闭"
                );
                ensure!(
                    auth_revision() == old.as_ref().map(files::revision),
                    "外部凭据已变化，尚未切换"
                );
                if let Some(auth) = &auth {
                    files::atomic(&root.join("auth.json"), auth)?;
                }
                ensure!(
                    json!(auth_revision()) == record["targetRevision"],
                    "切换后凭据被其他程序修改，请重新检查"
                );
                Ok(())
            })();
            if let Err(error) = applied {
                crate::codex_api::direct::restore(&root, &before, &written)?;
                record["status"] = json!("failed");
                update_operation(&root, op, &record)?;
                return Err(error);
            }
            record["status"] = json!("succeeded");
            record["switchedAt"] = json!(now());
            record["message"] = json!("登录方式已切换，请按需重新打开 Codex 或 ChatGPT 并恢复会话");
            update_operation(&root, op, &record)?;
            Ok(record)
        }
        "profiles.remove" => {
            let _lock = files::lock(&root)?;
            recover(&root)?;
            let p = files::profile(&root, params["profileId"].as_str().context("请选择账户")?)?;
            ensure!(
                current(&root).as_deref() != Some(&p.identity.key),
                "不能移除日常使用中的账户，请先切换"
            );
            let path = files::profile_path(&root, &p.id)?;
            files::safe(&path)?;
            std::fs::remove_dir_all(path)?;
            let runtime = root.join(".aieyes/codex").join(&p.id);
            if runtime.exists() {
                files::safe(&runtime)?;
                std::fs::remove_dir_all(runtime)?;
            }
            Ok(json!({"removed":true}))
        }
        _ => anyhow::bail!("未知账户操作"),
    }
}

/// Holds the home lease through inference and persists rotated credentials even on failure.
pub fn wakeup(
    loc: &Location,
    profile_id: &str,
    manifest: &crate::wakeups::Manifest,
    cwd: &Path,
) -> Result<()> {
    let root = loc.root()?;
    let _lock = files::lock_patient(&root, files::WAKE_LOCK_WAIT)?;
    file_mode(&root)?;
    recover(&root)?;
    let profile = files::profile(&root, profile_id)?;
    let mut auth = read_authority(&root, &profile)?;
    // Only inactive credentials may be renewed by the scheduler. Never retry a
    // model turn, whose response may have been lost after a successful charge.
    if files::access_expired(&auth)
        && (current(&root).as_deref() != Some(&profile.identity.key)
            || processes::list(&root)?.is_empty())
    {
        auth = renew(loc, &root, &profile)?;
    }
    let home = layout(&root, profile_id, "wake")?;
    let mut rpc = loc.rpc(&home, false)?;
    rpc.login_external(&auth)?;
    rpc.wake_turn(&auth, manifest, cwd, &mut || {
        read_authority(&root, &profile)
    })
}

/// Holds the home lease through inference and persists rotated credentials even on failure.
pub fn with_credentials<T>(
    loc: &Location,
    profile_id: &str,
    body: impl FnOnce(&Path) -> Result<T>,
) -> Result<T> {
    let root = loc.root()?;
    let _lock = files::lock(&root)?;
    file_mode(&root)?;
    recover(&root)?;
    let p = files::profile(&root, profile_id)?;
    let is_current = current(&root).as_deref() == Some(&p.identity.key);
    ensure!(
        !is_current || processes::list(&root)?.is_empty(),
        "日常 Codex 正在使用此账户，已跳过唤醒"
    );
    let auth = read_authority(&root, &p)?;
    let managed = layout(&root, profile_id, "managed")?;
    files::atomic(&managed.join("auth.json"), &auth)?;
    files::atomic(
        &root.join(".aieyes/state/refresh.json"),
        &json!({"profileId":profile_id,"current":is_current,"revision":files::revision(&auth)}),
    )?;
    let result = body(&managed);
    recover(&root)?;
    result
}

/// A read-only ephemeral worker. The client receives only this profile's access
/// token, never its refresh token. AGY handles all tool execution and approval.
fn orchestrator_client(loc: &Location, profile: &str, identity: &str, path: &Path) -> Result<Rpc> {
    let root = loc.root()?;
    let (auth, epoch) = {
        let _lock = files::lock_patient(&root, files::WAKE_LOCK_WAIT)?;
        file_mode(&root)?;
        recover(&root)?;
        let p = files::profile(&root, profile)?;
        ensure!(
            p.id == profile && p.identity.key == identity,
            "Codex 订阅身份已改变"
        );
        let mut auth = read_authority(&root, &p)?;
        if files::access_expired(&auth)
            && (current(&root).as_deref() != Some(identity) || processes::list(&root)?.is_empty())
        {
            auth = renew(loc, &root, &p)?;
        }
        ensure!(
            files::identity(&auth)?.key == identity,
            "Codex 订阅身份已改变"
        );
        (auth, files::query_epoch(&root)?)
    };
    let mut rpc = loc.rpc(path, false)?;
    rpc.guard_query(&root, &epoch)?;
    rpc.login_external(&auth)?;
    Ok(rpc)
}

pub(crate) fn orchestrator_models(loc: &Location, profile: &str, identity: &str) -> Result<Value> {
    let temp = tempfile::tempdir()?;
    let mut rpc = orchestrator_client(loc, profile, identity, temp.path())?;
    rpc.call("model/list", json!({"includeHidden":false}), &mut |_| {
        Ok(None)
    })
}

pub(crate) fn orchestrate(
    loc: &Location,
    profile: &str,
    identity: &str,
    model: &str,
    effort: &str,
    input: &Value,
    verify_selection: bool,
) -> Result<Value> {
    let temp = tempfile::tempdir()?;
    let mut rpc = orchestrator_client(loc, profile, identity, temp.path())?;
    if verify_selection {
        let available = rpc.call("model/list", json!({"includeHidden":false}), &mut |_| {
            Ok(None)
        })?;
        ensure!(
            available["data"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|row| {
                    row["model"].as_str().or_else(|| row["id"].as_str()) == Some(model)
                        && (effort.is_empty()
                            || row["supportedReasoningEfforts"]
                                .as_array()
                                .into_iter()
                                .flatten()
                                .any(|e| e["reasoningEffort"] == effort))
                }),
            "所选模型或推理强度不再可用，请重新启动 AGY"
        );
    }
    let thread=rpc.call("thread/start",json!({
        "model":model,"modelProvider":"openai","cwd":temp.path(),
        "approvalPolicy":"never","sandbox":"read-only","ephemeral":true,
        "baseInstructions":"Act as the assistant for the supplied AGY conversation. Respect its system instructions. Return the next assistant message as text and zero or more tool calls. For calls, use only the provided tools, encoding arguments as a JSON object string. Never execute tools yourself. To hand a plan to the executor use exit_plan_mode when offered. Use an empty calls array for a final reply.",
        "config":{"features.shell_tool":false,"features.unified_exec":false,"features.multi_agent":false,"web_search":"disabled"}
    }),&mut |_|Ok(None))?;
    let thread_id = thread["thread"]["id"]
        .as_str()
        .context("Codex 会话启动失败")?;
    let mut params = json!({"threadId":thread_id,"input":[{"type":"text","text":input.to_string()}],
        "outputSchema":{"type":"object","additionalProperties":false,"required":["text","calls"],"properties":{
            "text":{"type":"string"},"calls":{"type":"array","items":{"type":"object","additionalProperties":false,
                "required":["name","arguments"],"properties":{"name":{"type":"string"},"arguments":{"type":"string"}}}}}}});
    if !effort.is_empty() {
        params["effort"] = json!(effort);
    }
    let turn = rpc.call("turn/start", params, &mut |_| Ok(None))?;
    let turn_id = turn["turn"]["id"].as_str().context("Codex 轮次启动失败")?;
    let deadline = Instant::now() + Duration::from_secs(600);
    let mut output = String::new();
    loop {
        let event = rpc.receive(deadline.saturating_duration_since(Instant::now()))?;
        if let Some(id) = event.get("id") {
            rpc.send(
                &json!({"id":id,"error":{"code":-32000,"message":"Only AGY may execute tools"}}),
            )?;
        }
        let p = &event["params"];
        if p["threadId"] != thread_id {
            continue;
        }
        match event["method"].as_str() {
            Some("item/completed")
                if p["turnId"] == turn_id && p["item"]["type"] == "agentMessage" =>
            {
                output = p["item"]["text"].as_str().unwrap_or_default().to_owned();
            }
            Some("turn/completed") if p["turn"]["id"] == turn_id => {
                if p["turn"]["status"] != "completed" {
                    let info = &p["turn"]["error"]["codexErrorInfo"];
                    let kind = info
                        .as_str()
                        .or_else(|| info.as_object()?.keys().next().map(String::as_str))
                        .filter(|k| k.len() < 48 && k.bytes().all(|b| b.is_ascii_alphabetic()))
                        .unwrap_or("unknown");
                    anyhow::bail!("Codex 订阅调用失败，请检查登录、额度与模型 ({kind})");
                }
                return serde_json::from_str(&output).context("Codex 未返回有效编排结果");
            }
            _ => {}
        }
    }
}
