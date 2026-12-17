//! Small configuration updates, merged under a write transaction.
use crate::{Engine, models::*, store::Store};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};

pub(crate) fn decode(mut value: Value) -> Result<Settings> {
    if let Some(object) = value.as_object_mut()
        && object.contains_key("preciseCounting")
    {
        object.remove("codexPreciseCounting");
    }
    Ok(serde_json::from_value(value)?)
}

// Preserve concurrent edits to unrelated fields and rows. A conflicting field
// fails before any configuration is written; clients retain their form input.
fn merge(base: &Value, next: &Value, current: &Value, path: &str) -> Result<Value> {
    if base == next {
        return Ok(current.clone());
    }
    if current == base || current == next {
        return Ok(next.clone());
    }
    if let (Some(b), Some(n), Some(c)) = (base.as_object(), next.as_object(), current.as_object()) {
        let mut result = c.clone();
        for key in b
            .keys()
            .chain(n.keys())
            .collect::<std::collections::BTreeSet<_>>()
        {
            let value = merge(
                b.get(key).unwrap_or(&Value::Null),
                n.get(key).unwrap_or(&Value::Null),
                c.get(key).unwrap_or(&Value::Null),
                &format!("{path}.{key}"),
            )?;
            if value.is_null() && !n.contains_key(key) {
                result.remove(key);
            } else {
                result.insert(key.clone(), value);
            }
        }
        return Ok(Value::Object(result));
    }
    if let (Some(b), Some(n), Some(c)) = (base.as_array(), next.as_array(), current.as_array()) {
        let identity = |v: &Value| -> Option<String> {
            v["id"]
                .as_str()
                .map(|id| format!("{}:{id}", v["provider"].as_str().unwrap_or("")))
                .or_else(|| v["provider"].as_str().map(str::to_owned))
                .or_else(|| v["machineId"].as_str().map(str::to_owned))
        };
        if b.iter().chain(n).chain(c).all(|v| identity(v).is_some()) {
            let mut result = c.clone();
            for id in b
                .iter()
                .chain(n)
                .filter_map(identity)
                .collect::<std::collections::BTreeSet<_>>()
            {
                let old = b
                    .iter()
                    .find(|v| identity(v).as_deref() == Some(&id))
                    .unwrap_or(&Value::Null);
                let new = n
                    .iter()
                    .find(|v| identity(v).as_deref() == Some(&id))
                    .unwrap_or(&Value::Null);
                let index = result
                    .iter()
                    .position(|v| identity(v).as_deref() == Some(&id));
                let now = index.map(|i| &result[i]).unwrap_or(&Value::Null);
                let value = merge(old, new, now, &format!("{path}[{id}]"))?;
                if let Some(i) = index {
                    if value.is_null() {
                        result.remove(i);
                    } else {
                        result[i] = value;
                    }
                } else if !value.is_null() {
                    result.push(value);
                }
            }
            return Ok(Value::Array(result));
        }
    }
    anyhow::bail!("此设置已在其他窗口修改：{path}。输入已保留，请重新读取后重试")
}

impl Store {
    pub fn patch_settings(&self, base: &Value, next: &Value, auth: bool) -> Result<Settings> {
        let tx = self.write_transaction()?;
        let normalize = |v: &Value| -> Result<Value> {
            let mut s: Settings = decode(v.clone())?;
            crate::providers::normalize_settings(&mut s);
            Ok(serde_json::to_value(s)?)
        };
        let current = serde_json::to_value(self.settings()?)?;
        let base = normalize(base)?;
        let next = normalize(next)?;
        // These values are managed by account deletion and provider migrations.
        // Unchanged stale values remain valid during concurrent system updates.
        for key in [
            "deletedAccounts",
            "accountAliases",
            "codexApis",
            "nativeConnections",
        ] {
            ensure!(
                base[key] == next[key],
                "{key} 为只读设置，请使用账户操作修改"
            );
        }
        let mut result: Settings = serde_json::from_value(merge(&base, &next, &current, "设置")?)?;
        result.deleted_accounts = serde_json::from_value(current["deletedAccounts"].clone())?;
        result.account_aliases = serde_json::from_value(current["accountAliases"].clone())?;
        if auth {
            self.save_auth_settings(&result)?;
        } else {
            self.save_settings(&result)?;
        }
        let saved = self.settings()?;
        tx.commit()?;
        // Credential deletion is external to SQLite and only follows a successful commit.
        let old: Settings = serde_json::from_value(current)?;
        for host in old.hosts {
            if !host.password_ref.is_empty()
                && !saved
                    .hosts
                    .iter()
                    .any(|h| h.password_ref == host.password_ref)
            {
                let _ = crate::credentials::delete(&host.password_ref);
            }
        }
        Ok(saved)
    }
}

impl Engine {
    /// Rebinding only repairs an orphaned machine link; account identities and
    /// the existing history namespace are deliberately not editable here.
    pub(crate) fn rebind_source(&mut self, params: Value) -> Result<Value> {
        let base = self.store.settings()?;
        let old = base
            .sources
            .iter()
            .find(|s| Some(s.id.as_str()) == params["sourceId"].as_str())
            .context("目录配置已移除")?;
        ensure!(
            old.machine_binding == MachineBinding::Unbound,
            "此目录已经绑定机器"
        );
        let expected: Source = serde_json::from_value(params["baseSource"].clone())?;
        ensure!(
            serde_json::to_value(old)? == serde_json::to_value(expected)?,
            "目录配置已在其他窗口修改，请重新打开后重试"
        );
        let machine = params["machineId"].as_str().context("请选择目标机器")?;
        ensure!(
            machine == "local" || base.hosts.iter().any(|h| h.id == machine),
            "目标机器已移除"
        );
        let mut source = old.clone();
        source.host_id = (machine != "local").then(|| machine.to_owned());
        source.machine_binding = MachineBinding::Bound;
        source.last_machine_name = None;
        ensure!(
            !base.sources.iter().any(|s| s.id != source.id
                && s.machine_binding == MachineBinding::Bound
                && s.provider == source.provider
                && s.host_id == source.host_id
                && crate::codex_auth::home_path(&s.path)
                    == crate::codex_auth::home_path(&source.path)),
            "目标机器已有此目录，请使用现有配置"
        );
        if let Some(home) = &source.codex_home_id {
            let info = crate::codex_auth::backend(&source, &base, "home.identity", &json!({}))?;
            ensure!(
                info["homeId"].as_str() == Some(home),
                "目标目录不是原受管理 Codex home；原账户和历史关联已保留，请选择原目录所在机器"
            );
        }
        if let Some(home) = &source.agy_home_id {
            let info = crate::agy_auth::backend(&source, &base, "home.identity", &json!({}))?;
            ensure!(
                info["homeId"].as_str() == Some(home),
                "目标目录不是原受管理 Antigravity home；原账户和历史关联已保留，请选择原目录所在机器"
            );
        }
        let _tasks = crate::accounts::lock_tasks(&self.store)?;
        let tx = self.store.write_transaction()?;
        let mut next = self.store.settings()?;
        let index = next
            .sources
            .iter()
            .position(|s| s.id == source.id)
            .context("目录配置已移除")?;
        ensure!(
            serde_json::to_value(&next.sources[index])? == serde_json::to_value(old)?,
            "目录配置已在其他窗口修改，请重新打开后重试"
        );
        ensure!(
            base.hosts
                .iter()
                .find(|h| h.id == machine)
                .map(serde_json::to_value)
                .transpose()?
                == next
                    .hosts
                    .iter()
                    .find(|h| h.id == machine)
                    .map(serde_json::to_value)
                    .transpose()?,
            "目标机器配置已改变，请重试"
        );
        ensure!(
            !next.sources.iter().any(|s| s.id != source.id
                && s.machine_binding == MachineBinding::Bound
                && s.provider == source.provider
                && s.host_id == source.host_id
                && crate::codex_auth::home_path(&s.path)
                    == crate::codex_auth::home_path(&source.path)),
            "目标机器已有此目录，请使用现有配置"
        );
        if let Some(agent) = next
            .agents
            .iter_mut()
            .find(|a| a.provider == source.provider)
        {
            if !agent.machine_ids.iter().any(|id| id == machine) {
                agent.machine_ids.push(machine.into());
            }
            source.enabled = agent.enabled;
        } else {
            source.enabled = true;
        }
        next.sources[index] = source;
        self.store.save_auth_settings(&next)?;
        let saved = self.store.settings()?;
        tx.commit()?;
        Ok(serde_json::to_value(saved)?)
    }

    /// Directory changes are local transactions; never delete files or credentials.
    pub(crate) fn configure_source(&mut self, params: Value, remove: bool) -> Result<Value> {
        let _tasks = crate::accounts::lock_tasks(&self.store)?;
        let tx = self.store.write_transaction()?;
        let base = self.store.settings()?;
        let mut next = base.clone();
        let mut source: Source = if remove {
            base.sources
                .iter()
                .find(|s| Some(s.id.as_str()) == params["sourceId"].as_str())
                .context("目录配置已移除")?
                .clone()
        } else {
            serde_json::from_value(params["source"].clone())?
        };
        let old = base.sources.iter().find(|s| s.id == source.id);
        if let Some(expected) = params.get("baseSource") {
            ensure!(
                old.map(serde_json::to_value).transpose()?
                    == Some(serde_json::to_value(serde_json::from_value::<Source>(
                        expected.clone()
                    )?)?),
                "目录配置已在其他窗口修改，请重新打开后重试"
            );
        }
        if let Some(old) = old {
            ensure!(
                old.provider == source.provider && old.host_id == source.host_id,
                "请在对应机器下添加目录"
            );
            ensure!(
                old.codex_home_id == source.codex_home_id
                    && old.agy_home_id == source.agy_home_id
                    && old.account_id == source.account_id,
                "账户关联请通过账户设置修改"
            );
        } else {
            ensure!(
                source.managed_home_id().is_none(),
                "请在账户中读取新目录的登录信息"
            );
            if source.auto_valuation.is_none() {
                source.auto_valuation = crate::automatic::default_for_source(&source);
            }
        }
        let moved = old.is_some_and(|s| s.path != source.path);
        if moved {
            source.auto_valuation = None;
        }
        if remove || moved {
            let tasks: Vec<_> = self
                .store
                .wakeups()?
                .into_iter()
                .filter(|r| {
                    r.task.source_id == source.id
                        || r.deployment
                            .as_ref()
                            .is_some_and(|d| d.source.id == source.id)
                })
                .map(|r| r.task.name)
                .collect();
            ensure!(
                tasks.is_empty(),
                "目录仍被唤醒任务引用，请先解除引用：{}",
                tasks.join("、")
            );
        }
        let detach = remove || (moved && old.is_some_and(|s| s.managed_home_id().is_some()));
        if detach {
            let home = old.and_then(|s| s.managed_home_id());
            for account in &mut next.accounts {
                account.connections.retain(|c| c.source_id != source.id);
                if account.quota_source_id.as_ref() == Some(&source.id) {
                    account.quota_source_id = None;
                }
                if home.is_some_and(|h| {
                    account
                        .quota_profile_id
                        .as_ref()
                        .is_some_and(|p| p.starts_with(&format!("{h}:")))
                }) {
                    account.quota_profile_id = None;
                }
            }
            next.sources.retain(|s| s.id != source.id);
            self.store
                .db
                .execute("DELETE FROM kv WHERE key LIKE 'account-status:%'", [])?;
            if !remove {
                source.id = format!("agent-{}", crate::codex_auth::files::new_id());
                source.codex_home_id = None;
                source.agy_home_id = None;
                source.account_id.clear();
            }
        }
        if !remove {
            ensure!(
                source.subscription.is_some()
                    || !next.sources.iter().any(|s| s.id != source.id
                        && s.provider == source.provider
                        && s.host_id == source.host_id
                        && s.path == source.path),
                "此机器已配置该目录"
            );
            let agent = next
                .agents
                .iter()
                .find(|a| a.provider == source.provider)
                .context("不支持的 Agent")?;
            source.enabled = source.machine_binding == MachineBinding::Bound
                && agent.enabled
                && agent
                    .machine_ids
                    .iter()
                    .any(|id| id == source.host_id.as_deref().unwrap_or("local"));
            if let Some(i) = next.sources.iter().position(|s| s.id == source.id) {
                next.sources[i] = source.clone();
            } else {
                next.sources.push(source.clone());
            }
        } else if !next
            .sources
            .iter()
            .any(|s| s.provider == source.provider && s.host_id == source.host_id)
            && let Some(agent) = next
                .agents
                .iter_mut()
                .find(|a| a.provider == source.provider)
        {
            agent
                .machine_ids
                .retain(|id| id != source.host_id.as_deref().unwrap_or("local"));
        }
        self.store.save_auth_settings(&next)?;
        let saved = self.store.settings()?;
        tx.commit()?;
        if !remove && crate::qoder_family::is_qoder(&source.provider) {
            for issue in crate::qoder_env::sync(&saved) {
                eprintln!("Qoder 环境配置: {issue}");
            }
        }
        Ok(serde_json::to_value(saved)?)
    }

    /// Entry visibility and collection gating share one settings transaction.
    /// Source flags are retained so restoring an entry cannot enable paused directories.
    pub(crate) fn manage_agent(&mut self, params: Value) -> Result<Value> {
        let base = self.store.settings()?;
        let mut next = base.clone();
        let ids = next.appearance.settings_agent_ids.get_or_insert_with(|| {
            let mut ids = Vec::new();
            for row in crate::contracts::PROVIDERS {
                let configured = base
                    .agents
                    .iter()
                    .any(|a| a.provider == row.id && (a.enabled || !a.machine_ids.is_empty()))
                    || base.sources.iter().any(|s| s.provider == row.id)
                    || base.accounts.iter().any(|a| a.provider == row.id);
                if configured {
                    let id = crate::contracts::PROVIDERS
                        .iter()
                        .find(|p| p.agent_id == row.agent_id)
                        .unwrap()
                        .id
                        .to_owned();
                    if !ids.contains(&id) {
                        ids.push(id);
                    }
                }
            }
            ids
        });
        if let Some(order) = params.get("order") {
            ensure!(
                params.get("provider").is_none() && params.get("visible").is_none(),
                "排序与添加移出不能同时操作"
            );
            let mut sorted = Vec::new();
            for value in order.as_array().context("Agent 顺序必须是列表")? {
                let definition =
                    crate::contracts::provider(value.as_str().context("不支持的 Agent")?)
                        .context("不支持的 Agent")?;
                let canonical = crate::contracts::PROVIDERS
                    .iter()
                    .find(|p| p.agent_id == definition.agent_id)
                    .unwrap()
                    .id
                    .to_owned();
                ensure!(ids.contains(&canonical), "只能排序已加入的 Agent");
                ensure!(!sorted.contains(&canonical), "Agent 顺序不能重复");
                sorted.push(canonical);
            }
            for id in ids.iter() {
                if !sorted.contains(id) {
                    sorted.push(id.clone());
                }
            }
            *ids = sorted;
            return Ok(serde_json::to_value(self.store.patch_settings(
                &serde_json::to_value(base)?,
                &serde_json::to_value(next)?,
                false,
            )?)?);
        }
        let provider = params["provider"].as_str().context("请选择 Agent")?;
        let definition = crate::contracts::provider(provider).context("不支持的 Agent")?;
        let visible = params["visible"].as_bool().context("缺少显示状态")?;
        let canonical = crate::contracts::PROVIDERS
            .iter()
            .find(|p| p.agent_id == definition.agent_id)
            .unwrap()
            .id;
        ids.retain(|id| {
            crate::contracts::provider(id).is_some_and(|p| p.agent_id != definition.agent_id)
        });
        if visible {
            ids.push(canonical.to_owned());
        }
        for agent in &mut next.agents {
            if crate::contracts::provider(&agent.provider)
                .is_some_and(|p| p.agent_id == definition.agent_id)
            {
                agent.enabled = visible && !agent.machine_ids.is_empty();
            }
        }
        let saved = self.store.patch_settings(
            &serde_json::to_value(base)?,
            &serde_json::to_value(next)?,
            false,
        )?;
        if crate::qoder_family::is_qoder(definition.agent_id) {
            for issue in crate::qoder_env::sync(&saved) {
                eprintln!("Qoder 环境配置: {issue}");
            }
        }
        Ok(serde_json::to_value(saved)?)
    }

    pub(crate) fn configure_agent(&mut self, params: Value) -> Result<Value> {
        let base = self.store.settings()?;
        let mut next = base.clone();
        let selected = params["provider"].as_str().context("请选择 Agent")?;
        let grouped = params["group"] == true;
        let definition = crate::contracts::provider(selected).context("不支持的 Agent")?;
        let providers: Vec<&str> = if grouped {
            crate::contracts::PROVIDERS
                .iter()
                .filter(|row| row.agent_id == definition.agent_id)
                .map(|row| row.id)
                .collect()
        } else {
            vec![selected]
        };
        let qoder_changed = providers.iter().any(|p| crate::qoder_family::is_qoder(p));
        // Apply a visible agent's switches in one settings transaction. The two
        // DeepSeek adapters keep their source/account IDs and credential formats.
        for provider in providers {
            let mut retained = false;
            next.agents.retain(|a| {
                if a.provider != provider {
                    true
                } else if retained {
                    false
                } else {
                    retained = true;
                    true
                }
            });
            // Balance-only providers (no path or no machine sources) never get a Source.
            let sourceless = crate::contracts::provider(provider)
                .is_some_and(|p| p.default_path.is_empty() || !p.machines);
            let agent = next
                .agents
                .iter_mut()
                .find(|a| a.provider == provider)
                .context("不支持的 Agent")?;
            if let Some(enabled) = params["enabled"].as_bool() {
                agent.enabled = enabled;
            }
            if let Some(ids) = params.get("machineIds") {
                agent.machine_ids = if grouped && sourceless {
                    vec!["local".into()]
                } else {
                    serde_json::from_value(ids.clone())?
                };
            }
            if grouped && params["enabled"] == true && agent.machine_ids.is_empty() {
                agent.machine_ids.push("local".into());
            }
            for id in &agent.machine_ids {
                ensure!(
                    id == "local" || next.hosts.iter().any(|h| &h.id == id),
                    "机器已删除，请重新选择"
                );
                ensure!(
                    !sourceless || id == "local",
                    "DeepSeek 余额使用本机 API Key 查询"
                );
            }
            agent.machine_ids.sort();
            agent.machine_ids.dedup();
            for machine in agent.machine_ids.iter().filter(|_| !sourceless) {
                if !next.sources.iter().any(|s| {
                    s.provider == provider && s.host_id.as_deref().unwrap_or("local") == machine
                }) {
                    let machine_label = if machine == "local" {
                        "本机"
                    } else {
                        &next.hosts.iter().find(|h| &h.id == machine).unwrap().name
                    };
                    let mut source_paths: Vec<String> = Vec::new();
                    if machine == "local"
                        && provider == "antigravity"
                        && let Ok(discovered) = crate::provider_paths::discovery_paths(provider)
                    {
                        for candidate in discovered {
                            let expanded = crate::store::expand(&candidate);
                            if expanded.is_dir()
                                && !source_paths
                                    .iter()
                                    .any(|existing| crate::store::expand(existing) == expanded)
                            {
                                source_paths.push(expanded.to_string_lossy().into_owned());
                            }
                        }
                    }
                    if source_paths.is_empty() {
                        source_paths.push(crate::provider_paths::default_path(
                            provider,
                            machine != "local",
                        )?);
                    }
                    for path in source_paths {
                        next.sources.push(Source {
                            id: format!("agent-{}", crate::codex_auth::files::new_id()),
                            name: format!(
                                "{} · {}",
                                crate::providers::display_name(provider),
                                machine_label
                            ),
                            provider: provider.into(),
                            auto_valuation: crate::automatic::default_for_provider(provider),
                            path,
                            host_id: (machine != "local").then(|| machine.clone()),
                            ..Default::default()
                        });
                    }
                }
            }
            for source in next.sources.iter_mut().filter(|s| s.provider == provider) {
                source.enabled = source.machine_binding == MachineBinding::Bound
                    && agent.enabled
                    && agent
                        .machine_ids
                        .iter()
                        .any(|id| id == source.host_id.as_deref().unwrap_or("local"));
            }
        }
        let saved = self.store.patch_settings(
            &serde_json::to_value(base)?,
            &serde_json::to_value(next)?,
            false,
        )?;
        if qoder_changed {
            for issue in crate::qoder_env::sync(&saved) {
                eprintln!("Qoder 环境配置: {issue}");
            }
        }
        Ok(serde_json::to_value(saved)?)
    }

    pub(crate) fn connect_account(&mut self, params: Value) -> Result<Value> {
        let base = self.store.settings()?;
        let mut next = base.clone();
        let provider = params["provider"].as_str().context("请选择 Agent")?;
        ensure!(
            next.agents
                .iter()
                .any(|a| a.provider == provider && a.enabled),
            "请先启用此 Agent"
        );
        let account_id = params["accountId"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(crate::codex_auth::files::new_id);
        let source_ids: Vec<String> = serde_json::from_value(params["sourceIds"].clone())?;
        ensure!(!source_ids.is_empty(), "请选择已启用的机器连接");
        if !next
            .accounts
            .iter()
            .any(|a| a.id == account_id && a.provider == provider)
        {
            next.accounts.push(Account {
                id: account_id.clone(),
                provider: provider.into(),
                name: params["name"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| crate::accounts::default_name(provider)),
                ..Default::default()
            });
        }
        for id in source_ids {
            let source = next
                .sources
                .iter_mut()
                .find(|s| s.id == id && s.provider == provider && s.enabled)
                .context("请选择已启用的机器连接")?;
            ensure!(source.codex_home_id.is_none(), "请通过 Codex 登录连接账户");
            ensure!(
                source.agy_home_id.is_none(),
                "请通过 Antigravity 多账户管理连接账户"
            );
            ensure!(
                source.account_id.is_empty() || source.account_id == account_id,
                "此目录已连接其他账户；请在高级设置添加独立目录，或选择已有账户"
            );
            source.account_id = account_id.clone();
        }
        let settings = self.store.patch_settings(
            &serde_json::to_value(base)?,
            &serde_json::to_value(next)?,
            false,
        )?;
        Ok(json!({"accountId":account_id,"settings":settings}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_settings_persist_the_system_language_and_keep_user_changes() {
        let root = tempfile::tempdir().unwrap();
        let first = Store::open(root.path()).unwrap();
        let second = Store::open(root.path()).unwrap();
        let ready = std::sync::Barrier::new(2);
        let (mut settings, other) = std::thread::scope(|scope| {
            let ready = &ready;
            let reader = scope.spawn(move || {
                ready.wait();
                second.settings().unwrap()
            });
            ready.wait();
            (first.settings().unwrap(), reader.join().unwrap())
        });
        let detected = crate::localization::initial_language();
        assert_eq!(settings.appearance.language, detected);
        assert_eq!(other.appearance.language, detected);
        assert_eq!(first.settings().unwrap().appearance.language, detected);

        let chosen = if detected == "en" { "zh-CN" } else { "en" };
        settings.appearance.language = chosen.into();
        first.save_settings(&settings).unwrap();
        let reopened = Store::open(root.path()).unwrap();
        assert_eq!(reopened.settings().unwrap().appearance.language, chosen);
    }

    #[test]
    fn agent_order_is_validated_and_does_not_enable_collection() {
        let (_root, mut engine) = fixture();
        engine
            .call("agents.manage", json!({"provider":"codex","visible":true}))
            .unwrap();
        engine
            .call("agents.manage", json!({"provider":"claude","visible":true}))
            .unwrap();
        let before = engine.store.settings().unwrap();
        let saved = engine
            .call("agents.manage", json!({"order":["claude","codex"]}))
            .unwrap();
        assert_eq!(
            &saved["appearance"]["settingsAgentIds"].as_array().unwrap()[..2],
            &[json!("claude"), json!("codex")]
        );
        assert_eq!(
            saved["agents"],
            serde_json::to_value(&before.agents).unwrap()
        );
        for order in [json!(["codex", "codex"]), json!(["nonexistent"])] {
            assert!(
                engine
                    .call("agents.manage", json!({"order":order}))
                    .is_err()
            );
        }
    }
    #[test]
    fn agent_order_keeps_missing_entries_and_explicit_empty_list() {
        let (_root, mut engine) = fixture();
        engine
            .call("agents.manage", json!({"provider":"codex","visible":true}))
            .unwrap();
        engine
            .call("agents.manage", json!({"provider":"claude","visible":true}))
            .unwrap();
        let saved = engine
            .call("agents.manage", json!({"order":["claude"]}))
            .unwrap();
        assert_eq!(
            saved["appearance"]["settingsAgentIds"],
            json!(["claude", "codex"])
        );
        for order in [json!(["deepseek"]), json!(["claude", "claude"])] {
            assert!(
                engine
                    .call("agents.manage", json!({"order":order}))
                    .is_err()
            );
        }
        assert!(
            engine
                .call("agents.manage", json!({"order":[],"visible":true}))
                .is_err()
        );
        let mut settings = engine.store.settings().unwrap();
        settings.appearance.settings_agent_ids = Some(vec![]);
        engine.store.save_settings(&settings).unwrap();
        assert!(
            engine
                .call("agents.manage", json!({"order":["codex"]}))
                .is_err()
        );
        assert_eq!(
            engine.call("agents.manage", json!({"order":[]})).unwrap()["appearance"]["settingsAgentIds"],
            json!([])
        );
        settings.appearance.settings_agent_ids = None;
        for provider in ["codex", "claude"] {
            settings.accounts.push(Account {
                id: format!("inferred-{provider}"),
                name: format!("Inferred {provider}"),
                provider: provider.into(),
                ..Default::default()
            });
        }
        engine.store.save_settings(&settings).unwrap();
        let saved = engine
            .call("agents.manage", json!({"order":["claude"]}))
            .unwrap();
        assert_eq!(saved["appearance"]["settingsAgentIds"][0], "claude");
        assert!(
            saved["appearance"]["settingsAgentIds"]
                .as_array()
                .unwrap()
                .contains(&json!("codex"))
        );
    }
    fn fixture() -> (tempfile::TempDir, Engine) {
        let root = tempfile::tempdir().unwrap();
        let engine = Engine::open(root.path()).unwrap();
        engine
            .store
            .save_settings(&Settings {
                hosts: vec![Host {
                    id: "server".into(),
                    name: "Server".into(),
                    target: "fixture.invalid".into(),
                    ..Default::default()
                }],
                ..Default::default()
            })
            .unwrap();
        (root, engine)
    }

    #[test]
    fn entry_removal_and_restore_preserve_sources_and_accounts() {
        let (_root, mut engine) = fixture();
        engine
            .call(
                "agents.set",
                json!({"provider":"codex","enabled":true,"machineIds":["local","server"]}),
            )
            .unwrap();
        let mut before = engine.store.settings().unwrap();
        before.sources[0].enabled = false;
        before.accounts.push(Account {
            id: "retained".into(),
            provider: "codex".into(),
            name: "Retained".into(),
            ..Default::default()
        });
        engine.store.save_settings(&before).unwrap();
        let before = engine.store.settings().unwrap();
        let removed = engine
            .call("agents.manage", json!({"provider":"codex","visible":false}))
            .unwrap();
        assert_eq!(
            removed["sources"],
            serde_json::to_value(&before.sources).unwrap()
        );
        assert_eq!(
            removed["accounts"],
            serde_json::to_value(&before.accounts).unwrap()
        );
        assert!(
            !engine
                .store
                .settings()
                .unwrap()
                .agents
                .iter()
                .any(|a| a.provider == "codex" && a.enabled)
        );
        let restored = engine
            .call("agents.manage", json!({"provider":"codex","visible":true}))
            .unwrap();
        assert_eq!(
            restored["sources"],
            serde_json::to_value(&before.sources).unwrap()
        );
        assert_eq!(
            restored["accounts"],
            serde_json::to_value(&before.accounts).unwrap()
        );
        assert!(
            engine
                .store
                .settings()
                .unwrap()
                .agents
                .iter()
                .any(|a| a.provider == "codex"
                    && a.enabled
                    && a.machine_ids == vec!["local", "server"])
        );
        engine
            .call("agents.manage", json!({"provider":"claude","visible":true}))
            .unwrap();
        assert!(
            !engine
                .store
                .settings()
                .unwrap()
                .agents
                .iter()
                .any(|a| a.provider == "claude" && a.enabled)
        );
        assert!(
            engine
                .call(
                    "agents.manage",
                    json!({"provider":"unsupported","visible":true})
                )
                .is_err()
        );
    }

    #[test]
    fn deleted_hosts_remain_unbound_until_explicit_conflict_checked_rebinding() {
        let (root, mut engine) = fixture();
        let mut settings = engine.store.settings().unwrap();
        let source = Source {
            id: "remote-history".into(),
            provider: "custom".into(),
            account_id: "account".into(),
            path: root.path().join("history").display().to_string(),
            host_id: Some("server".into()),
            ..Default::default()
        };
        settings.sources.push(source.clone());
        settings.accounts.push(Account {
            id: "account".into(),
            name: "Account".into(),
            provider: "custom".into(),
            connections: vec![AccountConnection {
                source_id: source.id.clone(),
                profile_id: None,
            }],
            ..Default::default()
        });
        engine.store.save_settings(&settings).unwrap();
        let event = crate::usage::parse(&source, &mut ParseState::default(), &json!({"id":"history","sessionId":"s","model":"fixture","timestamp":now(),"tokens":{"input":42}})).unwrap();
        engine.store.put_event(&event, &[], &settings).unwrap();
        engine
            .store
            .set_cursor(&source.id, "log", "v1", 42, &ParseState::default())
            .unwrap();
        let mut removed = engine.store.settings().unwrap();
        removed.hosts.clear();
        // Simulate an older client clearing hostId when it deletes the host.
        removed.sources[0].host_id = None;
        engine.store.save_settings(&removed).unwrap();
        let mut unbound = engine.store.settings().unwrap();
        let old = unbound
            .sources
            .iter()
            .find(|s| s.id == source.id)
            .unwrap()
            .clone();
        assert_eq!(old.host_id.as_deref(), Some("server"));
        assert_eq!(old.last_machine_name.as_deref(), Some("Server"));
        assert_eq!(old.machine_binding, MachineBinding::Unbound);
        assert!(!unbound.source_enabled(&old));
        assert!(engine.store.cursor(&source.id, "log").unwrap().is_none());
        assert_eq!(
            engine
                .store
                .dashboard(&Filter::default())
                .unwrap()
                .summary
                .total,
            42
        );
        assert!(
            engine
                .call(
                    "sources.rebind",
                    json!({"sourceId":source.id,"machineId":"missing","baseSource":old})
                )
                .is_err()
        );
        let mut stale = old.clone();
        stale.name = "stale".into();
        assert!(
            engine
                .call(
                    "sources.rebind",
                    json!({"sourceId":source.id,"machineId":"local","baseSource":stale})
                )
                .is_err()
        );
        unbound.sources.push(Source {
            id: "duplicate".into(),
            host_id: None,
            machine_binding: MachineBinding::Bound,
            enabled: true,
            ..old.clone()
        });
        engine.store.save_settings(&unbound).unwrap();
        assert!(
            engine
                .call(
                    "sources.rebind",
                    json!({"sourceId":source.id,"machineId":"local","baseSource":old})
                )
                .is_err()
        );
        unbound.sources.retain(|s| s.id != "duplicate");
        engine.store.save_settings(&unbound).unwrap();
        let before = engine.store.settings().unwrap();
        let saved = engine
            .call(
                "sources.rebind",
                json!({"sourceId":source.id,"machineId":"local","baseSource":old}),
            )
            .unwrap();
        assert_eq!(saved["sources"][0]["machineBinding"], "bound");
        assert!(saved["sources"][0]["hostId"].is_null());
        assert_eq!(saved["sources"][0]["accountId"], "account");
        assert_eq!(
            saved["accounts"],
            serde_json::to_value(before.accounts).unwrap()
        );
        assert_eq!(
            engine
                .store
                .dashboard(&Filter::default())
                .unwrap()
                .summary
                .total,
            42
        );
    }

    #[test]
    fn managed_rebinding_verifies_original_home_identity_without_changing_accounts() {
        let (root, mut engine) = fixture();
        let home = root.path().join("home");
        std::fs::create_dir_all(home.join(".aieyes/state")).unwrap();
        let home = std::fs::canonicalize(home).unwrap();
        std::fs::write(
            home.join(".aieyes/state/home.json"),
            r#"{"homeId":"different"}"#,
        )
        .unwrap();
        let mut settings = engine.store.settings().unwrap();
        settings.sources.push(Source {
            id: "managed".into(),
            path: home.display().to_string(),
            codex_home_id: Some("original".into()),
            host_id: Some("server".into()),
            ..Default::default()
        });
        engine.store.save_settings(&settings).unwrap();
        settings.hosts.clear();
        engine.store.save_settings(&settings).unwrap();
        let before = engine.store.settings().unwrap();
        let source = before.sources[0].clone();
        assert!(
            engine
                .call(
                    "sources.rebind",
                    json!({"sourceId":source.id,"machineId":"local","baseSource":source})
                )
                .is_err()
        );
        assert_eq!(
            serde_json::to_value(engine.store.settings().unwrap()).unwrap(),
            serde_json::to_value(&before).unwrap()
        );
        std::fs::write(
            home.join(".aieyes/state/home.json"),
            r#"{"homeId":"original"}"#,
        )
        .unwrap();
        let saved = engine
            .call(
                "sources.rebind",
                json!({"sourceId":source.id,"machineId":"local","baseSource":source}),
            )
            .unwrap();
        assert_eq!(saved["sources"][0]["codexHomeId"], "original");
    }

    #[test]
    fn machine_collection_modes_keep_history_and_schedule_quotas_independently() {
        let (dir, mut engine) = fixture();
        let path = dir.path().join("codex.jsonl");
        let lines = [
            json!({"type":"session_meta","payload":{"id":"session"}}),
            json!({"type":"turn_context","payload":{"model":"codex-test"}}),
            json!({"type":"event_msg","timestamp":now(),"payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":100,"output_tokens":40}}}}),
        ];
        std::fs::write(
            &path,
            lines.iter().map(|v| format!("{v}\n")).collect::<String>(),
        )
        .unwrap();
        let mut settings = engine.store.settings().unwrap();
        settings.accounts = vec![Account {
            id: "a".into(),
            name: "Fixture".into(),
            provider: "codex".into(),
            quota_enabled: true,
            ..Default::default()
        }];
        settings.sources = vec![Source {
            id: "s".into(),
            provider: "codex".into(),
            path: path.to_string_lossy().into(),
            account_id: "a".into(),
            ..Default::default()
        }];
        settings.agents = vec![AgentConfiguration {
            provider: "codex".into(),
            enabled: true,
            machine_ids: vec!["local".into(), "server".into()],
        }];
        let remote = Source {
            host_id: Some("server".into()),
            ..settings.sources[0].clone()
        };
        for (records, live) in [(true, false), (false, false), (true, true)] {
            for quota in [false, true] {
                settings.local_device_enabled = records;
                settings.local_session_monitoring_enabled = live;
                settings.local_quota_monitoring_enabled = Some(quota);
                settings.hosts[0].enabled = records;
                settings.hosts[0].session_monitoring_enabled = live;
                settings.hosts[0].quota_monitoring_enabled = Some(quota);
                engine.store.save_settings(&settings).unwrap();
                let saved = engine.store.settings().unwrap();
                for source in [&saved.sources[0], &remote] {
                    assert_eq!(saved.source_enabled(source), records);
                    assert_eq!(saved.session_source_enabled(source), live);
                    assert_eq!(saved.quota_source_enabled(source), quota);
                    assert_eq!(
                        saved.clone().into_quota_settings().source_enabled(source),
                        quota
                    );
                }
                let plan = engine.call("quotas.schedule", json!({})).unwrap();
                assert_eq!(
                    plan["accounts"].as_array().unwrap().len(),
                    usize::from(quota)
                );
                let rows = engine.call("sources.scan", json!({})).unwrap();
                assert_eq!(rows.as_array().unwrap().len(), usize::from(records));
                let count: i64 = engine
                    .store
                    .db
                    .query_row("SELECT count(*) FROM events", [], |r| r.get(0))
                    .unwrap();
                assert_eq!(count, 1);
            }
        }
    }

    #[test]
    fn resource_and_agent_switches_are_independent_after_migration() {
        let (_root, mut engine) = fixture();
        engine
            .call(
                "agents.set",
                json!({"provider":"claude","enabled":true,"machineIds":["local","server"]}),
            )
            .unwrap();
        let mut settings = engine.store.settings().unwrap();
        settings.local_monitor.enabled = false;
        settings.hosts[0].monitoring_enabled = false;
        engine.store.save_settings(&settings).unwrap();
        let settings = engine.store.settings().unwrap();
        assert!(
            settings
                .sources
                .iter()
                .all(|source| settings.source_enabled(source))
        );
        assert!(settings.monitored_hosts().iter().all(|host| !host.enabled));
        let mut paused = settings.clone();
        paused.local_device_enabled = false;
        paused.hosts[0].enabled = false;
        paused.local_monitor.enabled = true;
        paused.hosts[0].monitoring_enabled = true;
        engine.store.save_settings(&paused).unwrap();
        let paused = engine.store.settings().unwrap();
        assert!(
            paused
                .sources
                .iter()
                .all(|source| !paused.source_enabled(source))
        );
        assert!(paused.monitored_hosts().iter().all(|host| host.enabled));
        for collecting in [false, true] {
            for monitoring in [false, true] {
                let mut next = paused.clone();
                next.local_device_enabled = collecting;
                next.hosts[0].enabled = collecting;
                next.local_monitor.enabled = monitoring;
                next.hosts[0].monitoring_enabled = monitoring;
                engine.store.save_settings(&next).unwrap();
                let saved = engine.store.settings().unwrap();
                assert!(
                    saved
                        .monitored_hosts()
                        .iter()
                        .all(|host| host.enabled == monitoring)
                );
                assert!(
                    saved
                        .sources
                        .iter()
                        .all(|source| saved.source_enabled(source) == collecting)
                );
                assert_eq!(saved.agents, paused.agents);
            }
        }
        let mut legacy: Settings = serde_json::from_value(json!({"version":7,"hosts":[{"id":"old","target":"fixture.invalid","enabled":false}],"localMonitor":{"enabled":false}})).unwrap();
        assert!(legacy.local_device_enabled && legacy.hosts[0].monitoring_enabled);
        legacy.migrate();
        assert_eq!(legacy.version, 13);
        assert!(legacy.monitored_hosts().iter().all(|host| !host.enabled));
        legacy.local_device_enabled = false;
        legacy.local_monitor.enabled = true;
        legacy.hosts[0].monitoring_enabled = true;
        legacy.migrate();
        assert!(
            legacy.monitored_hosts().iter().all(|host| host.enabled),
            "migration is applied only once"
        );
        for collecting in [false, true] {
            for monitoring in [false, true] {
                let mut old = legacy.clone();
                old.version = 8;
                old.local_device_enabled = collecting;
                old.hosts[0].enabled = collecting;
                old.local_monitor.enabled = monitoring;
                old.hosts[0].monitoring_enabled = monitoring;
                old.migrate();
                assert!(
                    old.monitored_hosts()
                        .iter()
                        .all(|host| host.enabled == (collecting && monitoring))
                );
                assert_eq!(old.local_device_enabled, collecting);
                assert_eq!(old.hosts[0].enabled, collecting);
            }
        }
    }

    #[test]
    fn directory_removal_preserves_credentials_and_disconnects_account() {
        let (root, mut engine) = fixture();
        let path = root.path().join("codex");
        std::fs::create_dir_all(&path).unwrap();
        std::fs::write(path.join("auth.json"), "fixture credential").unwrap();
        let mut settings = engine.store.settings().unwrap();
        settings.sources.push(Source {
            id: "managed".into(),
            path: path.display().to_string(),
            codex_home_id: Some("home".into()),
            ..Default::default()
        });
        settings.accounts.push(Account {
            id: "a".into(),
            name: "A".into(),
            quota_profile_id: Some("home:profile".into()),
            quota_source_id: Some("managed".into()),
            connections: vec![AccountConnection {
                source_id: "managed".into(),
                profile_id: Some("home:profile".into()),
            }],
            ..Default::default()
        });
        engine.store.save_auth_settings(&settings).unwrap();
        engine
            .store
            .db
            .execute(
                "INSERT INTO events VALUES('event','codex','a','fixture',1,'{}',0,0,'fixture')",
                [],
            )
            .unwrap();
        engine
            .store
            .db
            .execute("INSERT INTO event_sources VALUES('event','managed')", [])
            .unwrap();
        let saved = engine
            .call("sources.remove", json!({"sourceId":"managed"}))
            .unwrap();
        assert!(saved["sources"].as_array().unwrap().is_empty());
        let a = &saved["accounts"][0];
        assert_eq!(a["id"], "a");
        assert!(a["connections"].as_array().unwrap().is_empty());
        assert!(a["quotaProfileId"].is_null());
        assert!(a["quotaSourceId"].is_null());
        assert_eq!(
            engine
                .store
                .db
                .query_row("SELECT COUNT(*) FROM events", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            engine
                .store
                .db
                .query_row("SELECT COUNT(*) FROM event_sources", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            std::fs::read_to_string(path.join("auth.json")).unwrap(),
            "fixture credential"
        );
    }

    #[test]
    fn directory_move_detaches_managed_identity_and_guards_tasks() {
        let (_root, mut engine) = fixture();
        engine
            .call(
                "agents.set",
                json!({"provider":"codex","enabled":true,"machineIds":["local"]}),
            )
            .unwrap();
        let mut settings = engine.store.settings().unwrap();
        settings.sources[0].codex_home_id = Some("home".into());
        settings.sources[0].auto_valuation = Some(crate::automatic::AutoValuationConfig {
            mode: String::new(),
            enabled: true,
            consent_version: crate::automatic::CONSENT_VERSION,
        });
        engine.store.save_auth_settings(&settings).unwrap();
        let old = engine.store.settings().unwrap().sources[0].clone();
        let mut moved = old.clone();
        moved.path = "~/other-codex".into();
        let task = crate::wakeups::Record {
            task: crate::wakeups::Task {
                id: "t".into(),
                name: "Keep me".into(),
                source_id: old.id.clone(),
                ..Default::default()
            },
            deployment: None,
        };
        engine.store.save_wakeup(&task).unwrap();
        assert!(
            engine
                .call("sources.remove", json!({"sourceId":old.id}))
                .unwrap_err()
                .to_string()
                .contains("Keep me")
        );
        assert!(
            engine
                .call(
                    "sources.configure",
                    json!({"source":moved,"baseSource":old})
                )
                .is_err()
        );
        engine
            .store
            .db
            .execute("DELETE FROM kv WHERE key='wakeup:t'", [])
            .unwrap();
        let saved = engine
            .call(
                "sources.configure",
                json!({"source":moved,"baseSource":old}),
            )
            .unwrap();
        assert_ne!(saved["sources"][0]["id"], old.id);
        assert!(saved["sources"][0]["codexHomeId"].is_null());
        let id = saved["sources"][0]["id"].as_str().unwrap();
        let saved = engine
            .call("sources.remove", json!({"sourceId":id}))
            .unwrap();
        assert!(
            saved["agents"]
                .as_array()
                .unwrap()
                .iter()
                .find(|a| a["provider"] == "codex")
                .unwrap()["machineIds"]
                .as_array()
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn directory_update_accepts_omitted_optional_fields_and_rejects_stale_edits() {
        let (_root, mut engine) = fixture();
        engine
            .call(
                "agents.set",
                json!({"provider":"claude","enabled":true,"machineIds":["local"]}),
            )
            .unwrap();
        let source = engine.store.settings().unwrap().sources[0].clone();
        let mut base = serde_json::to_value(&source).unwrap();
        base.as_object_mut().unwrap().retain(|_, v| !v.is_null());
        let mut changed = source.clone();
        changed.path = "~/claude-2".into();
        let saved = engine
            .call(
                "sources.configure",
                json!({"source":changed,"baseSource":base}),
            )
            .unwrap();
        assert_eq!(saved["sources"][0]["id"], source.id);
        assert!(
            engine
                .call(
                    "sources.configure",
                    json!({"source":source,"baseSource":base})
                )
                .is_err()
        );
    }

    #[test]
    fn machines_toggle_without_changing_source_identity_or_account() {
        let (_root, mut engine) = fixture();
        let first = engine
            .call(
                "agents.set",
                json!({"provider":"claude","enabled":true,"machineIds":["local","server"]}),
            )
            .unwrap();
        assert_eq!(first["sources"].as_array().unwrap().len(), 2);
        let ids: Vec<_> = first["sources"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["id"].clone())
            .collect();
        engine
            .call(
                "accounts.connect",
                json!({"provider":"claude","name":"Shared","sourceIds":ids}),
            )
            .unwrap();
        let off = engine
            .call("agents.set", json!({"provider":"claude","enabled":false}))
            .unwrap();
        assert!(
            off["sources"]
                .as_array()
                .unwrap()
                .iter()
                .all(|s| s["enabled"] == false)
        );
        assert_eq!(
            off["accounts"][0]["connections"].as_array().unwrap().len(),
            2
        );
        let on = engine
            .call("agents.set", json!({"provider":"claude","enabled":true}))
            .unwrap();
        assert_eq!(
            on["sources"]
                .as_array()
                .unwrap()
                .iter()
                .map(|s| s["id"].clone())
                .collect::<Vec<_>>(),
            ids
        );
        assert!(
            on["sources"]
                .as_array()
                .unwrap()
                .iter()
                .all(|s| s["enabled"] == true)
        );
        let empty = engine
            .call("agents.set", json!({"provider":"claude","machineIds":[]}))
            .unwrap();
        assert!(
            empty["sources"]
                .as_array()
                .unwrap()
                .iter()
                .all(|s| s["enabled"] == false)
        );
        assert_eq!(empty["accounts"][0]["id"], on["accounts"][0]["id"]);
    }

    #[test]
    fn patch_preserves_other_windows_and_rejects_conflicts_atomically() {
        let (_root, mut engine) = fixture();
        let base = engine.call("settings.get", json!({})).unwrap();
        let mut first = base.clone();
        first["hosts"][0]["name"] = json!("Renamed");
        engine
            .call("settings.patch", json!({"base":base,"settings":first}))
            .unwrap();
        let mut second = base.clone();
        second["refreshSeconds"] = json!(600);
        let merged = engine
            .call("settings.patch", json!({"base":base,"settings":second}))
            .unwrap();
        assert_eq!(merged["hosts"][0]["name"], "Renamed");
        assert_eq!(merged["refreshSeconds"], 600);
        second["hosts"][0]["name"] = json!("Conflicting");
        second["refreshSeconds"] = json!(900);
        assert!(
            engine
                .call("settings.patch", json!({"base":base,"settings":second}))
                .unwrap_err()
                .to_string()
                .contains("其他窗口")
        );
        assert_eq!(engine.call("settings.get", json!({})).unwrap(), merged);
    }

    #[test]
    fn trae_cn_keeps_monitoring_through_the_agent_split() {
        // The grouped toggle before the split wrote one row per edition.
        let mut settings: Settings = serde_json::from_value(json!({"version":11,
            "localDeviceEnabled":true,
            "agents":[{"provider":"trae","enabled":true,"machineIds":["local"]},
                {"provider":"trae-cn","enabled":true,"machineIds":["local"]}],
            "sources":[{"id":"cn","provider":"trae-cn","name":"Trae CN","path":"/tmp/cn","enabled":true}],
            "appearance":{"settingsAgentIds":["trae"]}}))
        .unwrap();
        let before = settings.source_enabled(&settings.sources[0].clone());
        settings.migrate();
        let agent = settings
            .agents
            .iter()
            .find(|a| a.provider == "trae-cn")
            .unwrap();
        assert!(agent.enabled);
        assert_eq!(agent.machine_ids, ["local"]);
        assert!(before);
        assert!(settings.source_enabled(&settings.sources[0].clone()));
        assert_eq!(
            settings.appearance.settings_agent_ids.unwrap(),
            ["trae", "trae-cn"]
        );
    }

    #[test]
    fn trae_cn_entry_survives_the_agent_split_once() {
        let mut settings: Settings = serde_json::from_value(json!({"version":11,
            "agents":[{"provider":"trae-cn","enabled":true,"machineIds":["local"]}],
            "appearance":{"settingsAgentIds":["trae","kiro"]}}))
        .unwrap();
        settings.migrate();
        assert_eq!(
            settings.appearance.settings_agent_ids.clone().unwrap(),
            ["trae", "trae-cn", "kiro"]
        );
        // Removing the entry later must stick.
        settings.appearance.settings_agent_ids = Some(vec!["trae".into()]);
        settings.migrate();
        assert_eq!(settings.appearance.settings_agent_ids.unwrap(), ["trae"]);
    }

    #[test]
    fn migration_preserves_archives_and_multiple_profiles_share_one_quota_card() {
        let (_root, engine) = fixture();
        let mut s = Settings {
            version: 2,
            sources: vec![
                Source {
                    id: "one".into(),
                    path: "/fixture/one".into(),
                    codex_home_id: Some("home1".into()),
                    ..Default::default()
                },
                Source {
                    id: "two".into(),
                    path: "/fixture/two".into(),
                    codex_home_id: Some("home2".into()),
                    ..Default::default()
                },
            ],
            accounts: vec![
                Account {
                    id: "a".into(),
                    name: "One identity".into(),
                    quota_profile_id: Some("home1:profile1".into()),
                    connections: vec![AccountConnection {
                        source_id: "two".into(),
                        profile_id: Some("home2:profile2".into()),
                    }],
                    ..Default::default()
                },
                Account {
                    id: "archived".into(),
                    name: "Archived".into(),
                    archived: true,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        s.migrate();
        assert!(s.accounts[1].archived);
        assert_eq!(s.accounts[0].profile_refs().len(), 2);
        engine.store.save_auth_settings(&s).unwrap();
        let dashboard = engine.store.dashboard(&Filter::default()).unwrap();
        assert_eq!(dashboard.quotas.len(), 1);
        assert_eq!(dashboard.quotas[0].account_id, "a");
        let base = serde_json::to_value(engine.store.settings().unwrap()).unwrap();
        let mut edited = base.clone();
        edited["accounts"][0]["name"] = json!("Renamed");
        edited["accounts"][0]["quotaSourceId"] = json!("two");
        engine.store.patch_settings(&base, &edited, false).unwrap();
        edited["sources"][0]["path"] = json!("/new-home");
        assert!(
            engine
                .store
                .patch_settings(&base, &edited, false)
                .unwrap_err()
                .to_string()
                .contains("受管理")
        );
        assert_eq!(
            engine.store.settings().unwrap().sources[0].path,
            "/fixture/one"
        );
    }

    #[test]
    fn invalid_machine_or_reassigning_a_login_leaves_settings_unchanged() {
        let (_root, mut engine) = fixture();
        assert!(
            engine
                .call(
                    "agents.set",
                    json!({"provider":"deepseek","enabled":true,"machineIds":["server"]})
                )
                .is_err()
        );
        let initial = engine
            .call(
                "agents.set",
                json!({"provider":"claude","enabled":true,"machineIds":["local"]}),
            )
            .unwrap();
        let id = &initial["sources"][0]["id"];
        let result = engine
            .call(
                "accounts.connect",
                json!({"provider":"claude","name":"First","sourceIds":[id]}),
            )
            .unwrap();
        assert!(
            engine
                .call(
                    "accounts.connect",
                    json!({"provider":"claude","name":"Second","sourceIds":[id]})
                )
                .is_err()
        );
        assert_eq!(
            engine.call("settings.get", json!({})).unwrap(),
            result["settings"]
        );
    }
}
