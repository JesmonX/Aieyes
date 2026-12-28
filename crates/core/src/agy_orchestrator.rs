//! Opt-in, local AGY launcher. No AGY installation or profile files are modified.
use crate::{
    agy_auth,
    codex_auth::files,
    credentials,
    models::{ProxyConfig, hash},
    network,
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Command, ExitStatus, Stdio},
    time::Duration,
};

mod node;
pub mod siwc;
pub mod subscriptions;
pub(crate) mod usage;

const ASSETS: &[(&str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/agy.rs"));
const DEFAULT_PROVIDER_CONTEXT_TOKENS: u32 = 128_000;
const MAX_MODEL_LIST_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    #[serde(default)]
    linked_accounts: Vec<LinkedAccount>,
    #[serde(default)]
    api_providers: Vec<ApiProvider>,
    #[serde(default)]
    google_subscription_id: String,
    connections: Vec<Model>,
    #[serde(default)]
    planner: String,
    #[serde(default)]
    executor: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LinkedAccount {
    id: String,
    provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    models: Option<Vec<String>>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApiProvider {
    id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    name: String,
    base_url: String,
    wire_api: String,
    has_key: bool,
}

fn valid_model_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 180
        && !name.contains(char::is_control)
        && !name.starts_with("agy-ext-")
        && !name.contains("orchestrator")
}

fn validate_base_url(base_url: &str) -> Result<bool> {
    let url = reqwest::Url::parse(base_url)?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    ensure!(
        url.host().is_some()
            && (url.scheme() == "https" || local && url.scheme() == "http")
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "Use HTTPS or loopback HTTP without credentials, query or fragment"
    );
    Ok(local)
}

fn provider_model_id(provider_id: &str, model: &str) -> String {
    hash(&json!(["provider", provider_id, model]).to_string())[..32].to_owned()
}

fn parse_model_list(value: &Value) -> Result<Vec<String>> {
    let rows = value.as_array().context("模型列表格式无效")?;
    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for item in rows {
        let name = item.as_str().context("模型名称无效")?.trim();
        ensure!(valid_model_name(name), "Invalid model ID");
        if seen.insert(name.to_owned()) {
            result.push(name.to_owned());
        }
    }
    ensure!(result.len() <= 64, "AGY model limit reached");
    Ok(result)
}

impl ApiProvider {
    fn reference(&self) -> String {
        format!(
            "agy-provider-{}",
            hash(&format!("{}:{}:{}", self.id, self.wire_api, self.base_url))
        )
    }

    fn display_name(&self) -> String {
        if !self.name.is_empty() {
            return self.name.clone();
        }
        if let Ok(url) = reqwest::Url::parse(&self.base_url)
            && let Some(host) = url.host_str()
        {
            return match url.port() {
                Some(port) => format!("{host}:{port}"),
                None => host.to_owned(),
            };
        }
        self.base_url.clone()
    }

    fn validate(&self) -> Result<()> {
        ensure!(
            self.id.len() == 32 && self.id.bytes().all(|b| b.is_ascii_hexdigit()),
            "Invalid AGY id"
        );
        ensure!(
            self.name.len() <= 120 && !self.name.contains(char::is_control),
            "名称格式无效"
        );
        ensure!(
            matches!(self.wire_api.as_str(), "chat" | "responses" | "anthropic"),
            "Invalid API protocol"
        );
        let local = validate_base_url(&self.base_url)?;
        ensure!(local || self.has_key, "API Key required");
        Ok(())
    }
}

impl Config {
    fn link(&mut self, id: &str, provider: &str) -> Result<()> {
        self.link_with_models(id, provider, None)
    }

    fn link_with_models(
        &mut self,
        id: &str,
        provider: &str,
        models: Option<Vec<String>>,
    ) -> Result<()> {
        ensure!(
            id.len() == 64
                && id.bytes().all(|b| b.is_ascii_hexdigit())
                && matches!(provider, "codex" | "antigravity"),
            "Invalid subscription"
        );
        let models = match models {
            Some(list) if provider == "codex" => {
                let mut seen = HashSet::new();
                let mut cleaned = Vec::new();
                for name in list {
                    let trimmed = name.trim();
                    ensure!(valid_model_name(trimmed), "Invalid model ID");
                    if seen.insert(trimmed.to_owned()) {
                        cleaned.push(trimmed.to_owned());
                    }
                }
                ensure!(cleaned.len() <= 64, "AGY model limit reached");
                Some(cleaned)
            }
            _ => None,
        };
        if let Some(account) = self.linked_accounts.iter().find(|a| a.id == id) {
            ensure!(account.provider == provider, "订阅类型不一致");
            return Ok(());
        }
        self.linked_accounts.push(LinkedAccount {
            id: id.into(),
            provider: provider.into(),
            models,
        });
        Ok(())
    }

    fn clear_role_for(&mut self, id: &str) {
        let role = format!("external:{id}");
        if self.planner == role {
            self.planner.clear();
        }
        if self.executor == role {
            self.executor.clear();
        }
    }

    fn prune_subscription_connections(&mut self, sub_id: &str, keep: Option<&HashSet<&str>>) {
        let mut removed = Vec::new();
        self.connections.retain(|m| {
            if m.subscription_id != sub_id {
                return true;
            }
            if let Some(allowed) = keep
                && allowed.contains(m.model.as_str())
            {
                return true;
            }
            removed.push(m.id.clone());
            false
        });
        for id in removed {
            self.clear_role_for(&id);
        }
    }

    fn unlink(&mut self, id: &str) -> Result<()> {
        let index = self
            .linked_accounts
            .iter()
            .position(|a| a.id == id)
            .context("订阅连接已移除")?;
        self.linked_accounts.remove(index);
        if self.google_subscription_id == id {
            self.google_subscription_id.clear();
        }
        self.prune_subscription_connections(id, None);
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    id: String,
    model: String,
    base_url: String,
    wire_api: String,
    context_tokens: u32,
    effort: String,
    has_key: bool,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    subscription_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    provider_id: String,
}

fn valid_effort(effort: &str) -> bool {
    matches!(
        effort,
        "" | "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max"
    )
}

impl Model {
    fn reference(&self) -> String {
        // Editing the file cannot redirect a saved credential to another service.
        format!(
            "agy-{}",
            hash(&format!("{}:{}:{}", self.id, self.wire_api, self.base_url))
        )
    }

    fn validate(&self) -> Result<()> {
        ensure!(
            self.id.len() == 32 && self.id.bytes().all(|b| b.is_ascii_hexdigit()),
            "Invalid AGY id"
        );
        ensure!(
            !self.model.is_empty()
                && self.model.len() <= 180
                && !self.model.contains(char::is_control),
            "Invalid model ID"
        );
        ensure!(
            matches!(
                self.wire_api.as_str(),
                "chat" | "responses" | "anthropic" | "codex" | "antigravity"
            ),
            "Invalid API protocol"
        );
        ensure!(
            (8000..=10_000_000).contains(&self.context_tokens),
            "Context must be 8000–10000000"
        );
        ensure!(valid_effort(&self.effort), "Invalid effort");
        if matches!(self.wire_api.as_str(), "codex" | "antigravity") {
            ensure!(
                self.subscription_id.len() == 64
                    && self.subscription_id.bytes().all(|b| b.is_ascii_hexdigit())
                    && self.provider_id.is_empty()
                    && !self.has_key
                    && self.base_url.is_empty(),
                "Invalid subscription"
            );
            ensure!(
                !self.model.contains("orchestrator") && !self.model.starts_with("agy-ext-"),
                "Invalid subscription model"
            );
            return Ok(());
        }
        ensure!(self.subscription_id.is_empty(), "Invalid API connection");
        let local = validate_base_url(&self.base_url)?;
        if !self.provider_id.is_empty() {
            ensure!(
                self.provider_id.len() == 32
                    && self.provider_id.bytes().all(|b| b.is_ascii_hexdigit())
                    && !self.has_key,
                "Invalid API connection"
            );
            ensure!(valid_model_name(&self.model), "Invalid model ID");
            return Ok(());
        }
        ensure!(local || self.has_key, "API Key required");
        Ok(())
    }

    fn runtime(&self, providers: &[ApiProvider]) -> Result<Value> {
        self.validate()?;
        let (key, label) = if !self.provider_id.is_empty() {
            let provider = providers
                .iter()
                .find(|p| {
                    p.id == self.provider_id
                        && p.base_url == self.base_url
                        && p.wire_api == self.wire_api
                })
                .context("第三方接口不存在")?;
            provider.validate()?;
            let key = if provider.has_key {
                credentials::read_agent(&provider.reference())?
            } else {
                String::new()
            };
            let label = format!(
                "{} · {} · {}",
                self.model,
                provider.display_name(),
                &provider.id[..6]
            );
            (key, label)
        } else {
            let key = if self.has_key {
                credentials::read_agent(&self.reference())?
            } else {
                String::new()
            };
            (key, format!("Aieyes · {} · {}", self.model, &self.id[..8]))
        };
        let mut c = serde_json::to_value(self)?;
        c["apiKey"] = json!(key);
        if !self.subscription_id.is_empty() {
            c["baseUrl"] = json!(format!("https://{}.invalid", self.wire_api));
        }
        c["label"] = json!(label);
        Ok(c)
    }
}

fn load(dir: &Path) -> Result<Config> {
    let path = dir.join("models.json");
    if !path.try_exists()? {
        return Ok(Config::default());
    }
    let mut cfg: Config = serde_json::from_value(files::read(&path)?)?;
    let mut seen_providers = HashSet::new();
    for provider in &cfg.api_providers {
        provider.validate()?;
        ensure!(
            seen_providers.insert(provider.id.clone()),
            "Duplicate API provider"
        );
    }
    for account in std::mem::take(&mut cfg.linked_accounts) {
        cfg.link_with_models(&account.id, &account.provider, account.models)?;
    }
    // Older settings only stored role models. Retain their IDs and overrides.
    let mut legacy = Vec::new();
    for model in &cfg.connections {
        model.validate()?;
        if !model.provider_id.is_empty() {
            ensure!(
                cfg.api_providers.iter().any(|p| p.id == model.provider_id
                    && p.base_url == model.base_url
                    && p.wire_api == model.wire_api),
                "第三方接口不存在"
            );
        }
        if !model.subscription_id.is_empty() {
            legacy.push((model.subscription_id.clone(), model.wire_api.clone()));
        }
    }
    for (id, provider) in legacy {
        cfg.link(&id, &provider)?;
    }
    ensure!(
        cfg.google_subscription_id.is_empty()
            || cfg
                .linked_accounts
                .iter()
                .any(|a| a.provider == "antigravity" && a.id == cfg.google_subscription_id),
        "Invalid Google subscription"
    );
    Ok(cfg)
}

fn command(root: &Path) -> Result<String> {
    let exe = credentials::helper()?;
    let quote = |p: &Path| {
        let path = p.to_string_lossy();
        if cfg!(windows) {
            format!("'{}'", path.replace('\'', "''"))
        } else {
            shell_words::quote(&path).into_owned()
        }
    };
    Ok(format!(
        "{}{} --agy-orchestrator {}",
        if cfg!(windows) { "& " } else { "" },
        quote(&exe),
        quote(root)
    ))
}

fn role(s: &str, models: &[Model]) -> Result<String> {
    if let Some(id) = s.strip_prefix("external:") {
        ensure!(models.iter().any(|m| m.id == id), "Unknown AGY model");
    } else {
        ensure!(
            s.len() <= 256 && !s.contains(char::is_control) && !s.starts_with("Aieyes ·"),
            "Invalid native model"
        );
    }
    Ok(s.to_owned())
}

fn native_models(host: Option<&subscriptions::Host>) -> Result<Vec<String>> {
    let mut cmd = crate::process::cli_command(&agy_auth::local::resolve_binary("agy"));
    if let Some(host) = host {
        host.apply(&mut cmd);
    }
    cmd.args(["--no-server", "models"])
        .current_dir(std::env::temp_dir());
    let bytes = crate::process::run(cmd, vec![], std::time::Duration::from_secs(30))?;
    let mut names = vec![];
    for line in String::from_utf8_lossy(&bytes).lines() {
        let Some((id, label)) = line.trim().split_once('\t') else {
            continue;
        };
        let label = label.trim().to_owned();
        if !id.contains("orchestrator")
            && !id.contains("coordinator")
            && !id.starts_with("agy-ext-")
            && !label.is_empty()
            && !label.starts_with("external:")
            && role(&label, &[]).is_ok()
            && !names.contains(&label)
        {
            names.push(label);
        }
    }
    ensure!(!names.is_empty(), "No native AGY models available");
    Ok(names)
}

fn provider_models_url(provider: &ApiProvider) -> Result<(String, bool)> {
    let local = validate_base_url(&provider.base_url)?;
    let base = provider.base_url.trim_end_matches('/');
    let url = if provider.wire_api == "anthropic" {
        let parsed = reqwest::Url::parse(base)?;
        let path = parsed.path().trim_end_matches('/');
        if path.len() >= 3 && path[path.len() - 3..].eq_ignore_ascii_case("/v1") {
            format!("{base}/models")
        } else {
            format!("{base}/v1/models")
        }
    } else {
        format!("{base}/models")
    };
    Ok((url, local))
}

fn fetch_provider_models(
    provider: &ApiProvider,
    settings: &crate::models::Settings,
) -> Result<Vec<String>> {
    provider.validate()?;
    let (url, local) = provider_models_url(provider)?;
    let key = if provider.has_key {
        credentials::read_agent(&provider.reference())?
    } else {
        String::new()
    };
    let direct = ProxyConfig {
        mode: "direct".into(),
        url: String::new(),
    };
    let proxy = if local { &direct } else { &settings.proxy };
    let client = network::client_with_policy(
        proxy,
        network::ClientPolicy {
            redirects: 0,
            connect_timeout: Duration::from_secs(10),
            timeout: Duration::from_secs(20),
            https_only: !local,
            extra_proxy: None,
        },
    )?;
    let mut req = client.get(&url);
    if provider.wire_api == "anthropic" {
        req = req.header("anthropic-version", "2023-06-01");
        if !key.is_empty() {
            req = req.header("x-api-key", &key);
        }
    } else if !key.is_empty() {
        req = req.bearer_auth(&key);
    }
    let response = req
        .send()
        .map_err(|_| anyhow::anyhow!("读取模型列表失败，请检查地址、代理或网络"))?;
    let status = response.status();
    if !status.is_success() {
        bail!("读取模型列表失败（HTTP {}）", status.as_u16());
    }
    let mut body = Vec::new();
    response
        .take(MAX_MODEL_LIST_BYTES + 1)
        .read_to_end(&mut body)
        .map_err(|_| anyhow::anyhow!("读取模型列表失败，请检查地址、代理或网络"))?;
    ensure!(
        body.len() as u64 <= MAX_MODEL_LIST_BYTES,
        "模型列表响应过大"
    );
    let value: Value = serde_json::from_slice(&body).context("模型列表响应格式无效")?;
    let rows = value["data"]
        .as_array()
        .or_else(|| value["models"].as_array())
        .or_else(|| value.as_array())
        .context("模型列表响应格式无效")?;
    let mut names = Vec::new();
    for row in rows {
        let candidate = row
            .as_str()
            .or_else(|| row["id"].as_str())
            .or_else(|| row["model"].as_str())
            .or_else(|| row["name"].as_str());
        if let Some(raw) = candidate {
            let trimmed = raw.trim();
            if valid_model_name(trimmed) {
                names.push(trimmed.to_owned());
            }
        }
    }
    names.sort();
    names.dedup();
    ensure!(!names.is_empty(), "该接口未返回可用模型");
    Ok(names)
}

#[cfg(test)]
fn call(root: &Path, method: &str, p: Value) -> Result<Value> {
    call_with_settings(root, method, p, &Default::default())
}
pub fn call_with_settings(
    root: &Path,
    method: &str,
    p: Value,
    settings: &crate::models::Settings,
) -> Result<Value> {
    let dir = root.join("agy-orchestrator");
    match method {
        "agyOrchestrator.siwc.start" => {
            let sub = p["subscriptionId"].as_str().unwrap_or("").trim();
            let cfg = load(&dir)?;
            ensure!(
                cfg.linked_accounts
                    .iter()
                    .any(|a| a.id == sub && a.provider == "codex"),
                "订阅连接已移除"
            );
            let reset = p["reset"].as_bool().unwrap_or(false);
            let reconsent = p["reconsent"].as_bool().unwrap_or(false);
            return siwc::start_login(&dir, Some(&settings.proxy), sub, reset, reconsent);
        }
        "agyOrchestrator.siwc.status" => {
            return Ok(siwc::login_status(
                p["operationId"].as_str().unwrap_or("").trim(),
            ));
        }
        "agyOrchestrator.siwc.cancel" => {
            return Ok(siwc::cancel_login(p["operationId"].as_str().map(str::trim)));
        }
        _ => {}
    }
    let choices = subscriptions::list(settings);
    let sub = p["subscriptionId"].as_str().unwrap_or("").trim();
    let provider_id = p["providerId"].as_str().unwrap_or("").trim();
    let selected = choices.iter().find(|v| v["id"] == sub);
    let models = if method == "agyOrchestrator.inspect" && !sub.is_empty() {
        subscriptions::models(&dir, settings, sub)?
    } else {
        vec![]
    };
    let provider_models = if method == "agyOrchestrator.inspect" && !provider_id.is_empty() {
        let snapshot = load(&dir)?;
        let provider = snapshot
            .api_providers
            .iter()
            .find(|item| item.id == provider_id)
            .context("第三方接口不存在")?;
        fetch_provider_models(provider, settings)?
    } else {
        vec![]
    };
    let native = if method == "agyOrchestrator.inspect" && p["discover"] == true {
        native_models(None)?
    } else {
        vec![]
    };
    files::private_dir(&dir)?;
    let lock = fs::File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .open(dir.join("config.lock"))?;
    lock.try_lock().context("AGY configuration busy")?;
    let mut cfg = load(&dir)?;
    let get = |name: &str| p[name].as_str().unwrap_or("").trim();
    let mut added = None;
    let mut removed = None;
    let mut unlinked_codex = None;
    match method {
        "agyOrchestrator.inspect" => {}
        "agyOrchestrator.add" if !sub.is_empty() && p.get("models").is_some() => {
            let list = parse_model_list(&p["models"])?;
            let account = cfg
                .linked_accounts
                .iter_mut()
                .find(|a| a.id == sub && a.provider == "codex")
                .context("订阅连接已移除")?;
            let allowed: HashSet<&str> = list.iter().map(String::as_str).collect();
            account.models = Some(list.clone());
            cfg.prune_subscription_connections(sub, Some(&allowed));
        }
        "agyOrchestrator.add" if !sub.is_empty() && p.get("model").is_none() => {
            ensure!(
                p.as_object().is_some_and(|o| o.len() == 1),
                "Unexpected subscription fields"
            );
            let provider = selected
                .and_then(|s| s["provider"].as_str())
                .context("请选择本机订阅")?;
            if provider == "antigravity"
                && cfg.google_subscription_id.is_empty()
                && subscriptions::host_id(&cfg)?.is_none()
                && !cfg
                    .linked_accounts
                    .iter()
                    .any(|a| a.provider == "antigravity")
            {
                cfg.google_subscription_id = sub.into();
            }
            let initial = (provider == "codex").then(Vec::new);
            cfg.link_with_models(sub, provider, initial)?;
        }
        "agyOrchestrator.add" if !provider_id.is_empty() && p.get("models").is_some() => {
            let provider = cfg
                .api_providers
                .iter()
                .find(|item| item.id == provider_id)
                .context("第三方接口不存在")?;
            let (prov_id, base_url, wire_api) = (
                provider.id.clone(),
                provider.base_url.clone(),
                provider.wire_api.clone(),
            );
            let list = parse_model_list(&p["models"])?;
            let context_tokens = if p.get("contextTokens").is_some_and(|v| !v.is_null()) {
                let tokens: u32 = serde_json::from_value(p["contextTokens"].clone())?;
                ensure!(
                    (8000..=10_000_000).contains(&tokens),
                    "Context must be 8000–10000000"
                );
                tokens
            } else {
                DEFAULT_PROVIDER_CONTEXT_TOKENS
            };
            let keep_set: HashSet<&str> = list.iter().map(String::as_str).collect();
            let mut next_connections = Vec::new();
            let mut existing_models = HashSet::new();
            let mut removed_ids = Vec::new();
            for item in cfg.connections.drain(..) {
                if item.provider_id == prov_id {
                    if keep_set.contains(item.model.as_str()) {
                        existing_models.insert(item.model.clone());
                        next_connections.push(item);
                    } else {
                        removed_ids.push(item.id);
                    }
                } else {
                    next_connections.push(item);
                }
            }
            for model_name in list {
                if existing_models.contains(&model_name) {
                    continue;
                }
                let m = Model {
                    id: provider_model_id(&prov_id, &model_name),
                    model: model_name,
                    base_url: base_url.clone(),
                    wire_api: wire_api.clone(),
                    context_tokens,
                    effort: String::new(),
                    has_key: false,
                    subscription_id: String::new(),
                    provider_id: prov_id.clone(),
                };
                m.validate()?;
                next_connections.push(m);
            }
            ensure!(next_connections.len() <= 64, "AGY model limit reached");
            cfg.connections = next_connections;
            for id in removed_ids {
                cfg.clear_role_for(&id);
            }
        }
        "agyOrchestrator.add" if !provider_id.is_empty() => {
            let provider = cfg
                .api_providers
                .iter()
                .find(|item| item.id == provider_id)
                .context("第三方接口不存在")?;
            let (prov_id, base_url, wire_api) = (
                provider.id.clone(),
                provider.base_url.clone(),
                provider.wire_api.clone(),
            );
            let model_name = get("model");
            ensure!(valid_model_name(model_name), "Invalid model ID");
            let explicit_tokens = p.get("contextTokens").is_some_and(|v| !v.is_null());
            let context_tokens = if explicit_tokens {
                serde_json::from_value(p["contextTokens"].clone())?
            } else {
                DEFAULT_PROVIDER_CONTEXT_TOKENS
            };
            let effort = get("effort");
            if let Some(existing) = cfg
                .connections
                .iter_mut()
                .find(|m| m.provider_id == prov_id && m.model == model_name)
            {
                if explicit_tokens {
                    ensure!(
                        (8000..=10_000_000).contains(&context_tokens),
                        "Context must be 8000–10000000"
                    );
                    existing.context_tokens = context_tokens;
                }
                if p.get("effort").is_some() {
                    ensure!(valid_effort(effort), "Invalid effort");
                    existing.effort = effort.into();
                }
            } else {
                ensure!(cfg.connections.len() < 64, "AGY model limit reached");
                let m = Model {
                    id: provider_model_id(&prov_id, model_name),
                    model: model_name.into(),
                    base_url,
                    wire_api,
                    context_tokens,
                    effort: effort.into(),
                    has_key: false,
                    subscription_id: String::new(),
                    provider_id: prov_id,
                };
                m.validate()?;
                cfg.connections.push(m);
            }
        }
        "agyOrchestrator.add"
            if sub.is_empty()
                && provider_id.is_empty()
                && p.get("model").is_none()
                && p.get("baseUrl").is_some() =>
        {
            ensure!(cfg.api_providers.len() < 32, "第三方接口数量已达上限");
            let key = get("apiKey");
            let provider = ApiProvider {
                id: files::new_id(),
                name: get("name").into(),
                base_url: get("baseUrl").trim_end_matches('/').into(),
                wire_api: get("wireApi").into(),
                has_key: !key.is_empty(),
            };
            provider.validate()?;
            if provider.has_key {
                credentials::save_agent(&provider.reference(), key)?;
                added = Some(provider.reference());
            }
            cfg.api_providers.push(provider);
        }
        "agyOrchestrator.add" => {
            ensure!(cfg.connections.len() < 64, "AGY model limit reached");
            let key = get("apiKey");
            let m = Model {
                id: files::new_id(),
                model: get("model").into(),
                base_url: get("baseUrl").trim_end_matches('/').into(),
                wire_api: if sub.is_empty() {
                    get("wireApi").into()
                } else {
                    selected
                        .and_then(|s| s["provider"].as_str())
                        .context("请选择本机订阅")?
                        .into()
                },
                subscription_id: sub.to_owned(),
                provider_id: String::new(),
                context_tokens: serde_json::from_value(p["contextTokens"].clone())?,
                effort: get("effort").into(),
                has_key: !key.is_empty(),
            };
            m.validate()?;
            if !sub.is_empty() {
                cfg.link(sub, &m.wire_api)?;
            }
            if m.has_key {
                credentials::save_agent(&m.reference(), key)?;
                added = Some(m.reference());
            }
            cfg.connections.push(m);
        }
        "agyOrchestrator.roles" if p.get("googleSubscriptionId").is_some() => {
            let id = get("googleSubscriptionId");
            ensure!(
                id.is_empty()
                    || cfg
                        .linked_accounts
                        .iter()
                        .any(|a| a.id == id && a.provider == "antigravity"),
                "请选择本机订阅"
            );
            cfg.google_subscription_id = id.into();
        }
        "agyOrchestrator.roles" => {
            cfg.planner = role(get("planner"), &cfg.connections)?;
            cfg.executor = role(get("executor"), &cfg.connections)?;
            subscriptions::host_id(&cfg)?;
        }
        "agyOrchestrator.remove" if !sub.is_empty() && p.get("model").is_some() => {
            let target = get("model");
            let account = cfg
                .linked_accounts
                .iter_mut()
                .find(|a| a.id == sub && a.provider == "codex")
                .context("订阅连接已移除")?;
            if let Some(list) = &mut account.models {
                list.retain(|item| item != target);
            }
            let mut removed_ids = Vec::new();
            cfg.connections.retain(|m| {
                if m.subscription_id == sub && m.model == target {
                    removed_ids.push(m.id.clone());
                    false
                } else {
                    true
                }
            });
            for id in removed_ids {
                cfg.clear_role_for(&id);
            }
        }
        "agyOrchestrator.remove" if !sub.is_empty() => {
            if cfg
                .linked_accounts
                .iter()
                .any(|a| a.id == sub && a.provider == "codex")
            {
                unlinked_codex = Some(sub.to_owned());
            }
            cfg.unlink(sub)?;
        }
        "agyOrchestrator.remove" if !provider_id.is_empty() && p.get("model").is_some() => {
            let target = get("model");
            let mut removed_ids = Vec::new();
            cfg.connections.retain(|m| {
                if m.provider_id == provider_id && m.model == target {
                    removed_ids.push(m.id.clone());
                    false
                } else {
                    true
                }
            });
            for id in removed_ids {
                cfg.clear_role_for(&id);
            }
        }
        "agyOrchestrator.remove" if !provider_id.is_empty() => {
            let index = cfg
                .api_providers
                .iter()
                .position(|item| item.id == provider_id)
                .context("第三方接口不存在")?;
            let provider = cfg.api_providers.remove(index);
            let mut removed_ids = Vec::new();
            cfg.connections.retain(|m| {
                if m.provider_id == provider_id {
                    removed_ids.push(m.id.clone());
                    false
                } else {
                    true
                }
            });
            for id in removed_ids {
                cfg.clear_role_for(&id);
            }
            if provider.has_key {
                removed = Some(provider.reference());
            }
        }
        "agyOrchestrator.remove" => {
            let index = cfg
                .connections
                .iter()
                .position(|m| m.id == get("id"))
                .context("Unknown AGY model")?;
            let model = cfg.connections.remove(index);
            cfg.clear_role_for(&model.id);
            if model.has_key {
                removed = Some(model.reference());
            }
        }
        _ => bail!("Unknown AGY operation"),
    }
    let mut view = serde_json::to_value(&cfg)?;
    if method != "agyOrchestrator.inspect" {
        if let Err(e) = files::atomic(&dir.join("models.json"), &view) {
            if let Some(reference) = added {
                let _ = credentials::delete_agent(&reference);
            }
            return Err(e);
        }
        if let Some(reference) = removed {
            credentials::delete_agent(&reference)?;
        }
        if let Some(sub_id) = unlinked_codex {
            siwc::logout(&dir, Some(&settings.proxy), &sub_id);
        }
    }
    for c in view["connections"].as_array_mut().into_iter().flatten() {
        if c["subscriptionId"].is_string() {
            c["accountName"] = choices
                .iter()
                .find(|b| b["id"] == c["subscriptionId"])
                .map(|b| b["name"].clone())
                .unwrap_or(Value::Null);
        }
    }
    for a in view["linkedAccounts"].as_array_mut().into_iter().flatten() {
        a["name"] = choices
            .iter()
            .find(|b| b["id"] == a["id"])
            .map(|b| b["name"].clone())
            .unwrap_or(json!(""));
        if a["provider"] == "codex"
            && let Some(id) = a["id"].as_str().map(str::to_owned)
        {
            let meta = siwc::status_meta(&dir, &id);
            a["siwcStatus"] = meta["status"].clone();
            a["siwcSharing"] = meta["sharing"].clone();
            if let Some(email) = meta["email"].as_str() {
                a["siwcEmail"] = json!(email);
            }
        }
    }
    if let Some(items) = view["apiProviders"].as_array_mut() {
        for (item, provider) in items.iter_mut().zip(&cfg.api_providers) {
            item["displayName"] = json!(provider.display_name());
        }
    }
    view["subscriptions"] = json!(choices);
    view["subscriptionModels"] = json!(models);
    view["providerModels"] = json!(provider_models);
    view["nativeModels"] = json!(native);
    view["command"] = json!(command(root)?);
    view["dataDirectory"] = json!(root);
    if method == "agyOrchestrator.inspect" {
        drop(lock);
        view["runtime"] = inspect_runtime();
    }
    Ok(view)
}

fn agy_available() -> bool {
    // Check the launcher's preferred installation, then PATH, without running AGY.
    let cmd = crate::process::cli_command(&agy_auth::local::resolve_binary("agy"));
    let program = Path::new(cmd.get_program());
    #[cfg(windows)]
    return program.is_file(); // cli_command already searches PATH and resolves extensions.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let executable = |path: &Path| {
            path.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
        };
        if program.is_absolute() {
            return executable(program);
        }
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
            .any(|dir| !dir.as_os_str().is_empty() && executable(&dir.join(program)))
    }
}

fn probe_node() -> Option<String> {
    // Use the same 22+ selection (including version managers) as the bridge.
    let binary = node::resolve().ok()?;
    let cmd = node_command(binary, "-v", None);
    let bytes = crate::process::run(cmd, vec![], Duration::from_millis(250)).ok()?;
    let version = std::str::from_utf8(&bytes).ok()?.trim();
    let major = version
        .strip_prefix('v')
        .unwrap_or(version)
        .split('.')
        .next()?;
    (major.parse::<u32>().ok()? >= 22
        && version.len() <= 64
        && !version.contains(char::is_whitespace))
    .then(|| version.to_owned())
}

fn inspect_runtime() -> Value {
    use std::{
        sync::{Mutex, mpsc},
        time::Instant,
    };

    // A slow version-manager shim must not block inspect or start duplicate probes.
    enum Probe {
        Idle,
        Pending(mpsc::Receiver<Option<String>>),
        Cached(Instant, Option<String>),
    }
    static NODE: Mutex<Probe> = Mutex::new(Probe::Idle);
    let mut probe = NODE.lock().unwrap_or_else(|e| e.into_inner());
    let refresh = match &*probe {
        Probe::Idle => true,
        Probe::Pending(_) => false,
        Probe::Cached(at, _) => at.elapsed() >= Duration::from_secs(15),
    };
    if refresh {
        let (tx, rx) = mpsc::channel();
        // A spawn failure drops the sender and is handled as a disconnected probe.
        let _ = std::thread::Builder::new().spawn(move || tx.send(probe_node()));
        *probe = Probe::Pending(rx);
    }
    if let Probe::Pending(rx) = &*probe {
        let wait = if refresh {
            Duration::from_millis(400)
        } else {
            Duration::ZERO
        };
        match rx.recv_timeout(wait) {
            Ok(version) => *probe = Probe::Cached(Instant::now(), version),
            Err(mpsc::RecvTimeoutError::Disconnected) => *probe = Probe::Idle,
            Err(mpsc::RecvTimeoutError::Timeout) => {}
        }
    }
    let version = match &*probe {
        Probe::Cached(_, version) => version.clone(),
        _ => None,
    };
    drop(probe);
    let mut runtime = json!({"nodeOk": version.is_some(), "agyOk": agy_available()});
    if let Some(version) = version {
        runtime["nodeVersion"] = json!(version);
    }
    runtime
}

// The Node bridge makes Google's upstream requests. Finder does not inherit
// shell proxy variables. Share only the network policy, never the host HOME.
fn apply_network(cmd: &mut Command, proxy: Option<&ProxyConfig>) {
    let mut bypass = String::from("localhost,127.0.0.1,::1");
    if let Some(proxy) = proxy {
        network::apply_env(cmd, proxy);
    }
    if proxy.is_none_or(|p| p.mode == "system") {
        for key in ["NO_PROXY", "no_proxy"] {
            if let Ok(extra) = std::env::var(key) {
                bypass.push(',');
                bypass.push_str(&extra);
            }
        }
    }
    cmd.env("NO_PROXY", &bypass).env("no_proxy", bypass);
}

fn node_command(
    program: impl AsRef<std::ffi::OsStr>,
    arg: impl AsRef<std::ffi::OsStr>,
    proxy: Option<&ProxyConfig>,
) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    apply_network(&mut cmd, proxy);
    cmd.arg(arg)
        .env_remove("NODE_DEBUG")
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("NODE_USE_ENV_PROXY");
    cmd
}

fn node(script: &Path, proxy: Option<&ProxyConfig>) -> Result<Command> {
    Ok(node_command(node::resolve()?, script, proxy))
}

fn desktop_command(
    dir: &Path,
    tmp: &Path,
    profile: Option<String>,
    proxy: Option<&ProxyConfig>,
) -> Result<Command> {
    ensure!(
        cfg!(target_os = "macos"),
        "Antigravity Desktop requires macOS"
    );
    let app = [
        std::path::PathBuf::from("/Applications/Antigravity.app"),
        crate::store::home().join("Applications/Antigravity.app"),
    ]
    .into_iter()
    .find(|p| p.is_dir())
    .context("Antigravity.app not found")?;
    // Report the installed version to Electron when available.
    let version = Command::new("/usr/libexec/PlistBuddy")
        .args(["-c", "Print :CFBundleShortVersionString"])
        .arg(app.join("Contents/Info.plist"))
        .output()
        .ok()
        .filter(|out| out.status.success())
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .unwrap_or_default();
    let runtime = node(&tmp.join("desktop-runtime.cjs"), proxy)?
        .arg(dir)
        .stderr(Stdio::inherit())
        .output()?;
    ensure!(runtime.status.success(), "Electron runtime unavailable");
    let mut cmd = Command::new(std::str::from_utf8(&runtime.stdout)?.trim());
    let profile = dir
        .join("desktop")
        .join(profile.unwrap_or_else(|| "local".into()));
    files::private_dir(&profile.join("home"))?;
    cmd.env("HOME", profile.join("home"))
        .env_remove("AIEYES_AGY_HOST_HOME");
    cmd.arg(tmp.join("desktop.cjs"))
        .arg(app.join("Contents/Resources"))
        .arg(profile)
        .arg(version.trim());
    for key in [
        "DEV_URL",
        "NODE_OPTIONS",
        "NODE_PATH",
        "ELECTRON_RUN_AS_NODE",
        "ANTIGRAVITY_WSL_DISTRO",
        "JETSKI_LS_PORT",
    ] {
        cmd.env_remove(key);
    }
    Ok(cmd)
}

pub fn launch(root: &Path, args: &[String]) -> Result<ExitStatus> {
    let agy = agy_auth::local::resolve_binary("agy");
    let dir = root.join("agy-orchestrator");
    let mut cfg = load(&dir)?;
    let desktop = args.first().is_some_and(|s| s == "--aieyes-desktop");
    let picker = args.first().is_some_and(|s| s == "--aieyes-picker");
    let args = if desktop || picker { &args[1..] } else { args };
    ensure!(
        !desktop || args.is_empty(),
        "Desktop does not accept CLI arguments"
    );
    if cfg.connections.is_empty()
        && cfg.linked_accounts.is_empty()
        && cfg.api_providers.is_empty()
        && !desktop
    {
        return Ok(Command::new(agy).args(args).status()?);
    }
    ensure!(
        !args.iter().any(|s| matches!(
            s.split('=').next(),
            Some(
                "--server" | "--remote-agent" | "--settings" | "--no-server" | "server" | "update"
            )
        )),
        "Use plain agy for server, remote, update or custom settings"
    );
    let mut profile = subscriptions::host_id(&cfg)?;
    if (desktop || picker || profile.is_none()) && !cfg.google_subscription_id.is_empty() {
        profile = Some(cfg.google_subscription_id.clone());
    }
    if desktop && profile.is_none() {
        profile = subscriptions::desktop_profile(root)?;
    }
    if desktop || picker {
        cfg.planner.clear();
        cfg.executor.clear();
    }
    let host = subscriptions::prepare(root, &mut cfg, profile.as_deref(), desktop)?;
    let proxy = subscriptions::launch_proxy(root, host.as_ref(), desktop)?;
    let catalogues = subscriptions::catalogues(root, &cfg, proxy.as_ref())?;
    let siwc_master_key = if cfg.linked_accounts.iter().any(|a| a.provider == "codex") {
        siwc::master_key(false)?
    } else {
        None
    };
    let connections = cfg
        .connections
        .iter()
        .filter(|c| c.wire_api != "antigravity")
        .map(|m| m.runtime(&cfg.api_providers))
        .collect::<Result<Vec<_>>>()?;
    let tmp = siwc::extract_assets()?;
    let mut cmd = if desktop {
        desktop_command(&dir, tmp.path(), profile, proxy.as_ref())?
    } else {
        Command::new(agy)
    };
    let mut bridge = node(&tmp.path().join("bridge.cjs"), proxy.as_ref())?
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .context("Node.js 22+ required")?;
    let result = (|| -> Result<ExitStatus> {
        let input = bridge.stdin.as_mut().unwrap();
        serde_json::to_writer(
            &mut *input,
            &json!({"directory":dir,"connections":connections,"catalogues":catalogues,"planner":cfg.planner,"executor":cfg.executor,"siwcMasterKey":siwc_master_key}),
        )?;
        input.write_all(b"\n")?;
        let mut line = String::new();
        BufReader::new(bridge.stdout.take().unwrap()).read_line(&mut line)?;
        let ready: Value = serde_json::from_str(&line).context("AGY bridge unavailable")?;
        let url = ready["url"]
            .as_str()
            .filter(|s| s.starts_with("http://127.0.0.1:"))
            .context("Invalid bridge address")?;
        if let Some(host) = &host {
            host.apply(&mut cmd);
            if desktop {
                host.seed_desktop(&mut cmd)?;
            }
        } else {
            apply_network(&mut cmd, proxy.as_ref());
        }
        if !desktop {
            cmd.arg("--no-server");
            if !picker {
                if !args
                    .iter()
                    .any(|s| s == "--model" || s.starts_with("--model="))
                {
                    cmd.args(["--model", "gemini-pro-orchestrator"]);
                }
                cmd.arg("--settings").arg(ready["settings"].to_string());
            }
        }
        Ok(cmd
            .env("CLOUD_CODE_URL", url)
            .env_remove("AGY_LLM_GATEWAY_URL")
            .env_remove("USE_AICODE")
            .env_remove("AICODE_ENDPOINT_URL")
            .args(args)
            .status()?)
    })();
    drop(bridge.stdin.take());
    if result.is_err() {
        let _ = bridge.kill();
    }
    let _ = bridge.wait();
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inspect_reports_local_runtime_without_saving_it() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        let view = call(&root, "agyOrchestrator.inspect", json!({}))?;
        let runtime = &view["runtime"];
        assert!(runtime["agyOk"].is_boolean());
        assert!(runtime["nodeOk"].is_boolean());
        if let Some(version) = runtime.get("nodeVersion") {
            let version = version.as_str().unwrap().trim_start_matches('v');
            assert!(version.split('.').next().unwrap().parse::<u32>()? >= 22);
            assert_eq!(runtime["nodeOk"], true);
        }
        assert!(!root.join("agy-orchestrator/models.json").exists());
        Ok(())
    }

    #[test]
    fn finder_bridge_uses_selected_network_without_isolating_worker_home() {
        use std::ffi::OsStr;
        for mode in ["custom", "direct"] {
            let proxy = ProxyConfig {
                mode: mode.into(),
                url: "socks5h://127.0.0.1:10808".into(),
            };
            let cmd = node_command("node", Path::new("bridge.cjs"), Some(&proxy));
            let env: Vec<_> = cmd.get_envs().collect();
            let lookup = |key: &str| {
                env.iter()
                    .find(|(name, _)| {
                        if cfg!(windows) {
                            name.to_str().is_some_and(|s| s.eq_ignore_ascii_case(key))
                        } else {
                            *name == OsStr::new(key)
                        }
                    })
                    .map(|(_, value)| *value)
            };
            assert!(lookup("HOME").is_none());
            for key in ["HTTPS_PROXY", "https_proxy", "ALL_PROXY"] {
                assert_eq!(
                    lookup(key),
                    Some((mode == "custom").then_some(OsStr::new(&proxy.url)))
                );
            }
            for key in ["NO_PROXY", "no_proxy"] {
                assert_eq!(
                    lookup(key),
                    Some(Some(OsStr::new("localhost,127.0.0.1,::1")))
                );
            }
        }
    }

    #[test]
    fn credentials_are_endpoint_bound_and_never_returned() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().canonicalize()?;
        let view = call(
            &root,
            "agyOrchestrator.add",
            json!({"apiKey":"fixture-key","baseUrl":"https://example.com/v1/","wireApi":"responses","model":"test-model","contextTokens":128000,"effort":"high"}),
        )?;
        assert!(!view.to_string().contains("fixture-key"));
        let path = root.join("agy-orchestrator");
        assert!(!fs::read_to_string(path.join("models.json"))?.contains("fixture-key"));
        let mut model = load(&path)?.connections.remove(0);
        assert_eq!(model.runtime(&[])?["apiKey"], "fixture-key");
        let id = format!("external:{}", model.id);
        call(
            &root,
            "agyOrchestrator.roles",
            json!({"planner":"Gemini","executor":id}),
        )?;
        let reference = model.reference();
        model.base_url = "https://other.example/v1".into();
        assert!(model.runtime(&[]).is_err());
        let view = call(&root, "agyOrchestrator.remove", json!({"id":model.id}))?;
        assert_eq!(view["planner"], "Gemini");
        assert_eq!(view["executor"], "");
        assert!(credentials::read_agent(&reference).is_err());
        Ok(())
    }

    #[test]
    fn provider_models_discovery_and_lifecycle() -> Result<()> {
        use std::net::TcpListener;
        use std::sync::{Arc, Mutex};

        let listener = TcpListener::bind("127.0.0.1:0")?;
        let addr = listener.local_addr()?;
        let seen = Arc::new(Mutex::new(Vec::<(String, String, String, String)>::new()));
        let seen_clone = seen.clone();
        let server = std::thread::spawn(move || {
            for _ in 0..5 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut request_line = String::new();
                reader.read_line(&mut request_line).unwrap();
                let path = request_line
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or("")
                    .to_owned();
                let (mut auth, mut x_api_key, mut anthropic_version) =
                    (String::new(), String::new(), String::new());
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    if let Some((k, v)) = line.split_once(':') {
                        let k = k.trim().to_ascii_lowercase();
                        let v = v.trim().to_owned();
                        if k == "authorization" {
                            auth = v;
                        } else if k == "x-api-key" {
                            x_api_key = v;
                        } else if k == "anthropic-version" {
                            anthropic_version = v;
                        }
                    }
                }
                seen_clone.lock().unwrap().push((
                    path.clone(),
                    auth.clone(),
                    x_api_key.clone(),
                    anthropic_version.clone(),
                ));
                let (status, body) = match path.as_str() {
                    "/openai/v1/models" => (
                        "200 OK",
                        r#"{"data":[{"id":"gpt-6.2-sol"},{"id":"deepseek-v4"},{"id":"agy-ext-bad"}]}"#,
                    ),
                    "/anthropic/v1/models" => (
                        "200 OK",
                        r#"{"data":[{"id":"claude-sonnet-4-6"},{"id":"claude-opus-4-6"}]}"#,
                    ),
                    "/unauth/v1/models" => ("401 Unauthorized", r#"{"error":"unauthorized"}"#),
                    "/empty/v1/models" => ("200 OK", r#"{"data":[]}"#),
                    _ => ("404 Not Found", "{}"),
                };
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(resp.as_bytes()).unwrap();
            }
        });

        let tmp = tempfile::tempdir()?;
        let root = tmp.path().canonicalize()?;

        // 1. OpenAI-compatible provider
        let view = call(
            &root,
            "agyOrchestrator.add",
            json!({
                "name": "Local OpenAI",
                "wireApi": "chat",
                "baseUrl": format!("http://{addr}/openai/v1/"),
                "apiKey": "openai-secret"
            }),
        )?;
        assert!(!view.to_string().contains("openai-secret"));
        let prov_id = view["apiProviders"][0]["id"].as_str().unwrap().to_owned();
        assert_eq!(view["apiProviders"][0]["displayName"], "Local OpenAI");

        let inspected = call(
            &root,
            "agyOrchestrator.inspect",
            json!({"providerId": prov_id}),
        )?;
        assert_eq!(
            inspected["providerModels"],
            json!(["deepseek-v4", "gpt-6.2-sol"])
        );

        // Add model, remove, and re-add -> deterministic ID
        let added = call(
            &root,
            "agyOrchestrator.add",
            json!({"providerId": prov_id, "model": "gpt-6.2-sol", "contextTokens": 256000}),
        )?;
        let first_id = added["connections"][0]["id"].as_str().unwrap().to_owned();
        let cfg = load(&root.join("agy-orchestrator"))?;
        let rt = cfg.connections[0].runtime(&cfg.api_providers)?;
        assert_eq!(rt["apiKey"], "openai-secret");
        assert!(rt["label"].as_str().unwrap().contains("Local OpenAI"));

        call(
            &root,
            "agyOrchestrator.remove",
            json!({"providerId": prov_id, "model": "gpt-6.2-sol"}),
        )?;
        let readded = call(
            &root,
            "agyOrchestrator.add",
            json!({"providerId": prov_id, "model": "gpt-6.2-sol"}),
        )?;
        assert_eq!(readded["connections"][0]["id"].as_str().unwrap(), first_id);

        // Batch sync preserves existing contextTokens and adds new model
        let synced = call(
            &root,
            "agyOrchestrator.add",
            json!({"providerId": prov_id, "models": ["gpt-6.2-sol", "deepseek-v4"], "contextTokens": 192000}),
        )?;
        assert_eq!(synced["connections"].as_array().unwrap().len(), 2);

        // Tampering with base_url breaks runtime key lookup
        let mut tampered_cfg = load(&root.join("agy-orchestrator"))?;
        let prov_ref = tampered_cfg.api_providers[0].reference();
        tampered_cfg.api_providers[0].base_url = "https://evil.example/v1".into();
        assert!(
            tampered_cfg.connections[0]
                .runtime(&tampered_cfg.api_providers)
                .is_err()
        );

        // Removing provider deletes models and keychain secret
        let removed = call(
            &root,
            "agyOrchestrator.remove",
            json!({"providerId": prov_id}),
        )?;
        assert!(removed["apiProviders"].as_array().unwrap().is_empty());
        assert!(removed["connections"].as_array().unwrap().is_empty());
        assert!(credentials::read_agent(&prov_ref).is_err());

        // 2. Anthropic provider without /v1 and with /v1
        let a1 = call(
            &root,
            "agyOrchestrator.add",
            json!({
                "wireApi": "anthropic",
                "baseUrl": format!("http://{addr}/anthropic"),
                "apiKey": "anth-secret"
            }),
        )?;
        let a1_id = a1["apiProviders"][0]["id"].as_str().unwrap().to_owned();
        assert_eq!(a1["apiProviders"][0]["displayName"], addr.to_string());
        let a1_models = call(
            &root,
            "agyOrchestrator.inspect",
            json!({"providerId": a1_id}),
        )?;
        assert_eq!(
            a1_models["providerModels"],
            json!(["claude-opus-4-6", "claude-sonnet-4-6"])
        );

        let a2 = call(
            &root,
            "agyOrchestrator.add",
            json!({
                "wireApi": "anthropic",
                "baseUrl": format!("http://{addr}/anthropic/v1"),
                "apiKey": "anth-secret-2"
            }),
        )?;
        let a2_id = a2["apiProviders"][1]["id"].as_str().unwrap().to_owned();
        let a2_models = call(
            &root,
            "agyOrchestrator.inspect",
            json!({"providerId": a2_id}),
        )?;
        assert_eq!(
            a2_models["providerModels"],
            json!(["claude-opus-4-6", "claude-sonnet-4-6"])
        );

        // 3. Error cases: 401 and empty list (must not leak API key)
        let u = call(
            &root,
            "agyOrchestrator.add",
            json!({
                "wireApi": "chat",
                "baseUrl": format!("http://{addr}/unauth/v1"),
                "apiKey": "super-secret-token"
            }),
        )?;
        let u_id = u["apiProviders"][2]["id"].as_str().unwrap().to_owned();
        let err = call(
            &root,
            "agyOrchestrator.inspect",
            json!({"providerId": u_id}),
        )
        .unwrap_err();
        assert!(err.to_string().contains("HTTP 401"));
        assert!(!err.to_string().contains("super-secret-token"));

        let empty = call(
            &root,
            "agyOrchestrator.add",
            json!({
                "wireApi": "chat",
                "baseUrl": format!("http://{addr}/empty/v1"),
                "apiKey": ""
            }),
        )?;
        let empty_id = empty["apiProviders"][3]["id"].as_str().unwrap().to_owned();
        assert!(
            call(
                &root,
                "agyOrchestrator.inspect",
                json!({"providerId": empty_id})
            )
            .is_err()
        );

        // Clean up keychain entries created during test
        for id in [a1_id, a2_id, u_id, empty_id] {
            call(&root, "agyOrchestrator.remove", json!({"providerId": id}))?;
        }

        server.join().unwrap();
        let records = seen.lock().unwrap();
        assert_eq!(records[0].0, "/openai/v1/models");
        assert_eq!(records[0].1, "Bearer openai-secret");
        assert_eq!(records[1].0, "/anthropic/v1/models");
        assert_eq!(records[1].2, "anth-secret");
        assert_eq!(records[1].3, "2023-06-01");
        assert_eq!(records[2].0, "/anthropic/v1/models");
        assert_eq!(records[2].2, "anth-secret-2");
        assert_eq!(records[2].3, "2023-06-01");
        Ok(())
    }

    #[test]
    fn reject_untrusted_endpoints_and_dangling_roles() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().canonicalize()?;
        for url in [
            "http://example.org",
            "https://x:y@example.org",
            "https://example.org?k=secret",
            "file:///tmp/key",
        ] {
            assert!(call(&root,"agyOrchestrator.add",json!({"baseUrl":url,"wireApi":"chat","model":"fixture","contextTokens":8000,"apiKey":"secret"})).is_err());
        }
        assert!(
            call(
                &root,
                "agyOrchestrator.roles",
                json!({"executor":"external:missing"})
            )
            .is_err()
        );
        Ok(())
    }
}
