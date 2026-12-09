//! Gemini quotas exposed by the Hub model catalogue, outside quota-summary groups.
use super::local::{self, Location};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::collections::BTreeMap;

pub(super) const ASSIST_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist";
pub(super) const MODELS_URL: &str =
    "https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels";
const INVALID: &str = "Antigravity 模型额度格式不支持";
const UNAVAILABLE: &str = "Gemini 模型额度暂不可用；已保留其他模型组额度";

fn group_kind(group: &Value) -> Option<&'static str> {
    ["id", "displayName", "display_name", "name"]
        .iter()
        .find_map(|key| crate::antigravity::group_kind(group[*key].as_str()?))
}

/// Production and Hub Gemini pools differ. A failed Hub request must not turn
/// into a successful, but unrelated, 100% Gemini reading from production.
pub(super) fn without_gemini_groups(mut data: Value) -> Value {
    if let Some(groups) = data["groups"].as_array_mut() {
        groups.retain(|group| !matches!(group_kind(group), Some("gemini" | "gemini-4-argon")));
    }
    data
}

pub(super) fn supplement(loc: &Location, credential: &Value, data: &Value) -> Result<Value> {
    let groups = data["groups"].as_array().context(INVALID)?;
    if groups
        .iter()
        .any(|group| group_kind(group) == Some("gemini"))
    {
        return Ok(data.clone());
    }
    // Model quota must use the Hub host's own project. Production returns a
    // different Gemini pool (including 100% when the Hub pool is nearly empty).
    let assist = local::request_json(
        loc,
        credential,
        ASSIST_URL,
        Some(&json!({"metadata": {"ideType": "ANTIGRAVITY"}})),
    )?;
    let project = assist["cloudaicompanionProject"]
        .as_str()
        .or_else(|| assist["cloudaicompanion_project"].as_str())
        .filter(|s| !s.is_empty());
    let body = project.map_or_else(|| json!({}), |p| json!({"project": p}));
    let models = local::request_json(loc, credential, MODELS_URL, Some(&body))?;
    let extras = project_groups(&models)?;
    ensure!(!extras.is_empty(), "Antigravity 未返回 Gemini 模型额度");
    let mut result = data.clone();
    let output = result["groups"].as_array_mut().context(INVALID)?;
    for extra in extras {
        if !output
            .iter()
            .any(|group| group_kind(group) == group_kind(&extra))
        {
            output.push(extra);
        }
    }
    Ok(result)
}

pub(super) fn supplement_or_preserve(
    loc: &Location,
    credential: &Value,
    data: Value,
    metadata_error: &mut Option<String>,
) -> Value {
    match supplement(loc, credential, &data) {
        Ok(result) => result,
        Err(_) => {
            *metadata_error = Some(match metadata_error.take() {
                Some(existing) => format!("{existing}\n{UNAVAILABLE}"),
                None => UNAVAILABLE.into(),
            });
            data
        }
    }
}

fn project_groups(data: &Value) -> Result<Vec<Value>> {
    let models = data["models"].as_object().context(INVALID)?;
    let mut groups: BTreeMap<&str, (f64, Option<String>)> = BTreeMap::new();
    for (id, model) in models {
        if model["disabled"] == true {
            continue;
        }
        let kind = match crate::antigravity::group_for_model(id) {
            Some("gemini") => "Gemini Models",
            Some("gemini-4-argon") => "Gemini 4 Argon",
            _ => continue,
        };
        let quota = model.get("quotaInfo").or_else(|| model.get("quota_info"));
        let Some(quota) = quota else { continue };
        let Some(fraction) = quota
            .get("remainingFraction")
            .or_else(|| quota.get("remaining_fraction"))
            .and_then(Value::as_f64)
        else {
            continue;
        };
        ensure!(
            fraction.is_finite() && (0.0..=1.0).contains(&fraction),
            INVALID
        );
        let reset = quota
            .get("resetTime")
            .or_else(|| quota.get("reset_time"))
            .filter(|value| crate::models::timestamp(value).is_some())
            .and_then(Value::as_str)
            .map(str::to_owned);
        match groups.get_mut(kind) {
            None => {
                groups.insert(kind, (fraction, reset));
            }
            Some(current) if fraction < current.0 => *current = (fraction, reset),
            Some(current) if fraction == current.0 && current.1.is_none() => current.1 = reset,
            _ => {}
        }
    }
    Ok(groups
        .into_iter()
        .map(|(name, (fraction, reset))| {
            json!({
                "id": name, "name": name,
                "buckets": [{
                    "id": "model-quota", "name": "模型额度（最低剩余）", "window": "model",
                    "remaining_fraction": fraction, "reset_time": reset, "disabled": false,
                }]
            })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn production_fallback_never_substitutes_a_different_gemini_pool() {
        let claude = json!({"displayName":"Claude and GPT models","buckets":[{"window":"5h","remainingFraction":0.8}]});
        let unknown = json!({"name":"Future Models","buckets":[]});
        let result = without_gemini_groups(json!({"groups":[
            {"displayName":"Gemini Models","buckets":[{"window":"weekly","remainingFraction":1}]},
            claude, {"id":"gemini-4-argon","buckets":[]}, unknown
        ]}));
        assert_eq!(result["groups"], json!([claude, unknown]));
        assert!(without_gemini_groups(json!({}))["groups"].is_null());
    }

    #[test]
    fn gemini_model_quota_keeps_the_limiting_models_reset_and_ignores_hidden_payloads() {
        let data = json!({"models":{
            "gemini-3-flash": {"quotaInfo":{"remainingFraction":0.029,"resetTime":"2026-12-13T04:39:09Z"},"modelExperiments":{"prompt":"PRIVATE"}},
            "gemini-3.5-flash-lite": {"quotaInfo":{"remainingFraction":0.8,"resetTime":"2026-12-10T01:00:00Z"}},
            "gemini-disabled": {"disabled":true,"quotaInfo":{"remainingFraction":0}},
            "gemini-no-quota": {},
            "gemini-4-argon-high": {"quotaInfo":{"remainingFraction":0.75}},
            "claude-sonnet": {"quotaInfo":{"remainingFraction":0}},
            "tab_flash_lite_preview": {"quotaInfo":{"remainingFraction":1}}
        }});
        let groups = project_groups(&data).unwrap();
        let gemini = groups.iter().find(|g| g["id"] == "Gemini Models").unwrap();
        assert_eq!(gemini["buckets"][0]["remaining_fraction"], 0.029);
        assert_eq!(gemini["buckets"][0]["reset_time"], "2026-12-13T04:39:09Z");
        assert_eq!(gemini["buckets"][0]["window"], "model");
        assert!(!serde_json::to_string(&groups).unwrap().contains("PRIVATE"));
        assert_eq!(groups.len(), 2);
        assert!(
            project_groups(
                &json!({"models":{"gemini-3-flash":{"quotaInfo":{"remainingFraction":2}}}})
            )
            .is_err()
        );
        assert!(
            project_groups(&json!({"models":{"gemini-no-quota":{}}}))
                .unwrap()
                .is_empty()
        );
    }
}
