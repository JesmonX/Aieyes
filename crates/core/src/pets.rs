//! Shared pet projection using the public Codex 8 x 9 animation layout.
use crate::contracts::{PET_FRAME_DURATIONS, PROVIDERS};
use crate::models::{QuotaMeter, QuotaSnapshot, Settings, Source};
use crate::quota_ring::{self, FIVE_HOURS, Ring, WEEK};
use crate::sessions::{Phase, Snapshot};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
const FRAME_MS: u64 = 100;
pub const MIN_SCALE: f64 = 0.5;
pub const MAX_SCALE: f64 = 2.0;
pub const BASE_WIDTH: f64 = 144.0;
pub const ORBIT_PAD_X: f64 = 44.0;
pub const ORBIT_PAD_TOP: f64 = 44.0;
pub const ORBIT_NODE_SIZE: f64 = 32.0;
pub const ORBIT_MAX_SLOTS: usize = 7;
pub const ORBIT_OVERFLOW_PROVIDER: &str = "__overflow__";
pub fn normalized_scale(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(MIN_SCALE, MAX_SCALE)
    } else {
        1.0
    }
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetAnimationRow {
    pub row: u8,
    pub frames: u8,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub frame_durations_ms: Vec<u64>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetState {
    pub behavior: String,
    pub label: String,
    pub row: u8,
    pub frames: u8,
    pub frame_ms: u64,
    #[serde(default)]
    pub frame_durations_ms: Vec<u64>,
    pub key: String,
    #[serde(default)]
    pub active_count: usize,
    #[serde(default)]
    pub phase_counts: std::collections::BTreeMap<String, usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub columns: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt_row: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt_frames: Option<u8>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alt_frame_durations_ms: Vec<u64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub extra_rows: Vec<PetAnimationRow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vfx: Option<crate::digimon::DigimonVfxSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alt_vfx: Option<crate::digimon::DigimonVfxSpec>,
}
pub fn project(snapshot: &Snapshot) -> PetState {
    project_for_pet(snapshot, None, None)
}
pub fn project_for_pet(
    snapshot: &Snapshot,
    pet: Option<&crate::pet_import::ImportedPet>,
    digimon: Option<&crate::digimon::DigimonStatus>,
) -> PetState {
    project_localized(snapshot, pet, digimon, "zh-CN")
}
pub fn project_localized(
    snapshot: &Snapshot,
    pet: Option<&crate::pet_import::ImportedPet>,
    digimon: Option<&crate::digimon::DigimonStatus>,
    language: &str,
) -> PetState {
    let selected = snapshot.selected();
    let phase = selected.map(|s| s.phase);
    let (behavior, label, row, default_frames) = if snapshot.unavailable && selected.is_none() {
        ("unknown", "状态不全", 6, 6)
    } else {
        match phase {
            Some(Phase::NeedsInput) => ("attention", "等待输入", 3, 4),
            Some(Phase::Failed) => ("blocked", "执行失败", 5, 8),
            Some(Phase::Complete) => ("success", "已完成", 4, 5),
            Some(Phase::Thinking) => ("thinking", "思考中", 8, 6),
            Some(Phase::Tool) => ("working", "执行工具", 7, 6),
            Some(Phase::Working) => ("running", "进行中", 1, 8),
            Some(Phase::Interrupted) => ("rest", "已中断", 0, 6),
            Some(Phase::Unknown) => ("unknown", "状态待确认", 6, 6),
            None => ("idle", "空闲", 0, 6),
        }
    };
    let row_index = usize::from(row);
    let custom_frames = pet
        .and_then(|p| p.row_frames.get(row_index).copied())
        .filter(|&n| n > 0);
    let frames = custom_frames.unwrap_or(default_frames);
    let custom_durations = pet
        .and_then(|p| p.row_durations_ms.get(row_index))
        .filter(|d| d.len() == usize::from(frames) && d.iter().all(|&ms| ms > 0))
        .cloned();
    let frame_durations_ms = custom_durations.unwrap_or_else(|| {
        let base = PET_FRAME_DURATIONS[row_index];
        if base.len() == usize::from(frames) {
            base.to_vec()
        } else {
            vec![FRAME_MS; usize::from(frames)]
        }
    });
    let extra_rows: Vec<PetAnimationRow> = if phase == Some(Phase::Working) {
        digimon
            .map(crate::digimon::working_extra_rows)
            .unwrap_or_default()
            .into_iter()
            .filter(|&extra_row| {
                pet.is_none_or(|p| {
                    u32::from(extra_row) < p.rows
                        && p.row_frames
                            .get(usize::from(extra_row))
                            .copied()
                            .unwrap_or(default_frames)
                            > 0
                })
            })
            .map(|extra_row| {
                let extra_idx = usize::from(extra_row);
                let ef = pet
                    .and_then(|p| p.row_frames.get(extra_idx).copied())
                    .filter(|&n| n > 0)
                    .unwrap_or(default_frames);
                let ed = pet
                    .and_then(|p| p.row_durations_ms.get(extra_idx))
                    .filter(|d| d.len() == usize::from(ef) && d.iter().all(|&ms| ms > 0))
                    .cloned()
                    .unwrap_or_else(|| {
                        let base = PET_FRAME_DURATIONS.get(extra_idx).copied().unwrap_or(&[]);
                        if base.len() == usize::from(ef) {
                            base.to_vec()
                        } else {
                            vec![FRAME_MS; usize::from(ef)]
                        }
                    });
                PetAnimationRow {
                    row: extra_row,
                    frames: ef,
                    frame_durations_ms: ed,
                }
            })
            .collect()
    } else {
        Vec::new()
    };
    let (alt_row, alt_frames, alt_frame_durations_ms) = match extra_rows.first() {
        Some(first) => (
            Some(first.row),
            Some(first.frames),
            first.frame_durations_ms.clone(),
        ),
        None => (None, None, Vec::new()),
    };
    let columns = pet
        .map(|p| p.columns)
        .filter(|&c| c > 0 && c != 8)
        .and_then(|c| u8::try_from(c).ok());
    let skill_name = digimon.and_then(|d| crate::digimon::skill_for_phase(d, phase));
    let (vfx, alt_vfx) = digimon
        .map(|d| crate::digimon::vfx_for_phase(d, phase))
        .unwrap_or((None, None));
    let key = format!(
        "{}:{}:{}",
        selected.map(|s| s.id.as_str()).unwrap_or(""),
        selected.map(|s| s.turn_id.as_str()).unwrap_or(""),
        behavior
    );
    let mut label = if snapshot.sessions.len() > 1 {
        snapshot
            .count_labels_in(language)
            // The native badge has a fixed 144-point column.
            .chunks(if language == "en" { 1 } else { 2 })
            .map(|line| line.join(" · "))
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        crate::localization::label(language, label).into()
    };
    if snapshot.unavailable && selected.is_some() {
        label.push_str(crate::localization::label(language, "\n部分状态不可用"));
    }
    PetState {
        behavior: behavior.into(),
        label,
        row,
        frames,
        frame_ms: FRAME_MS,
        frame_durations_ms,
        key,
        active_count: snapshot.active_count(),
        phase_counts: snapshot.phase_counts(),
        columns,
        alt_row,
        alt_frames,
        alt_frame_durations_ms,
        extra_rows,
        skill_name,
        vfx,
        alt_vfx,
    }
}
pub fn resolved_extra_rows(state: &PetState) -> Vec<(u8, Vec<u64>)> {
    if !state.extra_rows.is_empty() {
        return state
            .extra_rows
            .iter()
            .map(|entry| {
                let frames = entry.frames.max(1);
                (
                    entry.row,
                    row_durations(entry.row, frames, &entry.frame_durations_ms, state.frame_ms),
                )
            })
            .collect();
    }
    if let Some(alt_row) = state.alt_row {
        let alt_frames = state.alt_frames.unwrap_or(state.frames).max(1);
        return vec![(
            alt_row,
            row_durations(
                alt_row,
                alt_frames,
                &state.alt_frame_durations_ms,
                state.frame_ms,
            ),
        )];
    }
    Vec::new()
}
pub fn same_animation(a: &PetState, b: &PetState) -> bool {
    a.row == b.row
        && a.frames == b.frames
        && a.columns == b.columns
        && effective_durations(a) == effective_durations(b)
        && resolved_extra_rows(a) == resolved_extra_rows(b)
        && a.vfx == b.vfx
        && a.alt_vfx == b.alt_vfx
}
fn row_durations(row: u8, frames: u8, supplied: &[u64], frame_ms: u64) -> Vec<u64> {
    let values = if supplied.is_empty() {
        PET_FRAME_DURATIONS
            .get(row as usize)
            .copied()
            .unwrap_or(&[])
    } else {
        supplied
    };
    if values.len() == usize::from(frames)
        && values.iter().all(|v| *v > 0)
        && values
            .iter()
            .try_fold(0u64, |a, b| a.checked_add(*b))
            .is_some()
        && !values.is_empty()
    {
        values.to_vec()
    } else {
        vec![frame_ms.max(1); usize::from(frames.max(1))]
    }
}
fn effective_durations(state: &PetState) -> Vec<u64> {
    row_durations(
        state.row,
        state.frames,
        &state.frame_durations_ms,
        state.frame_ms,
    )
}
pub fn height(state: &PetState) -> f64 {
    168.0 + state.label.lines().count().saturating_sub(1) as f64 * 18.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetOrbitQuota {
    pub account_name: String,
    pub provider: String,
    pub ring: Ring,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub credits: Vec<PetOrbitCredit>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PetOrbitCredit {
    pub label: String,
    pub amount: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PetOrbitAgent {
    pub provider: String,
    pub display_provider: String,
    pub phase: Phase,
    pub active_count: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub overflow_providers: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quota: Option<PetOrbitQuota>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PetOrbitSlot {
    pub cx: f64,
    pub cy: f64,
    pub angle_deg: f64,
}

/// Transparent padding around the base 144 × height canvas when running agents orbit the pet.
/// Idle pets keep (0, 0) so existing compact bounds and tests remain unchanged.
pub fn orbit_padding(has_agents: bool) -> (f64, f64) {
    if has_agents {
        (ORBIT_PAD_X, ORBIT_PAD_TOP)
    } else {
        (0.0, 0.0)
    }
}

pub fn canvas_size(state: &PetState, has_agents: bool) -> (f64, f64) {
    let (pad_x, pad_top) = orbit_padding(has_agents);
    (BASE_WIDTH + pad_x * 2.0, height(state) + pad_top)
}

/// Positions along the left-top-right arc around the pet sprite at scale 1.0.
pub fn orbit_slots(count: usize) -> Vec<PetOrbitSlot> {
    if count == 0 {
        return Vec::new();
    }
    let angles: &[f64] = match count {
        1 => &[-90.0],
        2 => &[-132.0, -48.0],
        3 => &[-155.0, -90.0, -25.0],
        4 => &[-168.0, -116.0, -64.0, -12.0],
        5 => &[-176.0, -133.0, -90.0, -47.0, -4.0],
        6 => &[-180.0, -144.0, -108.0, -72.0, -36.0, 0.0],
        _ => &[-184.0, -153.0, -121.0, -90.0, -59.0, -27.0, 4.0],
    };
    let cx0 = ORBIT_PAD_X + 72.0;
    let cy0 = ORBIT_PAD_TOP + 78.0;
    let rx = 84.0;
    let ry = 76.0;
    angles
        .iter()
        .take(count.min(ORBIT_MAX_SLOTS))
        .map(|&angle_deg| {
            let rad = angle_deg.to_radians();
            PetOrbitSlot {
                cx: cx0 + rx * rad.cos(),
                cy: cy0 + ry * rad.sin(),
                angle_deg,
            }
        })
        .collect()
}

pub fn agent_provider(provider: &str) -> &str {
    crate::contracts::provider(provider)
        .map(|entry| entry.agent_id)
        .unwrap_or(provider)
}

fn provider_order(agent_id: &str) -> usize {
    PROVIDERS
        .iter()
        .position(|entry| entry.agent_id == agent_id)
        .unwrap_or(usize::MAX)
}

fn arc_summary(arc: &quota_ring::Arc, now: i64, include_window: bool) -> String {
    let prefix = if include_window {
        match arc.window_minutes {
            Some(FIVE_HOURS) => "5h ",
            Some(WEEK) => "7d ",
            _ => "",
        }
    } else {
        ""
    };
    let remaining = quota_ring::remaining_text(arc);
    let reset = quota_ring::reset_text(arc, now);
    if reset == "—" || reset == "5h" || reset == "7d" {
        format!("{prefix}{remaining}")
    } else {
        format!("{prefix}{remaining} ({reset})")
    }
}

pub fn format_quota_summary(ring: &Ring, now: i64) -> String {
    match ring {
        Ring::Duo { top, bottom } => format!(
            "{} · {}",
            arc_summary(top, now, true),
            arc_summary(bottom, now, true)
        ),
        Ring::Single { top } => arc_summary(top, now, false),
        Ring::Coin { amount, .. } => amount.clone(),
        Ring::Empty => String::new(),
    }
}

fn project_orbit_quota(quota: &QuotaSnapshot, now: i64) -> Option<PetOrbitQuota> {
    let mut ring = quota_ring::ring(quota);
    let mut credits = Vec::new();
    if quota.windows.is_empty() {
        let meters: Vec<_> = quota_ring::visible_meters(quota)
            .filter_map(|m| {
                if m.unit != "credits" {
                    return None;
                }
                let balance = m.remaining.or_else(|| {
                    m.total
                        .filter(|_| m.used_known != Some(false))
                        .map(|total| (total - m.used).max(0.0))
                })?;
                Some((m, balance))
            })
            .collect();
        let mut displayed = Vec::new();
        if crate::qoder_family::is_qoder(&quota.provider) {
            displayed.extend(
                ["addOnQuota", "userQuota", "orgResourcePackage"]
                    .into_iter()
                    .filter_map(|id| meters.iter().copied().find(|(m, _)| m.id == id)),
            );
        }
        if displayed.is_empty()
            && let Some(meter) = meters
                .iter()
                .copied()
                .find(|(m, _)| m.total.is_some_and(|total| total > 0.0))
                .or_else(|| meters.first().copied())
        {
            displayed.push(meter);
        }
        let arc = |m: &QuotaMeter, balance: f64| quota_ring::Arc {
            remaining: m
                .total
                .filter(|total| *total > 0.0)
                .map_or(0.0, |total| 100.0 * (balance / total).clamp(0.0, 1.0)),
            resets_at: m.resets_at.filter(|stamp| *stamp > 0),
            window_minutes: None,
            unused: false,
        };
        ring = match displayed.as_slice() {
            [(top, top_balance), (bottom, bottom_balance)] => Ring::Duo {
                top: arc(top, *top_balance),
                bottom: arc(bottom, *bottom_balance),
            },
            [(meter, balance)] if meter.total.is_some_and(|total| total > 0.0) => Ring::Single {
                top: arc(meter, *balance),
            },
            [(_, balance)] => Ring::Coin {
                amount: quota_ring::meter_amount("credits", *balance),
                low: quota.is_available == Some(false),
            },
            _ => ring,
        };
        for (meter, balance) in displayed {
            let mut amount = quota_ring::meter_amount("credits", balance);
            if let Some(total) = meter.total {
                amount.push('/');
                amount.push_str(&quota_ring::meter_amount("credits", total));
            }
            let reset = quota_ring::reset_text(&arc(meter, balance), now);
            if reset != "—" {
                amount.push_str(&format!(" ({reset})"));
            }
            credits.push(PetOrbitCredit {
                label: meter.label.clone(),
                amount,
            });
        }
    }
    let trimmed_name = quota.name.trim();
    let generic_agy = trimmed_name.is_empty()
        || trimmed_name.eq_ignore_ascii_case("antigravity")
        || trimmed_name.eq_ignore_ascii_case("antigravity account")
        || trimmed_name == "Antigravity 账户";
    let account_name = if quota.provider == "antigravity"
        && generic_agy
        && let Some(email) = quota
            .identity
            .as_ref()
            .map(|id| id.email.trim())
            .filter(|e| !e.is_empty())
    {
        email.to_owned()
    } else {
        quota.name.clone()
    };
    (ring != Ring::Empty).then(|| PetOrbitQuota {
        account_name,
        provider: quota.provider.clone(),
        summary: if credits.is_empty() {
            format_quota_summary(&ring, now)
        } else {
            credits
                .iter()
                .map(|credit| credit.amount.as_str())
                .collect::<Vec<_>>()
                .join(" · ")
        },
        ring,
        credits,
    })
}

pub(crate) fn assign_quota_accounts(
    snapshot: &mut Snapshot,
    settings: &Settings,
    store: &crate::store::Store,
) {
    let mut resolved = BTreeMap::new();
    for session in snapshot.sessions.iter_mut().filter(|s| s.phase.active()) {
        session.quota_account_key = None;
        let Some(source) = settings.sources.iter().find(|s| {
            s.id == session.source_id
                && s.host_id.as_deref().unwrap_or("local") == session.machine_id
                && agent_provider(&s.provider) == agent_provider(&session.provider)
                && settings.source_enabled(s)
        }) else {
            continue;
        };
        if source.host_id.is_none()
            && crate::qoder_family::is_qoder(&source.provider)
            && let Some(identity) = crate::qoder_desktop::turn_quota_identity(
                &source.provider,
                &session.native_session,
                &session.turn_id,
            )
        {
            session.quota_account_key = identity
                .and_then(|identity| quota_key_for_identity(settings, &source.provider, &identity));
            continue;
        }
        let model_provider = (!session.codex_model_provider.is_empty())
            .then_some(session.codex_model_provider.as_str());
        let subscription = if source.provider == "codex" {
            store
                .turn_uses_codex_subscription(&source.id, &session.native_session, &session.turn_id)
                .ok()
                .flatten()
        } else {
            None
        };
        session.quota_account_key = resolved
            .entry((source.id.as_str(), model_provider, subscription))
            .or_insert_with(|| {
                source_quota_account(source, settings, store, model_provider, subscription)
            })
            .clone();
    }
}

fn quota_key_for_identity(settings: &Settings, provider: &str, identity: &str) -> Option<String> {
    if identity.is_empty() {
        return None;
    }
    let mut keys = settings
        .accounts
        .iter()
        .filter(|a| a.provider == provider && a.identity_key.as_deref() == Some(identity))
        .map(crate::accounts::key);
    let key = keys.next()?;
    keys.next().is_none().then_some(key)
}

fn source_quota_account(
    source: &Source,
    settings: &Settings,
    store: &crate::store::Store,
    model_provider: Option<&str>,
    subscription: Option<bool>,
) -> Option<String> {
    if subscription == Some(false) {
        return None;
    }
    let machine = source.host_id.as_deref().unwrap_or("local");
    let observed = settings.native_connections.iter().filter(|row| {
        row.provider == source.provider
            && row.machine_id == machine
            && row.source_id.as_deref() == Some(&source.id)
            && row.status == "observed"
            // Desktop login summaries (e.g. `.qoder-app-status.json`) have no account_key;
            // desktop turns are matched via `qoder_desktop::turn_quota_identity` instead.
            && row.client_kind.as_deref() != Some("desktop")
            && (source.provider != "codex"
                || row.config_path.replace('\\', "/")
                    == format!(
                        "{}/auth.json",
                        row.root.replace('\\', "/").trim_end_matches('/')
                    ))
            && crate::account_scan::available(settings, row)
    });
    if source.provider == "claude"
        && observed
            .clone()
            .any(|row| row.kind == "api" && row.selector == "/env")
    {
        return None;
    }
    let mut observed = observed.filter(|row| row.kind == "login").peekable();
    let key_for_identity = |identity| quota_key_for_identity(settings, &source.provider, identity);
    if source.provider == "codex" {
        if source.host_id.is_none() {
            let path = if source.path.trim().is_empty() {
                crate::contracts::provider("codex").unwrap().default_path
            } else {
                &source.path
            };
            let root = crate::store::expand(&crate::codex_auth::home_path(path));
            if source.codex_home_id.is_some()
                || ["auth.json", "config.toml"]
                    .iter()
                    .any(|file| root.join(file).symlink_metadata().is_ok())
            {
                // The installed route can change without changing the source or saved profiles.
                let root = dunce::canonicalize(root).ok()?;
                return key_for_identity(
                    &crate::codex_auth::session_subscription(
                        &root,
                        model_provider,
                        subscription == Some(true),
                    )
                    .ok()??,
                );
            }
        } else {
            if subscription != Some(true)
                && model_provider.is_some_and(|p| p.starts_with("aieyes_api_"))
            {
                return None;
            }
            if let Ok(Some((identity, stamp))) = store.observed_codex_identity(settings, source)
                && (!identity.is_empty() || subscription != Some(true))
                && observed.clone().all(|row| row.checked_at <= stamp)
            {
                return key_for_identity(&identity);
            }
        }
    }
    if source.provider == "antigravity" {
        if source.host_id.is_none() {
            let path = if source.path.trim().is_empty() {
                crate::contracts::provider("antigravity")
                    .unwrap()
                    .default_path
            } else {
                &source.path
            };
            let root = crate::store::expand(&crate::agy_auth::files::home_path(path));
            if let Ok(canon) = dunce::canonicalize(&root) {
                let rev = crate::accounts::status_revision(store, source).ok();
                match crate::agy_auth::local::active_identity_cached(&canon, rev.as_ref()) {
                    crate::agy_auth::local::ActiveIdentityState::Matched(identity) => {
                        return key_for_identity(&identity);
                    }
                    crate::agy_auth::local::ActiveIdentityState::NonConsumer
                    | crate::agy_auth::local::ActiveIdentityState::SignedOut => {
                        return None;
                    }
                    crate::agy_auth::local::ActiveIdentityState::Unresolved => {}
                }
            }
        }
        if let Ok(Some((identity, stamp))) =
            crate::accounts::observed_agy_identity(store, &source.id)
            && observed.clone().all(|row| row.checked_at <= stamp)
        {
            return (!identity.is_empty())
                .then(|| key_for_identity(&identity))
                .flatten();
        }
    }
    if observed.peek().is_some() {
        // Multiple observed logins for this source are ambiguous without a route selector.
        let account = observed.next()?.account_key.as_ref()?;
        return observed
            .all(|row| row.account_key.as_ref() == Some(account))
            .then(|| account.clone());
    }
    if source.managed_home_id().is_some() {
        return None;
    }
    settings
        .accounts
        .iter()
        .find(|a| a.provider == source.provider && a.id == source.account_id)
        .map(crate::accounts::key)
}

/// Group running sessions (`phase.active()`) by normalized agent, attach matched quota rings,
/// keep deterministic order, and fold beyond [`ORBIT_MAX_SLOTS`] into an overflow badge.
pub fn project_orbit(
    snapshot: &Snapshot,
    quotas: &[QuotaSnapshot],
    now: i64,
) -> Vec<PetOrbitAgent> {
    struct Bucket<'a> {
        agent_id: String,
        display_provider: String,
        all_same_raw: bool,
        phase: Phase,
        active_count: usize,
        quota_session: Option<&'a crate::sessions::LiveSession>,
    }
    let mut grouped = BTreeMap::<String, Bucket<'_>>::new();
    for session in snapshot.sessions.iter().filter(|s| s.phase.active()) {
        let agent_id = agent_provider(&session.provider).to_owned();
        let entry = grouped.entry(agent_id.clone()).or_insert_with(|| Bucket {
            agent_id,
            display_provider: session.provider.clone(),
            all_same_raw: true,
            phase: session.phase,
            active_count: 0,
            quota_session: None,
        });
        entry.active_count += 1;
        if session.phase.priority() < entry.phase.priority() {
            entry.phase = session.phase;
        }
        if entry.display_provider != session.provider {
            entry.all_same_raw = false;
        }
        let rank = |s: &crate::sessions::LiveSession| {
            (
                s.phase.priority(),
                std::cmp::Reverse(s.turn_started_at),
                std::cmp::Reverse(s.updated_at),
            )
        };
        if session.quota_account_key.is_some()
            && entry.quota_session.is_none_or(|prior| {
                rank(session)
                    .cmp(&rank(prior))
                    .then_with(|| session.id.cmp(&prior.id))
                    .is_lt()
            })
        {
            entry.quota_session = Some(session);
        }
    }
    let mut items: Vec<PetOrbitAgent> = grouped
        .into_values()
        .map(|bucket| {
            let display_provider = if bucket.all_same_raw {
                bucket.display_provider
            } else {
                bucket.agent_id.clone()
            };
            let quota = bucket
                .quota_session
                .and_then(|s| s.quota_account_key.as_deref())
                .and_then(|key| {
                    quotas.iter().find(|q| {
                        key.split_once(':') == Some((q.provider.as_str(), q.account_id.as_str()))
                    })
                })
                .and_then(|q| project_orbit_quota(q, now));
            PetOrbitAgent {
                provider: bucket.agent_id,
                display_provider,
                phase: bucket.phase,
                active_count: bucket.active_count,
                overflow_providers: Vec::new(),
                quota,
            }
        })
        .collect();
    items.sort_by(|a, b| {
        provider_order(&a.provider)
            .cmp(&provider_order(&b.provider))
            .then_with(|| a.provider.cmp(&b.provider))
    });
    if items.len() > ORBIT_MAX_SLOTS {
        let rest = items.split_off(ORBIT_MAX_SLOTS - 1);
        let mut phase = rest[0].phase;
        let mut active_count = 0;
        let mut overflow_providers = Vec::with_capacity(rest.len());
        for item in rest {
            if item.phase.priority() < phase.priority() {
                phase = item.phase;
            }
            active_count += item.active_count;
            overflow_providers.push(item.provider);
        }
        items.push(PetOrbitAgent {
            provider: ORBIT_OVERFLOW_PROVIDER.to_owned(),
            display_provider: ORBIT_OVERFLOW_PROVIDER.to_owned(),
            phase,
            active_count,
            overflow_providers,
            quota: None,
        });
    }
    items
}
/// Loop the selected behavior until the session state changes, keeping its label accurate.
pub fn frame(state: &PetState, elapsed_ms: u64, reduced: bool) -> u32 {
    frame_for_columns(
        state,
        u32::from(state.columns.unwrap_or(8)),
        elapsed_ms,
        reduced,
    )
}
pub fn frame_for_columns(state: &PetState, columns: u32, elapsed_ms: u64, reduced: bool) -> u32 {
    let cols = columns.max(1);
    if reduced {
        return u32::from(state.row) * cols;
    }
    let (row, col, _) = frame_step(state, elapsed_ms);
    u32::from(row) * cols + col
}
/// Time to the next actual atlas frame; static/reduced states need no timer.
pub fn next_frame_delay(state: &PetState, elapsed_ms: u64, reduced: bool) -> Option<u64> {
    let extras = resolved_extra_rows(state);
    let total_frames =
        usize::from(state.frames) + extras.iter().map(|(_, d)| d.len()).sum::<usize>();
    (!reduced && total_frames > 1).then(|| frame_step(state, elapsed_ms).2)
}
/// Returns `(cycle_index, is_alt_row, frame_in_row)` for synchronizing extended VFX bursts
/// with the exact row and frame displayed on the character sprite.
pub fn animation_cursor(state: &PetState, elapsed_ms: u64) -> (u64, bool, u8) {
    let primary = effective_durations(state);
    let extras = resolved_extra_rows(state);
    if let Some(cycle) = primary
        .iter()
        .chain(extras.iter().flat_map(|(_, d)| d.iter()))
        .try_fold(0u64, |sum, d| sum.checked_add(*d))
        && cycle > 0
    {
        let cycle_index = elapsed_ms / cycle;
        let mut remainder = elapsed_ms % cycle;
        for (index, duration) in primary.iter().enumerate() {
            if remainder < *duration {
                return (cycle_index, false, index as u8);
            }
            remainder -= *duration;
        }
        for (_, durs) in &extras {
            for (index, duration) in durs.iter().enumerate() {
                if remainder < *duration {
                    return (cycle_index, true, index as u8);
                }
                remainder -= *duration;
            }
        }
    }
    let duration = state.frame_ms.max(1);
    let frames = u64::from(state.frames.max(1));
    let total_steps = elapsed_ms / duration;
    (total_steps / frames, false, (total_steps % frames) as u8)
}
fn frame_step(state: &PetState, elapsed_ms: u64) -> (u8, u32, u64) {
    let primary = effective_durations(state);
    let extras = resolved_extra_rows(state);
    if let Some(cycle) = primary
        .iter()
        .chain(extras.iter().flat_map(|(_, d)| d.iter()))
        .try_fold(0u64, |sum, d| sum.checked_add(*d))
        && cycle > 0
    {
        let mut remainder = elapsed_ms % cycle;
        for (index, duration) in primary.iter().enumerate() {
            if remainder < *duration {
                return (state.row, index as u32, duration - remainder);
            }
            remainder -= *duration;
        }
        for (extra_row, durs) in &extras {
            for (index, duration) in durs.iter().enumerate() {
                if remainder < *duration {
                    return (*extra_row, index as u32, duration - remainder);
                }
                remainder -= *duration;
            }
        }
    }
    let duration = state.frame_ms.max(1);
    (
        state.row,
        (elapsed_ms / duration % u64::from(state.frames.max(1))) as u32,
        duration - elapsed_ms % duration,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::LiveSession;
    #[test]
    fn orbit_tracks_installed_codex_login_and_leaves_api_routes_unattributed() {
        use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
        let root = tempfile::tempdir().unwrap();
        let home = root.path().join("codex");
        std::fs::create_dir(&home).unwrap();
        let store = crate::store::Store::open(&root.path().join("data")).unwrap();
        let auth = |user: &str| {
            let claims =
                serde_json::json!({"https://api.openai.com/auth":{"chatgpt_user_id":user}});
            serde_json::json!({"auth_mode":"chatgpt","tokens":{
                "account_id":"workspace",
                "access_token":format!("e30.{}.", URL_SAFE_NO_PAD.encode(claims.to_string()))
            }})
        };
        let settings = Settings {
            sources: vec![Source {
                id: "shared".into(),
                path: home.to_string_lossy().into(),
                codex_home_id: Some("managed".into()),
                account_id: "a".into(),
                ..Default::default()
            }],
            accounts: ["a", "b"]
                .into_iter()
                .map(|id| crate::models::Account {
                    id: id.into(),
                    identity_key: Some(crate::codex_auth::files::identity(&auth(id)).unwrap().key),
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        };
        let mut snapshot = Snapshot {
            sessions: vec![LiveSession {
                id: "live".into(),
                source_id: "shared".into(),
                provider: "chatgpt-work".into(),
                machine_id: "local".into(),
                phase: Phase::Working,
                ..Default::default()
            }],
            ..Default::default()
        };
        let observe = |snapshot: &mut Snapshot| assign_quota_accounts(snapshot, &settings, &store);
        for (user, key) in [
            ("a", Some("codex:a")),
            ("b", Some("codex:b")),
            ("unknown", None),
        ] {
            std::fs::write(home.join("auth.json"), auth(user).to_string()).unwrap();
            observe(&mut snapshot);
            assert_eq!(snapshot.sessions[0].quota_account_key.as_deref(), key);
        }
        std::fs::write(home.join("auth.json"), auth("b").to_string()).unwrap();
        std::fs::write(home.join("config.toml"), "model_provider = 'relay'\n").unwrap();
        observe(&mut snapshot);
        assert!(snapshot.sessions[0].quota_account_key.is_none());

        let api_session = LiveSession {
            id: "api".into(),
            native_session: "api-session".into(),
            turn_id: "api-turn".into(),
            codex_model_provider: "relay".into(),
            phase: Phase::NeedsInput,
            ..snapshot.sessions[0].clone()
        };
        snapshot.sessions[0].native_session = "subscription-session".into();
        snapshot.sessions[0].turn_id = "subscription-turn".into();
        snapshot.sessions[0].codex_model_provider = "openai".into();
        snapshot.sessions.push(api_session);
        observe(&mut snapshot);
        assert_eq!(
            snapshot.sessions[0].quota_account_key.as_deref(),
            Some("codex:b")
        );
        assert!(snapshot.sessions[1].quota_account_key.is_none());

        // Request evidence takes precedence over a process's initial provider hint.
        let route = crate::codex_routes::extract(
            1,
            30,
            0,
            "codex_http_client::client",
            r#"thread_id="subscription-session" turn_id="subscription-turn" url="https://chatgpt.com/backend-api/codex/responses" status=200"#,
            None,
            None,
        );
        store.put_codex_routes("shared", &route).unwrap();
        snapshot.sessions[0].codex_model_provider = "relay".into();
        observe(&mut snapshot);
        assert_eq!(
            snapshot.sessions[0].quota_account_key.as_deref(),
            Some("codex:b")
        );
        let quotas = ["a", "b"].map(|id| QuotaSnapshot {
            account_id: id.into(),
            provider: "codex".into(),
            name: id.into(),
            windows: vec![crate::models::QuotaWindow {
                name: "5h".into(),
                used_percent: 30.0,
                window_minutes: Some(FIVE_HOURS),
                ..Default::default()
            }],
            ..Default::default()
        });
        let orbit = project_orbit(&snapshot, &quotas, 30);
        assert_eq!(orbit[0].phase, Phase::NeedsInput);
        assert_eq!(orbit[0].quota.as_ref().unwrap().account_name, "b");
    }

    #[test]
    fn antigravity_orbit_quota_follows_active_account_switch() {
        use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let store = crate::store::Store::open(&root).unwrap();
        let agy_home = root.join(".gemini/antigravity-cli");
        std::fs::create_dir_all(&agy_home).unwrap();
        let make_jwt = |sub: &str, email: &str| {
            let hdr = URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#);
            let payload = URL_SAFE_NO_PAD.encode(
                serde_json::json!({
                    "iss": "https://accounts.google.com",
                    "sub": sub,
                    "email": email,
                    "email_verified": true
                })
                .to_string(),
            );
            format!("{hdr}.{payload}.sig")
        };
        let make_cred = |sub: &str, email: &str, rt: &str| {
            serde_json::json!({
                "auth_method": "consumer",
                "id_token": make_jwt(sub, email),
                "token": {
                    "access_token": format!("ya29.{sub}"),
                    "refresh_token": rt,
                    "expiry": "2099-01-01T00:00:00Z"
                }
            })
        };
        let cred_a = make_cred("sub-a", "alice@example.test", "1//rt-a");
        let cred_b = make_cred("sub-b", "bob@example.test", "1//rt-b");
        let id_a = crate::agy_auth::files::jwt_identity(&cred_a).unwrap().key;
        let id_b = crate::agy_auth::files::jwt_identity(&cred_b).unwrap().key;

        let settings = Settings {
            sources: vec![Source {
                id: "agy-local".into(),
                provider: "antigravity".into(),
                path: agy_home.to_string_lossy().into(),
                agy_home_id: Some("agy-home-1".into()),
                ..Default::default()
            }],
            accounts: vec![
                crate::models::Account {
                    id: "a".into(),
                    name: "alice@example.test".into(),
                    provider: "antigravity".into(),
                    identity_key: Some(id_a.clone()),
                    ..Default::default()
                },
                crate::models::Account {
                    id: "b".into(),
                    name: "bob@example.test".into(),
                    provider: "antigravity".into(),
                    identity_key: Some(id_b.clone()),
                    ..Default::default()
                },
            ],
            // Stale observed native connection still points to account A.
            native_connections: vec![crate::account_scan::NativeConnection {
                id: "native-agy".into(),
                provider: "antigravity".into(),
                machine_id: "local".into(),
                source_id: Some("agy-local".into()),
                kind: "login".into(),
                status: "observed".into(),
                account_key: Some("antigravity:a".into()),
                checked_at: 10,
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut snapshot = Snapshot {
            sessions: vec![LiveSession {
                id: "agy-live".into(),
                source_id: "agy-local".into(),
                provider: "antigravity".into(),
                machine_id: "local".into(),
                phase: Phase::Working,
                ..Default::default()
            }],
            ..Default::default()
        };
        // Active credential is A -> orbit follows A.
        crate::agy_auth::store::write_active(&agy_home, &cred_a).unwrap();
        assign_quota_accounts(&mut snapshot, &settings, &store);
        assert_eq!(
            snapshot.sessions[0].quota_account_key.as_deref(),
            Some("antigravity:a")
        );
        // Switch active credential to B -> orbit immediately follows B despite stale native_connection!
        crate::agy_auth::store::write_active(&agy_home, &cred_b).unwrap();
        assign_quota_accounts(&mut snapshot, &settings, &store);
        assert_eq!(
            snapshot.sessions[0].quota_account_key.as_deref(),
            Some("antigravity:b")
        );
        // Non-consumer auth (API key) -> no subscription quota shown.
        let api_cred = serde_json::json!({"auth_method": "api-key", "token": {}});
        std::fs::write(
            crate::agy_auth::store::primary_token_file(&agy_home),
            api_cred.to_string(),
        )
        .unwrap();
        assign_quota_accounts(&mut snapshot, &settings, &store);
        assert!(snapshot.sessions[0].quota_account_key.is_none());

        // Remote SSH source follows observed_agy_identity recorded on switch.
        let remote_settings = Settings {
            hosts: vec![crate::models::Host {
                id: "srv".into(),
                enabled: true,
                ..Default::default()
            }],
            sources: vec![Source {
                id: "agy-remote".into(),
                provider: "antigravity".into(),
                host_id: Some("srv".into()),
                path: "/home/dev/.gemini/antigravity-cli".into(),
                agy_home_id: Some("agy-home-remote".into()),
                ..Default::default()
            }],
            accounts: settings.accounts.clone(),
            native_connections: vec![crate::account_scan::NativeConnection {
                id: "native-remote".into(),
                provider: "antigravity".into(),
                machine_id: "srv".into(),
                source_id: Some("agy-remote".into()),
                kind: "login".into(),
                status: "observed".into(),
                account_key: Some("antigravity:a".into()),
                checked_at: 10,
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut remote_snapshot = Snapshot {
            sessions: vec![LiveSession {
                id: "agy-remote-live".into(),
                source_id: "agy-remote".into(),
                provider: "antigravity".into(),
                machine_id: "srv".into(),
                phase: Phase::Working,
                ..Default::default()
            }],
            ..Default::default()
        };
        crate::accounts::record_agy_active_identity(&store, "agy-remote", Some(&id_b), 20).unwrap();
        assign_quota_accounts(&mut remote_snapshot, &remote_settings, &store);
        assert_eq!(
            remote_snapshot.sessions[0].quota_account_key.as_deref(),
            Some("antigravity:b")
        );
    }

    #[test]
    fn qoder_cli_orbit_quota_ignores_desktop_login_observation() {
        let dir = tempfile::tempdir().unwrap();
        let store = crate::store::Store::open(dir.path()).unwrap();
        let local_fingerprint = crate::models::hash("null");
        let desktop_row = crate::account_scan::NativeConnection {
            id: "desktop-status".into(),
            provider: "qoder-cn".into(),
            machine_id: "local".into(),
            machine_fingerprint: local_fingerprint.clone(),
            source_id: Some("qoder-cn-local".into()),
            source_path: "~/.qoder-cn".into(),
            config_path: "/home/dev/.qoder-cn/.qoder-app-status.json".into(),
            kind: "login".into(),
            client_kind: Some("desktop".into()),
            status: "observed".into(),
            account_key: None,
            has_credential: true,
            ..Default::default()
        };
        let cli_row = crate::account_scan::NativeConnection {
            id: "cli-login".into(),
            provider: "qoder-cn".into(),
            machine_id: "local".into(),
            machine_fingerprint: local_fingerprint,
            source_id: Some("qoder-cn-local".into()),
            source_path: "~/.qoder-cn".into(),
            config_path: "native-cli:qoder-cn:/home/dev/.qoder-cn".into(),
            kind: "login".into(),
            client_kind: Some("cli".into()),
            status: "observed".into(),
            account_key: Some("qoder-cn:acct".into()),
            has_credential: true,
            ..Default::default()
        };
        let base_settings = |connections| Settings {
            agents: vec![crate::models::AgentConfiguration {
                provider: "qoder-cn".into(),
                enabled: true,
                machine_ids: vec!["local".into()],
            }],
            sources: vec![Source {
                id: "qoder-cn-local".into(),
                provider: "qoder-cn".into(),
                path: "~/.qoder-cn".into(),
                ..Default::default()
            }],
            accounts: vec![crate::models::Account {
                id: "acct".into(),
                name: "Qoder CN 账户".into(),
                provider: "qoder-cn".into(),
                ..Default::default()
            }],
            native_connections: connections,
            ..Default::default()
        };
        let mut snapshot = Snapshot {
            sessions: vec![LiveSession {
                id: "qoder-cn-live".into(),
                source_id: "qoder-cn-local".into(),
                provider: "qoder-cn".into(),
                machine_id: "local".into(),
                phase: Phase::Working,
                ..Default::default()
            }],
            ..Default::default()
        };

        // Desktop login observation precedes CLI login observation on the same root.
        let settings = base_settings(vec![desktop_row.clone(), cli_row.clone()]);
        assign_quota_accounts(&mut snapshot, &settings, &store);
        assert_eq!(
            snapshot.sessions[0].quota_account_key.as_deref(),
            Some("qoder-cn:acct")
        );

        // Order-independent: CLI login observation precedes desktop login observation.
        let settings = base_settings(vec![cli_row.clone(), desktop_row.clone()]);
        assign_quota_accounts(&mut snapshot, &settings, &store);
        assert_eq!(
            snapshot.sessions[0].quota_account_key.as_deref(),
            Some("qoder-cn:acct")
        );

        // Orbit projection renders the Qoder CN add-on credits ring.
        let quotas = vec![QuotaSnapshot {
            provider: "qoder-cn".into(),
            account_id: "acct".into(),
            name: "Qoder CN 账户".into(),
            meters: vec![
                QuotaMeter {
                    id: "userQuota".into(),
                    label: "套餐 Credits".into(),
                    used: 0.0,
                    total: Some(0.0),
                    remaining: Some(0.0),
                    unit: "credits".into(),
                    ..Default::default()
                },
                QuotaMeter {
                    id: "addOnQuota".into(),
                    label: "加购 Credits".into(),
                    used: 81.0,
                    total: Some(800.0),
                    remaining: Some(719.0),
                    unit: "credits".into(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        }];
        let orbit = project_orbit(&snapshot, &quotas, 1_000_000);
        assert_eq!(orbit.len(), 1);
        let quota = orbit[0].quota.as_ref().expect("qoder-cn orbit quota");
        assert_eq!(quota.summary, "719/800");

        // When only the desktop login observation is active (CLI logged out), do not guess.
        let mut remembered_cli = cli_row;
        remembered_cli.status = "remembered".into();
        let settings = base_settings(vec![desktop_row, remembered_cli]);
        assign_quota_accounts(&mut snapshot, &settings, &store);
        assert!(snapshot.sessions[0].quota_account_key.is_none());
    }
    #[test]
    fn animation_identity_ignores_sessions_and_uses_effective_timing() {
        let a = project(&Snapshot::default());
        let mut b = a.clone();
        b.key = "another-session:another-turn".into();
        b.label = "Changed".into();
        assert!(same_animation(&a, &b));
        b.frame_durations_ms.clear();
        assert!(same_animation(&a, &b));
        b.frame_durations_ms = vec![100; 6];
        assert!(!same_animation(&a, &b));
        b = a.clone();
        b.row = 1;
        assert!(!same_animation(&a, &b));
    }
    #[test]
    fn timers_land_on_frame_boundaries_and_stop_for_static_states() {
        let mut state = project(&Snapshot::default());
        for durations in [
            vec![280, 110, 110, 140, 140, 320],
            vec![0; 6],
            vec![u64::MAX; 6],
            vec![7, 11],
        ] {
            state.frame_durations_ms = durations;
            for elapsed in 0..2200 {
                let delay = next_frame_delay(&state, elapsed, false).unwrap();
                assert!(delay > 0);
                assert_eq!(
                    frame(&state, elapsed, false),
                    frame(&state, elapsed + delay - 1, false)
                );
                assert_ne!(
                    frame(&state, elapsed, false),
                    frame(&state, elapsed + delay, false)
                );
            }
        }
        assert_eq!(next_frame_delay(&state, 20, true), None);
        state.frames = 1;
        assert_eq!(next_frame_delay(&state, 20, false), None);
    }
    #[test]
    fn attention_priority_and_unknown_are_not_working() {
        let mut snapshot = Snapshot {
            sessions: vec![
                Phase::Working,
                Phase::Complete,
                Phase::Failed,
                Phase::NeedsInput,
            ]
            .into_iter()
            .enumerate()
            .map(|(i, phase)| LiveSession {
                id: i.to_string(),
                source: "fixture".into(),
                phase,
                updated_at: 100,
                ..LiveSession::default()
            })
            .collect(),
            unavailable: false,
            ..Snapshot::default()
        };
        assert_eq!(project(&snapshot).behavior, "attention");
        snapshot.sessions.pop();
        assert_eq!(project(&snapshot).behavior, "blocked");
        snapshot.sessions.pop();
        assert_eq!(project(&snapshot).behavior, "running");
        snapshot.unavailable = true;
        assert_eq!(project(&snapshot).behavior, "running");
        snapshot.sessions.clear();
        assert_eq!(project(&snapshot).behavior, "unknown");
    }
    #[test]
    fn frames_follow_shared_durations_and_preserve_the_selected_state() {
        let idle = project(&Snapshot::default());
        let idle_cadence: Vec<_> = [0, 279, 280, 389, 390, 500, 640, 780, 1099, 1100]
            .into_iter()
            .map(|ms| frame(&idle, ms, false))
            .collect();
        assert_eq!(idle_cadence, [0, 0, 1, 1, 2, 3, 4, 5, 5, 0]);
        for phase in [
            Phase::Working,
            Phase::Thinking,
            Phase::Tool,
            Phase::Complete,
            Phase::Interrupted,
            Phase::Unknown,
            Phase::NeedsInput,
            Phase::Failed,
        ] {
            let state = project(&Snapshot {
                sessions: vec![LiveSession {
                    id: "s".into(),
                    source: "local".into(),
                    phase,
                    updated_at: 1,
                    ..LiveSession::default()
                }],
                unavailable: false,
                ..Snapshot::default()
            });
            assert_eq!(frame(&state, 0, true), u32::from(state.row) * 8);
            assert_eq!(frame(&state, 999999, true), frame(&state, 0, true));
            assert_eq!(state.frame_ms, idle.frame_ms);
            let cycle: u64 = state.frame_durations_ms.iter().sum();
            for repeat in 0..8 {
                let mut start = cycle * repeat;
                for (index, duration) in state.frame_durations_ms.iter().enumerate() {
                    let expected = u32::from(state.row) * 8 + index as u32;
                    assert_eq!(frame(&state, start, false), expected);
                    assert_eq!(frame(&state, start + duration - 1, false), expected);
                    start += duration;
                }
            }
            assert_eq!(frame(&state, 100000, false) / 8, u32::from(state.row));
            for time in 0..10000 {
                assert!(frame(&state, time, false) < 72);
            }
        }
    }
    #[test]
    fn counts_cover_every_phase_without_resetting_the_chosen_animation() {
        let mut snapshot = Snapshot {
            sessions: vec![LiveSession {
                id: "waiting".into(),
                turn_id: "turn".into(),
                phase: Phase::NeedsInput,
                updated_at: 1,
                ..Default::default()
            }],
            ..Default::default()
        };
        let first = project(&snapshot);
        for (index, phase) in [
            Phase::Working,
            Phase::Working,
            Phase::Thinking,
            Phase::Tool,
            Phase::Failed,
            Phase::Complete,
            Phase::Interrupted,
            Phase::Unknown,
        ]
        .into_iter()
        .enumerate()
        {
            snapshot.sessions.push(LiveSession {
                id: index.to_string(),
                phase,
                updated_at: 100,
                ..Default::default()
            });
        }
        let many = project(&snapshot);
        assert_eq!(many.key, first.key);
        assert_eq!(many.active_count, 5);
        assert_eq!(many.phase_counts["working"], 2);
        assert_eq!(many.phase_counts["failed"], 1);
        assert_eq!(
            many.label,
            "等待1 · 失败1\n工作2 · 思考1\n工具1 · 完成1\n中断1 · 待定1"
        );
        assert_eq!(height(&many), 222.0);
        let en = project_localized(&snapshot, None, None, "en");
        assert_eq!(en.key, many.key);
        assert_eq!(
            en.label,
            "Waiting 1\nFailed 1\nWorking 2\nThinking 1\nTool 1\nDone 1\nInterrupted 1\nPending 1"
        );
        assert_eq!(snapshot.summary_in("en"), en.label.replace('\n', " · "));
        snapshot.unavailable = true;
        assert_eq!(project(&snapshot).key, first.key);
        assert!(project(&snapshot).label.ends_with("部分状态不可用"));
        assert!(
            snapshot
                .summary_in("en")
                .ends_with(" · Some status unavailable")
        );
        assert!(
            project_localized(&snapshot, None, None, "en")
                .label
                .ends_with("\nSome status unavailable")
        );
        snapshot.sessions.retain(|s| s.phase == Phase::Interrupted);
        assert_eq!(project(&snapshot).row, 0);
        assert_eq!(
            project(&snapshot).frame_durations_ms,
            PET_FRAME_DURATIONS[0]
        );
        assert_eq!(project(&snapshot).active_count, 0);
        assert_eq!(normalized_scale(f64::NAN), 1.0);
        assert_eq!(normalized_scale(0.0), 0.5);
        assert_eq!(normalized_scale(3.0), 2.0);
    }

    #[test]
    fn legacy_and_invalid_duration_arrays_use_safe_fallbacks() {
        let mut state = project(&Snapshot::default());
        state.frame_durations_ms.clear();
        assert_eq!(frame(&state, 279, false), 0);
        assert_eq!(frame(&state, 280, false), 1);
        state.frame_durations_ms = vec![0; 6];
        assert_eq!(frame(&state, 100, false), 1);
        state.frame_durations_ms = vec![u64::MAX; 6];
        assert_eq!(frame(&state, 100, false), 1);
        state.row = 9;
        state.frames = 0;
        state.frame_ms = 0;
        state.frame_durations_ms.clear();
        assert_eq!(frame(&state, 100, false), 72);
    }

    #[test]
    fn orbit_slots_stay_within_expanded_canvas_bounds() {
        let idle = project(&Snapshot::default());
        assert_eq!(canvas_size(&idle, false), (144.0, 168.0));
        assert_eq!(canvas_size(&idle, true), (232.0, 212.0));
        assert!(orbit_slots(0).is_empty());
        let (width, _) = canvas_size(&idle, true);
        let half = ORBIT_NODE_SIZE / 2.0;
        let halo_margin = 6.0;
        for count in 1..=ORBIT_MAX_SLOTS {
            let slots = orbit_slots(count);
            assert_eq!(slots.len(), count);
            for slot in slots {
                assert!(
                    slot.cx - half >= halo_margin && slot.cx + half <= width - halo_margin,
                    "slot x out of safe horizontal bounds for count={count}: {:?}",
                    slot
                );
                assert!(
                    slot.cy - half >= halo_margin,
                    "slot y out of safe top bounds for count={count}: {:?}",
                    slot
                );
            }
        }
    }

    #[test]
    fn orbit_shows_credit_balances_without_percentages() {
        let meter = |id: &str, label: &str, used, total, remaining| QuotaMeter {
            id: id.into(),
            label: label.into(),
            unit: "credits".into(),
            used,
            total,
            remaining,
            ..Default::default()
        };
        let mut quota = QuotaSnapshot {
            provider: "qoder-cn".into(),
            meters: vec![
                meter("userQuota", "Plan", 21.5, Some(50.0), Some(28.5)),
                meter("addOnQuota", "Add-on", 0.0, Some(25.0), Some(25.0)),
            ],
            ..Default::default()
        };
        let pet = project_orbit_quota(&quota, 0).unwrap();
        assert!(matches!(pet.ring, Ring::Duo { .. }));
        assert_eq!(pet.credits[0].label, "Add-on");
        assert_eq!(pet.credits[1].label, "Plan");
        assert_eq!(pet.summary, "25/25 · 28.50/50");
        quota.meters[0] = meter("userQuota", "Plan", 0.0, Some(0.0), Some(0.0));
        let pet = project_orbit_quota(&quota, 0).unwrap();
        assert!(matches!(pet.ring, Ring::Single { top } if top.remaining == 100.0));
        assert_eq!(pet.credits.len(), 1);
        assert_eq!(
            pet.summary, "25/25",
            "No 0/0 subscription in the pet's quota details"
        );
        quota.meters[1] = meter("addOnQuota", "Add-on", 25.0, Some(25.0), Some(0.0));
        assert_eq!(project_orbit_quota(&quota, 0).unwrap().summary, "0/25");
        quota.meters[1] = meter("addOnQuota", "Add-on", 0.0, Some(0.0), Some(0.0));
        assert!(project_orbit_quota(&quota, 0).is_none());

        quota.provider = "kiro".into();
        quota.meters = vec![meter("plan", "Plan", 2.5, Some(50.0), None)];
        assert_eq!(project_orbit_quota(&quota, 0).unwrap().summary, "47.50/50");
        quota.meters[0].total = None;
        quota.meters[0].remaining = Some(7.0);
        assert_eq!(project_orbit_quota(&quota, 0).unwrap().summary, "7");
    }

    #[test]
    fn orbit_groups_active_agents_matches_source_quota_and_folds_overflow() {
        use crate::models::QuotaWindow;
        let now = 1_000_000;
        let quotas = vec![
            QuotaSnapshot {
                provider: "codex".into(),
                account_id: "acct-a".into(),
                name: "Codex A".into(),
                windows: vec![QuotaWindow {
                    name: "5h".into(),
                    used_percent: 10.0,
                    window_minutes: Some(FIVE_HOURS),
                    resets_at: Some(now + 3600),
                    ..Default::default()
                }],
                ..Default::default()
            },
            QuotaSnapshot {
                provider: "codex".into(),
                account_id: "acct-b".into(),
                name: "Codex B".into(),
                windows: vec![
                    QuotaWindow {
                        name: "5h".into(),
                        used_percent: 35.0,
                        window_minutes: Some(FIVE_HOURS),
                        resets_at: Some(now + 7200),
                        ..Default::default()
                    },
                    QuotaWindow {
                        name: "7d".into(),
                        used_percent: 42.0,
                        window_minutes: Some(WEEK),
                        resets_at: None,
                        ..Default::default()
                    },
                ],
                ..Default::default()
            },
        ];
        let snapshot = Snapshot {
            sessions: vec![
                LiveSession {
                    id: "1".into(),
                    provider: "claude".into(),
                    phase: Phase::Working,
                    updated_at: 100,
                    ..Default::default()
                },
                LiveSession {
                    id: "2".into(),
                    provider: "codex".into(),
                    source_id: "src-codex-b".into(),
                    quota_account_key: Some("codex:acct-b".into()),
                    phase: Phase::Thinking,
                    updated_at: 101,
                    ..Default::default()
                },
                LiveSession {
                    id: "3".into(),
                    provider: "chatgpt-work".into(),
                    phase: Phase::NeedsInput,
                    updated_at: 102,
                    ..Default::default()
                },
                LiveSession {
                    id: "4".into(),
                    provider: "cursor".into(),
                    phase: Phase::Complete,
                    updated_at: 103,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        let orbit = project_orbit(&snapshot, &quotas, now);
        assert_eq!(
            orbit.len(),
            2,
            "complete sessions excluded; aliases grouped"
        );
        assert_eq!(orbit[0].provider, "codex");
        assert_eq!(orbit[0].display_provider, "codex");
        assert_eq!(orbit[0].active_count, 2);
        assert_eq!(orbit[0].phase, Phase::NeedsInput);
        let quota = orbit[0].quota.as_ref().expect("matched source account");
        assert_eq!(quota.account_name, "Codex B");
        assert_eq!(quota.summary, "5h 65% (2h) · 7d 58%");
        assert_eq!(orbit[1].provider, "claude");
        assert!(orbit[1].quota.is_none());

        // Overflow folding past 7 running agents.
        let many_providers = [
            "codex",
            "claude",
            "antigravity",
            "cursor",
            "opencode",
            "kimi",
            "qoder",
            "grok",
            "pi",
        ];
        let many = Snapshot {
            sessions: many_providers
                .iter()
                .enumerate()
                .map(|(i, p)| LiveSession {
                    id: format!("s-{i}"),
                    provider: (*p).into(),
                    phase: if *p == "pi" {
                        Phase::NeedsInput
                    } else {
                        Phase::Working
                    },
                    updated_at: 100 + i as u64,
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        };
        let folded = project_orbit(&many, &[], now);
        assert_eq!(folded.len(), ORBIT_MAX_SLOTS);
        let tail = folded.last().unwrap();
        assert_eq!(tail.provider, ORBIT_OVERFLOW_PROVIDER);
        assert_eq!(tail.overflow_providers.len(), 3);
        assert_eq!(tail.active_count, 3);
        assert_eq!(tail.phase, Phase::NeedsInput);
    }

    #[test]
    fn dual_row_working_cycles_primary_then_alt_row_seamlessly() {
        let state = PetState {
            behavior: "running".into(),
            label: "进行中".into(),
            row: 1,
            frames: 2,
            frame_ms: 100,
            frame_durations_ms: vec![100, 200],
            key: "s1:t1:running".into(),
            active_count: 1,
            phase_counts: BTreeMap::new(),
            columns: None,
            alt_row: Some(2),
            alt_frames: Some(2),
            alt_frame_durations_ms: vec![150, 250],
            extra_rows: Vec::new(),
            skill_name: Some("盖亚能量炮 / 恐龙克星".into()),
            vfx: None,
            alt_vfx: None,
        };
        assert_eq!(frame(&state, 0, false), 8);
        assert_eq!(frame(&state, 99, false), 8);
        assert_eq!(frame(&state, 100, false), 9);
        assert_eq!(frame(&state, 299, false), 9);
        assert_eq!(frame(&state, 300, false), 16);
        assert_eq!(frame(&state, 449, false), 16);
        assert_eq!(frame(&state, 450, false), 17);
        assert_eq!(frame(&state, 699, false), 17);
        assert_eq!(frame(&state, 700, false), 8);
        assert_eq!(next_frame_delay(&state, 350, false), Some(100));
        assert_eq!(frame(&state, 450, true), 8);
        assert_eq!(next_frame_delay(&state, 350, true), None);
    }

    #[test]
    fn multi_row_working_cycles_arbitrary_number_of_rows_seamlessly() {
        let state = PetState {
            behavior: "running".into(),
            label: "进行中".into(),
            row: 1,
            frames: 2,
            frame_ms: 100,
            frame_durations_ms: vec![100, 100],
            key: "s1:t1:running".into(),
            active_count: 1,
            phase_counts: BTreeMap::new(),
            columns: None,
            alt_row: Some(2),
            alt_frames: Some(2),
            alt_frame_durations_ms: vec![120, 130],
            extra_rows: vec![
                PetAnimationRow {
                    row: 2,
                    frames: 2,
                    frame_durations_ms: vec![120, 130],
                },
                PetAnimationRow {
                    row: 9,
                    frames: 2,
                    frame_durations_ms: vec![150, 150],
                },
                PetAnimationRow {
                    row: 10,
                    frames: 1,
                    frame_durations_ms: vec![200],
                },
            ],
            skill_name: Some("技能1 / 技能2 / 技能3 / 技能4".into()),
            vfx: None,
            alt_vfx: None,
        };
        // Row 1 (0..200) -> Row 2 (200..450) -> Row 9 (450..750) -> Row 10 (750..950) -> wrap
        assert_eq!(frame(&state, 0, false), 8);
        assert_eq!(frame(&state, 150, false), 9);
        assert_eq!(frame(&state, 200, false), 16);
        assert_eq!(frame(&state, 320, false), 17);
        assert_eq!(frame(&state, 450, false), 72); // row 9 * 8 + 0
        assert_eq!(frame(&state, 600, false), 73); // row 9 * 8 + 1
        assert_eq!(frame(&state, 750, false), 80); // row 10 * 8 + 0
        assert_eq!(frame(&state, 950, false), 8);
        assert_eq!(next_frame_delay(&state, 500, false), Some(100));
        assert_eq!(frame(&state, 750, true), 8);
    }
}
