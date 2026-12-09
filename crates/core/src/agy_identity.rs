//! Public identity observations; the helper keeps local/SSH credentials on their machine.
use crate::{accounts, models::*, network, process, ssh};
use serde::Deserialize;
use std::{path::PathBuf, time::Duration};

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct Observation {
    pub identity: Option<AccountIdentity>,
    pub metadata_error: Option<String>,
}

pub(crate) fn read(source: &Source, settings: &Settings) -> Observation {
    read_inner(source, settings, false)
}
pub(crate) fn read_key(source: &Source, settings: &Settings) -> Option<String> {
    read_inner(source, settings, true).identity.map(|id| id.key)
}
pub(crate) fn ide_paths() -> Vec<PathBuf> {
    let home = crate::store::home();
    let base = if cfg!(target_os = "macos") {
        home.join("Library/Application Support")
    } else if cfg!(windows) {
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData/Roaming"))
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"))
    };
    if !base.is_absolute() {
        return vec![];
    }
    ["Antigravity IDE", "Antigravity"]
        .iter()
        .map(|name| base.join(name).join("User/globalStorage/state.vscdb"))
        .collect()
}

pub(crate) fn ide_root(source: &Source, settings: &Settings) -> Option<String> {
    // No interpreter or HTTP work on local machines without an IDE store.
    if source.host_id.is_none() && !ide_paths().iter().any(|p| p.is_file()) {
        return None;
    }
    let raw = request(source, settings, "--probe-ide").ok()?;
    let value: serde_json::Value = serde_json::from_slice(&raw).ok()?;
    value["root"]
        .as_str()
        .filter(|p| {
            p.len() <= 4096
                && if source.host_id.is_some() {
                    p.starts_with('/')
                } else {
                    PathBuf::from(p).is_absolute()
                }
        })
        .map(str::to_owned)
}

fn request(source: &Source, settings: &Settings, flag: &str) -> anyhow::Result<Vec<u8>> {
    let script = crate::agy_auth::oauth::script(include_str!("../../../scripts/agy_identity.py"));
    let account = settings
        .accounts
        .iter()
        .find(|a| a.provider == source.provider && a.id == source.account_id);
    let pre = accounts::pre_command(settings, account, source);
    let mut cmd = if let Some(id) = &source.host_id {
        let mut host = settings
            .hosts
            .iter()
            .find(|h| &h.id == id && h.enabled)
            .ok_or_else(|| anyhow::anyhow!("设备已暂停"))?
            .clone();
        host.pre_command = pre;
        let binary = if source.agy_binary.is_empty() {
            String::new()
        } else {
            format!(
                "export AIEYES_AGY_BINARY={}\n",
                process::quote(&source.agy_binary)
            )
        };
        ssh::account_command(&host, &format!("{binary}exec python3 - {flag}"))?
    } else {
        let mut args = vec!["-"];
        if !flag.is_empty() {
            args.push(flag);
        }
        let mut cmd = process::cli_command_with_pre_command(
            if cfg!(windows) { "python" } else { "python3" },
            &args,
            &pre,
            ssh::DEFAULT_SHELL,
        );
        network::apply_env(&mut cmd, source.proxy.as_ref().unwrap_or(&settings.proxy));
        cmd.env("PYTHONUTF8", "1").env("PYTHONIOENCODING", "utf-8");
        if !source.agy_binary.is_empty() {
            cmd.env(
                "AIEYES_AGY_BINARY",
                crate::store::expand(&source.agy_binary),
            );
        }
        cmd
    };
    cmd.current_dir(std::env::temp_dir());
    process::run(
        cmd,
        script,
        Duration::from_secs(if flag == "--quota" { 90 } else { 60 }),
    )
}

fn non_consumer_env_active() -> bool {
    ["GEMINI_API_KEY", "AGY_ADC_AUTH", "AGY_LLM_GATEWAY_API_KEY"]
        .iter()
        .any(|k| std::env::var_os(k).is_some_and(|v| !v.is_empty()))
}

fn should_use_native_local(source: &Source, settings: &Settings) -> bool {
    if source.host_id.is_some() {
        return false;
    }
    if std::env::var_os("PYTHONPATH").is_some_and(|v| !v.is_empty()) {
        return false;
    }
    if std::env::var("AIEYES_AGY_IDENTITY_USE_PYTHON")
        .is_ok_and(|v| matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
    {
        return false;
    }
    let account = settings
        .accounts
        .iter()
        .find(|a| a.provider == source.provider && a.id == source.account_id);
    accounts::pre_command(settings, account, source)
        .trim()
        .is_empty()
}

fn local_root(source: &Source) -> PathBuf {
    let raw = if source.path.trim().is_empty() {
        crate::store::home().join(".gemini").join("antigravity-cli")
    } else {
        crate::store::expand(&crate::agy_auth::files::home_path(&source.path))
    };
    dunce::canonicalize(&raw).unwrap_or(raw)
}

fn local_location(
    source: &Source,
    settings: &Settings,
    root: &std::path::Path,
) -> crate::agy_auth::local::Location {
    crate::agy_auth::local::Location {
        path: root.to_string_lossy().into_owned(),
        binary: source.agy_binary.clone(),
        proxy: source
            .proxy
            .clone()
            .unwrap_or_else(|| settings.proxy.clone()),
        pre_command: String::new(),
        shell: String::new(),
    }
}

fn read_local(source: &Source, settings: &Settings, identity_only: bool) -> Option<Observation> {
    use crate::agy_auth::{files, local, store};
    if non_consumer_env_active() {
        return Some(Observation {
            identity: None,
            metadata_error: Some("此登录方式暂不支持账户身份识别".into()),
        });
    }
    let root = local_root(source);
    let cred = match store::read_active(&root) {
        Ok(Some(c)) => c,
        Ok(None) => {
            // Fall back to `agy_identity.py` only when a legacy IDE state.vscdb exists.
            if ide_paths().iter().any(|p| p.is_file()) {
                return None;
            }
            return Some(Observation {
                identity: None,
                metadata_error: Some("无法读取 agy 登录身份，请检查凭据库或 CLI 登录状态".into()),
            });
        }
        Err(err) => {
            return Some(Observation {
                identity: None,
                metadata_error: Some(err.to_string()),
            });
        }
    };
    let loc = local_location(source, settings, &root);
    if let Err(err) = crate::agy_auth::oauth::access_token(&loc, &cred) {
        let message = if err.to_string().contains("过期") {
            "Antigravity 登录已失效，请点击“登录 / 检查”手动重新登录".into()
        } else {
            err.to_string()
        };
        return Some(Observation {
            identity: None,
            metadata_error: Some(message),
        });
    }
    let resolved = match local::resolve_identity(&loc, &cred, false) {
        Ok(id) => id,
        Err(err) => {
            let message = if err.to_string().contains("已失效") {
                "Antigravity 登录已失效，请点击“登录 / 检查”手动重新登录".into()
            } else {
                err.to_string()
            };
            return Some(Observation {
                identity: None,
                metadata_error: Some(message),
            });
        }
    };
    if !(resolved.key.starts_with("google:")
        && resolved.key.len() == 71
        && resolved.email.contains('@'))
    {
        return Some(Observation {
            identity: None,
            metadata_error: Some("现有登录未提供可靠的 Google 账户身份".into()),
        });
    }
    let mut ident = AccountIdentity {
        provider_account_id: None,
        key: resolved.key,
        email: resolved.email,
        subscription: None,
        checked_at: now(),
        subscription_checked_at: None,
        stale: false,
    };
    let mut metadata_error = None;
    if !identity_only {
        match local::request_json(&loc, &cred, local::LICENSE_URL, None) {
            Ok(val) => {
                ident.subscription = local::parse_subscription(&val);
                ident.subscription_checked_at = Some(now());
                if ident.subscription.is_none() {
                    metadata_error = Some("订阅类型未知".into());
                }
            }
            Err(_) => {
                ident.stale = true;
                metadata_error = Some("订阅查询暂不可用，请稍后刷新".into());
            }
        }
    }
    match store::read_active(&root) {
        Ok(Some(after)) if files::same_owner(&cred, &after) => Some(Observation {
            identity: Some(ident),
            metadata_error,
        }),
        Ok(_) => Some(Observation {
            identity: None,
            metadata_error: Some("登录账户已变化，请重新检查".into()),
        }),
        Err(_) => Some(Observation {
            identity: None,
            metadata_error: Some("登录状态已变化，请重新检查".into()),
        }),
    }
}

fn quota_local(source: &Source, settings: &Settings) -> Option<anyhow::Result<serde_json::Value>> {
    use crate::agy_auth::{local, store};
    if non_consumer_env_active() {
        return Some(Err(anyhow::anyhow!("此登录方式暂不支持只读额度查询")));
    }
    let root = local_root(source);
    let cred = match store::read_active(&root) {
        Ok(Some(c)) => c,
        Ok(None) => {
            if ide_paths().iter().any(|p| p.is_file()) {
                return None;
            }
            return Some(Err(anyhow::anyhow!(
                "无法读取 agy 登录身份，请检查凭据库或 CLI 登录状态"
            )));
        }
        Err(err) => return Some(Err(err)),
    };
    let loc = local_location(source, settings, &root);
    Some(local::query_active_quota(&loc, &root, &cred))
}

pub(crate) fn quota(source: &Source, settings: &Settings) -> anyhow::Result<serde_json::Value> {
    if should_use_native_local(source, settings)
        && let Some(result) = quota_local(source, settings)
    {
        return result;
    }
    let raw = request(source, settings, "--quota")
        .map_err(|_| anyhow::anyhow!("Antigravity 只读额度查询失败，请检查 Python 3 与 curl"))?;
    let value: serde_json::Value = serde_json::from_slice(&raw)
        .map_err(|_| anyhow::anyhow!("Antigravity 额度响应格式不支持"))?;
    if let Some(error) = value["error"].as_str() {
        anyhow::bail!("{error}");
    }
    Ok(value)
}

fn read_inner(source: &Source, settings: &Settings, identity_only: bool) -> Observation {
    if should_use_native_local(source, settings)
        && let Some(observation) = read_local(source, settings, identity_only)
    {
        return observation;
    }
    let result = (|| -> anyhow::Result<Observation> {
        let raw = request(
            source,
            settings,
            if identity_only { "--identity-only" } else { "" },
        )?;
        // Deserialize a whitelist; neither raw JSON nor subprocess errors reach callers.
        let observation: Observation = serde_json::from_slice(&raw)?;
        if let Some(id) = &observation.identity {
            anyhow::ensure!(
                id.key.starts_with("google:") && id.key.len() == 71 && id.email.contains('@'),
                "身份格式无效"
            );
        }
        Ok(observation)
    })();
    result.unwrap_or_else(|_| Observation {
        metadata_error: Some("身份信息暂不可用，请检查 Python 3、curl 与登录凭据库".into()),
        ..Default::default()
    })
}

pub(crate) fn matches(account: Option<&Account>, identity: &AccountIdentity) -> bool {
    account
        .and_then(|a| a.identity_key.as_deref())
        .is_none_or(|key| key == identity.key)
}
