//! SSH transport for Antigravity multi-account operations; credentials stay on the remote host.
use crate::{models::Host, ssh};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};

pub(crate) fn script() -> Vec<u8> {
    include_str!("../../../../scripts/remote_agy_auth.py")
        .as_bytes()
        .to_vec()
}

pub fn call(
    host: &Host,
    location: &super::local::Location,
    method: &str,
    params: &Value,
) -> Result<Value> {
    let request = json!({
        "version": 1,
        "location": location,
        "method": method,
        "params": params
    });
    let command = ssh::account_command(
        host,
        &format!(
            "exec python3 - {}",
            crate::process::quote(&request.to_string())
        ),
    )?;
    let bytes = crate::process::run(
        command,
        script(),
        std::time::Duration::from_secs(if method == "quota" {
            90
        } else if method == "status" {
            15
        } else {
            60
        }),
    )?;
    let line = bytes
        .split(|b| *b == b'\n')
        .rev()
        .find(|v| !v.is_empty())
        .context("远端 Antigravity 账户响应缺失")?;
    let response: Value =
        serde_json::from_slice(line).context("远端 Antigravity 账户响应格式无效")?;
    ensure!(
        response["version"] == 1,
        "远端 Antigravity 账户助手版本不兼容"
    );
    if let Some(error) = response["error"].as_str() {
        anyhow::bail!("{error}");
    }
    response
        .get("result")
        .cloned()
        .context("远端 Antigravity 账户响应缺少结果")
}
