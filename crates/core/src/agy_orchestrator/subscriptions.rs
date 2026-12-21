//! Local profile references only. A request never falls back to the active login.
use super::*;
use crate::models::{Settings, Source};
use std::{path::PathBuf, time::Duration};

struct Binding {
    id: String,
    name: String,
    source: Source,
    profile: String,
    identity: String,
}

fn bindings(settings: &Settings) -> Vec<Binding> {
    let mut result = Vec::new();
    for account in settings
        .accounts
        .iter()
        .filter(|a| !a.archived && matches!(a.provider.as_str(), "codex" | "antigravity"))
    {
        let Some(identity) = account.identity_key.as_deref().filter(|v| !v.is_empty()) else {
            continue;
        };
        for link in &account.connections {
            let Some(reference) = link.profile_id.as_deref() else {
                continue;
            };
            let Ok(mut source) =
                crate::wakeups::source_for_draft(settings, &link.source_id, Some(reference))
            else {
                continue;
            };
            if source.host_id.is_some()
                || !settings.source_enabled(&source)
                || source.account_id != account.id
                || source.provider != account.provider
            {
                continue;
            }
            let Some((_, profile)) = reference.split_once(':') else {
                continue;
            };
            source.quota_pre_command =
                crate::accounts::pre_command(settings, Some(account), &source);
            let id = hash(
                &json!([source.provider, source.id, account.id, identity, reference]).to_string(),
            );
            let provider = if source.provider == "codex" {
                "Codex"
            } else {
                "AGY"
            };
            result.push(Binding {
                id,
                name: format!("{provider} · {}", account.name),
                source,
                profile: profile.to_owned(),
                identity: identity.to_owned(),
            });
        }
    }
    result
}

pub(super) fn list(settings: &Settings) -> Vec<Value> {
    bindings(settings)
        .iter()
        .map(|b| json!({"id":b.id,"name":b.name,"provider":b.source.provider}))
        .collect()
}

pub(super) fn resolve_codex_binding(
    settings: &Settings,
    id: &str,
) -> Option<(String, String, String)> {
    bindings(settings)
        .into_iter()
        .find(|b| b.id == id && b.source.provider == "codex")
        .map(|b| (b.source.account_id, b.source.id, b.identity))
}

fn resolve(settings: &Settings, id: &str) -> Result<Binding> {
    bindings(settings)
        .into_iter()
        .find(|b| b.id == id)
        .context("本机订阅已移除、停用或身份发生变化，请重新选择")
}

// A Google profile is the host login for the entire CLI session. Keep its
// conversations across launches, but only seed its credential while in use.
pub(super) struct Host {
    home: PathBuf,
    _lease: crate::file_lock::FileLock,
    location: agy_auth::local::Location,
}
impl Drop for Host {
    fn drop(&mut self) {
        for relative in [
            ".gemini/antigravity-cli/antigravity-oauth-token",
            ".gemini/antigravity-cli/antigravity-oauth-token-unified",
            ".gemini/antigravity-oauth-token",
            ".gemini/antigravity-oauth-token-unified",
            ".gemini/jetski-standalone-oauth-token",
            ".gemini/jetski-standalone-oauth-token-unified",
        ] {
            let path = self.home.join(relative);
            if files::safe(&path).is_ok() {
                let _ = fs::remove_file(path);
            }
        }
    }
}
pub(super) fn launch_proxy(
    root: &Path,
    host: Option<&Host>,
    desktop: bool,
) -> Result<Option<crate::models::ProxyConfig>> {
    if let Some(host) = host {
        return Ok(Some(host.location.proxy.clone()));
    }
    if desktop && root.join("aieyes.sqlite").is_file() {
        return Ok(Some(snapshot(root)?.proxy));
    }
    Ok(None)
}

impl Host {
    pub(super) fn seed_desktop(&self, cmd: &mut Command) -> Result<()> {
        cmd.env("AIEYES_AGY_HOST_HOME", &self.home);
        let login =
            agy_auth::store::read_isolated_home(&self.home)?.context("Missing AGY profile")?;
        files::atomic(
            &self.home.join(".gemini/jetski-standalone-oauth-token"),
            &login,
        )
    }
    pub(super) fn apply(&self, cmd: &mut Command) {
        for key in crate::wakeups::runner::CLEAR_ENV {
            cmd.env_remove(key);
        }
        cmd.env_remove("CLOUD_CODE_URL")
            .env_remove("AGY_LLM_GATEWAY_URL")
            .env("HOME", &self.home)
            .env("AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "true")
            .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
        #[cfg(windows)]
        cmd.env("USERPROFILE", &self.home);
        apply_network(cmd, Some(&self.location.proxy));
    }
}
fn google(b: &Binding, settings: &Settings, kind: &str) -> Result<Host> {
    use agy_auth::{files, local};
    ensure!(b.source.provider == "antigravity", "订阅类型不一致");
    let loc = agy_auth::location(&b.source, settings);
    let root = loc.root(false)?;
    let cred = {
        let _lock = files::lock(&root)?;
        ensure!(
            files::profile(&root, &b.profile)?.identity.key == b.identity,
            "AGY 账户档案已改变"
        );
        let saved = files::read_profile_credential(&root, &b.profile)?;
        let mut candidates = vec![saved];
        if let Ok(Some(active)) = agy_auth::store::read_active(&root)
            && files::same_owner(&active, &candidates[0])
        {
            candidates.push(active);
        }
        files::freshest(candidates).context("AGY 登录已失效")?
    };
    ensure!(
        local::resolve_identity(&loc, &cred, false)?.key == b.identity,
        "AGY 登录身份不一致"
    );
    let home = files::runtime_path(&root, &b.profile, kind)?;
    let host = Host {
        _lease: files::query_lock(&home)?,
        home,
        location: loc,
    };
    agy_auth::store::seed_isolated_home(&host.home, &cred)?;
    Ok(host)
}

fn host_model<'a>(choice: &str, cfg: &'a Config) -> Option<&'a Model> {
    let id = choice.strip_prefix("external:")?;
    cfg.connections
        .iter()
        .find(|m| m.id == id && m.wire_api == "antigravity")
}
pub(super) fn host_id(cfg: &Config) -> Result<Option<String>> {
    let a = host_model(&cfg.planner, cfg);
    let b = host_model(&cfg.executor, cfg);
    if let (Some(a), Some(b)) = (a, b) {
        ensure!(
            a.subscription_id == b.subscription_id,
            "同一会话的两个 AGY 模型需要使用同一个 Google 账户"
        );
    }
    Ok(a.or(b).map(|m| m.subscription_id.clone()))
}

pub(super) fn desktop_profile(root: &Path) -> Result<Option<String>> {
    // Match the active CLI login, never the first account in the account list.
    let home = crate::store::home().join(".gemini/antigravity-cli");
    let agy_auth::local::ActiveIdentityState::Matched(identity) =
        agy_auth::local::active_identity_for_root(&home)
    else {
        return Ok(None);
    };
    let settings = snapshot(root)?;
    Ok(bindings(&settings)
        .into_iter()
        .find(|b| {
            b.source.provider == "antigravity"
                && b.identity == identity
                && agy_auth::location(&b.source, &settings)
                    .root(false)
                    .is_ok_and(|p| p == home)
        })
        .map(|b| b.id))
}

pub(super) fn prepare(
    root: &Path,
    cfg: &mut Config,
    profile: Option<&str>,
    desktop: bool,
) -> Result<Option<Host>> {
    let Some(id) = profile else {
        return Ok(None);
    };
    let settings = snapshot(root)?;
    let b = resolve(&settings, id)?;
    if desktop {
        return google(&b, &settings, "orchestrator-desktop").map(Some);
    }
    let host = google(&b, &settings, "orchestrator")?;
    if host_model(&cfg.planner, cfg).is_none() && host_model(&cfg.executor, cfg).is_none() {
        return Ok(Some(host));
    }
    let catalog = native_models(Some(&host))?;
    let select = |role: &str| -> Result<String> {
        if let Some(m) = host_model(role, cfg) {
            ensure!(
                catalog.contains(&m.model),
                "所选 AGY 账户不支持该模型，请重新读取模型"
            );
            Ok(m.model.clone())
        } else {
            Ok(role.into())
        }
    };
    let roles = (select(&cfg.planner)?, select(&cfg.executor)?);
    (cfg.planner, cfg.executor) = roles;
    Ok(Some(host))
}

pub(super) fn models(dir: &Path, settings: &Settings, id: &str) -> Result<Vec<String>> {
    let b = resolve(settings, id)?;
    let mut models = Vec::new();
    if b.source.provider == "codex" {
        let rows = siwc::discover_models(dir, Some(&settings.proxy), id)?;
        for row in rows {
            if let Some(name) = row["model"].as_str() {
                models.push(name.to_owned());
            }
        }
    } else {
        return native_models(Some(&google(&b, settings, "orchestrator-probe")?));
    }
    models.sort();
    models.dedup();
    ensure!(!models.is_empty(), "该订阅未返回可用模型");
    Ok(models)
}

#[cfg(test)]
fn context_preset(name: &str) -> u32 {
    if name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|s| s.eq_ignore_ascii_case("sol"))
    {
        470_000
    } else {
        256_000
    }
}

// Only subscriptions explicitly linked to AGY are queried. Multiple saved role
// defaults for an account share one catalogue and the same stable picker IDs.
pub(super) fn catalogues(root: &Path, cfg: &Config, proxy: Option<&ProxyConfig>) -> Result<Value> {
    let dir = root.join("agy-orchestrator");
    let mut result = json!({});
    let mut settings = None;
    for account in cfg.linked_accounts.iter().filter(|a| a.provider == "codex") {
        let id = &account.id;
        if account.models.as_deref() == Some(&[]) {
            result[id] = json!({"name": "Codex", "models": [], "selectedModels": []});
            continue;
        }
        if settings.is_none() {
            settings = Some(snapshot(root)?);
        }
        let settings = settings.as_ref().unwrap();
        let meta = siwc::status_meta(&dir, id);
        let email = meta["email"].as_str().map(str::to_owned);
        let fetch = || -> Result<Value> {
            let b = resolve(settings, id)?;
            ensure!(b.source.provider == "codex", "订阅类型不一致");
            let rows = siwc::discover_models(&dir, proxy, id)?;
            ensure!(!rows.is_empty(), "该订阅未返回可用模型");
            let mut entry = json!({
                "name": b.name,
                "models": rows,
                "accountId": b.source.account_id,
                "sourceId": b.source.id,
                "identityKey": b.identity,
            });
            if let Some(email) = &email {
                entry["email"] = json!(email);
            }
            if let Some(selected) = &account.models {
                entry["selectedModels"] = json!(selected);
            }
            Ok(entry)
        };
        result[id] = match fetch() {
            Ok(catalogue) => catalogue,
            Err(_) => {
                eprintln!(
                    "Aieyes: ChatGPT SIWC {} model list unavailable, keeping saved models only",
                    &id[..8]
                );
                if let Some(selected) = &account.models
                    && !selected.is_empty()
                {
                    let resolved = resolve(settings, id).ok();
                    let name = resolved
                        .as_ref()
                        .map(|b| b.name.clone())
                        .unwrap_or_else(|| "Codex".into());
                    let mut entry = json!({"name": name, "models": [], "selectedModels": selected});
                    if let Some(b) = resolved {
                        entry["accountId"] = json!(b.source.account_id);
                        entry["sourceId"] = json!(b.source.id);
                        entry["identityKey"] = json!(b.identity);
                    }
                    if let Some(email) = &email {
                        entry["email"] = json!(email);
                    }
                    entry
                } else {
                    Value::Null
                }
            }
        };
    }
    Ok(result)
}

// Read the latest selection in a read-only snapshot. Do not start workers or run migrations.
fn snapshot(root: &Path) -> Result<Settings> {
    let db = rusqlite::Connection::open_with_flags(
        root.join("aieyes.sqlite"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )?;
    db.busy_timeout(Duration::from_secs(5))?;
    let raw: String = db.query_row("SELECT value FROM kv WHERE key='settings'", [], |r| {
        r.get(0)
    })?;
    let mut settings = crate::settings::decode(serde_json::from_str(&raw)?)?;
    crate::providers::normalize_settings(&mut settings);
    Ok(settings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{Account, AccountConnection};
    #[test]
    fn codex_presets() {
        for name in ["gpt-6.2-sol", "SOL", "sol-preview"] {
            assert_eq!(context_preset(name), 470_000);
        }
        for name in ["gpt-6.2-astra", "solar", "gpt-6-luna"] {
            assert_eq!(context_preset(name), 256_000);
        }
    }
    #[test]
    fn google_roles_share_one_host_and_allow_a_codex_peer() {
        let model = |id: &str, kind: &str, reference: &str| Model {
            id: id.into(),
            wire_api: kind.into(),
            base_url: String::new(),
            subscription_id: reference.into(),
            provider_id: String::new(),
            has_key: false,
            model: "model".into(),
            context_tokens: 128000,
            effort: String::new(),
        };
        let mut config = Config {
            connections: vec![
                model("a", "antigravity", "host-a"),
                model("b", "antigravity", "host-b"),
                model("c", "codex", "peer"),
            ],
            planner: "external:a".into(),
            executor: "external:b".into(),
            ..Default::default()
        };
        assert!(host_id(&config).is_err());
        config.executor = "external:c".into();
        assert_eq!(host_id(&config).unwrap().as_deref(), Some("host-a"));
        config.planner = "external:c".into();
        assert_eq!(host_id(&config).unwrap(), None);
    }

    #[test]
    fn each_role_binds_one_profile_and_cannot_follow_an_account_change() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().canonicalize()?;
        let mut settings = Settings {
            sources: vec![Source {
                id: "local".into(),
                provider: "codex".into(),
                codex_home_id: Some("home".into()),
                ..Default::default()
            }],
            accounts: ["one", "two"]
                .into_iter()
                .map(|id| Account {
                    id: id.into(),
                    name: id.into(),
                    provider: "codex".into(),
                    identity_key: Some(format!("owner-{id}")),
                    connections: vec![AccountConnection {
                        source_id: "local".into(),
                        profile_id: Some(format!("home:{id}")),
                    }],
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        };
        let choices = list(&settings);
        assert_eq!(choices.len(), 2);
        for _ in 0..2 {
            let linked = call_with_settings(
                &root,
                "agyOrchestrator.add",
                json!({"subscriptionId":choices[0]["id"]}),
                &settings,
            )?;
            assert_eq!(linked["linkedAccounts"].as_array().unwrap().len(), 1);
            assert_eq!(linked["linkedAccounts"][0]["name"], choices[0]["name"]);
            assert_eq!(linked["connections"], json!([]));
            assert!(linked["linkedAccounts"][0].get("model").is_none());
        }
        let on_disk = files::read(&root.join("agy-orchestrator/models.json"))?;
        assert_eq!(
            on_disk["linkedAccounts"][0],
            json!({"id":choices[0]["id"],"provider":"codex","models":[]})
        );
        let selected = call_with_settings(
            &root,
            "agyOrchestrator.add",
            json!({"subscriptionId":choices[0]["id"],"models":["gpt-6.3-astra","gpt-6.2-sol","gpt-6.3-astra"]}),
            &settings,
        )?;
        assert_eq!(
            selected["linkedAccounts"][0]["models"],
            json!(["gpt-6.3-astra", "gpt-6.2-sol"])
        );
        let removed_one = call_with_settings(
            &root,
            "agyOrchestrator.remove",
            json!({"subscriptionId":choices[0]["id"],"model":"gpt-6.2-sol"}),
            &settings,
        )?;
        assert_eq!(
            removed_one["linkedAccounts"][0]["models"],
            json!(["gpt-6.3-astra"])
        );
        assert!(
            call_with_settings(
                &root,
                "agyOrchestrator.add",
                json!({"subscriptionId":"unknown"}),
                &settings
            )
            .is_err()
        );
        let mut roles = vec![];
        for (i, choice) in choices.iter().enumerate() {
            let view = call_with_settings(
                &root,
                "agyOrchestrator.add",
                json!({"subscriptionId":choice["id"],"model":"fixture","contextTokens":128000}),
                &settings,
            )?;
            assert_eq!(view["connections"][i]["accountName"], choice["name"]);
            roles.push(format!(
                "external:{}",
                view["connections"][i]["id"].as_str().unwrap()
            ));
        }
        assert_ne!(roles[0], roles[1]);
        let view = call_with_settings(
            &root,
            "agyOrchestrator.roles",
            json!({"planner":roles[0],"executor":roles[1]}),
            &settings,
        )?;
        assert_eq!(view["executor"], roles[1]);
        let path = root.join("agy-orchestrator/models.json");
        let mut legacy = files::read(&path)?;
        legacy.as_object_mut().unwrap().remove("linkedAccounts");
        files::atomic(&path, &legacy)?;
        let migrated = call_with_settings(&root, "agyOrchestrator.inspect", json!({}), &settings)?;
        assert_eq!(migrated["linkedAccounts"].as_array().unwrap().len(), 2);
        assert!(migrated["linkedAccounts"][0].get("models").is_none());
        assert_eq!(migrated["planner"], roles[0]);
        // Setting explicit models prunes legacy presets not in the selection
        let pruned = call_with_settings(
            &root,
            "agyOrchestrator.add",
            json!({"subscriptionId":choices[0]["id"],"models":["gpt-6.3-astra"]}),
            &settings,
        )?;
        assert_eq!(pruned["planner"], "");
        assert_eq!(pruned["connections"].as_array().unwrap().len(), 1);
        let unlinked = call_with_settings(
            &root,
            "agyOrchestrator.remove",
            json!({"subscriptionId":choices[0]["id"]}),
            &settings,
        )?;
        assert_eq!(unlinked["planner"], "");
        assert_eq!(unlinked["executor"], roles[1]);
        assert_eq!(unlinked["linkedAccounts"].as_array().unwrap().len(), 1);
        assert_eq!(unlinked["connections"].as_array().unwrap().len(), 1);
        let original = choices[0]["id"].as_str().unwrap();
        settings.accounts[0].identity_key = Some("another".into());
        assert!(resolve(&settings, original).is_err());
        settings.accounts[1].archived = true;
        assert_eq!(list(&settings).len(), 1);
        settings.sources[0].host_id = Some("remote".into());
        assert!(list(&settings).is_empty());
        Ok(())
    }
}
