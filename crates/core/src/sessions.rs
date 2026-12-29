//! Shared local/SSH lifecycle monitoring. Each SSH machine has an independent bounded worker.
use crate::{
    models::{Settings, Source},
    session_events::{self, Activity, Event},
    session_hooks,
    store::expand,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::mpsc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Working,
    Thinking,
    Tool,
    Complete,
    Interrupted,
    #[default]
    Unknown,
    NeedsInput,
    Failed,
}
impl Phase {
    pub fn active(self) -> bool {
        matches!(
            self,
            Self::Working | Self::Thinking | Self::Tool | Self::NeedsInput
        )
    }
    pub fn terminal(self) -> bool {
        matches!(self, Self::Complete | Self::Interrupted | Self::Failed)
    }
    pub fn priority(self) -> u8 {
        match self {
            Self::NeedsInput => 0,
            Self::Failed => 1,
            Self::Working | Self::Thinking | Self::Tool => 2,
            Self::Complete | Self::Interrupted => 3,
            Self::Unknown => 4,
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::Working => "进行中",
            Self::Thinking => "思考中",
            Self::Tool => "执行工具",
            Self::Complete => "已完成",
            Self::Interrupted => "已中断",
            Self::Unknown => "状态待确认",
            Self::NeedsInput => "等待输入",
            Self::Failed => "执行失败",
        }
    }
    pub fn key(self) -> &'static str {
        match self {
            Self::Working => "working",
            Self::Thinking => "thinking",
            Self::Tool => "tool",
            Self::Complete => "complete",
            Self::Interrupted => "interrupted",
            Self::Unknown => "unknown",
            Self::NeedsInput => "needsInput",
            Self::Failed => "failed",
        }
    }
}
fn is_zero(value: &u64) -> bool {
    *value == 0
}
/// A process on the session's machine. Kept out of the public local-focus contract.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[doc(hidden)]
pub struct ControlProcess {
    pub pid: u32,
    pub start: u64,
}
impl ControlProcess {
    pub(crate) fn verified(pid: u32, start: u64) -> Option<Self> {
        (pid > 0 && start > 0).then_some(Self { pid, start })
    }
}
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LiveSession {
    pub id: String,
    pub source: String,
    pub source_id: String,
    pub provider: String,
    /// Account key verified for this session's source, used by the desktop pet.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quota_account_key: Option<String>,
    pub machine_id: String,
    pub machine: String,
    pub turn_id: String,
    pub phase: Phase,
    pub updated_at: u64,
    #[serde(skip)]
    pub evidence: String,
    #[serde(skip)]
    pub background: bool,
    #[serde(skip)]
    pub event_at: u64,
    /// Stable native question IDs; internal metadata, never question text.
    #[serde(skip)]
    pub input_request: String,
    /// What the session is waiting for: `approval`, `elicitation`, `question`, `notification`,
    /// or empty when unknown or not waiting. Metadata only; lets clients avoid offering free
    /// text for a permission dialog.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub input_kind: String,
    /// Opaque state key identifying the current waiting-for-input prompt (never prompt content).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub input_state_key: Option<String>,
    #[serde(skip)]
    pub parent_id: String,
    #[serde(skip)]
    pub path: String,
    #[serde(skip)]
    pub parent_path: String,
    /// Milliseconds; the turn's elapsed time includes waiting for tools and for the user.
    #[serde(skip_serializing_if = "is_zero")]
    pub turn_started_at: u64,
    /// Milliseconds of the terminal event; absent while the turn is still running.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_ended_at: Option<u64>,
    /// Working directory recorded by the agent or its process. Paths only, never content.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    /// Available session title from the agent's explicit title metadata (e.g. renamed or generated title).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Tokens joined from imported history; see `session_usage`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usage: Option<crate::session_usage::SessionUsage>,
    /// Local agent process and its start time, for focusing the window that owns it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub process_start: Option<u64>,
    #[serde(skip)]
    #[doc(hidden)]
    pub control_process: Option<ControlProcess>,
    #[serde(skip)]
    #[cfg_attr(not(unix), allow(dead_code))]
    pub(crate) exact_process: bool,
    /// Native session id that the provider's history import also records.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub native_session: String,
    /// Native launcher identity, used only to select a supported session deep link.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub client: String,
    #[serde(skip)]
    pub codex_model_provider: String,
    /// Native ids of this session and of merged child sessions.
    #[serde(skip)]
    pub member_sessions: Vec<String>,
    /// Keep each member's source when a parent and its workers are configured separately.
    #[serde(skip)]
    pub usage_members: Vec<crate::session_usage::UsageMember>,
    #[serde(skip_serializing_if = "is_zero")]
    pub subagent_count: u64,
    /// Transcript files of this session (log evidence), for prompt history import.
    #[serde(skip)]
    pub log_paths: Vec<String>,
    /// Settled for at least 90 seconds. It still takes part in deduplication,
    /// so a stale record of the same session cannot outlive the settlement.
    #[serde(skip)]
    pub expired: bool,
}
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SourceHealth {
    pub source_id: String,
    pub provider: String,
    pub machine_id: String,
    pub state: String,
    pub error: Option<String>,
    pub checked_at: u64,
    pub hooks: Option<String>,
    /// Encrypted IDE storage exposes app activity, not conversation counts.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub process_running: Option<bool>,
}
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Snapshot {
    pub sessions: Vec<LiveSession>,
    /// Terminal sessions past the 90s UI cutoff that are still observed on a healthy source.
    /// Hidden from serialized `sessions` (UI/pet/webhooks), but passed to channel/interaction
    /// observers so live idle terminals keep fresh `observed_at`.
    #[serde(skip)]
    pub settled_sessions: Vec<LiveSession>,
    pub unavailable: bool,
    pub sources: Vec<SourceHealth>,
}
impl Snapshot {
    pub fn selected(&self) -> Option<&LiveSession> {
        self.sessions
            .iter()
            .min_by_key(|s| (s.phase.priority(), std::cmp::Reverse(s.updated_at)))
    }
    pub fn phase(&self) -> Option<Phase> {
        self.selected().map(|s| s.phase)
    }
    pub fn active_count(&self) -> usize {
        self.sessions.iter().filter(|s| s.phase.active()).count()
    }
    pub fn phase_counts(&self) -> std::collections::BTreeMap<String, usize> {
        let mut counts = std::collections::BTreeMap::new();
        for session in &self.sessions {
            *counts.entry(session.phase.key().into()).or_default() += 1;
        }
        counts
    }
    pub fn count_labels(&self) -> Vec<String> {
        self.count_labels_in("zh-CN")
    }
    pub(crate) fn count_labels_in(&self, language: &str) -> Vec<String> {
        let counts = self.phase_counts();
        [
            ("needsInput", "等待"),
            ("failed", "失败"),
            ("working", "工作"),
            ("thinking", "思考"),
            ("tool", "工具"),
            ("complete", "完成"),
            ("interrupted", "中断"),
            ("unknown", "待定"),
        ]
        .into_iter()
        .filter_map(|(key, label)| {
            counts.get(key).map(|count| {
                let number = if *count > 99 {
                    "99+".into()
                } else {
                    count.to_string()
                };
                let text = crate::localization::label(language, label);
                if language == "en" {
                    format!("{text} {number}")
                } else {
                    format!("{text}{number}")
                }
            })
        })
        .collect()
    }
    pub fn summary(&self) -> String {
        self.summary_in("zh-CN")
    }
    pub fn summary_in(&self, language: &str) -> String {
        let label = |text| crate::localization::label(language, text);
        let text = match self.phase() {
            Some(_) if self.sessions.len() > 1 => self.count_labels_in(language).join(" · "),
            Some(p) => label(p.label()).into(),
            None => label("无活跃会话").into(),
        };
        if self.unavailable {
            label("{0} · 部分状态不可用").replace("{0}", &text)
        } else {
            text
        }
    }
    fn finish(&mut self) {
        self.sessions.append(&mut self.settled_sessions);
        let paths: HashMap<_, _> = self
            .sessions
            .iter()
            .map(|s| {
                (
                    (
                        s.machine_id.clone(),
                        s.provider.clone(),
                        PathBuf::from(&s.path),
                    ),
                    s.id.clone(),
                )
            })
            .collect();
        for session in &mut self.sessions {
            if session.parent_id.is_empty() && !session.parent_path.is_empty() {
                let path = Path::new(&session.parent_path);
                let path = if path.is_absolute() {
                    path.to_path_buf()
                } else {
                    Path::new(&session.path)
                        .parent()
                        .unwrap_or(Path::new(""))
                        .join(path)
                };
                let mut normalized = PathBuf::new();
                for part in path.components() {
                    match part {
                        std::path::Component::ParentDir => {
                            normalized.pop();
                        }
                        std::path::Component::CurDir => {}
                        _ => normalized.push(part.as_os_str()),
                    }
                }
                if let Some(id) = paths.get(&(
                    session.machine_id.clone(),
                    session.provider.clone(),
                    normalized,
                )) {
                    session.parent_id = id.clone();
                }
            }
        }
        // CodeBuddy's child transcript uses a fresh session UUID, while its
        // hooks use parent UUID + agent ID. The native subagents directory and
        // an independently discovered parent transcript prove that alias.
        let aliases: HashMap<_, _> = self
            .sessions
            .iter()
            .filter_map(|s| {
                if s.provider != "codebuddy" || s.parent_id.is_empty() {
                    return None;
                }
                let path = Path::new(&s.path);
                codebuddy_parent_path(path)?;
                let parent = path.parent()?.parent()?.file_name()?.to_str()?;
                let agent = path.file_stem()?.to_str()?;
                if crate::models::hash(&format!("{}:codebuddy:{parent}", s.machine_id))
                    != s.parent_id
                {
                    return None;
                }
                Some((
                    crate::models::hash(&format!("{}:codebuddy:{parent}:{agent}", s.machine_id)),
                    s.id.clone(),
                ))
            })
            .collect();
        for session in &mut self.sessions {
            if session.evidence == "hook"
                && let Some(id) = aliases.get(&session.id)
            {
                session.id = id.clone();
            }
        }
        // Codex hooks carry no originator; the native log decides ChatGPT Work.
        let work: HashSet<String> = self
            .sessions
            .iter()
            .filter(|s| s.provider == "chatgpt-work")
            .map(|s| s.id.clone())
            .collect();
        // Hook and log projections of one session merge below; keep whichever recorded the workspace or title.
        let workspaces: HashMap<String, String> = self
            .sessions
            .iter()
            .filter_map(|s| s.workspace.clone().map(|w| (s.id.clone(), w)))
            .collect();
        let titles: HashMap<String, String> = self
            .sessions
            .iter()
            .filter_map(|s| s.title.clone().map(|t| (s.id.clone(), t)))
            .collect();
        let mut transcripts: HashMap<String, Vec<String>> = HashMap::new();
        let mut usage_members: HashMap<String, Vec<crate::session_usage::UsageMember>> =
            HashMap::new();
        let mut clients: HashMap<String, HashSet<String>> = HashMap::new();
        let mut model_providers: HashMap<String, HashSet<String>> = HashMap::new();
        let mut processes: HashMap<String, HashSet<(u32, Option<u64>)>> = HashMap::new();
        let mut control_processes: HashMap<String, HashSet<ControlProcess>> = HashMap::new();
        for s in &self.sessions {
            if let Some(process) = s.control_process {
                control_processes
                    .entry(s.id.clone())
                    .or_default()
                    .insert(process);
            }
            if !s.client.is_empty() {
                clients
                    .entry(s.id.clone())
                    .or_default()
                    .insert(s.client.clone());
            }
            if !s.codex_model_provider.is_empty() {
                model_providers
                    .entry(s.id.clone())
                    .or_default()
                    .insert(s.codex_model_provider.clone());
            }
            if let Some(pid) = s.pid.filter(|p| *p > 0) {
                processes
                    .entry(s.id.clone())
                    .or_default()
                    .insert((pid, s.process_start));
            }
            let members = usage_members.entry(s.id.clone()).or_default();
            // finish() also runs on the combined local/SSH snapshot. Preserve earlier scopes.
            if !s.usage_members.is_empty() {
                members.extend(s.usage_members.iter().cloned());
            } else {
                members.push(crate::session_usage::UsageMember {
                    source_id: s.source_id.clone(),
                    native_session: s.native_session.clone(),
                    log_paths: if s.evidence == "log" && !s.path.is_empty() {
                        vec![s.path.clone()]
                    } else {
                        s.log_paths.clone()
                    },
                });
            }
            if s.evidence == "log" && !s.path.is_empty() {
                transcripts
                    .entry(s.id.clone())
                    .or_default()
                    .push(s.path.clone());
            }
        }
        let mut unique: HashMap<String, LiveSession> = HashMap::new();
        for mut s in self.sessions.drain(..) {
            if s.provider == "codex" && work.contains(&s.id) {
                s.provider = "chatgpt-work".into();
            }
            unique
                .entry(s.id.clone())
                .and_modify(|old| {
                    let same_turn = !s.turn_id.is_empty() && s.turn_id == old.turn_id;
                    if s.provider == "zcode" {
                        // Stop hooks can request another model step. Only the
                        // settled turn record confirms that this turn ended.
                        let old_settled = old.evidence == "database" && old.phase.terminal();
                        let new_settled = s.evidence == "database" && s.phase.terminal();
                        if !s.turn_id.is_empty() && s.turn_id == old.turn_id {
                            if old_settled && !new_settled {
                                return;
                            }
                            if new_settled && !old_settled {
                                *old = s.clone();
                                return;
                            }
                        }
                        // A new turn and the previous settlement may share the
                        // same second; retain their native millisecond ordering.
                        if s.event_at > 0 && old.event_at > 0 && s.event_at != old.event_at {
                            if s.event_at > old.event_at {
                                *old = s.clone();
                            }
                            return;
                        }
                    }
                    let old_hook = old.evidence == "hook" && old.phase != Phase::Unknown;
                    let new_hook = s.evidence == "hook" && s.phase != Phase::Unknown;
                    if s.provider == "codebuddy" {
                        // CodeBuddy's generic Stop also fires after a native
                        // cancellation/error. It cannot turn that outcome into
                        // success; a later user prompt can start a new turn.
                        if old.evidence == "log"
                            && matches!(old.phase, Phase::Interrupted | Phase::Failed)
                            && new_hook
                            && s.phase == Phase::Complete
                            && (same_turn || s.turn_started_at <= old.event_at)
                        {
                            return;
                        }
                        if s.evidence == "log"
                            && matches!(s.phase, Phase::Interrupted | Phase::Failed)
                            && old_hook
                            && old.phase == Phase::Complete
                            && (same_turn || old.turn_started_at <= s.event_at)
                        {
                            *old = s.clone();
                            return;
                        }
                    }
                    if s.provider == "antigravity" {
                        // AGY does not emit a Stop hook on manual cancel, and on a fatal error
                        // while a background step is running it emits Stop(failed=true, fullyIdle=false).
                        // Let an explicit DB ERROR/USER_CANCELED override a stale hook of the same turn,
                        // while inheriting the hook's turn identity so channel state_key stays stable.
                        let agy_settled = |db: &LiveSession, hook: &LiveSession| {
                            db.evidence == "database"
                                && matches!(db.phase, Phase::Interrupted | Phase::Failed)
                                && hook.evidence == "hook"
                                && hook.phase != Phase::NeedsInput
                                && hook.phase != db.phase
                                && (!hook.phase.terminal() || hook.event_at <= db.event_at)
                                && hook.turn_started_at <= db.event_at.saturating_add(2_000)
                        };
                        // When hook and DB report the same terminal outcome for the same turn,
                        // keep the hook consistently so WAL mtime bumps do not flip turn_id.
                        let agy_same_terminal = |hook: &LiveSession, db: &LiveSession| {
                            hook.evidence == "hook"
                                && db.evidence == "database"
                                && hook.phase.terminal()
                                && hook.phase == db.phase
                                && hook.turn_started_at <= db.event_at.saturating_add(2_000)
                                && db.event_at <= hook.event_at.saturating_add(5_000)
                        };
                        if agy_settled(old, &s) {
                            if !s.phase.terminal() && !s.turn_id.is_empty() {
                                old.turn_id.clone_from(&s.turn_id);
                                if s.turn_started_at > 0 {
                                    old.turn_started_at = s.turn_started_at;
                                }
                            }
                            return;
                        }
                        if agy_settled(&s, old) {
                            let mut settled = s.clone();
                            if !old.phase.terminal() && !old.turn_id.is_empty() {
                                settled.turn_id.clone_from(&old.turn_id);
                                if old.turn_started_at > 0 {
                                    settled.turn_started_at = old.turn_started_at;
                                }
                            }
                            *old = settled;
                            return;
                        }
                        if agy_same_terminal(old, &s) {
                            return;
                        }
                        if agy_same_terminal(&s, old) {
                            *old = s.clone();
                            return;
                        }
                    }
                    // A parallel transcript update does not answer a native
                    // database or hook permission request.
                    if matches!(old.evidence.as_str(), "database" | "hook")
                        && old.phase == Phase::NeedsInput
                        && s.phase.active()
                        && (same_turn || s.turn_started_at <= old.event_at)
                    {
                        return;
                    }
                    if matches!(s.evidence.as_str(), "database" | "hook")
                        && s.phase == Phase::NeedsInput
                        && old.phase.active()
                        && (same_turn || old.turn_started_at <= s.event_at)
                    {
                        *old = s.clone();
                        return;
                    }
                    if old_hook
                        && (same_turn || s.turn_started_at <= old.event_at)
                        && (s.phase == Phase::Unknown
                            || (old.background && s.phase == Phase::Complete))
                    {
                        return;
                    }
                    if new_hook
                        && (same_turn || old.turn_started_at <= s.event_at)
                        && (old.phase == Phase::Unknown
                            || (s.background && old.phase == Phase::Complete))
                    {
                        *old = s.clone();
                        return;
                    }
                    // Native millisecond time orders turns across all providers.
                    // File maintenance times and display priority cannot revive
                    // an old completion or hide the next prompt in that second.
                    if s.event_at > 0 && old.event_at > 0 && s.event_at != old.event_at {
                        if s.event_at > old.event_at {
                            *old = s.clone();
                        }
                        return;
                    }
                    if s.updated_at > old.updated_at
                        || (s.updated_at == old.updated_at
                            && (s.phase.priority() < old.phase.priority()
                                || (new_hook && s.phase.priority() == old.phase.priority())))
                    {
                        *old = s.clone();
                    }
                })
                .or_insert(s);
        }
        for session in unique.values_mut() {
            if session.workspace.is_none() {
                session.workspace = workspaces.get(&session.id).cloned();
            }
            if session.title.is_none() {
                session.title = titles.get(&session.id).cloned();
            }
            // Lifecycle evidence can win without carrying the log's desktop identity or
            // process association. Preserve only unambiguous metadata of this same session.
            if session.client.is_empty()
                && let Some(values) = clients.remove(&session.id)
                && values.len() == 1
            {
                session.client = values.into_iter().next().unwrap();
            }
            if session.codex_model_provider.is_empty()
                && let Some(values) = model_providers.remove(&session.id)
                && values.len() == 1
            {
                session.codex_model_provider = values.into_iter().next().unwrap();
            }
            if session.pid.is_none()
                && let Some(values) = processes.remove(&session.id)
                && values.len() == 1
            {
                (session.pid, session.process_start) = values
                    .into_iter()
                    .next()
                    .map(|(pid, start)| (Some(pid), start))
                    .unwrap();
            }
            session.log_paths = transcripts.remove(&session.id).unwrap_or_default();
            if session.control_process.is_none()
                && let Some(values) = control_processes.remove(&session.id)
                && values.len() == 1
            {
                session.control_process = values.into_iter().next();
            }
            session.usage_members = usage_members.remove(&session.id).unwrap_or_default();
        }
        let mut roots: HashMap<String, Vec<LiveSession>> = HashMap::new();
        for session in unique.values() {
            let mut root = session;
            let mut seen = HashSet::new();
            while !root.parent_id.is_empty() && seen.insert(root.id.clone()) {
                let Some(parent) = unique.get(&root.parent_id) else {
                    break;
                };
                root = parent;
            }
            // A cycle is not evidence of a root. Standalone Codex workers do
            // not establish that their parent is a visible CLI/editor session.
            if seen.contains(&root.id) {
                root = session;
            }
            if matches!(session.provider.as_str(), "codex" | "chatgpt-work")
                && !root.parent_id.is_empty()
            {
                continue;
            }
            roots
                .entry(root.id.clone())
                .or_default()
                .push(session.clone());
        }
        self.sessions = roots
            .into_iter()
            .map(|(id, members)| {
                let mut main = unique[&id].clone();
                for member in &members {
                    if member.id != id {
                        main.usage_members
                            .extend(member.usage_members.iter().cloned());
                    }
                    if !member.native_session.is_empty()
                        && !main.member_sessions.contains(&member.native_session)
                    {
                        main.member_sessions.push(member.native_session.clone());
                    }
                    for path in &member.log_paths {
                        if !main.log_paths.contains(path) {
                            main.log_paths.push(path.clone());
                        }
                    }
                }
                if !main.native_session.is_empty()
                    && !main.member_sessions.contains(&main.native_session)
                {
                    main.member_sessions.insert(0, main.native_session.clone());
                }
                main.usage_members.sort();
                main.usage_members.dedup();
                main.subagent_count = main.member_sessions.len().saturating_sub(1) as u64;
                let active = members
                    .iter()
                    .filter(|s| s.id != id && s.phase.active())
                    .min_by_key(|s| (s.phase.priority(), std::cmp::Reverse(s.event_at)));
                if let Some(child) = active {
                    if child.phase == Phase::NeedsInput
                        || (main.phase != Phase::NeedsInput && main.phase != Phase::Failed)
                    {
                        main.phase = child.phase;
                    }
                    main.updated_at = main.updated_at.max(child.updated_at);
                    main.event_at = main.event_at.max(child.event_at);
                    main.background = true;
                }
                main
            })
            // A settled record is moved out of visible sessions only after it had
            // the chance to supersede an older active record of the same session
            // (e.g. a Claude SessionEnd hook versus a transcript without a process).
            // Retain expired terminal rows in `settled_sessions` so channel and
            // interaction observers can keep `observed_at` fresh while the terminal
            // process stays alive.
            .collect::<Vec<_>>();
        let (settled, visible): (Vec<_>, Vec<_>) = self
            .sessions
            .drain(..)
            .partition(|s| s.expired && s.phase.terminal());
        self.sessions = visible;
        self.settled_sessions = settled;
        self.sessions.sort_by_key(|s| {
            (
                s.phase.priority(),
                std::cmp::Reverse(s.updated_at),
                s.id.clone(),
            )
        });
        self.settled_sessions
            .sort_by_key(|s| (std::cmp::Reverse(s.updated_at), s.id.clone()));
        self.unavailable |= self.sources.iter().any(|s| s.state != "healthy");
    }
}
#[derive(Default, Deserialize, Clone)]
#[serde(default, rename_all = "camelCase")]
struct FileBatch {
    key: String,
    identity: String,
    signature: String,
    anchor: String,
    size: u64,
    offset: u64,
    modified: u64,
    activity_at: u64,
    reset: bool,
    events: Vec<Event>,
    hook: bool,
    session: String,
    steps: Option<Vec<(i64, i64, i64)>>,
    agy_termination: Option<(u64, i64)>,
    parent_session: String,
    alive: Option<bool>,
    database: bool,
    continuation: Value,
    /// Remote collectors resolve the working directory on the target machine.
    workspace: Option<String>,
    /// Remote collectors resolve an explicit session title on the target machine.
    title: Option<String>,
    #[cfg(test)]
    read_bytes: u64,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct SourceBatch {
    source_id: String,
    files: Vec<FileBatch>,
    error: Option<String>,
    process_running: Option<bool>,
    // Unchanged non-interactive transcripts skipped before the read limit.
    ignored: Vec<String>,
    // Candidates left unread by the limit.
    overflow: usize,
    claude_status: HashMap<u32, ClaudeStatus>,
    #[serde(skip)]
    delivered_approvals: HashMap<String, HashMap<String, u64>>,
}
/// Claude's live terminal state. Only a newer sample from the same process
/// and root session can settle a hook request before the tool returns.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClaudeStatus {
    pid: u32,
    session_id: String,
    kind: String,
    status: String,
    waiting_for: Option<String>,
    started_at: u64,
    status_updated_at: u64,
    #[serde(default)]
    process_start: u64,
}
impl ClaudeStatus {
    fn read(home: &Path, pid: u32) -> Option<Self> {
        let path = home.join("sessions").join(format!("{pid}.json"));
        let meta = fs::symlink_metadata(&path).ok()?;
        if !meta.is_file() || meta.len() > 8192 {
            return None;
        }
        serde_json::from_reader(File::open(path).ok()?.take(8192)).ok()
    }

    fn settled_at(&self, activity: &Activity, now: u64) -> Option<u64> {
        let root = if activity.parent_session.is_empty() {
            &activity.session
        } else {
            &activity.parent_session
        };
        (self.pid == activity.pid
            && self.session_id == *root
            && self.kind == "interactive"
            && matches!(self.status.as_str(), "busy" | "idle")
            && self.waiting_for.is_none()
            && activity.process_start > 0
            && self.started_at >= activity.process_start.saturating_mul(1000)
            && self.status_updated_at >= self.started_at
            && self.status_updated_at < now.saturating_add(1).saturating_mul(1000))
        .then_some(self.status_updated_at)
    }
}
#[derive(Default)]
struct Cursor {
    identity: String,
    signature: String,
    anchor: String,
    size: u64,
    offset: u64,
    modified: u64,
    activity: Activity,
    continuation: Value,
    non_interactive: bool,
}
// FSEvents registration/teardown can wait for its run loop. Keep both off the session lane.
struct DirectoryWatch {
    state: std::sync::Arc<std::sync::atomic::AtomicU8>, // 0 starting, 1 active, 2 failed
    stop: mpsc::Sender<()>,
    changes: mpsc::Receiver<notify::Result<notify::Event>>,
    overflow: std::sync::Arc<std::sync::atomic::AtomicBool>,
}
impl DirectoryWatch {
    fn new(path: PathBuf) -> Self {
        use notify::Watcher;
        use std::sync::{
            Arc,
            atomic::{AtomicBool, AtomicU8, Ordering},
        };
        let (tx, changes) = mpsc::sync_channel(256);
        let (stop, stopped) = mpsc::channel();
        let state = Arc::new(AtomicU8::new(0));
        let active = state.clone();
        let overflow = Arc::new(AtomicBool::new(false));
        let dropped = overflow.clone();
        let registered = overflow.clone();
        std::thread::spawn(move || {
            let watcher = if local_event_filesystem(&path) {
                notify::recommended_watcher(move |event| {
                    if tx.try_send(event).is_err() {
                        dropped.store(true, Ordering::Release);
                    }
                })
                .ok()
            } else {
                None
            };
            if let Some(mut watcher) = watcher
                && watcher
                    .watch(&path, notify::RecursiveMode::Recursive)
                    .is_ok()
            {
                active.store(1, Ordering::Release);
                registered.store(true, Ordering::Release);
                let _ = stopped.recv();
            } else {
                active.store(2, Ordering::Release);
            }
        });
        Self {
            state,
            stop,
            changes,
            overflow,
        }
    }
    fn active(&self) -> bool {
        self.state.load(std::sync::atomic::Ordering::Acquire) == 1
    }
}
impl Drop for DirectoryWatch {
    fn drop(&mut self) {
        let _ = self.stop.send(());
    }
}
struct Discovery {
    at: u64,
    real_at: Instant,
    last_full_stat: Instant,
    roots: Vec<(PathBuf, bool)>,
    paths: Vec<(PathBuf, bool, u64)>,
    error: Option<String>,
    watch: DirectoryWatch,
}
#[derive(Default)]
struct Reader {
    cursors: HashMap<String, Cursor>,
    discovery: HashMap<String, Discovery>,
    hooks: HashMap<String, (Instant, session_hooks::HookStatus)>,
    databases: HashMap<PathBuf, (String, FileBatch)>,
    native_databases: HashMap<
        String,
        (
            PathBuf,
            String,
            Vec<FileBatch>,
            crate::native_sessions::State,
        ),
    >,
    #[cfg(test)]
    database_reads: usize,
    processes: HashMap<(u32, u64), bool>,
    process_snapshot: crate::session_processes::Snapshot,
    process_contexts: HashMap<String, (String, crate::session_processes::Context)>,
    // `internal-session:{provider}:{id|cwd}` keys written by Aieyes' own spawns.
    internal: HashSet<String>,
    force_process_scan: bool,
}
fn seconds(time: SystemTime) -> u64 {
    time.duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn local_session_path(path: &Path) -> PathBuf {
    // WalkDir and watcher backends may disagree on Windows' verbatim prefix or
    // symlink/relative components. Use one identity for discovery and events.
    path.ancestors()
        .find_map(|parent| {
            dunce::canonicalize(parent).ok().map(|base| {
                let suffix = path.strip_prefix(parent).unwrap_or(Path::new(""));
                if suffix.as_os_str().is_empty() {
                    base
                } else {
                    base.join(suffix)
                }
            })
        })
        .unwrap_or_else(|| dunce::simplified(path).to_owned())
}
fn normalized_source(s: &Source) -> Source {
    let mut s = s.clone();
    if s.path.trim().is_empty() {
        s.path = crate::contracts::provider(&s.provider)
            .map(|p| p.default_path)
            .unwrap_or("")
            .into();
    }
    s
}
fn wire_source(s: &Source) -> Value {
    json!({"id":s.id,"name":s.name,"provider":s.provider,"path":s.path,"hostId":s.host_id})
}
/// Creation sources that are never monitored. A transcript without a source
/// stays a candidate: its metadata may not have been read yet, and sessions
/// with no signal at all are counted as `unknown`.
fn non_interactive(provider: &str, activity: &Activity) -> bool {
    matches!(
        session_events::classify(provider, activity),
        session_events::INTERNAL | session_events::HEADLESS
    )
}
/// kv key marking a session Aieyes ran itself (quota or login checks).
pub fn internal_session_key(provider: &str, session: &str) -> String {
    format!("internal-session:{provider}:{session}")
}
impl Reader {
    fn manifest(&self) -> Value {
        Value::Object(self.cursors.iter().map(|(p,c)|(p.clone(),json!({"identity":c.identity,"signature":c.signature,"anchor":c.anchor,"size":c.size,"offset":c.offset,"modified":c.modified,"pid":c.activity.pid,"processStart":c.activity.process_start,"session":c.activity.session,"at":c.activity.at,"turnStartedAt":c.activity.turn_started_at(),"phase":c.activity.phase,"continuation":c.continuation,"nonInteractive":c.non_interactive}))).collect())
    }
    fn consume(
        &mut self,
        source: &Source,
        batch: SourceBatch,
        now: u64,
        remote_now: u64,
        machine: &str,
        hook_state: Option<String>,
    ) -> Snapshot {
        let mut out = Snapshot::default();
        let evidence = if source.host_id.is_none() {
            let candidates: Vec<_> = batch
                .files
                .iter()
                .filter(|f| !f.hook)
                .map(|f| {
                    let mut activity = if f.reset {
                        Activity::default()
                    } else {
                        self.cursors
                            .get(&f.key)
                            .map(|c| c.activity.clone())
                            .unwrap_or_default()
                    };
                    for event in &f.events {
                        activity.apply_log(&source.provider, event.clone());
                    }
                    let context = self
                        .process_contexts
                        .entry(f.key.clone())
                        .or_insert_with(|| {
                            (
                                f.identity.clone(),
                                crate::session_processes::context(
                                    &source.provider,
                                    &f.key,
                                    &activity.session,
                                ),
                            )
                        });
                    if context.0 != f.identity || f.reset {
                        *context = (
                            f.identity.clone(),
                            crate::session_processes::context(
                                &source.provider,
                                &f.key,
                                &activity.session,
                            ),
                        );
                    }
                    (f.key.clone(), context.1.clone(), activity)
                })
                .collect();
            self.process_snapshot
                .associate(&source.provider, &candidates)
        } else {
            HashMap::new()
        };
        let mut excluded = HashSet::new();
        let exclusion = |session: &str| {
            crate::models::hash(&format!(
                "{}:{}:{session}",
                source.host_id.as_deref().unwrap_or("local"),
                source.provider
            ))
        };
        // Skipped transcripts still suppress legacy hook duplicates of their sessions.
        if source.provider != "codex" {
            excluded.extend(
                batch
                    .ignored
                    .iter()
                    .filter_map(|key| self.cursors.get(key))
                    .map(|c| exclusion(&c.activity.session)),
            );
        }
        // Read slots spent on newly classified transcripts are free on the next poll.
        let mut classified = 0;
        let mut local_claude_status = HashMap::new();
        for f in batch.files {
            if f.hook && hook_state.as_deref() == Some("disabled") {
                continue;
            }
            if source.provider == "zcode" && f.hook && hook_state.as_deref() != Some("installed") {
                continue;
            }
            let cursor = self.cursors.entry(f.key.clone()).or_default();
            let prior = (
                cursor.activity.session.clone(),
                cursor.activity.classification,
            );
            if f.reset {
                cursor.activity = Activity::default();
            }
            if cursor.activity.session.is_empty() {
                cursor.activity.session =
                    if matches!(source.provider.as_str(), "kimi" | "grok" | "copilot") {
                        crate::native_agents::session_id(Path::new(&f.key))
                    } else {
                        Path::new(&f.key)
                            .file_stem()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .into_owned()
                    };
            }
            let database = f.database || f.steps.is_some();
            if let Some(steps) = f.steps {
                let (phase, turn) =
                    session_events::agy_steps_with_termination(&steps, f.agy_termination);
                cursor.activity.phase = phase;
                cursor.activity.turn = turn;
                cursor.activity.session = f.session;
                cursor.activity.parent_session = f.parent_session;
                cursor.activity.at = f.activity_at.saturating_mul(1000);
            }
            for mut event in f.events {
                if source.provider == "zcode" && f.hook && event.kind == "Stop" {
                    event.kind = "PostInvocation".into();
                }
                if f.hook {
                    cursor.activity.apply_hook(&source.provider, event);
                } else {
                    cursor.activity.apply_log(&source.provider, event);
                }
            }
            // Hook files have no process candidate above; their header also records the workspace.
            let workspace = if source.host_id.is_none() {
                let context = self
                    .process_contexts
                    .entry(f.key.clone())
                    .or_insert_with(|| {
                        (
                            f.identity.clone(),
                            crate::session_processes::context(
                                &source.provider,
                                &f.key,
                                &cursor.activity.session,
                            ),
                        )
                    });
                if context.0 != f.identity {
                    *context = (
                        f.identity.clone(),
                        crate::session_processes::context(
                            &source.provider,
                            &f.key,
                            &cursor.activity.session,
                        ),
                    );
                }
                context
                    .1
                    .workspace
                    .as_ref()
                    .map(|path| path.to_string_lossy().into_owned())
            } else {
                f.workspace
                    .clone()
                    .filter(|path| !path.is_empty() && path.len() <= 4096)
            };
            cursor.offset = f.offset;
            cursor.size = f.size;
            cursor.modified = f.modified;
            cursor.identity = f.identity;
            cursor.signature = f.signature;
            if !f.anchor.is_empty() {
                cursor.anchor = f.anchor;
            }
            cursor.continuation = f.continuation;
            if f.reset && cursor.activity.session == prior.0 {
                cursor.activity.classification.inherit_after_reset(prior.1);
            }
            let exact_process = if let Some(process) = evidence.get(&f.key) {
                cursor.activity.pid = process.pid;
                cursor.activity.process_start = process.start;
                cursor.activity.classification.observe(
                    ControlProcess::verified(process.pid, process.start),
                    process.classification.unwrap_or_default(),
                );
                process.exact
            } else {
                f.hook && cursor.activity.pid > 0 && cursor.activity.process_start > 0
            };
            cursor.non_interactive = non_interactive(&source.provider, &cursor.activity)
                || self.internal.contains(&internal_session_key(
                    &source.provider,
                    &cursor.activity.session,
                ))
                || (source.host_id.is_none()
                    && self
                        .process_contexts
                        .get(&f.key)
                        .and_then(|(_, context)| context.workspace.as_ref())
                        .is_some_and(|cwd| {
                            self.internal.contains(&internal_session_key(
                                &source.provider,
                                &cwd.to_string_lossy(),
                            ))
                        }));
            classified += usize::from(cursor.non_interactive);
            if cursor.non_interactive {
                // Codex keeps subagents of an excluded parent; their own source decides.
                if source.provider != "codex" {
                    excluded.insert(exclusion(&cursor.activity.session));
                }
                continue;
            }
            // Tools do not change a thread's creation source. A proved TUI
            // resume may revive an exec thread; unknown roots remain excluded.
            if source.provider == "codex"
                && !session_events::codex_interactive_source(&cursor.activity)
                && cursor.activity.parent_session.is_empty()
            {
                continue;
            }
            let Some(mut phase) = cursor.activity.phase else {
                continue;
            };
            // SQLite maintenance/sync may touch many old AGY databases together.
            // Their file mtime is not evidence of a new conversation event.
            let activity_at = if cursor.activity.at > 0 {
                cursor.activity.at / 1000
            } else {
                f.modified
            };
            let elapsed = remote_now.saturating_sub(activity_at);
            let mut alive = if source.host_id.is_none() && cursor.activity.pid > 0 {
                Some(
                    *self
                        .processes
                        .entry((cursor.activity.pid, cursor.activity.process_start))
                        .or_insert_with(|| {
                            process_alive(cursor.activity.pid, cursor.activity.process_start)
                        }),
                )
            } else {
                f.alive
            };
            if f.hook
                && source.provider == "claude"
                && let Some(approvals) = batch.delivered_approvals.get(&cursor.activity.session)
            {
                cursor.activity.settle_answered_approvals(approvals);
                phase = cursor.activity.phase.unwrap_or(phase);
            }
            if f.hook && source.provider == "claude" && cursor.activity.has_claude_approvals() {
                let pid = cursor.activity.pid;
                let status = if source.host_id.is_none() && alive == Some(true) {
                    local_claude_status
                        .entry(pid)
                        .or_insert_with(|| {
                            ClaudeStatus::read(&session_hooks::target(source).home, pid)
                        })
                        .as_ref()
                } else {
                    batch
                        .claude_status
                        .get(&pid)
                        .filter(|status| status.process_start == cursor.activity.process_start)
                };
                if let Some(at) = status.and_then(|s| s.settled_at(&cursor.activity, remote_now)) {
                    alive = Some(true);
                    cursor.activity.settle_claude_approvals(at);
                    phase = cursor.activity.phase.unwrap_or(phase);
                }
            }
            if phase.active() && alive == Some(false) {
                phase = Phase::Interrupted;
            } else if phase.active()
                && phase != Phase::NeedsInput
                && elapsed > 180
                && alive != Some(true)
            {
                phase = Phase::Unknown;
            }
            let expired = phase.terminal() && elapsed >= 90;
            if !expired && elapsed >= 3600 && alive != Some(true) {
                continue;
            }
            if source.provider == "antigravity"
                && phase == Phase::Unknown
                && elapsed >= 180
                && alive != Some(true)
            {
                continue;
            }
            let session = &cursor.activity.session;
            out.sessions.push(LiveSession {
                id: crate::models::hash(&format!(
                    "{}:{}:{session}",
                    source.host_id.as_deref().unwrap_or("local"),
                    source.provider
                )),
                source: source.name.clone(),
                source_id: source.id.clone(),
                provider: session_events::display_provider(&source.provider, &cursor.activity)
                    .into(),
                machine_id: source.host_id.clone().unwrap_or_else(|| "local".into()),
                machine: machine.into(),
                turn_id: cursor.activity.turn.clone(),
                phase,
                updated_at: now.saturating_sub(elapsed),
                evidence: if f.hook {
                    "hook"
                } else if database {
                    "database"
                } else {
                    "log"
                }
                .into(),
                background: cursor.activity.background_active(),
                event_at: cursor.activity.at,
                input_request: cursor.activity.input_request(),
                input_kind: if phase == Phase::NeedsInput {
                    cursor.activity.input_kind().into()
                } else {
                    String::new()
                },
                parent_id: if cursor.activity.parent_session.is_empty() {
                    String::new()
                } else {
                    crate::models::hash(&format!(
                        "{}:{}:{}",
                        source.host_id.as_deref().unwrap_or("local"),
                        source.provider,
                        cursor.activity.parent_session
                    ))
                },
                path: f.key.clone(),
                parent_path: cursor.activity.parent_session_path.clone(),
                turn_started_at: cursor.activity.turn_started_at(),
                turn_ended_at: (phase.terminal() && cursor.activity.at > 0)
                    .then_some(cursor.activity.at),
                workspace,
                title: f
                    .title
                    .as_deref()
                    .and_then(crate::session_titles::normalize)
                    .or_else(|| crate::session_titles::normalize(&cursor.activity.title)),
                native_session: session.clone(),
                client: cursor.activity.originator.clone(),
                codex_model_provider: cursor.activity.model_provider.clone(),
                pid: (source.host_id.is_none() && cursor.activity.pid > 0 && alive != Some(false))
                    .then_some(cursor.activity.pid),
                process_start: (source.host_id.is_none()
                    && cursor.activity.pid > 0
                    && alive != Some(false))
                .then_some(cursor.activity.process_start),
                control_process: (cursor.activity.pid > 0
                    && cursor.activity.process_start > 0
                    && alive != Some(false))
                .then_some(ControlProcess {
                    pid: cursor.activity.pid,
                    start: cursor.activity.process_start,
                }),
                exact_process,
                expired,
                ..Default::default()
            });
        }
        // AGY hooks omit the parent ID stored in the underlying subagent or workflow's DB.
        // Propagate it onto hook rows so children share their parent's session group.
        if source.provider == "antigravity" {
            let machine = source.host_id.as_deref().unwrap_or("local");
            let mut parents: HashMap<String, String> = self
                .cursors
                .values()
                .filter(|c| !c.activity.session.is_empty() && !c.activity.parent_session.is_empty())
                .map(|c| {
                    (
                        c.activity.session.clone(),
                        crate::models::hash(&format!(
                            "{machine}:{}:{}",
                            source.provider, c.activity.parent_session
                        )),
                    )
                })
                .collect();
            let known_db: HashSet<String> = self
                .cursors
                .iter()
                .filter(|(k, c)| k.ends_with(".db") && !c.activity.session.is_empty())
                .map(|(_, c)| c.activity.session.clone())
                .collect();
            let conv_dir = source
                .host_id
                .is_none()
                .then(|| crate::antigravity::directory(&expand(&source.path)))
                .flatten();
            for session in &mut out.sessions {
                if !session.parent_id.is_empty() {
                    continue;
                }
                if let Some(parent_id) = parents.get(&session.native_session) {
                    session.parent_id.clone_from(parent_id);
                    continue;
                }
                if session.evidence == "hook"
                    && !known_db.contains(&session.native_session)
                    && let Some(dir) = &conv_dir
                    && crate::channels::codex::valid_id(&session.native_session)
                {
                    let db_path = dir.join(format!("{}.db", session.native_session));
                    if let Some(parent) = agy_db_parent(&db_path, &session.native_session) {
                        let parent_id =
                            crate::models::hash(&format!("{machine}:{}:{parent}", source.provider));
                        parents.insert(session.native_session.clone(), parent_id.clone());
                        session.parent_id = parent_id;
                    }
                }
            }
        }
        // A legacy hook may lack source metadata while its native log has it.
        // Suppress both projections, including descendants of an excluded run.
        loop {
            let before = excluded.len();
            for session in &out.sessions {
                if excluded.contains(&session.parent_id) {
                    excluded.insert(session.id.clone());
                }
            }
            if excluded.len() == before {
                break;
            }
        }
        out.sessions.retain(|s| !excluded.contains(&s.id));
        let error = batch
            .error
            .or_else(|| {
                (batch.overflow > classified).then(|| "近期会话过多，显示最近 256 个".into())
            })
            .or_else(|| {
                if source.provider == "cursor" {
                    return (hook_state.as_deref()!=Some("installed")).then(|| "Cursor 实时监测未启用或配置不可用；原生私有会话库不能替代状态事件，请在接入与账户中启用或修复监测".into());
                }
                (hook_state.as_deref() == Some("error"))
                    .then(|| "实时会话监测未就绪，暂从日志读取；可在接入与账户中修复监测".into())
            });
        if source.provider == "cursor" && error.is_some() {
            for session in &mut out.sessions {
                if session.phase.active() {
                    session.phase = Phase::Unknown;
                }
            }
        }
        out.sources.push(SourceHealth {
            source_id: source.id.clone(),
            provider: source.provider.clone(),
            machine_id: source.host_id.clone().unwrap_or_else(|| "local".into()),
            state: if error.is_some() {
                "degraded"
            } else {
                "healthy"
            }
            .into(),
            error,
            checked_at: now,
            hooks: hook_state,
            process_running: batch.process_running,
        });
        out
    }
    fn local(
        &mut self,
        sources: &[Source],
        now: u64,
        db: Option<&rusqlite::Connection>,
    ) -> Snapshot {
        self.processes.clear();
        let tracked_pids: Vec<u32> = self
            .cursors
            .values()
            .filter(|c| c.activity.pid > 0)
            .map(|c| c.activity.pid)
            .collect();
        let force_full = self.discovery.is_empty() || std::mem::take(&mut self.force_process_scan);
        self.process_snapshot
            .refresh_with_hint(sources, &tracked_pids, force_full);
        let keys: HashSet<_> = sources
            .iter()
            .flat_map(|s| {
                [
                    format!("{}:{}:false", s.provider, s.path),
                    format!("{}:{}:true", s.provider, s.path),
                ]
            })
            .collect();
        self.discovery.retain(|key, _| keys.contains(key));
        let mut out = Snapshot::default();
        let mut retained = HashSet::new();
        for source in sources {
            let hook = if session_hooks::supported(&source.provider)
                && !(source.provider == "codebuddy"
                    && crate::codebuddy_ide::is_path(&expand(&source.path)))
            {
                let key = session_hooks::key(source);
                if self
                    .hooks
                    .get(&key)
                    .is_none_or(|(t, _)| t.elapsed() >= Duration::from_secs(60))
                {
                    self.hooks.insert(
                        key.clone(),
                        (
                            Instant::now(),
                            session_hooks::local(
                                db.and_then(|c| c.path())
                                    .and_then(|p| Path::new(p).parent()),
                                source,
                                "ensure",
                            ),
                        ),
                    );
                }
                self.hooks.get(&key).map(|(_, s)| s.state.clone())
            } else {
                None
            };
            let mut batch = self.collect_local(source, now);
            if source.provider == "claude"
                && batch.files.iter().any(|file| file.hook)
                && let Some(db) = db
            {
                batch.delivered_approvals =
                    crate::channels::claude::delivered_approvals(db, &source.id)
                        .unwrap_or_default();
            }
            retained.extend(batch.files.iter().map(|f| PathBuf::from(&f.key)));
            let snapshot = self.consume(source, batch, now, now, "本机", hook);
            out.sessions.extend(snapshot.sessions);
            out.sources.extend(snapshot.sources);
        }
        retained.extend(
            self.discovery
                .values()
                .flat_map(|d| d.paths.iter().map(|(p, _, _)| p.clone())),
        );
        self.databases.retain(|path, _| retained.contains(path));
        self.native_databases
            .retain(|id, _| sources.iter().any(|s| s.id == *id));
        self.cursors
            .retain(|path, _| retained.contains(Path::new(path)));
        self.process_contexts
            .retain(|path, _| retained.contains(Path::new(path)));
        out
    }
    fn collect_local(&mut self, source: &Source, now: u64) -> SourceBatch {
        let trae = crate::subscriptions::trae::family(&source.provider);
        // Trae IDE chats are in an encrypted database: a Trae source reads only
        // trae-cli trajectories and never walks the IDE's data folder.
        if trae && crate::native_sessions::trae_directory(&source.path).is_none() {
            return SourceBatch {
                source_id: source.id.clone(),
                process_running: crate::native_sessions::trae_ide_running(&source.provider),
                ..Default::default()
            };
        }
        if matches!(
            source.provider.as_str(),
            "qoder"
                | "qoder-cn"
                | "zcode"
                | "opencode"
                | "kilo"
                | "workbuddy"
                | "cline"
                | "roo"
                | "trae"
                | "trae-cn"
                | "kiro"
                | "codebuddy"
        ) && let Some(path) = match source.provider.as_str() {
            "trae" | "trae-cn" => crate::native_sessions::trae_directory(&source.path),
            "qoder" | "qoder-cn" => crate::qoder_desktop::database(&source.path),
            "zcode" => crate::zcode::database(&source.path),
            "workbuddy" => workbuddy_database(&source.path),
            "cline" => cline_database(&source.path)
                .or_else(|| crate::native_sessions::tasks::directory("cline", &source.path)),
            "kilo" => crate::opencode::database(&source.path)
                .or_else(|| crate::native_sessions::tasks::directory("kilo", &source.path)),
            "roo" => crate::native_sessions::roo_directory(&source.path),
            "kiro" => crate::native_sessions::kiro::directory(&source.path),
            "codebuddy" => crate::codebuddy_ide::directory(&source.path),
            _ => crate::opencode::database(&source.path),
        } {
            let fingerprint = |path: &Path| {
                if trae {
                    crate::native_sessions::trae_fingerprint(path)
                } else if source.provider == "roo" {
                    crate::native_sessions::roo_fingerprint(path)
                } else if matches!(source.provider.as_str(), "cline" | "kilo")
                    && (path.is_dir() || path.extension().is_some_and(|e| e == "json"))
                {
                    crate::native_sessions::tasks::fingerprint(&source.provider, path)
                } else if source.provider == "kiro" {
                    crate::native_sessions::kiro::fingerprint(path)
                } else if source.provider == "codebuddy" {
                    crate::codebuddy_ide::fingerprint(path)
                } else {
                    database_fingerprint(path)
                }
            };
            let before = fingerprint(&path);
            let cached = self
                .native_databases
                .get(&source.id)
                .filter(|(p, f, _, _)| *p == path && *f == before);
            let mut batch = if let Some((_, _, files, _)) = cached {
                SourceBatch {
                    source_id: source.id.clone(),
                    files: files.clone(),
                    ..Default::default()
                }
            } else {
                #[cfg(test)]
                {
                    self.database_reads += 1;
                }
                let prior = self
                    .native_databases
                    .get(&source.id)
                    .filter(|(p, _, _, _)| *p == path)
                    .map(|(_, _, _, state)| state.clone())
                    .unwrap_or_default();
                match crate::native_sessions::refresh(&source.provider, &path, prior, now) {
                    Ok((state, rows)) => {
                        let error = state.error.clone();
                        let mut files: Vec<_> = rows
                            .into_iter()
                            .map(|(session, turn, kind, at, parent_session)| {
                                let process = state.kiro.approval_processes.get(&session);
                                FileBatch {
                                    key: format!("{}#{session}", path.display()),
                                    modified: at / 1000,
                                    reset: true,
                                    database: true,
                                    events: vec![
                                        Event {
                                            kind: "start".into(),
                                            session: session.clone(),
                                            turn: turn.clone(),
                                            at,
                                            parent_session,
                                            pid: process.map_or(0, |p| p.pid),
                                            process_start: process.map_or(0, |p| p.start),
                                            ..Default::default()
                                        },
                                        Event {
                                            kind,
                                            session,
                                            turn,
                                            at,
                                            ..Default::default()
                                        },
                                    ],
                                    ..Default::default()
                                }
                            })
                            .collect();
                        if error.is_some()
                            && let Some((_, _, prior, _)) = self.native_databases.get(&source.id)
                        {
                            for file in prior {
                                if !files.iter().any(|current| current.key == file.key) {
                                    files.push(file.clone());
                                }
                            }
                        }
                        let mut cached = files.clone();
                        for file in &mut cached {
                            file.reset = false;
                            file.events.clear();
                        }
                        self.native_databases.insert(
                            source.id.clone(),
                            (
                                path.clone(),
                                if error.is_none() && before == fingerprint(&path) {
                                    before
                                } else {
                                    String::new()
                                },
                                cached,
                                state,
                            ),
                        );
                        SourceBatch {
                            source_id: source.id.clone(),
                            files,
                            error,
                            ..Default::default()
                        }
                    }
                    Err(error) => SourceBatch {
                        source_id: source.id.clone(),
                        error: Some(error.to_string()),
                        files: self
                            .native_databases
                            .get(&source.id)
                            .map(|(_, _, files, _)| files.clone())
                            .unwrap_or_default(),
                        ..Default::default()
                    },
                }
            };
            batch
                .files
                .retain(|f| now.saturating_sub(f.modified) < 86400);
            if source.provider == "zcode" {
                let hooks = self.collect_logs_local(source, now, true);
                batch.files.extend(hooks.files);
                if hooks.error.is_some() {
                    batch.error = hooks.error;
                }
            }
            return batch;
        }
        if source.provider == "kiro" {
            // No session yet. The Kiro home also holds IDE extensions; never walk it for logs.
            return SourceBatch {
                source_id: source.id.clone(),
                error: (!expand(&source.path).exists()).then(|| "Agent 数据目录不存在".into()),
                ..Default::default()
            };
        }
        self.collect_logs_local(source, now, false)
    }
    fn collect_logs_local(&mut self, source: &Source, now: u64, only_hooks: bool) -> SourceBatch {
        use std::sync::atomic::Ordering;
        let key = format!("{}:{}:{only_hooks}", source.provider, source.path);
        let mut lost = false;
        let mut dirty_paths: HashSet<PathBuf> = HashSet::new();
        if let Some(discovery) = self.discovery.get_mut(&key) {
            lost = discovery.watch.overflow.swap(false, Ordering::AcqRel);
            while let Ok(event) = discovery.watch.changes.try_recv() {
                match event {
                    Ok(event) => {
                        if matches!(event.kind, notify::EventKind::Access(_)) {
                            continue;
                        }
                        if event.need_rescan() {
                            lost = true;
                        }
                        for path in event.paths {
                            let mut path = local_session_path(&path);
                            if path.is_dir() {
                                lost = true;
                                continue;
                            }
                            if source.provider == "antigravity"
                                && path.to_string_lossy().ends_with("-wal")
                            {
                                path =
                                    PathBuf::from(path.to_string_lossy().trim_end_matches("-wal"));
                            }
                            // Use the same roots as discovery: root-level AGY summary
                            // databases are not conversations. Hooks take precedence
                            // when discovery falls back to scanning the provider home.
                            let Some((_, hook)) = discovery
                                .roots
                                .iter()
                                .rev()
                                .find(|(root, _)| path.starts_with(root))
                            else {
                                continue;
                            };
                            let hook = *hook;
                            let extension = if !hook && source.provider == "antigravity" {
                                "db"
                            } else {
                                "jsonl"
                            };
                            if !native_log_path(&path, &source.provider, hook, extension)
                                || !hook && path.components().any(|c| c.as_os_str() == ".aieyes")
                            {
                                continue;
                            }
                            dirty_paths.insert(path.clone());
                            discovery.paths.retain(|(p, _, _)| p != &path);
                            let stamp = modified(&path);
                            if path.is_file()
                                && discoverable(
                                    &self.process_snapshot,
                                    &self.cursors,
                                    source,
                                    &path,
                                    stamp,
                                    now,
                                )
                            {
                                discovery.paths.push((path, hook, stamp));
                            }
                        }
                    }
                    Err(_) => {
                        lost = true;
                        discovery.watch.state.store(2, Ordering::Release);
                    }
                }
            }
            if !dirty_paths.is_empty() || lost {
                self.force_process_scan = true;
            }
            let (snapshot, cursors) = (&self.process_snapshot, &self.cursors);
            discovery.paths.retain(|(path, _, stamp)| {
                discoverable(snapshot, cursors, source, path, *stamp, now)
            });
            discovery
                .paths
                .sort_by_key(|(_, _, stamp)| std::cmp::Reverse(*stamp));
        }
        if self.discovery.get(&key).is_none_or(|d| {
            lost || now < d.at
                || now.saturating_sub(d.at) > d.real_at.elapsed().as_secs() + 2
                || now.saturating_sub(d.at) >= if d.watch.active() { 60 } else { 5 }
        }) {
            let root = expand(&source.path);
            let root = local_session_path(&root);
            let mut paths = Vec::new();
            let mut error = None;
            if !root.exists() {
                error = Some("Agent 数据目录不存在".into());
            }
            let nested = root.join(match source.provider.as_str() {
                "codex" | "kimi" | "deepseek-harness" | "grok" | "pi" | "omp" => "sessions",
                "claude" | "codebuddy" | "qoder" | "qoder-cn" | "workbuddy" => "projects",
                "copilot" => "session-state",
                _ => "conversations",
            });
            let scan_root = if nested.is_dir() { nested } else { root };
            let mut roots = if only_hooks || source.provider == "cursor" {
                Vec::new()
            } else {
                vec![(local_session_path(&scan_root), false)]
            };
            if session_hooks::supported(&source.provider) {
                let events = session_hooks::event_root(source);
                // The first hook creates this directory after monitoring has
                // started. Keep its identity in the watcher routing table so
                // the first event is not lost until the next full scan.
                roots.push((local_session_path(&events), true));
            }
            // Reconciliation reuses the watcher; a failed backend retries on the five-second fallback.
            let watch = self
                .discovery
                .remove(&key)
                .map(|d| d.watch)
                .filter(|w| w.state.load(Ordering::Acquire) != 2)
                .unwrap_or_else(|| DirectoryWatch::new(expand(&source.path)));
            for (root, hook) in &roots {
                let hook = *hook;
                if hook && !root.exists() {
                    continue;
                }
                if !hook && source.provider == "deepseek-harness" {
                    match crate::harness_history::discover(root) {
                        Ok((files, issues)) => {
                            if let Some(issue) = issues.first() {
                                error = issue["message"].as_str().map(str::to_string);
                            }
                            paths.extend(
                                files
                                    .into_iter()
                                    .map(|p| {
                                        let stamp = modified(&p);
                                        (p, false, stamp)
                                    })
                                    .filter(|(path, _, stamp)| {
                                        discoverable(
                                            &self.process_snapshot,
                                            &self.cursors,
                                            source,
                                            path,
                                            *stamp,
                                            now,
                                        )
                                    }),
                            );
                        }
                        Err(e) => error = Some(e.to_string()),
                    }
                    continue;
                }
                for entry in walkdir::WalkDir::new(root)
                    .max_depth(12)
                    .into_iter()
                    .filter_entry(|e| hook || e.file_name() != ".aieyes")
                {
                    let entry = match entry {
                        Ok(e) => e,
                        Err(e) => {
                            error = Some(e.to_string());
                            continue;
                        }
                    };
                    let extension = if !hook && source.provider == "antigravity" {
                        "db"
                    } else {
                        "jsonl"
                    };
                    if !entry.file_type().is_file()
                        || !native_log_path(entry.path(), &source.provider, hook, extension)
                    {
                        continue;
                    }
                    let modified = modified(entry.path());
                    if discoverable(
                        &self.process_snapshot,
                        &self.cursors,
                        source,
                        entry.path(),
                        modified,
                        now,
                    ) {
                        paths.push((entry.path().to_owned(), hook, modified));
                    }
                }
            }
            paths.sort_by_key(|(_, _, stamp)| std::cmp::Reverse(*stamp));
            paths.dedup();
            self.discovery.insert(
                key.clone(),
                Discovery {
                    at: now,
                    real_at: Instant::now(),
                    last_full_stat: Instant::now(),
                    roots,
                    paths,
                    error,
                    watch,
                },
            );
            lost = true;
        }
        let (reconcile_stat, paths, error) = {
            let discovery = self.discovery.get_mut(&key).unwrap();
            let reconcile = !discovery.watch.active()
                || lost
                || discovery.last_full_stat.elapsed() >= Duration::from_secs(10);
            if reconcile {
                discovery.last_full_stat = Instant::now();
            }
            (reconcile, discovery.paths.clone(), discovery.error.clone())
        };
        let mut batch = SourceBatch {
            source_id: source.id.clone(),
            error,
            ..Default::default()
        };
        let mut reads = 0;
        for (path, hook, stamp) in &paths {
            let name = path.to_string_lossy().into_owned();
            // When the OS directory watcher is active and reported no event for a settled idle
            // transcript (>120s since last mtime change), reuse its cached cursor summary between
            // 10s reconciliation sweeps. Recently touched transcripts stay stat-checked so
            // asynchronous watchers (e.g. macOS FSEvents) never delay immediate follow-up turns.
            if !reconcile_stat
                && !dirty_paths.contains(path)
                && let Some(c) = self.cursors.get(&name)
                && !c.activity.phase.is_some_and(|p| p.active())
                && c.modified == *stamp
                && now.saturating_sub(c.modified) >= 120
            {
                if c.non_interactive {
                    batch.ignored.push(name);
                    continue;
                }
                if reads == 256 {
                    batch.overflow += 1;
                    continue;
                }
                reads += 1;
                batch.files.push(FileBatch {
                    key: name,
                    identity: c.identity.clone(),
                    signature: c.signature.clone(),
                    size: c.size,
                    offset: c.offset,
                    modified: c.modified,
                    hook: *hook,
                    ..Default::default()
                });
                continue;
            }
            // Known non-interactive transcripts use no read slot until they change.
            if self.cursors.get(&name).is_some_and(|c| {
                if !c.non_interactive || c.modified != *stamp {
                    return false;
                }
                if !hook && matches!(source.provider.as_str(), "antigravity" | "deepseek-harness") {
                    return self
                        .databases
                        .get(path)
                        .is_some_and(|(known, _)| *known == database_fingerprint(path));
                }
                fs::metadata(path).is_ok_and(|meta| {
                    meta.len() == c.offset
                        && log_fingerprint(path, &meta)
                            .is_ok_and(|(id, sig)| id == c.identity && sig == c.signature)
                })
            }) {
                batch.ignored.push(name);
                continue;
            }
            if reads == 256 {
                batch.overflow += 1;
                continue;
            }
            reads += 1;
            let result = if !hook
                && matches!(source.provider.as_str(), "antigravity" | "deepseek-harness")
            {
                let before = database_fingerprint(path);
                if let Some((known, cached)) = self
                    .databases
                    .get(path)
                    .filter(|(known, _)| *known == before)
                {
                    let _ = known;
                    Ok(cached.clone())
                } else {
                    #[cfg(test)]
                    {
                        self.database_reads += 1;
                    }
                    let read = if source.provider == "deepseek-harness" {
                        read_dsh_session(path, self.cursors.get(&name))
                    } else {
                        read_db(path)
                    };
                    read.and_then(|row| {
                        anyhow::ensure!(
                            before == database_fingerprint(path),
                            "会话数据库读取期间发生变化，将重试"
                        );
                        let mut cached = row.clone();
                        cached.steps = None;
                        cached.agy_termination = None;
                        cached.parent_session.clear();
                        cached.reset = false;
                        cached.events.clear();
                        self.databases.insert(path.clone(), (before, cached));
                        Ok(row)
                    })
                }
            } else {
                read_file(path, &source.provider, *hook, self.cursors.get(&name))
                    .map_err(anyhow::Error::from)
            };
            match result {
                Ok(f) => batch.files.push(f),
                Err(e) => {
                    if !hook
                        && matches!(source.provider.as_str(), "antigravity" | "deepseek-harness")
                        && let Some((_, cached)) = self.databases.get(path)
                    {
                        batch.files.push(cached.clone());
                    }
                    batch.error = Some(e.to_string());
                }
            }
        }
        if source.provider == "codex" {
            inherit_codex_originators(source, &mut batch.files);
        }
        batch
    }
}

/// Usage and live sessions resolve the same immutable history base. Build its
/// index only for a cold fork whose own metadata has no display identity.
fn inherit_codex_originators(source: &Source, files: &mut [FileBatch]) {
    use std::io::BufReader;
    let mut history = None;
    for file in files.iter_mut().filter(|file| {
        file.reset && !file.hook && !file.events.iter().any(|event| !event.originator.is_empty())
    }) {
        let Ok(input) = fs::File::open(&file.key) else {
            continue;
        };
        let mut reader = BufReader::new(input);
        for _ in 0..2 {
            let value = match crate::jsonl::read_line(
                &mut reader,
                crate::jsonl::Mode::Session,
                "codex",
                None,
                None,
            ) {
                Ok(crate::jsonl::LineRecord::Complete {
                    parsed: Ok(value), ..
                }) => value,
                Ok(crate::jsonl::LineRecord::Complete { parsed: Err(_), .. }) => continue,
                _ => break,
            };
            if value["type"] != "session_meta" {
                continue;
            }
            if value["payload"]["originator"]
                .as_str()
                .is_some_and(|s| !s.is_empty())
                || !value["payload"]["history_base"].is_object()
            {
                break;
            }
            let resolver =
                history.get_or_insert_with(|| crate::codex_history::Resolver::new(source, &[]));
            if let Some(inherited) = resolver
                .metadata(&value)
                .filter(|h| !h.originator.is_empty())
            {
                for event in file
                    .events
                    .iter_mut()
                    .filter(|event| event.kind == "identity" && event.originator.is_empty())
                {
                    event.originator.clone_from(&inherited.originator);
                }
            }
            break;
        }
    }
}
fn native_log_path(path: &Path, provider: &str, hook: bool, extension: &str) -> bool {
    if !hook && provider == "zcode" {
        return false;
    }
    if !hook && provider == "grok" {
        return path.file_name().is_some_and(|n| n == "events.jsonl");
    }
    if !hook && provider == "kimi" {
        return path.file_name().is_some_and(|n| n == "wire.jsonl");
    }
    if !hook && provider == "copilot" {
        return path.file_name().is_some_and(|n| n == "events.jsonl");
    }
    if !hook && provider == "deepseek-harness" {
        return crate::native_agents::is_dsh_log(path);
    }
    path.extension().is_some_and(|e| e == extension)
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct HarnessSessionCursor {
    prefix: String,
    offset: u64,
    checkpoint: crate::models::HarnessCheckpoint,
    inherited: bool,
}

fn read_dsh_session(path: &Path, previous: Option<&Cursor>) -> anyhow::Result<FileBatch> {
    use crate::native_agents::{read_dsh_from, region_digest};
    use std::io::{Read, Seek, SeekFrom};
    let mut state: HarnessSessionCursor = previous
        .and_then(|c| serde_json::from_value(c.continuation.clone()).ok())
        .unwrap_or_default();
    let mut file = fs::File::open(path)?;
    let meta = file.metadata()?;
    let size = meta.len();
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        format!("{}:{}", meta.dev(), meta.ino())
    };
    #[cfg(not(unix))]
    let identity = format!("{:?}", meta.created());
    let prefix = region_digest(&mut file, 0, size.min(128))?;
    let resume = state.offset > 0
        && state.offset <= size
        && state.prefix == prefix
        && state.checkpoint.identity == identity
        && size > state.checkpoint.size
        && region_digest(
            &mut file,
            state.offset.saturating_sub(128),
            state.offset.min(128),
        )? == state.checkpoint.anchor;
    if !resume {
        state = HarnessSessionCursor::default();
    }
    let offset = state.offset;
    let fingerprint = database_fingerprint(path);
    file.seek(SeekFrom::Start(offset))?;
    let mut events = std::collections::VecDeque::new();
    let mut header = None;
    let (version, seed, plain_bytes) = read_dsh_from(
        path,
        file.take(size - offset),
        offset,
        state.checkpoint.version,
        state.checkpoint.seed,
        crate::jsonl::Mode::Session,
        |row| {
            if row["type"] == "session" {
                header = session_events::native("deepseek-harness", &row);
                state.inherited = row["isSeeded"] == true;
                return Ok(());
            }
            if row["type"] == "session/end-seed" {
                state.inherited = false;
            }
            if !state.inherited
                && let Some(event) = session_events::native("deepseek-harness", &row)
            {
                if events.len() >= 2048 {
                    events.pop_front();
                }
                events.push_back(event);
            }
            Ok(())
        },
    )?;
    anyhow::ensure!(
        fingerprint == database_fingerprint(path),
        "Harness 会话读取期间发生变化，将重试"
    );
    if let Some(header) = header {
        events.push_front(header);
    }
    state.offset = if path.extension().is_some_and(|e| e == "zstd") {
        size
    } else {
        offset + plain_bytes
    };
    state.prefix = prefix;
    state.checkpoint = crate::models::HarnessCheckpoint {
        fingerprint: fingerprint.clone(),
        identity: identity.clone(),
        anchor: region_digest(
            &mut fs::File::open(path)?,
            state.offset.saturating_sub(128),
            state.offset.min(128),
        )?,
        size,
        version,
        seed,
    };
    Ok(FileBatch {
        key: path.to_string_lossy().into_owned(),
        identity,
        signature: fingerprint,
        size,
        offset: state.offset,
        modified: modified(path),
        reset: !resume,
        events: events.into(),
        continuation: serde_json::to_value(state)?,
        #[cfg(test)]
        read_bytes: size - offset,
        ..Default::default()
    })
}
/// The age limit bounds scanning; it must not hide a session whose process is
/// still running. Quiet transcripts stay visible through the process evidence
/// that later decides their state.
fn discoverable(
    processes: &crate::session_processes::Snapshot,
    cursors: &HashMap<String, Cursor>,
    source: &Source,
    path: &Path,
    stamp: u64,
    now: u64,
) -> bool {
    now.saturating_sub(stamp) < 86400
        || processes.holds(&source.provider, path)
        || cursors
            .get(path.to_string_lossy().as_ref())
            .is_some_and(|c| {
                c.activity.pid > 0 && processes.is_running(c.activity.pid, c.activity.process_start)
            })
}
fn process_alive(pid: u32, start: u64) -> bool {
    let mut system = sysinfo::System::new();
    let pid = sysinfo::Pid::from_u32(pid);
    system.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
    system
        .process(pid)
        .is_some_and(|p| start == 0 || p.start_time() == start)
}
fn modified(path: &Path) -> u64 {
    database_metadata(path)
        .into_iter()
        .flatten()
        .filter_map(|metadata| metadata.modified().ok())
        .map(seconds)
        .max()
        .unwrap_or(0)
}

fn recover_qoder_turn(
    reader: &mut std::io::BufReader<File>,
    provider: &str,
    session: &str,
    tail_start: u64,
) -> std::io::Result<(Option<Event>, u64)> {
    use std::io::BufRead;

    // Tool and thinking records omit the turn ID. On a cold read, look back
    // for the current prompt without replaying an unbounded transcript.
    const LOOKBACK: u64 = 2 * 1024 * 1024;
    let start = tail_start.saturating_sub(LOOKBACK);
    let offset = start.saturating_sub(1);
    reader.seek(SeekFrom::Start(offset))?;
    let length = tail_start - offset;
    let mut earlier = reader.take(length);
    if start > 0 {
        earlier.skip_until(b'\n')?;
    }
    let mut start_event = None;
    let mut activity = Activity::default();
    while let crate::jsonl::LineRecord::Complete { parsed, .. } = crate::jsonl::read_line(
        &mut earlier,
        crate::jsonl::Mode::Session,
        provider,
        None,
        None,
    )? {
        let Ok(value) = parsed else {
            start_event = None;
            continue;
        };
        for event in session_events::qoder(&value)
            .into_iter()
            .filter(|e| e.session == session)
        {
            if event.kind == "start" {
                start_event = (!event.turn.is_empty()).then(|| event.clone());
            }
            activity.apply(event);
        }
    }
    let event = start_event.filter(|_| activity.phase.is_some_and(Phase::active));
    Ok((event, length - earlier.limit()))
}

fn log_fingerprint(_path: &Path, meta: &fs::Metadata) -> std::io::Result<(String, String)> {
    let signature = format!("{:?}:{:?}", meta.modified()?, meta.created());
    #[cfg(unix)]
    let signature = {
        use std::os::unix::fs::MetadataExt;
        format!("{signature}:{}:{}", meta.ctime(), meta.ctime_nsec())
    };
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        format!("{}:{}", meta.dev(), meta.ino())
    };
    #[cfg(not(unix))]
    let identity = crate::native_agents::file_identity(&File::open(_path)?)?;
    Ok((identity, signature))
}

fn read_file(
    path: &Path,
    provider: &str,
    hook: bool,
    cursor: Option<&Cursor>,
) -> std::io::Result<FileBatch> {
    use std::io::BufReader;
    const BATCH: u64 = 512 * 1024;
    let meta = fs::metadata(path)?;
    let modified = seconds(meta.modified()?);
    let (identity, signature) = log_fingerprint(path, &meta)?;
    let mut reset = cursor.is_none_or(|c| {
        c.identity != identity
            || c.offset > meta.len()
            || (c.size == meta.len() && c.signature != signature)
    });
    if !reset
        && cursor.is_some_and(|c| {
            c.offset == meta.len() && c.size == meta.len() && c.signature == signature
        })
    {
        return Ok(FileBatch {
            key: path.to_string_lossy().into_owned(),
            identity,
            signature,
            size: meta.len(),
            offset: meta.len(),
            modified,
            hook,
            ..Default::default()
        });
    }
    let mut file = File::open(path)?;
    if !reset && let Some(c) = cursor.filter(|c| !c.anchor.is_empty()) {
        reset = crate::native_agents::region_digest(
            &mut file,
            c.offset.saturating_sub(128),
            c.offset.min(128),
        )
        .map_err(std::io::Error::other)?
            != c.anchor;
    }
    let mut offset = if reset {
        meta.len().saturating_sub(262144)
    } else {
        cursor.unwrap().offset
    };
    let mut _read_bytes = 0u64;
    // Start at the beginning of the record crossing the cold-tail boundary.
    // A valid large last record must never be discarded as a partial prefix.
    if reset && offset > 0 {
        let target = offset;
        loop {
            let start = offset.saturating_sub(65536);
            file.seek(SeekFrom::Start(start))?;
            let mut bytes = vec![0; (offset - start) as usize];
            file.read_exact(&mut bytes)?;
            _read_bytes += bytes.len() as u64;
            if let Some(newline) = bytes.iter().rposition(|b| *b == b'\n') {
                offset = start + newline as u64 + 1;
                break;
            }
            offset = start;
            if target - offset > crate::jsonl::HARD_LINE_LIMIT {
                return Err(std::io::Error::other("会话记录超过 16 MiB，保留位置供重试"));
            }
            if offset == 0 {
                break;
            }
        }
    }
    let mut reader = BufReader::new(file);
    let mut events = Vec::new();
    if reset
        && provider == "codebuddy"
        && !hook
        && let Some(parent) = codebuddy_parent_path(path)
    {
        events.push(Event {
            kind: "identity".into(),
            parent_session_path: parent.to_string_lossy().into(),
            ..Default::default()
        });
    }
    if reset
        && provider == "kimi"
        && !hook
        && let Some(parent_session) = crate::native_agents::kimi_parent(path)
    {
        events.push(Event {
            kind: "identity".into(),
            session: crate::native_agents::session_id(path),
            parent_session,
            ..Default::default()
        });
    }
    if reset && !hook && matches!(provider, "codex" | "claude" | "pi" | "omp") {
        reader.seek(SeekFrom::Start(0))?;
        for _ in 0..2 {
            match crate::jsonl::read_line(
                &mut reader,
                crate::jsonl::Mode::Session,
                provider,
                None,
                None,
            )? {
                crate::jsonl::LineRecord::Eof => break,
                crate::jsonl::LineRecord::Incomplete { bytes } => {
                    _read_bytes += bytes;
                    break;
                }
                crate::jsonl::LineRecord::Oversized => {
                    return Err(std::io::Error::other("会话记录超过 16 MiB，保留位置供重试"));
                }
                crate::jsonl::LineRecord::Complete {
                    bytes,
                    parsed: Err(crate::jsonl::LineError::MetadataTooLarge),
                } => {
                    _read_bytes += bytes;
                    return Err(std::io::Error::other("会话记录超过 16 MiB，保留位置供重试"));
                }
                crate::jsonl::LineRecord::Complete { bytes, parsed } => {
                    _read_bytes += bytes;
                    if let Ok(v) = parsed {
                        let rows = if provider == "codex" {
                            session_events::codex(&v).into_iter().collect()
                        } else if provider == "claude" {
                            session_events::claude(&v)
                        } else {
                            session_events::pi(&v)
                        };
                        events.extend(rows.into_iter().filter(|e| {
                            e.kind == "identity"
                                && (!e.session.is_empty()
                                    || !e.session_source.is_empty()
                                    || !e.title.is_empty())
                        }));
                    }
                }
            }
        }
    }
    reader.seek(SeekFrom::Start(offset))?;
    let start = offset;
    let mode_provider = if hook { "hook" } else { provider };
    loop {
        match crate::jsonl::read_line(
            &mut reader,
            crate::jsonl::Mode::Session,
            mode_provider,
            None,
            None,
        )? {
            crate::jsonl::LineRecord::Eof => break,
            crate::jsonl::LineRecord::Incomplete { bytes } => {
                _read_bytes += bytes;
                break;
            }
            crate::jsonl::LineRecord::Oversized => {
                return Err(std::io::Error::other("会话记录超过 16 MiB，保留位置供重试"));
            }
            crate::jsonl::LineRecord::Complete {
                bytes,
                parsed: Err(crate::jsonl::LineError::MetadataTooLarge),
            } => {
                _read_bytes += bytes;
                return Err(std::io::Error::other("会话记录超过 16 MiB，保留位置供重试"));
            }
            crate::jsonl::LineRecord::Complete { bytes, parsed } => {
                _read_bytes += bytes;
                offset += bytes;
                if let Ok(value) = parsed {
                    if hook {
                        if let Ok(event) = serde_json::from_value(value) {
                            events.push(event);
                        }
                    } else if matches!(provider, "kimi" | "codebuddy" | "grok" | "copilot") {
                        if provider == "kimi" && value["type"] == "forked" {
                            events.retain(|e| e.kind == "identity" && !e.parent_session.is_empty());
                        }
                        events.extend(session_events::native(provider, &value));
                    } else if matches!(provider, "pi" | "omp") {
                        events.extend(session_events::pi(&value));
                    } else if provider == "codex" {
                        events.extend(session_events::codex(&value));
                    } else if crate::qoder_family::is_qoder(provider) {
                        events.extend(session_events::qoder(&value));
                    } else {
                        events.extend(session_events::claude(&value));
                    }
                }
                if offset - start >= BATCH {
                    break;
                }
            }
        }
    }
    if reset
        && !hook
        && start > 0
        && crate::qoder_family::is_qoder(provider)
        && let Some(session) = path.file_stem().and_then(std::ffi::OsStr::to_str)
    {
        let mut tail = Activity::default();
        for event in events.iter().filter(|e| e.session == session) {
            tail.apply(event.clone());
        }
        if tail.turn.is_empty()
            && tail.phase.is_some_and(Phase::active)
            && let Ok((event, bytes)) = recover_qoder_turn(&mut reader, provider, session, start)
        {
            _read_bytes += bytes;
            if let Some(event) = event {
                events.insert(0, event);
            }
        }
    }
    let anchor = crate::native_agents::region_digest(
        reader.get_mut(),
        offset.saturating_sub(128),
        offset.min(128),
    )
    .map_err(std::io::Error::other)?;
    Ok(FileBatch {
        key: path.to_string_lossy().into_owned(),
        identity,
        signature,
        size: meta.len(),
        offset,
        modified,
        reset,
        events,
        hook,
        anchor,
        #[cfg(test)]
        read_bytes: _read_bytes,
        ..Default::default()
    })
}

/// WorkBuddy keeps session state in `<root>/workbuddy.db` (or the file itself).
/// Cline CLI / new extension session index (`<data>/db/sessions.db`).
pub(crate) fn cline_database(path: &str) -> Option<PathBuf> {
    let root = expand(path);
    if root.is_file() {
        return (root.file_name().is_some_and(|n| n == "sessions.db")).then_some(root);
    }
    ["sessions.db", "db/sessions.db", "data/db/sessions.db"]
        .iter()
        .map(|name| root.join(name))
        .find(|p| p.is_file())
}
pub(crate) fn workbuddy_database(path: &str) -> Option<PathBuf> {
    let root = expand(path);
    if root.is_file() {
        return (root.file_name().is_some_and(|n| n == "workbuddy.db")).then_some(root);
    }
    Some(root.join("workbuddy.db")).filter(|p| p.is_file())
}
fn codebuddy_parent_path(path: &Path) -> Option<PathBuf> {
    let directory = path.parent()?;
    if directory.file_name()? != "subagents" || !path.file_stem()?.to_str()?.starts_with("agent-") {
        return None;
    }
    Some(directory.parent()?.with_extension("jsonl"))
}

fn read_db(path: &Path) -> anyhow::Result<FileBatch> {
    let db = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    db.busy_timeout(Duration::from_millis(100))?;
    db.execute_batch("PRAGMA query_only=ON")?;
    let session: String =
        db.query_row("SELECT cascade_id FROM trajectory_meta LIMIT 1", [], |r| {
            r.get(0)
        })?;
    let mut stmt =
        db.prepare("SELECT idx,step_type,status FROM steps ORDER BY idx DESC LIMIT 2048")?;
    let mut steps = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    steps.reverse();
    // Older schemas lack metadata; keep their mtime fallback. Bound the read
    // to recent steps and extract only the known protobuf timestamp fields.
    let activity_at = db
        .prepare("SELECT metadata FROM steps WHERE length(metadata)>0 ORDER BY idx DESC LIMIT 32")
        .ok()
        .and_then(|mut query| {
            let rows = query.query_map([], |r| r.get::<_, Vec<u8>>(0)).ok()?;
            Some(
                rows.filter_map(Result::ok)
                    .filter_map(|raw| crate::antigravity::step_activity_at(&raw))
                    .max()
                    .unwrap_or(0),
            )
        })
        .unwrap_or(0);
    let agy_termination = db
        .query_row(
            "SELECT data FROM executor_metadata ORDER BY idx DESC LIMIT 1",
            [],
            |r| r.get::<_, Vec<u8>>(0),
        )
        .ok()
        .and_then(|raw| crate::antigravity::executor_termination(&raw));
    let parent_session = db
        .query_row(
            "SELECT data FROM trajectory_metadata_blob WHERE id='main' LIMIT 1",
            [],
            |r| r.get::<_, Vec<u8>>(0),
        )
        .ok()
        .and_then(|raw| crate::antigravity::parent_conversation_id(&raw))
        .filter(|parent| parent != &session)
        .unwrap_or_default();
    Ok(FileBatch {
        key: path.to_string_lossy().into_owned(),
        modified: modified(path),
        activity_at,
        session,
        steps: Some(steps),
        agy_termination,
        parent_session,
        reset: true,
        database: true,
        ..Default::default()
    })
}
fn agy_db_parent(path: &Path, expected_session: &str) -> Option<String> {
    let db = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    db.busy_timeout(Duration::from_millis(100)).ok()?;
    let _ = db.execute_batch("PRAGMA query_only=ON");
    let session: String = db
        .query_row("SELECT cascade_id FROM trajectory_meta LIMIT 1", [], |r| {
            r.get(0)
        })
        .ok()?;
    if session != expected_session {
        return None;
    }
    let raw: Vec<u8> = db
        .query_row(
            "SELECT data FROM trajectory_metadata_blob WHERE id='main' LIMIT 1",
            [],
            |r| r.get(0),
        )
        .ok()?;
    crate::antigravity::parent_conversation_id(&raw).filter(|parent| parent != expected_session)
}
fn database_metadata(path: &Path) -> [Option<fs::Metadata>; 2] {
    // SQLite may create/touch an empty WAL during a read or checkpoint. Only
    // WALs with frames (beyond the 32-byte header) can contain session changes.
    let wal = fs::metadata(format!("{}-wal", path.display()))
        .ok()
        .filter(|metadata| metadata.len() > 32);
    [fs::metadata(path).ok(), wal]
}
pub(crate) fn database_fingerprint(path: &Path) -> String {
    database_metadata(path)
        .into_iter()
        .map(|metadata| {
            metadata
                .map(|m| {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::MetadataExt;
                        format!(
                            "{}:{:?}:{}:{}:{}:{}",
                            m.len(),
                            m.modified(),
                            m.dev(),
                            m.ino(),
                            m.ctime(),
                            m.ctime_nsec()
                        )
                    }
                    #[cfg(not(unix))]
                    {
                        format!("{}:{:?}:{:?}", m.len(), m.modified(), m.created())
                    }
                })
                .unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join("|")
}
fn local_event_filesystem(path: &Path) -> bool {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        use std::os::unix::ffi::OsStrExt;
        let Ok(path) = std::ffi::CString::new(path.as_os_str().as_bytes()) else {
            return false;
        };
        let mut info = std::mem::MaybeUninit::<libc::statfs>::uninit();
        // statfs initializes the output on success; the path CString outlives this call.
        if unsafe { libc::statfs(path.as_ptr(), info.as_mut_ptr()) } != 0 {
            return false;
        }
        let info = unsafe { info.assume_init() };
        #[cfg(target_os = "macos")]
        {
            let kind = unsafe { std::ffi::CStr::from_ptr(info.f_fstypename.as_ptr()) }.to_bytes();
            matches!(kind, b"apfs" | b"hfs" | b"msdos" | b"exfat" | b"tmpfs")
        }
        #[cfg(target_os = "linux")]
        {
            matches!(
                info.f_type as u64,
                0xef53 | 0x9123683e | 0x1021994 | 0x58465342 | 0x794c7630
            )
        }
    }
    #[cfg(windows)]
    {
        !path.to_string_lossy().starts_with("\\\\")
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
    {
        let _ = path;
        false
    }
}
struct RemoteWorker {
    key: String,
    pending: bool,
    requests: Option<mpsc::SyncSender<u64>>,
    completions: Option<mpsc::Receiver<Result<Snapshot, String>>>,
    context: Option<crate::operations::Context>,
    last: Option<Instant>,
    snapshot: Snapshot,
}
impl RemoteWorker {
    fn new(key: String) -> Self {
        Self {
            key,
            pending: false,
            requests: None,
            completions: None,
            context: None,
            last: None,
            snapshot: Snapshot::default(),
        }
    }
    fn request(
        &mut self,
        host: &crate::models::Host,
        sources: &[Source],
        now: u64,
    ) -> anyhow::Result<()> {
        if self.requests.is_none() {
            // Retained observers have their own cancellable lifetime, including
            // idle periods; they must not inherit a completed sessions.list RPC.
            let _detached = crate::operations::inherit(None);
            let _scope = crate::operations::enter("sessions.list")?;
            let context = crate::operations::context().unwrap();
            self.context = Some(context.clone());
            let (requests, input) = mpsc::sync_channel(1);
            let (output, completions) = mpsc::channel();
            let host = host.clone();
            let sources = sources.to_vec();
            std::thread::spawn(move || {
                let _scope = crate::operations::inherit(Some(context));
                let mut reader = Reader::default();
                let mut observer = crate::ssh::SessionObserver::default();
                loop {
                    if crate::operations::check().is_err() {
                        break;
                    }
                    match input.recv_timeout(Duration::from_millis(500)) {
                        Ok(now) => {
                            let result =
                                collect_remote(&mut reader, &mut observer, &host, &sources, now)
                                    .map_err(|e| format!("{e:#}"));
                            if output.send(result).is_err() {
                                break;
                            }
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => {}
                        Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                }
            });
            self.requests = Some(requests);
            self.completions = Some(completions);
        }
        self.requests.as_ref().unwrap().try_send(now)?;
        self.pending = true;
        Ok(())
    }
    fn accept(&mut self, result: Result<Snapshot, String>, sources: &[Source], id: &str, now: u64) {
        self.pending = false;
        self.last = Some(Instant::now());
        match result {
            Ok(snapshot) => self.snapshot = snapshot,
            Err(error) => {
                for session in &mut self.snapshot.sessions {
                    if session.phase.active() {
                        session.phase = Phase::Unknown;
                    }
                }
                self.snapshot.sources = sources
                    .iter()
                    .map(|s| SourceHealth {
                        source_id: s.id.clone(),
                        provider: s.provider.clone(),
                        machine_id: id.into(),
                        state: "degraded".into(),
                        error: Some(error.clone()),
                        checked_at: now,
                        ..Default::default()
                    })
                    .collect();
                self.snapshot.unavailable = true;
            }
        }
    }
}
impl Drop for RemoteWorker {
    fn drop(&mut self) {
        if let Some(context) = &self.context {
            context.cancel();
        }
        // The worker owns/reaps the SSH process so dropping a source never
        // blocks the session lane on network or process teardown.
        self.requests.take();
        self.completions.take();
    }
}
fn collect_remote(
    reader: &mut Reader,
    observer: &mut crate::ssh::SessionObserver,
    host: &crate::models::Host,
    sources: &[Source],
    now: u64,
) -> anyhow::Result<Snapshot> {
    let value = observer.collect(host, json!({"action":"collect","databaseCache":true,"sources":sources.iter().map(wire_source).collect::<Vec<_>>(),"cursors":reader.manifest()}))?;
    let remote_now = value["now"].as_u64().unwrap_or(now);
    let observed = seconds(SystemTime::now());
    let mut snapshot = Snapshot::default();
    let polls: Vec<SourceBatch> = serde_json::from_value(value["polls"].clone())?;
    let complete =
        polls.len() == sources.len() && polls.iter().all(|p| p.error.is_none() && p.overflow == 0);
    let retained: HashSet<_> = polls
        .iter()
        .flat_map(|p| p.files.iter().map(|f| &f.key).chain(&p.ignored).cloned())
        .collect();
    for batch in polls {
        if let Some(source) = sources.iter().find(|s| s.id == batch.source_id) {
            let hook = value["hooks"]
                .as_array()
                .and_then(|rows| rows.iter().find(|v| v["sourceId"] == source.id))
                .and_then(|v| v["state"].as_str())
                .map(String::from);
            let state = reader.consume(source, batch, observed, remote_now, &host.name, hook);
            snapshot.sessions.extend(state.sessions);
            snapshot.sources.extend(state.sources);
        }
    }
    if complete {
        reader.cursors.retain(|key, _| retained.contains(key));
    }
    snapshot.finish();
    Ok(snapshot)
}
/// Ancestors of a local agent process, nearest first, for the desktop to find the GUI app or
/// window that owns it. The start time guards against a reused pid. Never reads arguments.
pub fn focus_target(pid: u32, process_start: u64) -> serde_json::Value {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let mut system = System::new();
    let kind = ProcessRefreshKind::nothing().with_exe(UpdateKind::Always);
    let mut current = Pid::from_u32(pid);
    let mut ancestors = Vec::new();
    for depth in 0..16 {
        system.refresh_processes_specifics(ProcessesToUpdate::Some(&[current]), true, kind);
        let Some(process) = system.process(current) else {
            break;
        };
        if depth == 0 && process_start > 0 && process.start_time() != process_start {
            break;
        }
        ancestors.push(json!({"pid":current.as_u32(),"start":process.start_time(),"name":process.name().to_string_lossy(),"exe":process.exe().map(|p| p.to_string_lossy().into_owned())}));
        // Processes of other users (e.g. the setuid `login` under a terminal) hide their parent from sysinfo.
        match process
            .parent()
            .map(|p| p.as_u32())
            .or_else(|| parent_pid(current.as_u32()))
        {
            Some(parent) if parent > 1 && parent != current.as_u32() => {
                current = Pid::from_u32(parent)
            }
            _ => break,
        }
    }
    if ancestors.is_empty() {
        return json!({"status":"exited"});
    }
    let observed_start = ancestors[0]["start"].as_u64().unwrap_or(process_start);
    let tty = process_tty(pid);
    let foreground = tty
        .as_deref()
        .is_some_and(|tty| process_foreground(pid, tty));
    if !process_matches(pid, observed_start) {
        return json!({"status":"exited"});
    }
    json!({"status":"found","ancestors":ancestors,"tty":tty,"foreground":foreground})
}

#[cfg(unix)]
fn process_foreground(pid: u32, tty: &str) -> bool {
    let mut command = std::process::Command::new("/bin/ps");
    command.args(["-p", &pid.to_string(), "-o", "pgid=,tpgid=,tty="]);
    let Ok(bytes) = crate::process::run(command, vec![], Duration::from_secs(2)) else {
        return false;
    };
    let text = String::from_utf8_lossy(&bytes);
    foreground_listing_matches(&text, tty)
}
#[cfg(unix)]
fn foreground_listing_matches(text: &str, tty: &str) -> bool {
    let fields = text.split_whitespace().collect::<Vec<_>>();
    fields.len() == 3
        && fields[0].parse::<u32>().is_ok_and(|n| n > 0)
        && fields[0] == fields[1]
        && format!("/dev/{}", fields[2]) == tty
}
#[cfg(not(unix))]
fn process_foreground(_pid: u32, _tty: &str) -> bool {
    false
}

/// The controlling terminal, not stdin (which may be a pipe). Read only this scalar from ps.
#[cfg(unix)]
fn process_tty(pid: u32) -> Option<String> {
    let mut command = std::process::Command::new("/bin/ps");
    command.args(["-p", &pid.to_string(), "-o", "tty="]);
    let output = crate::process::run(command, vec![], Duration::from_secs(2)).ok()?;
    let tty = String::from_utf8(output).ok()?;
    let tty = tty.trim();
    if tty.is_empty()
        || tty == "?"
        || tty == "??"
        || !tty
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'/' | b'_' | b'-'))
    {
        return None;
    }
    let path = if tty.starts_with("/dev/") {
        tty.to_string()
    } else {
        format!("/dev/{tty}")
    };
    (path.starts_with("/dev/tty") || path.starts_with("/dev/pts/")).then_some(path)
}
#[cfg(not(unix))]
fn process_tty(_pid: u32) -> Option<String> {
    None
}

/// Only desktop-originated Codex sessions have a proven app-level thread route.
pub fn session_deep_link(provider: &str, client: &str, native_session: &str) -> Option<String> {
    let desktop = provider == "chatgpt-work"
        || provider == "codex"
            && matches!(
                client,
                "codex_desktop" | session_events::CODEX_WORK_ORIGINATOR
            );
    let uuid = native_session.len() == 36
        && native_session.bytes().enumerate().all(|(i, c)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        });
    (desktop && uuid).then(|| format!("codex://threads/{native_session}"))
}
#[cfg(target_os = "macos")]
fn parent_pid(pid: u32) -> Option<u32> {
    let mut info: libc::proc_bsdshortinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdshortinfo>() as libc::c_int;
    // SAFETY: `info` is an output buffer of exactly `size` bytes for PROC_PIDT_SHORTBSDINFO.
    let written = unsafe {
        libc::proc_pidinfo(
            pid as libc::c_int,
            libc::PROC_PIDT_SHORTBSDINFO,
            0,
            (&mut info as *mut libc::proc_bsdshortinfo).cast(),
            size,
        )
    };
    (written == size).then_some(info.pbsi_ppid)
}
#[cfg(not(target_os = "macos"))]
fn parent_pid(_pid: u32) -> Option<u32> {
    None
}
/// The same process is still running: pid and start time both match.
pub fn process_matches(pid: u32, start: u64) -> bool {
    process_alive(pid, start)
}
#[derive(Default)]
pub struct SessionMonitor {
    local: Reader,
    remote: HashMap<String, RemoteWorker>,
    titles: crate::session_titles::SessionTitleReader,
    usage: crate::session_usage::SessionUsageReader,
    opencode_probes: HashMap<String, (std::time::Instant, Option<(String, String)>)>,
    codex_approvals: CodexApprovalProbe,
}

type TurnIdentity = (String, String);

#[derive(Default)]
struct CodexApprovalProbe {
    started_at: Option<Instant>,
    pending: Option<mpsc::Receiver<HashSet<TurnIdentity>>>,
    waiting: HashSet<TurnIdentity>,
}

impl CodexApprovalProbe {
    fn update(&mut self, snapshot: &mut Snapshot, settings: &Settings) {
        if let Some(pending) = &self.pending {
            match pending.try_recv() {
                Ok(waiting) => {
                    self.waiting = waiting;
                    self.pending = None;
                }
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.waiting.clear();
                    self.pending = None;
                }
                Err(mpsc::TryRecvError::Empty) => {}
            }
        }

        let mut threads = HashMap::<PathBuf, Vec<(String, TurnIdentity)>>::new();
        for session in &mut snapshot.sessions {
            if !matches!(session.provider.as_str(), "codex" | "chatgpt-work")
                || session.machine_id != "local"
                || session.background
                || session.expired
                || !session.phase.active()
                || session.turn_id.is_empty()
                || !crate::channels::codex::valid_id(&session.native_session)
            {
                continue;
            }
            let Some(source) = settings.sources.iter().find(|source| {
                source.id == session.source_id
                    && source.host_id.is_none()
                    && settings.session_source_enabled(source)
            }) else {
                continue;
            };
            let turn = (session.id.clone(), session.turn_id.clone());
            if self.waiting.contains(&turn) {
                session.phase = Phase::NeedsInput;
                session.input_request = crate::session_interaction::CODEX_APPROVAL_INPUT.into();
                session.input_kind = "approval".into();
            }
            let root = expand(&normalized_source(source).path);
            threads
                .entry(root)
                .or_default()
                .push((session.native_session.clone(), turn));
        }
        if threads.is_empty()
            || self.pending.is_some()
            || self
                .started_at
                .is_some_and(|at| at.elapsed() < Duration::from_secs(2))
        {
            return;
        }
        let (send, receive) = mpsc::channel();
        self.started_at = Some(Instant::now());
        self.pending = Some(receive);
        // The pet's session poll must stay responsive even when a control socket stalls.
        std::thread::spawn(move || {
            let mut waiting = HashSet::new();
            for (root, threads) in threads {
                let ids = threads
                    .iter()
                    .map(|(id, _)| id.as_str())
                    .collect::<Vec<_>>();
                if let Ok(approvals) = crate::channels::codex::waiting_approvals(&root, &ids) {
                    waiting.extend(
                        threads
                            .into_iter()
                            .filter_map(|(id, turn)| approvals.contains(&id).then_some(turn)),
                    );
                }
            }
            let _ = send.send(waiting);
        });
    }
}
impl SessionMonitor {
    #[cfg(unix)]
    pub(crate) fn quota_resume_sessions(
        &mut self,
        settings: &Settings,
        store: &crate::store::Store,
        failure_only: bool,
    ) -> Snapshot {
        let sources: Vec<_> = settings
            .sources
            .iter()
            .filter(|s| {
                s.host_id.is_none()
                    && s.subscription.is_none()
                    && settings.session_source_enabled(s)
                    && (!failure_only || matches!(s.provider.as_str(), "codex" | "antigravity"))
                    && matches!(
                        s.provider.as_str(),
                        "codex" | "claude" | "antigravity" | "kimi" | "zcode"
                    )
            })
            .map(normalized_source)
            .collect();
        self.set_internal(store.internal_sessions().unwrap_or_default());
        self.local
            .local(&sources, crate::models::now() as u64, Some(&store.db))
    }

    /// `read` plus token totals from imported history; active local sessions are imported promptly.
    pub fn read_with_usage(
        &mut self,
        settings: &Settings,
        now: SystemTime,
        store: &crate::store::Store,
    ) -> Snapshot {
        let mut snapshot = self.read_snapshot(settings, now, Some(&store.db));
        self.enrich_opencode_pending(&mut snapshot, settings);
        self.codex_approvals.update(&mut snapshot, settings);
        crate::session_interaction::promote_hook_requests(
            &mut snapshot.sessions,
            &crate::session_interaction::pending_hook_requests(&store.db),
        );
        self.enrich_input_state_keys(&mut snapshot);
        crate::pets::assign_quota_accounts(&mut snapshot, settings, store);
        self.usage.enrich(&mut snapshot, store, settings);
        snapshot
    }
    /// Probe in-memory OpenCode permission/form requests on a bounded cadence so the pet and
    /// orbit popup surface NeedsInput promptly even without the Feishu channel running.
    fn enrich_opencode_pending(&mut self, snapshot: &mut Snapshot, settings: &Settings) {
        let now_instant = std::time::Instant::now();
        let mut active_ids = HashSet::new();
        for session in &mut snapshot.sessions {
            if session.provider != "opencode"
                || session.machine_id != "local"
                || session.native_session.is_empty()
                || !matches!(
                    session.phase,
                    Phase::Working | Phase::Thinking | Phase::Tool | Phase::NeedsInput
                )
            {
                continue;
            }
            active_ids.insert(session.id.clone());
            let cached = self
                .opencode_probes
                .get(&session.id)
                .filter(|(at, _)| {
                    now_instant.duration_since(*at) < std::time::Duration::from_millis(2500)
                })
                .map(|(_, hit)| hit.clone());
            let hit = match cached {
                Some(hit) => hit,
                None => {
                    let found = settings
                        .sources
                        .iter()
                        .find(|s| {
                            s.id == session.source_id
                                && s.provider == "opencode"
                                && s.host_id.is_none()
                                && settings.session_source_enabled(s)
                        })
                        .and_then(|source| {
                            crate::channels::opencode::probe_pending_id(
                                source,
                                &session.native_session,
                            )
                        });
                    self.opencode_probes
                        .insert(session.id.clone(), (now_instant, found.clone()));
                    found
                }
            };
            if let Some((kind, item_id)) = hit {
                session.phase = Phase::NeedsInput;
                session.input_request = format!("opencode:{kind}:{item_id}");
                session.input_kind = if kind == "permission" {
                    "approval"
                } else {
                    "question"
                }
                .into();
            }
        }
        self.opencode_probes.retain(|id, _| active_ids.contains(id));
    }
    fn enrich_input_state_keys(&self, snapshot: &mut Snapshot) {
        for session in &mut snapshot.sessions {
            if session.phase == Phase::NeedsInput {
                session.input_state_key = Some(crate::session_interaction::state_key(session));
            } else {
                session.input_state_key = None;
            }
        }
    }
    /// Sessions Aieyes started itself, as `internal-session:` kv keys.
    pub fn set_internal(&mut self, keys: HashSet<String>) {
        self.local.internal = keys;
    }
    pub fn read(&mut self, settings: &Settings, now: SystemTime) -> Snapshot {
        self.read_snapshot(settings, now, None)
    }
    fn read_snapshot(
        &mut self,
        settings: &Settings,
        now: SystemTime,
        db: Option<&rusqlite::Connection>,
    ) -> Snapshot {
        let now = seconds(now);
        let mut seen = HashSet::new();
        let sources: Vec<_> = settings
            .sources
            .iter()
            .filter(|s| {
                s.subscription.is_none()
                    && settings.session_source_enabled(s)
                    && crate::contracts::provider(&s.provider).is_some_and(|p| p.sessions)
            })
            .map(normalized_source)
            .filter(|s| {
                let path = if s.host_id.is_none() {
                    fs::canonicalize(expand(&s.path))
                        .unwrap_or_else(|_| expand(&s.path))
                        .to_string_lossy()
                        .into_owned()
                } else {
                    s.path.trim_end_matches('/').into()
                };
                seen.insert(format!(
                    "{}:{}:{path}",
                    s.host_id.as_deref().unwrap_or("local"),
                    s.provider
                ))
            })
            .collect();
        let local: Vec<_> = sources
            .iter()
            .filter(|s| s.host_id.is_none())
            .cloned()
            .collect();
        let mut snapshot = self.local.local(&local, now, db);
        let hosts: HashSet<_> = sources.iter().filter_map(|s| s.host_id.clone()).collect();
        self.remote.retain(|id, _| hosts.contains(id));
        for id in hosts {
            let Some(host) = settings.hosts.iter().find(|h| h.id == id) else {
                continue;
            };
            let sources: Vec<_> = sources
                .iter()
                .filter(|s| s.host_id.as_ref() == Some(&id))
                .cloned()
                .collect();
            let key = crate::models::hash(&format!(
                "{}:{}",
                serde_json::to_string(host).unwrap_or_default(),
                serde_json::to_string(&sources).unwrap_or_default()
            ));
            let worker = self
                .remote
                .entry(id.clone())
                .or_insert_with(|| RemoteWorker::new(key.clone()));
            if worker.key != key {
                *worker = RemoteWorker::new(key);
            }
            let completed = worker.completions.as_ref().map(|rx| rx.try_recv());
            match completed {
                Some(Ok(result)) => worker.accept(result, &sources, &id, now),
                Some(Err(mpsc::TryRecvError::Disconnected)) => {
                    worker.requests = None;
                    worker.completions = None;
                    worker.context = None;
                    worker.accept(
                        Err("远程会话采集任务已退出，将自动重试".into()),
                        &sources,
                        &id,
                        now,
                    );
                }
                _ => {}
            }
            if !worker.pending
                && worker
                    .last
                    .is_none_or(|t| t.elapsed() >= Duration::from_secs(5))
                && let Err(error) = worker.request(host, &sources, now)
            {
                worker.accept(Err(error.to_string()), &sources, &id, now);
            }
            if worker.snapshot.sources.is_empty() {
                snapshot
                    .sources
                    .extend(sources.iter().map(|s| SourceHealth {
                        source_id: s.id.clone(),
                        provider: s.provider.clone(),
                        machine_id: id.clone(),
                        state: "connecting".into(),
                        checked_at: now,
                        ..Default::default()
                    }));
            }
            for session in &worker.snapshot.sessions {
                let age = now.saturating_sub(session.updated_at);
                if session.phase.terminal() {
                    if age < 90 {
                        snapshot.sessions.push(session.clone());
                    } else if age < 86400 {
                        let mut settled = session.clone();
                        settled.expired = true;
                        snapshot.settled_sessions.push(settled);
                    }
                } else if age < 3600 {
                    snapshot.sessions.push(session.clone());
                }
            }
            snapshot.settled_sessions.extend(
                worker
                    .snapshot
                    .settled_sessions
                    .iter()
                    .filter(|s| now.saturating_sub(s.updated_at) < 86400)
                    .cloned(),
            );
            snapshot.sources.extend(worker.snapshot.sources.clone());
        }
        snapshot.finish();
        self.titles.enrich(&mut snapshot, &local);
        snapshot
    }
}
#[cfg(test)]
fn parse(data: &[u8]) -> Option<Phase> {
    let mut state = Activity::default();
    for line in data
        .split_inclusive(|b| *b == b'\n')
        .filter(|l| l.last() == Some(&b'\n'))
    {
        if let Ok(v) = serde_json::from_slice::<Value>(line)
            && let Some(e) = session_events::codex(&v)
        {
            state.apply(e);
        }
    }
    state.phase
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{AgentConfiguration, Source};
    use serde_json::json;
    fn codex_metadata(source: &str) -> String {
        json!({"type":"session_meta","payload":{"id":"fixture","source":source}}).to_string() + "\n"
    }
    fn row(kind: &str, event: &str) -> String {
        format!(
            "{}\n",
            json!({"type":kind,"payload":{"type":event,"text":"private prompt"}})
        )
    }
    #[test]
    fn unchanged_eof_skips_reads_but_partial_appends_and_rotation_are_observed() {
        use std::io::Write;
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("session.jsonl");
        let cursor = |b: &FileBatch| Cursor {
            identity: b.identity.clone(),
            signature: b.signature.clone(),
            size: b.size,
            offset: b.offset,
            ..Default::default()
        };
        fs::write(&path, row("event_msg", "task_started")).unwrap();
        let first = read_file(&path, "codex", false, None).unwrap();
        assert!(first.read_bytes > 0);
        let cached = cursor(&first);
        let unchanged = read_file(&path, "codex", false, Some(&cached)).unwrap();
        assert_eq!(unchanged.read_bytes, 0);
        assert_eq!(unchanged.offset, first.size);
        let partial = row("event_msg", "task_complete");
        fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(partial.trim_end().as_bytes())
            .unwrap();
        let half = read_file(&path, "codex", false, Some(&cached)).unwrap();
        assert!(half.events.is_empty());
        assert_eq!(half.offset, first.offset);
        let repeated = read_file(&path, "codex", false, Some(&cursor(&half))).unwrap();
        assert!(
            repeated.read_bytes > 0,
            "Unfinished lines must remain readable"
        );
        fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(b"\n")
            .unwrap();
        let completed = read_file(&path, "codex", false, Some(&cursor(&half))).unwrap();
        assert_eq!(completed.events.len(), 1);
        assert_eq!(completed.offset, completed.size);
        fs::write(&path, row("event_msg", "task_started")).unwrap();
        assert!(
            read_file(&path, "codex", false, Some(&cursor(&completed)))
                .unwrap()
                .reset
        );
        fs::rename(&path, temp.path().join("old.jsonl")).unwrap();
        fs::write(&path, row("event_msg", "task_started")).unwrap();
        assert!(
            read_file(&path, "codex", false, Some(&cursor(&completed)))
                .unwrap()
                .reset
        );
        let initial = read_file(&path, "codex", false, None).unwrap();
        fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(row("event_msg", "task_started").repeat(12000).as_bytes())
            .unwrap();
        let bounded = read_file(&path, "codex", false, Some(&cursor(&initial))).unwrap();
        assert!(bounded.offset < bounded.size);
        let remainder = read_file(&path, "codex", false, Some(&cursor(&bounded))).unwrap();
        assert!(remainder.read_bytes > 0);
        assert!(remainder.offset > bounded.offset);
    }
    #[test]
    fn pet_input_wait_survives_unrelated_parallel_tool_output() {
        let call=json!({"type":"response_item","payload":{"type":"function_call","name":"functions.request_user_input","call_id":"ask"}}).to_string()+"\n";
        assert_eq!(parse(call.as_bytes()), Some(Phase::NeedsInput));
        let other=json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"other"}}).to_string()+"\n";
        let log = call
            + &other
            + &row("response_item", "function_call")
            + &row("response_item", "reasoning");
        assert_eq!(parse(log.as_bytes()), Some(Phase::NeedsInput));
        let answer=json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"ask"}}).to_string()+"\n";
        assert_eq!(parse((log + &answer).as_bytes()), Some(Phase::Working));
        assert_eq!(
            parse(row("event_msg", "error").as_bytes()),
            Some(Phase::Failed)
        );
    }
    #[test]
    fn cold_codex_tail_keeps_native_turn_and_stable_question_ids() {
        let mut state = Activity::default();
        let call = json!({"type":"response_item","payload":{"type":"function_call","name":"request_user_input_async","call_id":"ask","internal_chat_message_metadata_passthrough":{"turn_id":"native-turn"}}});
        state.apply(session_events::codex(&call).unwrap());
        assert_eq!(state.turn, "native-turn");
        assert_eq!(state.turn_started_at(), 0);
        assert_eq!(state.input_request(), "ask");
        let receipt = json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"ask","output":"{\"accepted\":true}","internal_chat_message_metadata_passthrough":{"turn_id":"native-turn"}}});
        state.apply(session_events::codex(&receipt).unwrap());
        state.apply(session_events::codex(&json!({"type":"response_item","payload":{"type":"function_call","name":"other","call_id":"other","internal_chat_message_metadata_passthrough":{"turn_id":"native-turn"}}})).unwrap());
        assert_eq!(state.phase, Some(Phase::NeedsInput));
        assert_eq!(state.input_request(), "ask");
    }

    #[test]
    fn qoder_cold_tail_recovers_only_the_latest_unfinished_prompt() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("qoder-session.jsonl");
        let line = |row: Value| row.to_string() + "\n";
        let prompt = |id: &str| {
            line(json!({
                "type":"user", "uuid":id, "sessionId":"qoder-session",
                "message":{"content":"prompt"}
            }))
        };
        let completed = line(json!({
            "type":"assistant", "sessionId":"qoder-session",
            "message":{"stop_reason":"end_turn"}
        }));
        let prefix = prompt("earlier") + &completed + &prompt("current");
        let attachment = line(json!({"type":"attachment", "padding":"x".repeat(100_000)}));
        let padding = attachment.repeat(4);
        let compact = line(json!({
            "type":"user", "uuid":"summary", "sessionId":"qoder-session",
            "isCompactSummary":true, "isCompactionPrefix":true,
            "message":{"content":"synthetic summary"}
        }));
        let tool = line(json!({
            "type":"assistant", "sessionId":"qoder-session",
            "message":{"content":[{"type":"tool_use", "id":"pending"}]}
        }));
        let completed_current = prefix.clone() + &completed;
        let older_than_limit = attachment.repeat(27);
        for provider in ["qoder", "qoder-cn"] {
            for (history, gap, expected) in [
                (&prefix, &padding, "current"),
                (&completed_current, &padding, ""),
                (&prefix, &older_than_limit, ""),
            ] {
                fs::write(&path, format!("{history}{gap}{compact}{tool}")).unwrap();
                let batch = read_file(&path, provider, false, None).unwrap();
                let mut activity = Activity::default();
                for event in batch.events {
                    activity.apply(event);
                }
                assert_eq!(activity.phase, Some(Phase::Tool));
                assert_eq!(activity.turn, expected);
                assert_eq!(batch.offset, batch.size);
            }
        }
    }

    #[test]
    fn async_question_remains_waiting_after_acceptance_until_turn_finishes() {
        let call = json!({"type":"response_item","payload":{"type":"function_call","name":"functions.request_user_input_async","call_id":"ask"}}).to_string()+"\n";
        let accepted = json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"ask","output":"{\"accepted\":true}"}}).to_string()+"\n";
        let pending = call.clone() + &accepted + &row("response_item", "reasoning");
        assert_eq!(parse(pending.as_bytes()), Some(Phase::NeedsInput));
        let answer = json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":format!("<send_user_message_question_reply>\n{}\n</send_user_message_question_reply>",json!([{"answer":"PRIVATE ANSWER","questionItemId":json!(["request_user_input_async","ask",0]).to_string()}]))}]}}).to_string()+"\n";
        assert_eq!(
            parse((pending.clone() + &answer).as_bytes()),
            Some(Phase::Working)
        );
        assert_eq!(
            parse((pending.clone() + &answer.replace("ask", "other")).as_bytes()),
            Some(Phase::NeedsInput)
        );
        assert_eq!(
            parse((pending.clone() + &row("event_msg", "task_complete")).as_bytes()),
            Some(Phase::Complete)
        );
        assert_eq!(
            parse((pending + &row("event_msg", "task_started")).as_bytes()),
            Some(Phase::Working)
        );
        let rejected = accepted.replace("true", "false");
        assert_eq!(parse((call + &rejected).as_bytes()), Some(Phase::Working));
    }

    #[test]
    fn lifecycle_terminal_events_and_partial_records() {
        let mut log = row("event_msg", "task_started") + &row("response_item", "reasoning");
        assert_eq!(parse(log.as_bytes()), Some(Phase::Thinking));
        log += &row("response_item", "custom_tool_call");
        assert_eq!(parse(log.as_bytes()), Some(Phase::Tool));
        log += &row("event_msg", "task_complete");
        log += &row("response_item", "reasoning");
        assert_eq!(parse(log.as_bytes()), Some(Phase::Complete));
        log += &row("event_msg", "task_started");
        log += &row("event_msg", "turn_aborted");
        assert_eq!(parse(log.as_bytes()), Some(Phase::Interrupted));
        log += row("event_msg", "task_started").trim_end();
        assert_eq!(parse(log.as_bytes()), Some(Phase::Interrupted));
        log += "\n";
        assert_eq!(parse(log.as_bytes()), Some(Phase::Working));
    }
    #[test]
    #[cfg(unix)]
    fn terminal_foreground_checks_match_the_process_group_and_exact_tty() {
        assert!(foreground_listing_matches(
            " 8512 8512 ttys002\n",
            "/dev/ttys002"
        ));
        assert!(!foreground_listing_matches(
            "2454 8512 ttys002",
            "/dev/ttys002"
        ));
        assert!(!foreground_listing_matches(
            "8512 8512 ttys002",
            "/dev/ttys003"
        ));
        assert!(!foreground_listing_matches("-1 -1 ??", "/dev/??"));
        assert!(!foreground_listing_matches(
            "8512 8512 ttys002 extra",
            "/dev/ttys002"
        ));
        assert!(!foreground_listing_matches("", "/dev/ttys002"));
    }
    #[test]
    fn focus_targets_walk_ancestors_and_reject_reused_or_exited_processes() {
        let pid = std::process::id();
        let mut system = sysinfo::System::new();
        system.refresh_processes(
            sysinfo::ProcessesToUpdate::Some(&[sysinfo::Pid::from_u32(pid)]),
            true,
        );
        let start = system
            .process(sysinfo::Pid::from_u32(pid))
            .unwrap()
            .start_time();
        let found = focus_target(pid, start);
        assert_eq!(found["status"], "found");
        let ancestors = found["ancestors"].as_array().unwrap();
        assert_eq!(ancestors[0]["pid"], pid);
        assert!(ancestors.len() >= 2, "The test runner has a parent process");
        assert!(
            ancestors.iter().all(|a| a.get("cmd").is_none()),
            "Arguments are never reported"
        );
        assert_eq!(
            focus_target(pid, start + 1)["status"],
            "exited",
            "A different start time is a reused pid"
        );
        assert_eq!(focus_target(u32::MAX - 7, 0)["status"], "exited");
        assert!(process_matches(pid, start) && !process_matches(pid, start + 1));
    }
    #[test]
    fn hook_lifecycle_keeps_unambiguous_focus_metadata_without_borrowing_another_session() {
        let log = LiveSession {
            id: "desktop".into(),
            native_session: "01234567-89ab-4cde-8f01-23456789abcd".into(),
            provider: "codex".into(),
            client: "codex_desktop".into(),
            evidence: "log".into(),
            phase: Phase::Working,
            pid: Some(42),
            process_start: Some(100),
            event_at: 1_000,
            ..Default::default()
        };
        let hook = LiveSession {
            evidence: "hook".into(),
            client: String::new(),
            phase: Phase::NeedsInput,
            pid: None,
            process_start: None,
            event_at: 2_000,
            ..log.clone()
        };
        for rows in [
            vec![log.clone(), hook.clone()],
            vec![hook.clone(), log.clone()],
        ] {
            let mut snapshot = Snapshot {
                sessions: rows,
                ..Default::default()
            };
            for _ in 0..2 {
                snapshot.finish();
                let merged = &snapshot.sessions[0];
                assert_eq!(merged.phase, Phase::NeedsInput);
                assert_eq!((merged.pid, merged.process_start), (Some(42), Some(100)));
                assert!(
                    session_deep_link(&merged.provider, &merged.client, &merged.native_session)
                        .is_some()
                );
            }
        }
        let mut snapshot = Snapshot {
            sessions: vec![
                log.clone(),
                LiveSession {
                    pid: Some(43),
                    client: "codex_cli_rs".into(),
                    ..log
                },
                hook,
            ],
            ..Default::default()
        };
        snapshot.finish();
        assert!(snapshot.sessions[0].client.is_empty());
        assert!(
            snapshot.sessions[0].pid.is_none(),
            "Conflicting process observations cannot supply a focus target"
        );
    }
    #[test]
    fn desktop_thread_links_require_native_desktop_identity_and_an_exact_uuid() {
        let id = "01234567-89ab-4cde-8f01-23456789abcd";
        for (provider, client) in [
            ("chatgpt-work", ""),
            ("codex", "codex_desktop"),
            ("codex", session_events::CODEX_WORK_ORIGINATOR),
        ] {
            assert_eq!(
                session_deep_link(provider, client, id),
                Some(format!("codex://threads/{id}"))
            );
        }
        assert!(session_deep_link("codex", "codex_cli_rs", id).is_none());
        assert!(session_deep_link("claude", "codex_desktop", id).is_none());
        for id in [
            "",
            "../new",
            "01234567-89ab-4cde-8f01-23456789abcd?prompt=bad",
            "01234567-89ab-4cde-8f01-23456789abcz",
        ] {
            assert!(session_deep_link("chatgpt-work", "", id).is_none());
        }
    }
    #[test]
    fn the_session_capability_matches_the_providers_the_monitor_reads() {
        // Every source of a provider declared with "sessions" reports health; no other provider is read.
        let temp = tempfile::tempdir().unwrap();
        let mut sources = vec![];
        for provider in crate::contracts::PROVIDERS {
            let path = temp.path().join(provider.id);
            for state in [path.join(".aieyes"), path.join("cli/.aieyes")] {
                fs::create_dir_all(&state).unwrap();
                fs::write(state.join("session-hooks-disabled"), "").unwrap();
            }
            sources.push(Source {
                id: provider.id.into(),
                name: provider.id.into(),
                provider: provider.id.into(),
                path: path.to_string_lossy().into(),
                ..Source::default()
            });
        }
        let settings = Settings {
            sources,
            ..Default::default()
        };
        let snapshot = SessionMonitor::default().read(&settings, SystemTime::now());
        let read: std::collections::BTreeSet<_> = snapshot
            .sources
            .iter()
            .map(|s| s.provider.as_str())
            .collect();
        let declared: std::collections::BTreeSet<_> = crate::contracts::PROVIDERS
            .iter()
            .filter(|p| p.sessions)
            .map(|p| p.id)
            .collect();
        assert_eq!(read, declared);
        assert!(
            declared
                .iter()
                .all(|id| crate::contracts::provider(id).unwrap().machines),
            "Session sources are machine directories"
        );
    }
    #[test]
    fn source_scope_expiry_deduplication_and_unavailability() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("session.jsonl");
        fs::write(
            &file,
            codex_metadata("cli") + &row("event_msg", "task_started"),
        )
        .unwrap();
        let now = fs::metadata(&file).unwrap().modified().unwrap();
        let source = Source {
            id: "one".into(),
            name: "本机".into(),
            path: temp.path().to_string_lossy().into(),
            ..Source::default()
        };
        let mut monitor = SessionMonitor::default();
        let mut settings = Settings {
            sources: vec![source.clone(), source.clone()],
            ..Default::default()
        };
        let live = monitor.read(&settings, now);
        assert_eq!(live.active_count(), 1);
        assert!(
            !serde_json::to_string(&live)
                .unwrap()
                .contains("private prompt")
        );
        assert_eq!(
            monitor
                .read(&settings, now + Duration::from_secs(181))
                .phase(),
            Some(Phase::Unknown)
        );
        assert!(
            monitor
                .read(&settings, now + Duration::from_secs(3601))
                .sessions
                .is_empty()
        );
        settings.agents = vec![AgentConfiguration {
            provider: "codex".into(),
            enabled: false,
            machine_ids: vec!["local".into()],
        }];
        assert!(monitor.read(&settings, now).sessions.is_empty());
        settings.agents[0].enabled = true;
        assert_eq!(monitor.read(&settings, now).active_count(), 1);
        settings.local_session_monitoring_enabled = false;
        assert!(settings.source_enabled(&source));
        let records = monitor.read(&settings, now);
        assert!(records.sessions.is_empty() && records.sources.is_empty());
        settings.local_session_monitoring_enabled = true;
        assert_eq!(monitor.read(&settings, now).active_count(), 1);
        settings.agents[0].machine_ids.clear();
        assert!(monitor.read(&settings, now).sessions.is_empty());
        settings.agents[0].machine_ids.push("local".into());
        settings.agents.push(settings.agents[0].clone());
        assert!(monitor.read(&settings, now).sessions.is_empty());
        settings.agents.clear();
        let disabled = Source {
            enabled: false,
            ..source.clone()
        };
        let remote = Source {
            host_id: Some("host".into()),
            ..source.clone()
        };
        settings.hosts.push(crate::models::Host {
            id: "host".into(),
            session_monitoring_enabled: false,
            ..Default::default()
        });
        settings.sources = vec![remote.clone()];
        assert!(settings.source_enabled(&remote));
        assert!(monitor.read(&settings, now).sources.is_empty());
        assert!(monitor.remote.is_empty());
        settings.hosts.clear();
        settings.sources = vec![disabled, remote];
        assert!(monitor.read(&settings, now).sessions.is_empty());
        let missing = Source {
            path: temp.path().join("missing").to_string_lossy().into(),
            ..source
        };
        settings.sources = vec![missing];
        assert!(monitor.read(&settings, now).unavailable);
    }
    #[test]
    fn completed_sessions_expire_even_when_cached() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("session.jsonl");
        fs::write(
            &file,
            codex_metadata("cli") + &row("event_msg", "task_complete"),
        )
        .unwrap();
        let now = fs::metadata(&file).unwrap().modified().unwrap();
        let settings = Settings {
            sources: vec![Source {
                path: file.to_string_lossy().into(),
                ..Source::default()
            }],
            ..Default::default()
        };
        let mut monitor = SessionMonitor::default();
        assert_eq!(monitor.read(&settings, now).phase(), Some(Phase::Complete));
        assert!(
            monitor
                .read(&settings, now + Duration::from_secs(90))
                .sessions
                .is_empty()
        );
    }
}

#[cfg(test)]
mod adapter_tests {
    use super::*;
    use std::io::Write;
    #[test]
    fn harness_session_state_resumes_at_validated_eof_and_retries_torn_frames() {
        for compressed in [false, true] {
            for count in [10, 3000] {
                let temp = tempfile::tempdir().unwrap();
                let path = temp.path().join(if compressed {
                    "session.v4.jsonl.zstd"
                } else {
                    "session.v4.jsonl"
                });
                let now = seconds(SystemTime::now());
                let mut content =
                    json!({"type":"session","version":4,"id":"native-session","isSeeded":true})
                        .to_string()
                        + "\n";
                for index in 0..count {
                    content += &format!(
                        "{}\n",
                        json!({"type":"turn/end","time":now*1000,"seq":index,"data":{"turn":index,"reason":{"kind":"completed"}},"content":format!("PRIVATE-{index}")})
                    );
                }
                let encode = |raw: &str| {
                    if compressed {
                        zstd::stream::encode_all(raw.as_bytes(), 1).unwrap()
                    } else {
                        raw.as_bytes().to_vec()
                    }
                };
                let initial = encode(&content);
                fs::write(&path, &initial).unwrap();
                let first = read_dsh_session(&path, None).unwrap();
                assert_eq!(first.read_bytes, initial.len() as u64);
                assert_eq!(
                    first.events.len(),
                    1,
                    "Inherited turns must not change live state"
                );
                let prior = Cursor {
                    continuation: first.continuation,
                    ..Default::default()
                };
                let added = encode(&format!(
                    "{{\"type\":\"session/end-seed\"}}\n{}\n",
                    json!({"type":"turn/start","time":now*1000,"data":{"turn":count}})
                ));
                if compressed {
                    fs::OpenOptions::new()
                        .append(true)
                        .open(&path)
                        .unwrap()
                        .write_all(&added[..added.len() - 1])
                        .unwrap();
                    assert!(read_dsh_session(&path, Some(&prior)).is_err());
                    fs::OpenOptions::new()
                        .append(true)
                        .open(&path)
                        .unwrap()
                        .write_all(&added[added.len() - 1..])
                        .unwrap();
                } else {
                    fs::OpenOptions::new()
                        .append(true)
                        .open(&path)
                        .unwrap()
                        .write_all(&added)
                        .unwrap();
                }
                let next = read_dsh_session(&path, Some(&prior)).unwrap();
                assert!(!next.reset);
                assert_eq!(
                    next.read_bytes,
                    added.len() as u64,
                    "Prior history size {count} must not affect appended state reads"
                );
                assert_eq!(next.events.len(), 1);
                assert_eq!(next.events[0].kind, "start");
                assert!(!next.continuation.to_string().contains("PRIVATE"));
            }
        }
    }
    #[test]
    fn zcode_live_hooks_resume_until_settlement_and_respect_disabled_monitoring() {
        let temp = tempfile::tempdir().unwrap();
        let source = source(temp.path(), "zcode");
        let path = temp.path().join("cli/db/db.sqlite");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE turn_usage(session_id TEXT,turn_id TEXT,status TEXT,started_at INTEGER,completed_at INTEGER);CREATE TABLE model_usage(session_id TEXT,turn_id TEXT,status TEXT);CREATE TABLE tool_usage(session_id TEXT,turn_id TEXT,status TEXT);").unwrap();
        let root = session_hooks::event_root(&source);
        fs::create_dir_all(&root).unwrap();
        let file = root.join("session.jsonl");
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let append = |kind: &str, turn: &str, offset: u64| {
            writeln!(
                fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&file)
                    .unwrap(),
                "{}",
                json!({"kind":kind,"session":"s","turn":turn,"at":now*1000+offset})
            )
            .unwrap();
        };
        append("UserPromptSubmit", "t", 0);
        let mut reader = Reader::default();
        let key = session_hooks::key(&source);
        reader.hooks.insert(
            key.clone(),
            (
                Instant::now(),
                session_hooks::HookStatus {
                    source_id: source.id.clone(),
                    provider: "zcode".into(),
                    machine_id: "local".into(),
                    config_path: String::new(),
                    state: "installed".into(),
                    error: None,
                },
            ),
        );
        let poll = |reader: &mut Reader| {
            let mut snapshot = reader.local(std::slice::from_ref(&source), now, None);
            snapshot.finish();
            assert!(!snapshot.unavailable);
            snapshot
        };
        assert_eq!(poll(&mut reader).phase(), Some(Phase::Working));
        assert!(
            reader
                .cursors
                .contains_key(local_session_path(&file).to_str().unwrap())
        );
        assert_eq!(reader.database_reads, 1);
        assert!(
            reader.collect_local(&source, now).files[0]
                .events
                .is_empty(),
            "An unchanged hook file must retain its incremental cursor"
        );
        assert_eq!(
            reader.database_reads, 1,
            "Unchanged native statistics must not be queried again"
        );
        append("Stop", "t", 1);
        assert_eq!(poll(&mut reader).phase(), Some(Phase::Working));
        append("PreToolUse", "t", 2);
        assert_eq!(poll(&mut reader).phase(), Some(Phase::Tool));
        db.execute(
            "INSERT INTO turn_usage VALUES('s','t','completed',?1,?2)",
            [now * 1000, now * 1000 + 3],
        )
        .unwrap();
        assert_eq!(poll(&mut reader).phase(), Some(Phase::Complete));
        // The old failure and a new prompt share a second. The older turn
        // must not win solely because failures have a higher UI priority.
        db.execute("UPDATE turn_usage SET status='error'", [])
            .unwrap();
        append("UserPromptSubmit", "next", 4);
        assert_eq!(poll(&mut reader).phase(), Some(Phase::Working));
        reader.hooks.get_mut(&key).unwrap().1.state = "disabled".into();
        assert_eq!(poll(&mut reader).phase(), Some(Phase::Failed));
        reader.hooks.get_mut(&key).unwrap().1.state = "installed".into();
        assert_eq!(poll(&mut reader).phase(), Some(Phase::Working));
        db.execute(
            "UPDATE turn_usage SET turn_id='next',status='future-status',completed_at=?1",
            [now * 1000 + 5],
        )
        .unwrap();
        assert_eq!(poll(&mut reader).phase(), Some(Phase::Unknown));
    }
    fn source(root: &Path, provider: &str) -> Source {
        Source {
            id: provider.into(),
            provider: provider.into(),
            name: provider.into(),
            path: root.to_string_lossy().into_owned(),
            ..Default::default()
        }
    }

    #[cfg(unix)]
    #[test]
    fn codex_live_approval_opens_a_card_when_the_transcript_is_still_in_tool_phase() {
        use crate::session_interaction;
        use std::os::unix::net::UnixListener;
        use tungstenite::Message;

        const NATIVE: &str = "11111111-2222-4333-8444-555555555555";
        let dir = tempfile::tempdir_in("/tmp").unwrap();
        let root = dir.path().canonicalize().unwrap();
        let control = root.join("app-server-control");
        fs::create_dir(&control).unwrap();
        let listener = UnixListener::bind(control.join("app-server-control.sock")).unwrap();
        let server = std::thread::spawn(move || {
            let thread =
                json!({"id":NATIVE,"status":{"type":"active","activeFlags":["waitingOnApproval"]}});
            for connection in 0..2 {
                let (stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut ws = tungstenite::accept(stream).unwrap();
                while let Ok(Message::Text(text)) = ws.read() {
                    let rpc: Value = serde_json::from_str(&text).unwrap();
                    let method = rpc["method"].as_str().unwrap();
                    let result = match method {
                        "initialize" => json!({}),
                        "initialized" => continue,
                        "thread/list" if connection == 0 => {
                            assert_eq!(rpc["params"]["includedThreadIds"], json!([NATIVE]));
                            json!({"data":[thread]})
                        }
                        "thread/read" | "thread/resume" if connection == 1 => {
                            json!({"thread":thread})
                        }
                        "thread/loaded/list" if connection == 1 => json!({"data":[NATIVE]}),
                        "thread/turns/list" if connection == 1 => json!({"data":[{"id":"turn"}]}),
                        _ => panic!("unexpected RPC: {method}"),
                    };
                    ws.send(Message::Text(
                        json!({"id":rpc["id"],"result":result}).to_string().into(),
                    ))
                    .unwrap();
                    if method == "thread/resume" {
                        for (id, prompt, item) in [
                            (
                                7,
                                "item/commandExecution/requestApproval",
                                json!({"command":"/bin/pwd"}),
                            ),
                            (8, "item/tool/requestUserInput", json!({"questions":[]})),
                        ] {
                            let mut params = item;
                            params["threadId"] = json!(NATIVE);
                            params["turnId"] = json!("turn");
                            params["itemId"] = json!(id.to_string());
                            ws.send(Message::Text(
                                json!({"id":id,"method":prompt,"params":params})
                                    .to_string()
                                    .into(),
                            ))
                            .unwrap();
                        }
                    }
                }
            }
        });

        let settings = Settings {
            sources: vec![source(&root, "codex")],
            ..Default::default()
        };
        let store = crate::store::Store::open(&root.join("data")).unwrap();
        store.save_settings(&settings).unwrap();
        let mut snapshot = Snapshot {
            sessions: vec![LiveSession {
                id: "session".into(),
                source_id: "codex".into(),
                provider: "codex".into(),
                machine_id: "local".into(),
                native_session: NATIVE.into(),
                turn_id: "turn".into(),
                phase: Phase::Tool,
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut monitor = SessionMonitor::default();
        let deadline = Instant::now() + Duration::from_secs(1);
        while snapshot.sessions[0].phase != Phase::NeedsInput && Instant::now() < deadline {
            monitor.codex_approvals.update(&mut snapshot, &settings);
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(snapshot.sessions[0].phase, Phase::NeedsInput);
        monitor.enrich_input_state_keys(&mut snapshot);
        session_interaction::observe(&store, &snapshot).unwrap();
        let card = session_interaction::call(
            &store,
            "sessions.interaction.inspect",
            json!({"sessionId":"session"}),
        )
        .unwrap();
        assert_eq!(card["kind"], "approval");
        assert_eq!(card["canRespond"], true);
        assert_eq!(card["approval"]["command"], "/bin/pwd");
        server.join().unwrap();
    }

    #[test]
    fn trae_ide_process_status_does_not_create_sessions_or_failures() {
        let temp = tempfile::tempdir().unwrap();
        let source = source(temp.path(), "trae-cn");
        let mut reader = Reader::default();
        for running in [true, false] {
            let batch: SourceBatch =
                serde_json::from_value(json!({"sourceId":source.id,"processRunning":running}))
                    .unwrap();
            let snapshot = reader.consume(&source, batch, 100, 100, "local", None);
            assert!(snapshot.sessions.is_empty());
            assert_eq!(snapshot.active_count(), 0);
            assert_eq!(snapshot.sources[0].state, "healthy");
            assert_eq!(snapshot.sources[0].process_running, Some(running));
            assert_eq!(
                serde_json::to_value(&snapshot).unwrap()["sources"][0]["processRunning"],
                running
            );
        }
        let batch = reader.collect_local(&source, crate::models::now() as u64);
        assert!(batch.files.is_empty());
        assert!(batch.error.is_none());
        assert!(batch.process_running.is_some());
    }
    fn hooks_only(root: &Path) {
        fs::create_dir_all(root.join(".aieyes/session-events")).unwrap();
        fs::write(root.join(".aieyes/session-hooks-disabled"), b"disabled").unwrap();
    }
    #[test]
    fn unchanged_database_is_not_reopened_and_wal_and_replacement_invalidate() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("conversations");
        fs::create_dir(&dir).unwrap();
        let path = dir.join("a.db");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE trajectory_meta(cascade_id TEXT);INSERT INTO trajectory_meta VALUES('a');CREATE TABLE steps(idx INTEGER,step_type INTEGER,status INTEGER,step_payload TEXT);INSERT INTO steps VALUES(0,14,3,'');").unwrap();
        let source = source(temp.path(), "antigravity");
        let mut reader = Reader::default();
        let at = seconds(SystemTime::now());
        assert_eq!(reader.collect_local(&source, at).files.len(), 1);
        assert_eq!(reader.database_reads, 1);
        for offset in 0..10 {
            assert_eq!(reader.collect_local(&source, at + offset).files.len(), 1);
        }
        assert_eq!(
            reader.database_reads, 1,
            "No-change rounds must not reopen the database"
        );
        db.execute("INSERT INTO steps VALUES(1,21,9,'')", [])
            .unwrap();
        assert!(
            reader.collect_local(&source, at + 10).files[0]
                .steps
                .is_some()
        );
        assert_eq!(reader.database_reads, 2);
        drop(db);
        let replacement = dir.join("new.db");
        let db = rusqlite::Connection::open(&replacement).unwrap();
        db.execute_batch("CREATE TABLE trajectory_meta(cascade_id TEXT);INSERT INTO trajectory_meta VALUES('b');CREATE TABLE steps(idx INTEGER,step_type INTEGER,status INTEGER,step_payload TEXT);").unwrap();
        drop(db);
        fs::rename(replacement, &path).unwrap();
        reader.collect_local(&source, at + 11);
        assert_eq!(reader.database_reads, 3);
    }
    #[test]
    fn agy_empty_wal_lifecycle_preserves_activity_and_database_cache() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("conversations");
        fs::create_dir(&dir).unwrap();
        let path = dir.join("session.db");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE trajectory_meta(cascade_id TEXT);INSERT INTO trajectory_meta VALUES('session');CREATE TABLE steps(idx INTEGER,step_type INTEGER,status INTEGER);INSERT INTO steps VALUES(0,14,3);")
            .unwrap();
        drop(db);
        let now = SystemTime::now();
        let activity = now - Duration::from_secs(60);
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(activity)
            .unwrap();
        let signature = database_fingerprint(&path);
        let source = source(temp.path(), "antigravity");
        let mut reader = Reader::default();
        // A read-only SQLite connection can create an empty WAL beside an old DB.
        let first = reader.collect_local(&source, seconds(now));
        assert!(first.error.is_none(), "{:?}", first.error);
        assert_eq!(first.files.len(), 1);
        assert_eq!(first.files[0].modified, seconds(activity));
        assert_eq!(database_fingerprint(&path), signature);
        for size in [0, 32] {
            fs::write(dir.join("session.db-wal"), vec![0; size]).unwrap();
            assert_eq!(modified(&path), seconds(activity));
            assert_eq!(database_fingerprint(&path), signature);
            let cached = reader.collect_local(&source, seconds(now) + 61);
            assert!(cached.error.is_none(), "{:?}", cached.error);
            assert_eq!(cached.files.len(), 1);
            assert!(cached.files[0].steps.is_none());
        }
        assert_eq!(reader.database_reads, 1);
    }
    #[test]
    fn agy_empty_wal_history_does_not_exhaust_recent_session_limit() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("conversations");
        fs::create_dir(&dir).unwrap();
        let template = temp.path().join("template.db");
        let db = rusqlite::Connection::open(&template).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE trajectory_meta(cascade_id TEXT);INSERT INTO trajectory_meta VALUES('session');CREATE TABLE steps(idx INTEGER,step_type INTEGER,status INTEGER);INSERT INTO steps VALUES(0,14,3);")
            .unwrap();
        drop(db);
        let now = SystemTime::now();
        let old = now - Duration::from_secs(2 * 86400);
        for index in 0..300 {
            let path = dir.join(format!("old-{index}.db"));
            fs::copy(&template, &path).unwrap();
            File::options()
                .write(true)
                .open(&path)
                .unwrap()
                .set_modified(old)
                .unwrap();
            fs::write(path.with_extension("db-wal"), vec![0; (index % 2) * 32]).unwrap();
        }
        let live = dir.join("live.db");
        fs::copy(&template, &live).unwrap();
        let db = rusqlite::Connection::open(&live).unwrap();
        db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)").unwrap();
        File::options()
            .write(true)
            .open(&live)
            .unwrap()
            .set_modified(old)
            .unwrap();
        // Only its WAL contains a new event; discovery must still find it.
        db.execute("INSERT INTO steps VALUES(1,138,9)", []).unwrap();
        let source = source(temp.path(), "antigravity");
        let mut reader = Reader::default();
        let at = seconds(now);
        let batch = reader.collect_local(&source, at);
        assert!(batch.error.is_none(), "{:?}", batch.error);
        assert_eq!(batch.overflow, 0);
        assert_eq!(batch.files.len(), 1);
        assert_eq!(reader.database_reads, 1);
        let snapshot = reader.consume(&source, batch, at, at, "local", None);
        assert_eq!(snapshot.sources[0].state, "healthy");
        assert_eq!(snapshot.sessions.len(), 1);
        assert_eq!(snapshot.sessions[0].phase, Phase::NeedsInput);
    }
    #[test]
    fn agy_touched_history_uses_step_time_and_unknown_sessions_expire() {
        let temp = tempfile::tempdir().unwrap();
        let source = source(temp.path(), "antigravity");
        let mut reader = Reader::default();
        let path = temp.path().join("s.db");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE trajectory_meta(cascade_id TEXT);INSERT INTO trajectory_meta VALUES('old');CREATE TABLE steps(idx INTEGER,step_type INTEGER,status INTEGER,metadata BLOB);").unwrap();
        let metadata = [0x0a_u8, 3, 8, 0x8f, 0x4e, 0x42, 3, 8, 0x90, 0x4e];
        db.execute("INSERT INTO steps VALUES(0,15,3,?1)", [metadata.as_slice()])
            .unwrap();
        assert_eq!(read_db(&path).unwrap().activity_at, 10_000);
        let batch = |at| SourceBatch {
            files: vec![FileBatch {
                key: "old.db".into(),
                modified: 10_000,
                activity_at: at,
                session: "old".into(),
                steps: Some(vec![(0, 14, 3), (1, 15, 3)]),
                reset: true,
                database: true,
                ..Default::default()
            }],
            ..Default::default()
        };
        let snapshot = reader.consume(&source, batch(9_990), 20_000, 10_000, "ssh", None);
        assert_eq!(snapshot.sessions.len(), 1);
        assert_eq!(snapshot.sessions[0].phase, Phase::Unknown);
        assert_eq!(snapshot.sessions[0].updated_at, 19_990);
        assert!(
            reader
                .consume(&source, batch(9_000), 20_000, 10_000, "ssh", None)
                .sessions
                .is_empty()
        );
        // Older schemas still use mtime, but cannot retain unconfirmed sessions for an hour.
        assert!(
            reader
                .consume(&source, batch(0), 20_181, 10_181, "ssh", None)
                .sessions
                .is_empty()
        );
        let mut waiting = batch(9_000);
        waiting.files[0].steps = Some(vec![(0, 14, 3), (1, 138, 9)]);
        assert_eq!(
            reader
                .consume(&source, waiting, 20_000, 10_000, "ssh", None)
                .sessions[0]
                .phase,
            Phase::NeedsInput
        );
    }
    #[test]
    fn agy_child_parent_id_propagates_from_database_to_hook_rows() {
        fn field(tag: u8, value: &[u8]) -> Vec<u8> {
            [vec![(tag << 3) | 2, value.len() as u8], value.to_vec()].concat()
        }

        let temp = tempfile::tempdir().unwrap();
        let agy_home = temp.path().join("antigravity-cli");
        let conv_dir = agy_home.join("conversations");
        fs::create_dir_all(&conv_dir).unwrap();
        let parent_id = "00000000-0000-7000-8000-000000000021";
        let sub_id = "00000000-0000-7000-8000-000000000022";
        let db_path = conv_dir.join(format!("{sub_id}.db"));
        let db = rusqlite::Connection::open(&db_path).unwrap();
        db.execute_batch(
            "CREATE TABLE trajectory_meta(cascade_id TEXT);
             CREATE TABLE steps(idx INTEGER, step_type INTEGER, status INTEGER);
             CREATE TABLE trajectory_metadata_blob(id TEXT, data BLOB);",
        )
        .unwrap();
        db.execute("INSERT INTO trajectory_meta VALUES(?1)", [sub_id])
            .unwrap();
        db.execute("INSERT INTO steps VALUES(0,101,3),(1,15,3)", [])
            .unwrap();
        let source = source(&agy_home, "antigravity");
        let expected_parent = crate::models::hash(&format!("local:antigravity:{parent_id}"));
        let hook = FileBatch {
            key: temp.path().join("hook.jsonl").to_string_lossy().into(),
            modified: 10_000,
            hook: true,
            events: vec![session_events::Event {
                kind: "Stop".into(),
                at: 10_000_000,
                session: sub_id.into(),
                failed: true,
                fully_idle: Some(true),
                ..Default::default()
            }],
            ..Default::default()
        };
        let call = [field(2, b"run_workflow"), field(3, b"private arguments")].concat();
        let caller = [field(1, parent_id.as_bytes()), field(3, &call)].concat();
        for blob in [
            field(5, parent_id.as_bytes()),
            field(12, &field(1, &caller)),
        ] {
            db.execute("DELETE FROM trajectory_metadata_blob", [])
                .unwrap();
            db.execute(
                "INSERT INTO trajectory_metadata_blob VALUES('main', ?1)",
                [blob],
            )
            .unwrap();
            let child = read_db(&db_path).unwrap();
            assert_eq!(child.parent_session, parent_id);

            // The hook can still be grouped when its own DB was outside the scan.
            let hook_only = SourceBatch {
                files: vec![hook.clone()],
                ..Default::default()
            };
            let snap = Reader::default().consume(&source, hook_only, 10_050, 10_050, "local", None);
            assert_eq!(snap.sessions.len(), 1);
            assert_eq!(snap.sessions[0].native_session, sub_id);
            assert_eq!(snap.sessions[0].parent_id, expected_parent);

            let parent = FileBatch {
                key: conv_dir
                    .join(format!("{parent_id}.db"))
                    .to_string_lossy()
                    .into(),
                session: parent_id.into(),
                modified: 10_000,
                steps: Some(vec![(0, 14, 3), (1, 138, 9)]),
                ..Default::default()
            };
            let batch = SourceBatch {
                files: vec![parent, child, hook.clone()],
                ..Default::default()
            };
            let mut snap = Reader::default().consume(&source, batch, 10_050, 10_050, "local", None);
            snap.finish();
            assert_eq!(snap.sessions.len(), 1);
            assert_eq!(snap.sessions[0].id, expected_parent);
            assert_eq!(snap.sessions[0].subagent_count, 1);
            assert!(
                snap.sessions[0]
                    .member_sessions
                    .iter()
                    .any(|id| id == sub_id)
            );
        }
    }
    #[test]
    fn agy_settled_database_overrides_stale_hook_and_keeps_expired_live_settled_sessions() {
        let base_id = "local:antigravity:session-1".to_string();
        let make_hook =
            |phase: Phase, background: bool, turn_started_at: u64, event_at: u64| LiveSession {
                id: base_id.clone(),
                source_id: "local-agy".into(),
                provider: "antigravity".into(),
                machine_id: "local".into(),
                native_session: "session-1".into(),
                evidence: "hook".into(),
                phase,
                background,
                turn_id: "1796000000000-7".into(),
                turn_started_at,
                event_at,
                updated_at: event_at / 1000,
                pid: Some(4242),
                process_start: Some(999),
                control_process: Some(ControlProcess {
                    pid: 4242,
                    start: 999,
                }),
                ..Default::default()
            };
        let make_db = |phase: Phase, event_at: u64, expired: bool| LiveSession {
            id: base_id.clone(),
            source_id: "local-agy".into(),
            provider: "antigravity".into(),
            machine_id: "local".into(),
            native_session: "session-1".into(),
            evidence: "database".into(),
            phase,
            turn_id: "step-366".into(),
            event_at,
            updated_at: event_at / 1000,
            expired,
            ..Default::default()
        };

        // 1. Manual cancel (no Stop hook) + Error 524 during background step (Stop failed, fullyIdle=false):
        // DB Failed/Interrupted overrides stale hook regardless of push order, clears background,
        // inherits hook turn_id/turn_started_at, and preserves pid/control_process.
        for (db_phase, hook_bg) in [(Phase::Interrupted, false), (Phase::Failed, true)] {
            for reversed in [false, true] {
                let hook = make_hook(Phase::Working, hook_bg, 10_000_500, 10_005_900);
                let db = make_db(db_phase, 10_005_000, false);
                let mut snap = Snapshot {
                    sessions: if reversed {
                        vec![db, hook]
                    } else {
                        vec![hook, db]
                    },
                    ..Default::default()
                };
                snap.finish();
                assert_eq!(snap.sessions.len(), 1);
                let s = &snap.sessions[0];
                assert_eq!(s.phase, db_phase);
                assert!(!s.background);
                assert_eq!(s.turn_id, "1796000000000-7");
                assert_eq!(s.turn_started_at, 10_000_500);
                assert_eq!(s.pid, Some(4242));
                assert!(s.control_process.is_some());
            }
        }

        // 2. When hook and DB both report the same terminal phase, keep hook so WAL mtime bumps
        // never flip turn_id between hook and DB formats.
        let mut same = Snapshot {
            sessions: vec![
                make_hook(Phase::Failed, false, 10_000_500, 10_005_500),
                make_db(Phase::Failed, 10_008_000, false),
            ],
            ..Default::default()
        };
        same.finish();
        assert_eq!(same.sessions[0].evidence, "hook");
        assert_eq!(same.sessions[0].turn_id, "1796000000000-7");

        // 3. A newer turn started after the DB error immediately returns to Working.
        let mut resumed = Snapshot {
            sessions: vec![
                make_db(Phase::Failed, 10_005_000, false),
                make_hook(Phase::Working, false, 10_010_000, 10_010_500),
            ],
            ..Default::default()
        };
        resumed.finish();
        assert_eq!(resumed.sessions[0].phase, Phase::Working);

        // 4. An expired settled DB row stays hidden from visible sessions yet moves into
        // settled_sessions with the hook's live process preserved.
        let mut expired = Snapshot {
            sessions: vec![
                make_hook(Phase::Working, true, 10_000_500, 10_005_900),
                make_db(Phase::Failed, 10_005_000, true),
            ],
            ..Default::default()
        };
        expired.finish();
        assert!(expired.sessions.is_empty());
        assert_eq!(expired.settled_sessions.len(), 1);
        assert_eq!(expired.settled_sessions[0].phase, Phase::Failed);
        assert_eq!(expired.settled_sessions[0].pid, Some(4242));
        assert!(expired.settled_sessions[0].control_process.is_some());
    }
    #[test]
    fn watcher_path_aliases_share_one_database_cache_entry() {
        use std::sync::{
            Arc,
            atomic::{AtomicBool, AtomicU8},
        };
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("conversations");
        fs::create_dir(&dir).unwrap();
        let path = dir.join("a.db");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE trajectory_meta(cascade_id TEXT);INSERT INTO trajectory_meta VALUES('a');CREATE TABLE steps(idx INTEGER,step_type INTEGER,status INTEGER);INSERT INTO steps VALUES(0,14,3);").unwrap();
        let source = source(temp.path(), "antigravity");
        let mut reader = Reader::default();
        let at = seconds(SystemTime::now());
        assert_eq!(reader.collect_local(&source, at).files.len(), 1);

        // Inject the alternate representations reported by watcher backends,
        // independently of whether the native watcher has registered yet.
        let (events, changes) = mpsc::channel();
        let (stop, _stopped) = mpsc::channel();
        reader.discovery.values_mut().next().unwrap().watch = DirectoryWatch {
            state: Arc::new(AtomicU8::new(1)),
            stop,
            changes,
            overflow: Arc::new(AtomicBool::new(false)),
        };
        db.execute("INSERT INTO steps VALUES(1,21,9)", []).unwrap();
        events
            .send(Ok(notify::Event::new(notify::EventKind::Modify(
                notify::event::ModifyKind::Any,
            ))
            .add_path(dir.join("..").join("conversations/a.db"))
            .add_path(fs::canonicalize(&path).unwrap())
            .add_path(dunce::simplified(&path).to_owned())))
            .unwrap();
        let batch = reader.collect_local(&source, at + 1);
        assert_eq!(
            batch.files.len(),
            1,
            "Path aliases must not duplicate sessions"
        );
        assert_eq!(
            reader.database_reads, 2,
            "Read the changed database only once"
        );
        assert!(batch.files[0].steps.is_some());
        assert_eq!(reader.collect_local(&source, at + 2).files.len(), 1);
        assert_eq!(
            reader.database_reads, 2,
            "Retain the normalized cache identity"
        );
    }
    #[test]
    fn watcher_ignores_agy_summary_database_and_keeps_sessions_and_hooks() {
        use std::sync::{
            Arc,
            atomic::{AtomicBool, AtomicU8},
        };
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("conversations");
        fs::create_dir(&dir).unwrap();
        hooks_only(temp.path());
        let path = dir.join("a.db");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE trajectory_meta(cascade_id TEXT);INSERT INTO trajectory_meta VALUES('a');CREATE TABLE steps(idx INTEGER,step_type INTEGER,status INTEGER);INSERT INTO steps VALUES(0,14,3);").unwrap();
        drop(db);
        let summary = temp.path().join("conversation_summaries.db");
        let db = rusqlite::Connection::open(&summary).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE conversation_summaries(id TEXT);")
            .unwrap();
        let source = source(temp.path(), "antigravity");
        let mut reader = Reader::default();
        let at = seconds(SystemTime::now());
        let initial = reader.collect_local(&source, at);
        assert!(initial.error.is_none());
        assert_eq!(initial.files.len(), 1);

        // Inject file notifications so the regression runs on every watcher backend.
        let (events, changes) = mpsc::channel();
        let (stop, _stopped) = mpsc::channel();
        reader.discovery.values_mut().next().unwrap().watch = DirectoryWatch {
            state: Arc::new(AtomicU8::new(1)),
            stop,
            changes,
            overflow: Arc::new(AtomicBool::new(false)),
        };
        let new_session = dir.join("b.db");
        fs::copy(&path, &new_session).unwrap();
        let new_db = rusqlite::Connection::open(&new_session).unwrap();
        new_db
            .execute_batch("PRAGMA journal_mode=WAL;INSERT INTO steps VALUES(1,21,9);")
            .unwrap();
        let hook = session_hooks::event_root(&source).join("event.jsonl");
        fs::write(&hook, b"{}\n").unwrap();
        db.execute("INSERT INTO conversation_summaries VALUES('updated')", [])
            .unwrap();
        events
            .send(Ok(notify::Event::new(notify::EventKind::Modify(
                notify::event::ModifyKind::Any,
            ))
            .add_path(summary.clone())
            .add_path(PathBuf::from(format!("{}-wal", summary.display())))
            .add_path(PathBuf::from(format!("{}-wal", new_session.display())))
            .add_path(hook)))
            .unwrap();
        let batch = reader.collect_local(&source, at + 1);
        assert!(batch.error.is_none(), "{:?}", batch.error);
        assert_eq!(batch.files.len(), 3);
        assert_eq!(reader.database_reads, 2, "Only read conversation databases");
        assert!(batch.files.iter().any(|file| file.hook));
        assert!(batch.files.iter().any(|file| {
            Path::new(&file.key) == local_session_path(&new_session) && file.database
        }));
    }
    #[test]
    fn resumed_hooks_release_the_native_session_on_replay_append_and_rotation() {
        for provider in ["antigravity", "claude", "cursor", "zcode", "codebuddy"] {
            for reset in [false, true] {
                let mut reader = Reader::default();
                let source = Source {
                    provider: provider.into(),
                    host_id: Some("ssh".into()),
                    ..Default::default()
                };
                let event = |start, class: &str| {
                    let mut event = Event {
                        kind: "PreInvocation".into(),
                        session: "resumed".into(),
                        at: start * 1000,
                        classification: class.into(),
                        ..Default::default()
                    };
                    if matches!(provider, "cursor" | "zcode" | "codebuddy") {
                        event.classification_process = ControlProcess::verified(42, start);
                    } else {
                        event.pid = 42;
                        event.process_start = start;
                    }
                    event
                };
                let mut poll = |events, reset| {
                    let native = FileBatch {
                        key: "native".into(),
                        reset: true,
                        events: vec![Event {
                            kind: "start".into(),
                            session: "resumed".into(),
                            at: 2000,
                            ..Default::default()
                        }],
                        ..Default::default()
                    };
                    let hook = FileBatch {
                        key: "hook".into(),
                        hook: true,
                        reset,
                        events,
                        ..Default::default()
                    };
                    reader.consume(
                        &source,
                        SourceBatch {
                            files: vec![native, hook],
                            ..Default::default()
                        },
                        3,
                        3,
                        "fixture",
                        Some("installed".into()),
                    )
                };
                assert!(
                    poll(vec![event(1, "headless"), event(1, "")], true)
                        .sessions
                        .is_empty()
                );
                assert!(poll(vec![], false).sessions.is_empty());
                assert!(
                    !poll(vec![event(2, "")], reset).sessions.is_empty(),
                    "{provider}, reset={reset}"
                );
                assert!(!poll(vec![], false).sessions.is_empty());
                let legacy = Event {
                    pid: 0,
                    process_start: 0,
                    classification_process: None,
                    ..event(1, "headless")
                };
                assert!(poll(vec![legacy], true).sessions.is_empty());
                assert!(!poll(vec![event(2, "")], reset).sessions.is_empty());
                assert!(
                    !poll(vec![event(1, "headless"), event(2, "")], true)
                        .sessions
                        .is_empty()
                );
            }
        }
    }

    #[test]
    fn excluded_hook_is_reread_when_a_resume_appends_in_the_same_second() {
        let temp = tempfile::tempdir().unwrap();
        let source = source(temp.path(), "antigravity");
        let dir = session_hooks::event_root(&source);
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("resumed.jsonl");
        let mut file = File::create(&path).unwrap();
        let time = SystemTime::now();
        let now = seconds(time);
        let at = now * 1000;
        writeln!(file, "{}", json!({"kind":"PreInvocation","session":"resumed","pid":42,"processStart":1,"classification":"headless","at":at})).unwrap();
        file.set_modified(time).unwrap();
        let mut reader = Reader::default();
        let mut poll = || {
            let batch = reader.collect_local(&source, now);
            reader.consume(&source, batch, now, now, "local", Some("installed".into()))
        };
        assert!(poll().sessions.is_empty());
        writeln!(
            file,
            "{}",
            json!({"kind":"PreInvocation","session":"resumed","pid":42,"processStart":2,"at":at+1})
        )
        .unwrap();
        file.set_modified(time).unwrap();
        assert_eq!(poll().sessions.len(), 1);
    }

    #[test]
    fn first_hook_directory_is_observed_and_headless_exclusion_survives_unchanged_polls() {
        use std::sync::{
            Arc,
            atomic::{AtomicBool, AtomicU8},
        };
        let temp = tempfile::tempdir().unwrap();
        let native = temp.path().join("projects/workspace/native.jsonl");
        fs::create_dir_all(native.parent().unwrap()).unwrap();
        let at = seconds(SystemTime::now());
        fs::write(
            &native,
            format!(
                "{}\n",
                json!({"type":"message","sessionId":"same-session","id":"turn","timestamp":at * 1000,"role":"user","content":"PRIVATE_CONTENT"})
            ),
        )
        .unwrap();
        let source = source(temp.path(), "codebuddy");
        let mut reader = Reader::default();
        let first = reader.collect_local(&source, at);
        assert!(first.error.is_none());
        assert_eq!(
            reader
                .consume(&source, first, at, at, "Fixture", Some("installed".into()))
                .sessions
                .len(),
            1
        );
        let (events, changes) = mpsc::channel();
        let (stop, _stopped) = mpsc::channel();
        reader.discovery.values_mut().next().unwrap().watch = DirectoryWatch {
            state: Arc::new(AtomicU8::new(1)),
            stop,
            changes,
            overflow: Arc::new(AtomicBool::new(false)),
        };
        let hook = session_hooks::event_root(&source).join("first.jsonl");
        fs::create_dir_all(hook.parent().unwrap()).unwrap();
        fs::write(
            &hook,
            format!(
                "{}\n",
                json!({"kind":"UserPromptSubmit","session":"same-session","classification":"headless","at":at * 1000})
            ),
        )
        .unwrap();
        events
            .send(Ok(notify::Event::new(notify::EventKind::Modify(
                notify::event::ModifyKind::Any,
            ))
            .add_path(local_session_path(&hook))))
            .unwrap();
        for elapsed in 1..=3 {
            let batch = reader.collect_local(&source, at + elapsed);
            if elapsed == 1 {
                assert!(batch.files.iter().any(|file| file.hook));
            }
            let state = reader.consume(
                &source,
                batch,
                at + elapsed,
                at + elapsed,
                "Fixture",
                Some("installed".into()),
            );
            assert!(
                state.sessions.is_empty(),
                "native duplicate must stay excluded"
            );
            assert!(!serde_json::to_string(&state).unwrap().contains("PRIVATE_"));
        }
    }
    #[test]
    fn failed_database_refresh_keeps_last_successful_activity_with_degraded_health() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("conversations");
        fs::create_dir(&dir).unwrap();
        hooks_only(temp.path());
        let path = dir.join("a.db");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE trajectory_meta(cascade_id TEXT);INSERT INTO trajectory_meta VALUES('a');CREATE TABLE steps(idx INTEGER,step_type INTEGER,status INTEGER);INSERT INTO steps VALUES(0,14,3);").unwrap();
        drop(db);
        let source = source(temp.path(), "antigravity");
        let mut reader = Reader::default();
        let at = seconds(SystemTime::now());
        let first = reader.local(std::slice::from_ref(&source), at, None);
        assert_eq!(first.sessions.len(), 1);
        fs::write(path, b"invalid sqlite").unwrap();
        let next = reader.local(&[source], at + 1, None);
        assert_eq!(next.sessions.len(), 1);
        assert_eq!(next.sessions[0].id, first.sessions[0].id);
        assert!(next.sources[0].error.is_some());
    }
    #[test]
    fn watcher_events_and_overflow_reconcile_new_files_without_blocking_the_lane() {
        let temp = tempfile::tempdir().unwrap();
        let source = source(temp.path(), "codex");
        let mut reader = Reader::default();
        let at = seconds(SystemTime::now());
        let start = Instant::now();
        reader.collect_local(&source, at);
        assert!(start.elapsed() < Duration::from_millis(500));
        fs::write(temp.path().join("new.jsonl"), b"{}\n").unwrap();
        let deadline = Instant::now() + Duration::from_secs(8);
        loop {
            if !reader
                .collect_local(&source, at + start.elapsed().as_secs())
                .files
                .is_empty()
            {
                break;
            }
            if reader
                .discovery
                .values()
                .next()
                .unwrap()
                .watch
                .state
                .load(std::sync::atomic::Ordering::Acquire)
                == 2
            {
                assert_eq!(
                    reader.collect_local(&source, at + 5).files.len(),
                    1,
                    "Unsupported backends retain five-second reconciliation"
                );
                break;
            }
            assert!(
                Instant::now() < deadline,
                "New paths not reconciled: state={} local={} candidates={:?} error={:?}",
                reader
                    .discovery
                    .values()
                    .next()
                    .unwrap()
                    .watch
                    .state
                    .load(std::sync::atomic::Ordering::Acquire),
                local_event_filesystem(temp.path()),
                reader.discovery.values().next().unwrap().paths,
                reader.discovery.values().next().unwrap().error
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        fs::write(temp.path().join("overflow.jsonl"), b"{}\n").unwrap();
        reader
            .discovery
            .values()
            .next()
            .unwrap()
            .watch
            .overflow
            .store(true, std::sync::atomic::Ordering::Release);
        assert_eq!(reader.collect_local(&source, at).files.len(), 2);
        reader
            .discovery
            .values()
            .next()
            .unwrap()
            .watch
            .state
            .store(2, std::sync::atomic::Ordering::Release);
        fs::write(temp.path().join("fallback.jsonl"), b"{}\n").unwrap();
        assert_eq!(reader.collect_local(&source, at + 5).files.len(), 3);
    }
    #[test]
    fn three_providers_and_wal_waits_are_normalized_without_content() {
        let temp = tempfile::tempdir().unwrap();
        let codex = temp.path().join("codex");
        let claude = temp.path().join("claude");
        let agy = temp.path().join("agy");
        fs::create_dir_all(&codex).unwrap();
        hooks_only(&claude);
        hooks_only(&agy);
        // This fixture supplies enabled Claude hook events. Explicitly
        // disabled observers now correctly ignore retained event files.
        fs::remove_file(claude.join(".aieyes/session-hooks-disabled")).unwrap();
        fs::create_dir(agy.join("conversations")).unwrap();
        fs::write(codex.join("s.jsonl"),"{\"type\":\"session_meta\",\"payload\":{\"id\":\"s\",\"source\":\"cli\"}}\n{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\",\"text\":\"SECRET\"}}\n").unwrap();
        let at = seconds(SystemTime::now()) * 1000;
        let events = [
            session_events::hook(
                "claude",
                "UserPromptSubmit",
                &json!({"session_id":"c","prompt":"SECRET"}),
                at,
            ),
            session_events::hook(
                "claude",
                "PermissionRequest",
                &json!({"session_id":"c","tool_use_id":"ask","tool_input":"SECRET"}),
                at + 1,
            ),
        ];
        fs::write(
            claude.join(".aieyes/session-events/c.jsonl"),
            events
                .iter()
                .map(|e| serde_json::to_string(e).unwrap() + "\n")
                .collect::<String>(),
        )
        .unwrap();
        let db = rusqlite::Connection::open(agy.join("conversations/a.db")).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE trajectory_meta(cascade_id TEXT);INSERT INTO trajectory_meta VALUES('a');CREATE TABLE steps(idx INTEGER,step_type INTEGER,status INTEGER,step_payload TEXT);INSERT INTO steps VALUES(0,14,3,'SECRET'),(1,21,2,'SECRET');").unwrap();
        let mut settings = Settings {
            sources: vec![
                source(&codex, "codex"),
                source(&claude, "claude"),
                source(&agy, "antigravity"),
            ],
            ..Default::default()
        };
        let mut monitor = SessionMonitor::default();
        let snapshot = monitor.read(&settings, SystemTime::now());
        assert_eq!(
            snapshot.active_count(),
            3,
            "{}",
            serde_json::to_string(&snapshot).unwrap()
        );
        assert_eq!(snapshot.phase(), Some(Phase::NeedsInput));
        assert!(
            snapshot
                .sessions
                .iter()
                .all(|s| !s.provider.is_empty() && s.machine_id == "local")
        );
        assert!(!serde_json::to_string(&snapshot).unwrap().contains("SECRET"));
        db.execute("UPDATE steps SET status=9 WHERE idx=1", [])
            .unwrap();
        assert_eq!(
            monitor
                .read(&settings, SystemTime::now())
                .sessions
                .iter()
                .find(|s| s.provider == "antigravity")
                .unwrap()
                .phase,
            Phase::NeedsInput
        );
        let mut missing = source(&temp.path().join("missing"), "codex");
        missing.id = "missing".into();
        settings.sources.push(missing);
        let partial = monitor.read(&settings, SystemTime::now());
        assert!(partial.unavailable);
        assert_eq!(crate::pets::project(&partial).behavior, "attention");
    }
    #[test]
    fn incremental_tail_retains_parallel_wait_and_handles_replacement() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("s.jsonl");
        fs::write(&path,"{\"type\":\"session_meta\",\"payload\":{\"id\":\"s\",\"source\":\"cli\"}}\n".to_owned()+&format!("{}\n",json!({"type":"response_item","payload":{"type":"function_call","name":"request_user_input","call_id":"ask"}}))).unwrap();
        let settings = Settings {
            sources: vec![source(temp.path(), "codex")],
            ..Default::default()
        };
        let mut m = SessionMonitor::default();
        assert_eq!(
            m.read(&settings, SystemTime::now()).phase(),
            Some(Phase::NeedsInput)
        );
        let mut f = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(
            f,
            "{}",
            json!({"type":"unrelated","private": "x".repeat(300000)})
        )
        .unwrap();
        writeln!(f,"{}",json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"parallel"}})).unwrap();
        assert_eq!(
            m.read(&settings, SystemTime::now()).phase(),
            Some(Phase::NeedsInput)
        );
        writeln!(f,"{}",json!({"type":"response_item","payload":{"type":"function_call_output","call_id":"ask"}})).unwrap();
        assert_eq!(
            m.read(&settings, SystemTime::now()).phase(),
            Some(Phase::Working)
        );
        drop(f);
        fs::write(
            &path,
            "{\"type\":\"session_meta\",\"payload\":{\"id\":\"s\",\"source\":\"cli\"}}\n{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_complete\"}}\n",
        )
        .unwrap();
        assert_eq!(
            m.read(&settings, SystemTime::now()).phase(),
            Some(Phase::Complete)
        );
    }
    #[test]
    fn remote_clock_skew_and_live_long_tools_are_not_false_failures() {
        let mut reader = Reader::default();
        let mut s = Source {
            provider: "claude".into(),
            id: "remote".into(),
            host_id: Some("ssh".into()),
            ..Default::default()
        };
        let file = FileBatch {
            key: "hook".into(),
            modified: 900,
            reset: true,
            hook: true,
            alive: Some(true),
            events: vec![Event {
                session: "s".into(),
                kind: "PreToolUse".into(),
                at: 900000,
                call: "tool".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let result = reader.consume(
            &s,
            SourceBatch {
                files: vec![file],
                ..Default::default()
            },
            10000,
            1500,
            "Server",
            Some("installed".into()),
        );
        assert_eq!(result.sessions[0].updated_at, 9400);
        assert_eq!(result.sessions[0].phase, Phase::Tool);
        s.host_id = None;
        let file = FileBatch {
            key: "exit".into(),
            modified: 10000,
            reset: true,
            hook: true,
            events: vec![Event {
                session: "exit".into(),
                kind: "PreToolUse".into(),
                at: 10000000,
                pid: u32::MAX - 1,
                ..Default::default()
            }],
            ..Default::default()
        };
        assert_eq!(
            reader
                .consume(
                    &s,
                    SourceBatch {
                        files: vec![file],
                        ..Default::default()
                    },
                    10000,
                    10000,
                    "本机",
                    None
                )
                .sessions[0]
                .phase,
            Phase::Interrupted
        );
    }
    #[test]
    fn a_waiting_ssh_worker_does_not_block_local_or_another_machine() {
        let temp = tempfile::tempdir().unwrap();
        fs::write(
            temp.path().join("s.jsonl"),
            "{\"type\":\"session_meta\",\"payload\":{\"id\":\"s\",\"source\":\"cli\"}}\n{\"type\":\"event_msg\",\"payload\":{\"type\":\"task_started\"}}\n",
        )
        .unwrap();
        let mut settings = Settings {
            sources: vec![source(temp.path(), "codex")],
            ..Default::default()
        };
        let mut monitor = SessionMonitor::default();
        let mut senders = Vec::new();
        for id in ["slow", "ready"] {
            let host = crate::models::Host {
                id: id.into(),
                name: id.into(),
                target: id.into(),
                ..Default::default()
            };
            let s = Source {
                id: id.into(),
                provider: "codex".into(),
                host_id: Some(id.into()),
                path: "/fixture".into(),
                ..Default::default()
            };
            let key = crate::models::hash(&format!(
                "{}:{}",
                serde_json::to_string(&host).unwrap(),
                serde_json::to_string(&vec![s.clone()]).unwrap()
            ));
            let mut worker = RemoteWorker::new(key);
            let (tx, rx) = mpsc::channel();
            worker.completions = Some(rx);
            worker.pending = true;
            if id == "ready" {
                tx.send(Ok(Snapshot {
                    sessions: vec![LiveSession {
                        id: "remote-session".into(),
                        phase: Phase::Tool,
                        updated_at: seconds(SystemTime::now()),
                        ..Default::default()
                    }],
                    ..Default::default()
                }))
                .unwrap();
            }
            senders.push(tx);
            monitor.remote.insert(id.into(), worker);
            settings.hosts.push(host);
            settings.sources.push(s);
        }
        let start = Instant::now();
        let snapshot = monitor.read(&settings, SystemTime::now());
        assert!(start.elapsed() < Duration::from_secs(1));
        assert_eq!(snapshot.active_count(), 2);
        assert!(snapshot.unavailable);
    }
    #[test]
    fn hook_background_work_beats_a_premature_transcript_completion() {
        let mut s = Snapshot {
            sessions: vec![
                LiveSession {
                    id: "s".into(),
                    evidence: "hook".into(),
                    phase: Phase::Working,
                    background: true,
                    updated_at: 100,
                    ..Default::default()
                },
                LiveSession {
                    id: "s".into(),
                    evidence: "log".into(),
                    phase: Phase::Complete,
                    updated_at: 101,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        s.finish();
        assert_eq!(s.sessions.len(), 1);
        assert_eq!(s.phase(), Some(Phase::Working));
    }
    #[test]
    fn database_wait_survives_parallel_hook_returns_in_either_order() {
        let waiting = LiveSession {
            id: "s".into(),
            evidence: "database".into(),
            phase: Phase::NeedsInput,
            updated_at: 100,
            ..Default::default()
        };
        let parallel = LiveSession {
            id: "s".into(),
            evidence: "hook".into(),
            phase: Phase::Working,
            updated_at: 101,
            ..Default::default()
        };
        for sessions in [
            vec![waiting.clone(), parallel.clone()],
            vec![parallel, waiting.clone()],
        ] {
            let mut snapshot = Snapshot {
                sessions,
                ..Default::default()
            };
            snapshot.finish();
            assert_eq!(snapshot.sessions.len(), 1);
            assert_eq!(snapshot.active_count(), 1);
            assert_eq!(snapshot.phase(), Some(Phase::NeedsInput));
        }
        let mut snapshot = Snapshot {
            sessions: vec![
                waiting,
                LiveSession {
                    id: "s".into(),
                    evidence: "hook".into(),
                    phase: Phase::Complete,
                    updated_at: 102,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        snapshot.finish();
        assert_eq!(snapshot.phase(), Some(Phase::Complete));
    }
    #[test]
    fn disconnected_remote_worker_reports_failure_and_accepts_recovery() {
        let host = crate::models::Host {
            id: "ssh".into(),
            name: "Server".into(),
            target: "fixture".into(),
            ..Default::default()
        };
        let source = Source {
            id: "remote".into(),
            provider: "codex".into(),
            host_id: Some(host.id.clone()),
            path: "/fixture".into(),
            ..Default::default()
        };
        let key = crate::models::hash(&format!(
            "{}:{}",
            serde_json::to_string(&host).unwrap(),
            serde_json::to_string(&vec![source.clone()]).unwrap()
        ));
        let settings = Settings {
            hosts: vec![host],
            sources: vec![source],
            ..Default::default()
        };
        let (tx, rx) = mpsc::channel();
        drop(tx);
        let mut worker = RemoteWorker::new(key);
        worker.completions = Some(rx);
        worker.pending = true;
        let mut monitor = SessionMonitor::default();
        monitor.remote.insert("ssh".into(), worker);
        let failed = monitor.read(&settings, SystemTime::now());
        assert!(failed.unavailable);
        assert_eq!(failed.sources[0].state, "degraded");
        assert!(
            failed.sources[0]
                .error
                .as_ref()
                .unwrap()
                .contains("自动重试")
        );
        let worker = monitor.remote.get_mut("ssh").unwrap();
        assert!(!worker.pending);
        assert!(worker.requests.is_none());
        let (tx, rx) = mpsc::channel();
        tx.send(Ok(Snapshot {
            sources: vec![SourceHealth {
                source_id: "remote".into(),
                state: "healthy".into(),
                ..Default::default()
            }],
            ..Default::default()
        }))
        .unwrap();
        worker.completions = Some(rx);
        worker.pending = true;
        assert!(!monitor.read(&settings, SystemTime::now()).unavailable);
    }
}

#[cfg(test)]
mod claude_source_tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn claude_local_and_ssh_sources_survive_cold_tail_append_and_cache() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("session.jsonl");
        let collector =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/session_remote.py");
        let script = "import json,pathlib,runpy,sys;m=runpy.run_path(sys.argv[1]);print(json.dumps(m['read_file'](pathlib.Path(sys.argv[2]),'claude',False,{})))";
        for entrypoint in [
            "cli",
            "claude-vscode",
            "",
            "sdk-cli",
            "sdk-ts",
            "sdk-py",
            "mcp",
            "claude-code-github-action",
        ] {
            let header = json!({"type":"user","sessionId":"session","entrypoint":entrypoint,"message":{"content":"PRIVATE_PROMPT"}});
            let padding = json!({"type":"ignored","text":"PRIVATE_".repeat(50000)});
            let body = json!({"type":"assistant","sessionId":"session","message":{"stop_reason":"end_turn"}});
            fs::write(&path, format!("{header}\n{padding}\n{body}\n")).unwrap();
            let local = read_file(&path, "claude", false, None).unwrap();
            let output =
                std::process::Command::new(if cfg!(windows) { "python" } else { "python3" })
                    .args(["-c", script])
                    .arg(&collector)
                    .arg(&path)
                    .output()
                    .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert!(!String::from_utf8_lossy(&output.stdout).contains("PRIVATE_"));
            let remote: FileBatch = serde_json::from_slice(&output.stdout).unwrap();
            assert_eq!(
                serde_json::to_value(&local.events).unwrap(),
                serde_json::to_value(&remote.events).unwrap()
            );
            let visible = matches!(entrypoint, "cli" | "claude-vscode" | "");
            for (batch, host_id) in [(local, None), (remote, Some("ssh".into()))] {
                let source = Source {
                    id: "s".into(),
                    provider: "claude".into(),
                    host_id,
                    ..Default::default()
                };
                let mut reader = Reader::default();
                let now = seconds(SystemTime::now());
                let snapshot = reader.consume(
                    &source,
                    SourceBatch {
                        files: vec![batch],
                        ..Default::default()
                    },
                    now,
                    now,
                    "Fixture",
                    None,
                );
                assert_eq!(!snapshot.sessions.is_empty(), visible, "{entrypoint}");
                // Further lifecycle events may omit creation metadata. The cursor
                // must retain the classification across appends and unchanged polls.
                let mut stream = fs::OpenOptions::new().append(true).open(&path).unwrap();
                writeln!(stream,"{}",json!({"type":"user","sessionId":"session","message":{"content":"PRIVATE_PROMPT"}})).unwrap();
                drop(stream);
                for _ in 0..2 {
                    let batch = read_file(
                        &path,
                        "claude",
                        false,
                        reader.cursors.get(path.to_str().unwrap()),
                    )
                    .unwrap();
                    let snapshot = reader.consume(
                        &source,
                        SourceBatch {
                            files: vec![batch],
                            ..Default::default()
                        },
                        now,
                        now,
                        "Fixture",
                        None,
                    );
                    assert_eq!(
                        snapshot.active_count(),
                        usize::from(visible),
                        "{entrypoint}"
                    );
                    assert_eq!(snapshot.phase(), visible.then_some(Phase::Working));
                    assert_eq!(
                        crate::pets::project(&snapshot).behavior,
                        if visible { "running" } else { "idle" }
                    );
                }
            }
        }
    }

    #[test]
    fn claude_noninteractive_logs_exclude_legacy_hook_duplicates_and_descendants_in_every_phase() {
        let now = seconds(SystemTime::now());
        let source = Source {
            id: "s".into(),
            provider: "claude".into(),
            ..Default::default()
        };
        for kind in [
            "UserPromptSubmit",
            "PermissionRequest",
            "Stop",
            "StopFailure",
        ] {
            let mut reader = Reader::default();
            let file = |key: &str, session: &str, parent: &str, entrypoint: &str| FileBatch {
                key: key.into(),
                reset: true,
                modified: now,
                events: vec![Event {
                    kind: kind.into(),
                    session: session.into(),
                    parent_session: parent.into(),
                    session_source: entrypoint.into(),
                    at: now * 1000,
                    ..Default::default()
                }],
                ..Default::default()
            };
            let batch = SourceBatch {
                files: vec![
                    file("legacy-hook", "headless", "", ""),
                    file("child-hook", "headless:child", "headless", ""),
                    file(
                        "grandchild-hook",
                        "headless:child:grandchild",
                        "headless:child",
                        "",
                    ),
                    file("native-log", "headless", "", "sdk-cli"),
                ],
                ..Default::default()
            };
            let snapshot = reader.consume(&source, batch, now, now, "Fixture", None);
            assert!(snapshot.sessions.is_empty(), "{kind}");
            assert_eq!(snapshot.active_count(), 0);
            assert!(snapshot.phase_counts().is_empty());
            assert_eq!(snapshot.phase(), None);
            let mut sounds = crate::session_sounds::Tracker::default();
            let prefs = crate::session_sounds::Preferences::default();
            sounds.update(&Snapshot::default(), now, &prefs);
            assert!(sounds.update(&snapshot, now + 1, &prefs).is_empty());
        }
    }

    #[test]
    fn codebuddy_acp_hook_excludes_its_native_session_and_children_in_every_phase() {
        let now = seconds(SystemTime::now());
        let source = Source {
            id: "codebuddy".into(),
            provider: "codebuddy".into(),
            ..Default::default()
        };
        let argv = ["codebuddy", "--acp", "--setting-sources", "user"].map(str::to_string);
        for kind in [
            "UserPromptSubmit",
            "PermissionRequest",
            "Stop",
            "StopFailure",
        ] {
            let mut reader = Reader::default();
            // Native CodeBuddy ACP hooks have no bound Node PID. Their nearest
            // CLI ancestor's argv verdict must exclude the matching transcript.
            let mut hook = session_events::hook(
                "codebuddy",
                kind,
                &json!({"session_id":"acp-root"}),
                now * 1000,
            );
            hook.classification = session_events::headless_argv("codebuddy", &argv)
                .unwrap()
                .into();
            let file = |key: &str, session: &str, parent: &str| FileBatch {
                key: key.into(),
                reset: true,
                modified: now,
                events: vec![Event {
                    kind: kind.into(),
                    session: session.into(),
                    parent_session: parent.into(),
                    at: now * 1000,
                    ..Default::default()
                }],
                ..Default::default()
            };
            let mut batch = SourceBatch {
                files: vec![
                    file("native-root", "acp-root", ""),
                    file("native-child", "acp-child", "acp-root"),
                    file("interactive", "interactive", ""),
                    FileBatch {
                        key: "acp-hook".into(),
                        hook: true,
                        reset: true,
                        modified: now,
                        events: vec![hook],
                        ..Default::default()
                    },
                ],
                ..Default::default()
            };
            for _ in 0..2 {
                let snapshot = reader.consume(
                    &source,
                    SourceBatch {
                        files: batch.files.clone(),
                        ..Default::default()
                    },
                    now,
                    now,
                    "Fixture",
                    None,
                );
                assert_eq!(snapshot.sessions.len(), 1, "{kind}");
                assert_eq!(snapshot.sessions[0].path, "interactive", "{kind}");
                // Quiet polls must retain the hook classification too.
                for file in &mut batch.files {
                    file.reset = false;
                    file.events.clear();
                }
            }
        }
    }

    #[test]
    fn kiro_sessions_are_listed_but_aieyes_usage_checks_and_extension_folders_are_not() {
        let temp = tempfile::tempdir().unwrap();
        let cli = temp.path().join("sessions/cli");
        fs::create_dir_all(&cli).unwrap();
        // An IDE-only Kiro home: extensions must never be walked for transcripts.
        let extensions = temp.path().join("extensions/x");
        fs::create_dir_all(&extensions).unwrap();
        fs::write(extensions.join("log.jsonl"), "{}\n").unwrap();
        let turn = json!({"end_reason":"UserTurnEnd","result":{"Ok":{}}});
        for id in ["work", "check"] {
            let session = json!({"session_id":id,"cwd":"/work",
                "session_state":{"conversation_metadata":{"user_turn_metadatas":[turn]}}});
            fs::write(cli.join(format!("{id}.json")), session.to_string()).unwrap();
        }
        let source = Source {
            id: "kiro".into(),
            provider: "kiro".into(),
            path: temp.path().to_string_lossy().into_owned(),
            ..Default::default()
        };
        let mut reader = Reader::default();
        // Written by the `kiro-cli /usage` fallback (account_scan).
        reader
            .internal
            .insert(internal_session_key("kiro", "check"));
        let now = seconds(SystemTime::now());
        let batch = reader.collect_local(&source, now);
        assert_eq!(batch.files.len(), 2);
        let snapshot = reader.consume(&source, batch, now, now, "本机", None);
        let kept: Vec<_> = snapshot
            .sessions
            .iter()
            .map(|s| (s.path.rsplit('#').next().unwrap(), s.phase))
            .collect();
        assert_eq!(kept, [("work", Phase::Complete)]);
        assert_eq!(reader.database_reads, 1);
        reader.collect_local(&source, now + 1);
        assert_eq!(
            reader.database_reads, 1,
            "unchanged sessions are not re-read"
        );

        fs::remove_dir_all(temp.path().join("sessions")).unwrap();
        let batch = reader.collect_local(&source, now + 2);
        assert!(batch.files.is_empty() && batch.error.is_none());
        assert!(reader.discovery.is_empty(), "no log walk of the Kiro home");
        let missing = Source {
            path: temp.path().join("missing").to_string_lossy().into_owned(),
            ..source.clone()
        };
        assert!(reader.collect_local(&missing, now).error.is_some());
    }

    #[test]
    fn kiro_v3_read_approval_updates_the_pet_from_messages_alone() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("sessions/workspace/sess_kiro");
        fs::create_dir_all(&dir).unwrap();
        let metadata = dir.join("session.json");
        let session = |status| json!({"id":"sess_kiro","status":status});
        fs::write(&metadata, session("in_progress").to_string()).unwrap();
        let messages = dir.join("messages.jsonl");
        let mut log = fs::File::create(&messages).unwrap();
        let now = SystemTime::now();
        let append = |file: &mut fs::File, payload: Value, newline: &str| {
            write!(file, "{}{newline}", json!({"payload":payload})).unwrap();
            // The log alone must invalidate the cached state even with an older mtime.
            file.set_modified(now - Duration::from_secs(5)).unwrap();
        };
        let mut reader = Reader::default();
        let source = Source {
            id: "kiro".into(),
            provider: "kiro".into(),
            path: temp.path().to_string_lossy().into_owned(),
            ..Default::default()
        };
        let poll = |reader: &mut Reader, expected, input_kind, behavior| {
            let mut snapshot = reader.local(std::slice::from_ref(&source), seconds(now), None);
            snapshot.finish();
            assert_eq!(snapshot.phase(), Some(expected));
            assert_eq!(snapshot.sessions[0].input_kind, input_kind);
            assert_eq!(crate::pets::project(&snapshot).behavior, behavior);
        };

        append(&mut log, json!({"type":"turn_start"}), "\n");
        poll(&mut reader, Phase::Working, "", "running");
        append(
            &mut log,
            json!({"type":"pending_interaction","interactionType":"tool_approval",
                "toolCallId":"call-read","consentRound":2,"question":"Read File",
                "_meta":{"kiro":{"toolId":"read_file","consent":{"capability":"fs_read","resource":"/tmp/fixture.txt"}}}}),
            "\n",
        );
        append(&mut log, json!({"type":"session_metadata"}), "\n");
        poll(&mut reader, Phase::NeedsInput, "approval", "attention");
        let resolved = |round| json!({"type":"interaction_resolved","toolCallId":"call-read","consentRound":round});
        append(&mut log, resolved(1), "\n");
        poll(&mut reader, Phase::NeedsInput, "approval", "attention");
        append(&mut log, resolved(2), "");
        poll(&mut reader, Phase::NeedsInput, "approval", "attention");
        writeln!(log).unwrap();
        poll(&mut reader, Phase::Working, "", "running");

        fs::write(&metadata, session("idle").to_string()).unwrap();
        poll(&mut reader, Phase::Complete, "", "success");
    }

    #[test]
    fn argv_and_internal_runs_are_excluded_but_sessions_without_signal_count() {
        let now = seconds(SystemTime::now());
        for provider in ["kimi", "cursor", "claude", "copilot"] {
            let source = Source {
                id: "s".into(),
                provider: provider.into(),
                ..Default::default()
            };
            let file = |key: &str, classification: &str, session_source: &str| FileBatch {
                key: key.into(),
                reset: true,
                modified: now,
                events: vec![Event {
                    kind: "UserPromptSubmit".into(),
                    session: key.into(),
                    classification: classification.into(),
                    session_source: session_source.into(),
                    at: now * 1000,
                    ..Default::default()
                }],
                ..Default::default()
            };
            let mut reader = Reader::default();
            reader
                .internal
                .insert(internal_session_key(provider, "quota-check"));
            let batch = SourceBatch {
                files: vec![
                    file("print", "headless", ""),
                    file("spawned", "internal", "aieyes-internal"),
                    file("quota-check", "", ""),
                    file("unknown", "", ""),
                    file("tui", "interactive", ""),
                ],
                ..Default::default()
            };
            let snapshot = reader.consume(&source, batch, now, now, "Fixture", None);
            let mut kept: Vec<_> = snapshot.sessions.iter().map(|s| s.path.as_str()).collect();
            kept.sort();
            assert_eq!(kept, ["tui", "unknown"], "{provider}");
            assert!(reader.cursors["print"].non_interactive);
            assert!(!reader.cursors["unknown"].non_interactive);
        }
    }

    #[test]
    fn known_noninteractive_logs_do_not_use_the_recent_session_limit() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("projects/home");
        fs::create_dir_all(&project).unwrap();
        let started = SystemTime::now();
        let write = |name: &str, entrypoint: &str, age: u64| {
            let path = project.join(format!("{name}.jsonl"));
            let record = json!({"type":"user","sessionId":name,"entrypoint":entrypoint,"message":{"content":"PRIVATE_PROMPT"}});
            fs::write(&path, format!("{record}\n")).unwrap();
            File::options()
                .append(true)
                .open(&path)
                .unwrap()
                .set_modified(started - Duration::from_secs(age))
                .unwrap();
        };
        for index in 0..300 {
            write(&format!("sdk-{index:03}"), "sdk-cli", 60 + index);
        }
        // Older than every headless run, so a shared limit would drop it.
        write("cli", "cli", 900);
        let source = Source {
            id: "s".into(),
            provider: "claude".into(),
            path: root.path().to_string_lossy().into_owned(),
            ..Default::default()
        };
        let mut reader = Reader::default();
        let mut poll = |now: u64| {
            let batch = reader.collect_logs_local(&source, now, false);
            let counts = (batch.files.len(), batch.ignored.len(), batch.overflow);
            let snapshot = reader.consume(&source, batch, now, now, "Fixture", None);
            assert_eq!(snapshot.sources[0].state, "healthy", "{counts:?}");
            (counts, snapshot.sessions.len())
        };
        let now = seconds(started);
        // Slots spent classifying the newest transcripts cover the unread rest.
        assert_eq!(poll(now), ((256, 0, 45), 0));
        assert_eq!(poll(now), ((45, 256, 0), 1));
        assert_eq!(poll(now), ((1, 300, 0), 1));
        // Resuming a headless run interactively changes its file and source.
        let resumed = project.join("sdk-000.jsonl");
        let mut stream = fs::OpenOptions::new().append(true).open(&resumed).unwrap();
        writeln!(stream,"{}",json!({"type":"user","sessionId":"sdk-000","entrypoint":"cli","message":{"content":"PRIVATE_PROMPT"}})).unwrap();
        stream
            .set_modified(started - Duration::from_secs(30))
            .unwrap();
        drop(stream);
        assert_eq!(poll(now + 61), ((2, 299, 0), 2));
    }
}

#[cfg(test)]
mod codex_source_tests {
    use super::*;
    use std::io::Write;
    fn header(source: Value) -> String {
        json!({"type":"session_meta","payload":{"id":"session","source":source}}).to_string() + "\n"
    }
    fn poll(reader: &mut Reader, source: &Source, path: &Path) -> Snapshot {
        let key = path.to_string_lossy();
        let batch = read_file(path, "codex", false, reader.cursors.get(key.as_ref())).unwrap();
        let now = seconds(SystemTime::now());
        reader.consume(
            source,
            SourceBatch {
                files: vec![batch],
                ..Default::default()
            },
            now,
            now,
            "Fixture",
            None,
        )
    }
    #[test]
    fn sessions_report_the_workspace_and_turn_bounds_without_content() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("my project");
        fs::create_dir_all(&project).unwrap();
        let path = root.path().join("rollout.jsonl");
        let stamp = |ms: i64| {
            chrono::DateTime::from_timestamp_millis(ms)
                .unwrap()
                .to_rfc3339()
        };
        let started = (seconds(SystemTime::now()) as i64 - 30) * 1000;
        let mut log = json!({"type":"session_meta","timestamp":stamp(started - 1000),"payload":{"id":"session","source":"cli","cwd":project}}).to_string() + "\n";
        log += &(json!({"type":"event_msg","timestamp":stamp(started),"payload":{"type":"task_started","turn_id":"t1"}}).to_string() + "\n");
        log += &(json!({"type":"response_item","timestamp":stamp(started + 4000),"payload":{"type":"function_call","name":"shell","call_id":"c","arguments":"PRIVATE_COMMAND","turn_id":"t1"}}).to_string() + "\n");
        fs::write(&path, &log).unwrap();
        let source = Source {
            id: "s".into(),
            provider: "codex".into(),
            path: root.path().to_string_lossy().into(),
            ..Default::default()
        };
        let mut reader = Reader::default();
        let running = poll(&mut reader, &source, &path);
        let session = &running.sessions[0];
        assert_eq!(
            session.workspace.as_deref(),
            Some(
                dunce::canonicalize(&project)
                    .unwrap()
                    .to_string_lossy()
                    .as_ref()
            )
        );
        assert_eq!(
            (session.turn_started_at, session.turn_ended_at),
            (started as u64, None),
            "A running turn has no end"
        );
        let wire = serde_json::to_value(session).unwrap();
        assert_eq!(wire["turnStartedAt"], started);
        assert!(wire.get("turnEndedAt").is_none() && !wire.to_string().contains("PRIVATE_COMMAND"));
        let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(file, "{}", json!({"type":"event_msg","timestamp":stamp(started + 9000),"payload":{"type":"task_complete","turn_id":"t1"}})).unwrap();
        let done = poll(&mut reader, &source, &path);
        assert_eq!(
            done.sessions[0].turn_ended_at,
            Some(started as u64 + 9000),
            "The elapsed time stops at the terminal event"
        );
        assert_eq!(done.sessions[0].workspace, session.workspace);
    }
    #[test]
    fn creation_sources_filter_lists_counts_summaries_and_pet_but_keep_normal_exec_tools() {
        let root = tempfile::tempdir().unwrap();
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../../scripts/fixtures/codex-session-sources.json"
        ))
        .unwrap();
        let mut visible = 0;
        for (index, case) in cases.iter().enumerate() {
            let mut metadata = case["metadata"].clone();
            metadata["id"] = case["name"].clone();
            let mut log = json!({"type":"session_meta","payload":metadata}).to_string() + "\n";
            log +=
                &(json!({"type":"event_msg","payload":{"type":"task_started"}}).to_string() + "\n");
            let allowed = case["visible"] == true;
            let event = if allowed {
                visible += 1;
                json!({"type":"response_item","payload":{"type":"function_call","name":"functions.exec_command","call_id":"normal-command","arguments":"PRIVATE_COMMAND"}})
            } else if index % 3 == 0 {
                json!({"type":"event_msg","payload":{"type":"error"}})
            } else if index % 3 == 1 {
                json!({"type":"response_item","payload":{"type":"function_call","name":"request_user_input","call_id":"ask"}})
            } else {
                json!({"type":"event_msg","payload":{"type":"task_started"}})
            };
            log += &(event.to_string() + "\n");
            fs::write(root.path().join(format!("{index}.jsonl")), log).unwrap();
        }
        let source = Source {
            id: "s".into(),
            path: root.path().to_string_lossy().into(),
            ..Default::default()
        };
        let snapshot = SessionMonitor::default().read(
            &Settings {
                sources: vec![source],
                ..Default::default()
            },
            SystemTime::now(),
        );
        assert_eq!(snapshot.sessions.len(), visible);
        assert_eq!(snapshot.active_count(), visible);
        let work = cases
            .iter()
            .filter(|c| c["expectedProvider"] == "chatgpt-work")
            .count();
        assert!(work > 0);
        assert_eq!(
            snapshot
                .sessions
                .iter()
                .filter(|s| s.provider == "chatgpt-work")
                .count(),
            work
        );
        assert!(
            snapshot
                .sessions
                .iter()
                .all(|s| matches!(s.provider.as_str(), "codex" | "chatgpt-work"))
        );
        assert_eq!(snapshot.phase(), Some(Phase::Tool));
        assert_eq!(snapshot.phase_counts().len(), 1);
        assert_eq!(crate::pets::project(&snapshot).behavior, "working");
        assert!(!snapshot.summary().contains("等待"));
        assert!(!snapshot.summary().contains("失败"));
        let wire = serde_json::to_string(&snapshot).unwrap();
        assert!(!wire.contains("PRIVATE_"));
        let public = serde_json::to_value(&snapshot).unwrap();
        for session in public["sessions"].as_array().unwrap() {
            assert!(
                session.get("sessionSource").is_none() && session.get("originator").is_none(),
                "Raw creation metadata stays internal; nativeSession/client are explicit fields"
            );
        }
    }
    #[test]
    fn codex_desktop_resume_does_not_inherit_an_exited_cli_process() {
        let mut reader = Reader::default();
        let source = Source {
            provider: "codex".into(),
            ..Default::default()
        };
        let key = "resume.jsonl";
        let read = |reader: &mut Reader, events| {
            let batch = SourceBatch {
                files: vec![FileBatch {
                    key: key.into(),
                    modified: 100,
                    events,
                    ..Default::default()
                }],
                ..Default::default()
            };
            reader
                .consume(&source, batch, 100, 100, "local", None)
                .sessions[0]
                .phase
        };
        let start = |turn: &str| Event {
            kind: "start".into(),
            turn: turn.into(),
            ..Default::default()
        };
        let identity = Event {
            kind: "identity".into(),
            session: "resume".into(),
            session_source: "vscode".into(),
            originator: "codex-tui".into(),
            ..Default::default()
        };
        assert_eq!(
            read(&mut reader, vec![identity, start("cli")]),
            Phase::Working
        );
        let activity = &mut reader.cursors.get_mut(key).unwrap().activity;
        activity.pid = 42;
        activity.process_start = 1;
        reader.processes.insert((42, 1), false);
        assert_eq!(read(&mut reader, vec![]), Phase::Interrupted);
        assert_eq!(read(&mut reader, vec![start("cli")]), Phase::Interrupted);
        assert_eq!(read(&mut reader, vec![start("desktop")]), Phase::Working);
        assert_eq!(read(&mut reader, vec![]), Phase::Working);
        let abort = Event {
            kind: "interrupted".into(),
            turn: "desktop".into(),
            ..Default::default()
        };
        assert_eq!(read(&mut reader, vec![abort]), Phase::Interrupted);
    }

    #[test]
    fn chatgpt_work_keeps_codex_identity_for_hooks_and_subagents() {
        let root = tempfile::tempdir().unwrap();
        let started = json!({"type":"event_msg","payload":{"type":"task_started"}}).to_string();
        let tool = json!({"type":"response_item","payload":{"type":"function_call","name":"exec_command","call_id":"c"}}).to_string();
        let parent = json!({"type":"session_meta","payload":{"id":"work","source":"vscode","originator":"codex_work_desktop"}}).to_string();
        let child = json!({"type":"session_meta","payload":{"id":"child","source":{"subagent":{"thread_spawn":{"parent_thread_id":"work"}}}}}).to_string();
        fs::write(
            root.path().join("work.jsonl"),
            format!("{parent}\n{started}\n"),
        )
        .unwrap();
        fs::write(
            root.path().join("child.jsonl"),
            format!("{child}\n{started}\n{tool}\n"),
        )
        .unwrap();
        let source = Source {
            id: "s".into(),
            path: root.path().to_string_lossy().into(),
            ..Default::default()
        };
        let snapshot = SessionMonitor::default().read(
            &Settings {
                sources: vec![source],
                ..Default::default()
            },
            SystemTime::now(),
        );
        assert_eq!(
            snapshot.sessions.len(),
            1,
            "The worker folds into its Work parent"
        );
        let work = &snapshot.sessions[0];
        assert_eq!(work.provider, "chatgpt-work");
        assert_eq!(work.id, crate::models::hash("local:codex:work"));
        assert_eq!(work.phase, Phase::Tool);
        // A Codex hook for the same thread has no originator; the log decides.
        let mut monitor = Snapshot {
            sessions: vec![
                LiveSession {
                    evidence: "hook".into(),
                    provider: "codex".into(),
                    client: String::new(),
                    ..work.clone()
                },
                work.clone(),
            ],
            ..Default::default()
        };
        monitor.finish();
        assert_eq!(monitor.sessions.len(), 1);
        assert_eq!(monitor.sessions[0].provider, "chatgpt-work");
        assert_eq!(monitor.sessions[0].client, "codex_work_desktop");
    }
    #[test]
    fn work_live_forks_inherit_originator_without_changing_whitelist_or_codex_ids() {
        for compressed in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let header = |id: &str, originator: &str, source: &str, base: Option<(&str, usize)>| {
                let mut payload = json!({"id":id,"source":source});
                if !originator.is_empty() {
                    payload["originator"] = originator.into();
                }
                if let Some((parent, limit)) = base {
                    payload["history_base"] = json!({"thread_id":parent,"end_byte_offset":limit});
                }
                format!("{}\n", json!({"type":"session_meta","payload":payload}))
            };
            let parent = header("parent", "codex_work_desktop", "vscode", None);
            let started = format!(
                "{}\n",
                json!({"type":"event_msg","payload":{"type":"task_started","turn_id":"turn"}})
            );
            if compressed {
                fs::write(
                    root.path().join("parent.jsonl.zst"),
                    zstd::stream::encode_all(parent.as_bytes(), 1).unwrap(),
                )
                .unwrap();
            } else {
                fs::write(root.path().join("parent.jsonl"), &parent).unwrap();
            }
            let middle = header("middle", "", "cli", Some(("parent", parent.len()))) + &started;
            fs::write(root.path().join("middle.jsonl"), &middle).unwrap();
            fs::write(
                root.path().join("child.jsonl"),
                header("child", "", "vscode", Some(("middle", middle.len()))) + &started,
            )
            .unwrap();
            fs::write(
                root.path().join("explicit.jsonl"),
                header(
                    "explicit",
                    "codex_cli_rs",
                    "cli",
                    Some(("parent", parent.len())),
                ) + &started,
            )
            .unwrap();
            fs::write(
                root.path().join("headless.jsonl"),
                header("headless", "", "exec", Some(("parent", parent.len()))) + &started,
            )
            .unwrap();
            let settings = Settings {
                sources: vec![Source {
                    id: "codex".into(),
                    provider: "codex".into(),
                    path: root.path().to_string_lossy().into(),
                    ..Default::default()
                }],
                ..Default::default()
            };
            let mut monitor = SessionMonitor::default();
            for _ in 0..2 {
                let snapshot = monitor.read(&settings, SystemTime::now());
                assert_eq!(snapshot.sessions.len(), 3);
                for session in snapshot.sessions {
                    let id = Path::new(&session.path)
                        .file_stem()
                        .unwrap()
                        .to_str()
                        .unwrap();
                    assert_eq!(
                        session.provider,
                        if id == "explicit" {
                            "codex"
                        } else {
                            "chatgpt-work"
                        }
                    );
                    assert_eq!(
                        session.id,
                        crate::models::hash(&format!("local:codex:{id}"))
                    );
                }
            }
        }
    }
    #[test]
    fn first_large_log_incremental_events_and_replacements_retain_only_confirmed_creation_source() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("session.jsonl");
        let body = json!({"type":"event_msg","payload":{"type":"task_started"}}).to_string() + "\n";
        let padding = json!({"type":"ignored","text":"PRIVATE_".repeat(50000)}).to_string() + "\n";
        fs::write(&path, header(json!("vscode")) + &padding + &body).unwrap();
        let source = Source {
            id: "s".into(),
            path: path.to_string_lossy().into(),
            ..Default::default()
        };
        let mut reader = Reader::default();
        assert_eq!(poll(&mut reader, &source, &path).active_count(), 1);
        assert_eq!(
            reader.cursors[path.to_string_lossy().as_ref()]
                .activity
                .session_source,
            "vscode"
        );
        let mut stream = fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(stream,"{}",json!({"type":"response_item","payload":{"type":"function_call","name":"exec_command","call_id":"normal"}})).unwrap();
        drop(stream);
        assert_eq!(poll(&mut reader, &source, &path).phase(), Some(Phase::Tool));
        assert_eq!(
            poll(&mut reader, &source, &path).phase(),
            Some(Phase::Tool),
            "Unchanged files retain classification"
        );
        fs::rename(&path, root.path().join("old.jsonl")).unwrap();
        fs::write(&path, header(json!("exec")) + &body).unwrap();
        assert!(poll(&mut reader, &source, &path).sessions.is_empty());
        fs::rename(&path, root.path().join("exec.jsonl")).unwrap();
        fs::write(&path, &body).unwrap();
        assert!(
            poll(&mut reader, &source, &path).sessions.is_empty(),
            "A missing header cannot inherit the old source"
        );
        fs::rename(&path, root.path().join("missing.jsonl")).unwrap();
        fs::write(&path, header(json!("cli")) + &body).unwrap();
        assert_eq!(poll(&mut reader, &source, &path).active_count(), 1);
    }
    #[test]
    fn ssh_metadata_and_local_projection_apply_the_same_source_rules() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("session.jsonl");
        let cases: Vec<Value> = serde_json::from_str(include_str!(
            "../../../scripts/fixtures/codex-session-sources.json"
        ))
        .unwrap();
        let collector =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../scripts/session_remote.py");
        let script = "import json,pathlib,runpy,sys;m=runpy.run_path(sys.argv[1]);print(json.dumps(m['read_file'](pathlib.Path(sys.argv[2]),'codex',False,{})))";
        for case in cases {
            let mut meta = case["metadata"].clone();
            meta["id"] = json!("session");
            let log=json!({"type":"session_meta","payload":meta}).to_string()+"\n"+&json!({"type":"event_msg","payload":{"type":"task_started","text":"PRIVATE_PROMPT"}}).to_string()+"\n";
            fs::write(&path, log).unwrap();
            let local = read_file(&path, "codex", false, None).unwrap();
            let output =
                std::process::Command::new(if cfg!(windows) { "python" } else { "python3" })
                    .args(["-c", script])
                    .arg(&collector)
                    .arg(&path)
                    .output()
                    .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            assert!(!String::from_utf8_lossy(&output.stdout).contains("PRIVATE_"));
            let remote: FileBatch = serde_json::from_slice(&output.stdout).unwrap();
            assert_eq!(
                serde_json::to_value(&local.events).unwrap(),
                serde_json::to_value(&remote.events).unwrap(),
                "{}",
                case["name"]
            );
            let now = seconds(SystemTime::now());
            for (batch, host) in [(local, None), (remote, Some("ssh".into()))] {
                let source = Source {
                    id: "s".into(),
                    host_id: host,
                    ..Default::default()
                };
                let mut snap = Reader::default().consume(
                    &source,
                    SourceBatch {
                        files: vec![batch],
                        ..Default::default()
                    },
                    now,
                    now,
                    "Fixture",
                    None,
                );
                snap.finish();
                assert_eq!(
                    !snap.sessions.is_empty(),
                    case["visible"] == true,
                    "{}",
                    case["name"]
                );
            }
        }
    }
}
#[cfg(test)]
mod settled_session_tests {
    use super::*;

    fn claude_source() -> Source {
        Source {
            id: "claude".into(),
            provider: "claude".into(),
            name: "Claude".into(),
            ..Default::default()
        }
    }
    /// Polls one transcript and one hook spool of session `s`, `age` seconds
    /// after the transcript's first row, and returns the merged phases.
    fn settled(
        rows: &[Value],
        hooks: &[(&str, u64, Value)],
        process: (u32, u64),
        t0: u64,
        ages: &[u64],
    ) -> Vec<Vec<Phase>> {
        let source = claude_source();
        let mut reader = Reader::default();
        let log: Vec<_> = rows.iter().flat_map(session_events::claude).collect();
        let spool: Vec<_> = hooks
            .iter()
            .map(|(kind, offset, input)| {
                let mut e = session_events::hook("claude", kind, input, (t0 + offset) * 1000);
                (e.pid, e.process_start) = process;
                e.classification = session_events::INTERACTIVE.into();
                e
            })
            .collect();
        ages.iter()
            .enumerate()
            .map(|(poll, age)| {
                let file = |key: &str, hook: bool, events: &Vec<Event>| FileBatch {
                    key: key.into(),
                    hook,
                    reset: poll == 0,
                    modified: t0,
                    events: if poll == 0 { events.clone() } else { vec![] },
                    ..Default::default()
                };
                let batch = SourceBatch {
                    files: vec![
                        file("/p/s.jsonl", false, &log),
                        file("/h/s.jsonl", true, &spool),
                    ],
                    ..Default::default()
                };
                let now = t0 + age;
                let mut snapshot =
                    reader.consume(&source, batch, now, now, "本机", Some("installed".into()));
                snapshot.finish();
                snapshot.sessions.iter().map(|s| s.phase).collect()
            })
            .collect()
    }
    fn rows(t0: u64) -> impl Fn(&str, u64, Value) -> Value {
        move |kind, offset, message| {
            let at = chrono::DateTime::from_timestamp((t0 + offset) as i64, 0)
                .unwrap()
                .to_rfc3339();
            json!({"type":kind,"sessionId":"s","entrypoint":"cli","uuid":format!("u{offset}"),
                "parentUuid":format!("u{}", offset.saturating_sub(1)),"timestamp":at,"message":message})
        }
    }
    // An exited process cannot be found; a pid and start that never match.
    const EXITED: (u32, u64) = (1, 12345);

    #[test]
    fn claude_terminal_status_ends_approval_before_the_tool_returns() {
        let source = Source {
            host_id: Some("ssh".into()),
            ..claude_source()
        };
        let mut reader = Reader::default();
        let mut poll = |events, report: Value| {
            let mut batch: SourceBatch = serde_json::from_value(json!({
                "claudeStatus": {"42": report},
            }))
            .unwrap();
            batch.files.push(FileBatch {
                key: "child".into(),
                hook: true,
                modified: 107,
                events,
                ..Default::default()
            });
            let mut snapshot = reader.consume(&source, batch, 110, 110, "Fixture", None);
            snapshot.finish();
            snapshot.phase()
        };
        let event = |kind, tool, call, at| Event {
            kind,
            tool,
            call,
            at,
            session: "parent:child".into(),
            parent_session: "parent".into(),
            pid: 42,
            process_start: 90,
            ..Default::default()
        };
        let mut report = json!({
            "pid":42,"processStart":90,"sessionId":"parent","kind":"interactive",
            "startedAt":91_000,"status":"busy","statusUpdatedAt":102_000,
        });
        assert_eq!(
            poll(
                vec![
                    event("PreToolUse".into(), "Bash".into(), "bash".into(), 102_000),
                    event(
                        "PermissionRequest".into(),
                        "Bash".into(),
                        "".into(),
                        103_000
                    ),
                ],
                report.clone()
            ),
            Some(Phase::NeedsInput)
        );
        report["statusUpdatedAt"] = json!(104_000);
        report["status"] = json!("waiting");
        assert_eq!(poll(vec![], report.clone()), Some(Phase::NeedsInput));
        report["status"] = json!("busy");
        report["sessionId"] = json!("different");
        assert_eq!(poll(vec![], report.clone()), Some(Phase::NeedsInput));
        report["sessionId"] = json!("parent");
        report["processStart"] = json!(89);
        assert_eq!(poll(vec![], report.clone()), Some(Phase::NeedsInput));
        report["processStart"] = json!(90);
        assert_eq!(poll(vec![], report.clone()), Some(Phase::Tool));

        // A second approval opened after the native state sample still waits.
        assert_eq!(
            poll(
                vec![event(
                    "PermissionRequest".into(),
                    "Read".into(),
                    "new".into(),
                    105_000
                )],
                report.clone()
            ),
            Some(Phase::NeedsInput)
        );
        report["statusUpdatedAt"] = json!(107_000);
        // A question is cleared only by its own result.
        assert_eq!(
            poll(
                vec![event(
                    "PreToolUse".into(),
                    "AskUserQuestion".into(),
                    "question".into(),
                    106_000
                )],
                report.clone()
            ),
            Some(Phase::NeedsInput)
        );
        assert_eq!(
            poll(
                vec![event(
                    "PostToolUse".into(),
                    "AskUserQuestion".into(),
                    "question".into(),
                    108_000
                )],
                report
            ),
            Some(Phase::Tool)
        );
    }

    #[test]
    fn claude_child_approval_settles_parent_after_tool_result_on_incremental_polls() {
        for (host, legacy) in [(None, false), (Some("ssh".into()), true)] {
            let source = Source {
                host_id: host,
                ..claude_source()
            };
            let mut reader = Reader::default();
            let hook = |kind, at, input: Value| session_events::hook("claude", kind, &input, at);
            let file = |key: &str, events, reset| FileBatch {
                key: key.into(),
                events,
                hook: true,
                reset,
                ..Default::default()
            };
            let snapshot = |reader: &mut Reader, parent, child, reset| {
                let mut snapshot = reader.consume(
                    &source,
                    SourceBatch {
                        files: vec![file("parent", parent, reset), file("child", child, reset)],
                        ..Default::default()
                    },
                    110,
                    110,
                    "Fixture",
                    Some("installed".into()),
                );
                snapshot.finish();
                assert_eq!(snapshot.sessions.len(), 1);
                snapshot.phase()
            };
            let parent = vec![
                hook(
                    "UserPromptSubmit",
                    100_000,
                    json!({"session_id":"s","prompt_id":"turn"}),
                ),
                hook(
                    "SubagentStart",
                    101_000,
                    json!({"session_id":"s","prompt_id":"turn","agent_id":"child"}),
                ),
                hook(
                    "Notification",
                    104_000,
                    json!({"session_id":"s","prompt_id":"turn","notification_type":"permission_prompt"}),
                ),
            ];
            let child = |kind, at, tool: &str, call: &str| {
                let mut input = json!({"session_id":"s","prompt_id":"turn","agent_id":"child","tool_name":tool});
                if !call.is_empty() {
                    input["tool_use_id"] = json!(call);
                }
                hook(kind, at, input)
            };
            let mut permission = child("PermissionRequest", 103_000, "Bash", "");
            assert!(permission.call.is_empty());
            if legacy {
                permission.call = "child".into();
            }
            assert_eq!(
                snapshot(
                    &mut reader,
                    parent,
                    vec![child("PreToolUse", 102_000, "Bash", "original"), permission],
                    true
                ),
                Some(Phase::NeedsInput)
            );
            assert_eq!(
                snapshot(
                    &mut reader,
                    vec![],
                    vec![
                        child("PreToolUse", 105_000, "Bash", "parallel"),
                        child("PostToolUse", 106_000, "Bash", "parallel"),
                    ],
                    false
                ),
                Some(Phase::NeedsInput)
            );
            assert_eq!(
                snapshot(
                    &mut reader,
                    vec![],
                    vec![child("PostToolUse", 107_000, "Bash", "original")],
                    false
                ),
                Some(Phase::Working)
            );
        }
    }

    #[test]
    fn claude_session_end_settles_a_transcript_left_open_by_an_interrupt_or_command() {
        let t0 = seconds(SystemTime::now()) - 4000;
        let row = rows(t0);
        let hook = |kind, offset, prompt: &str| {
            (kind, offset, json!({"session_id":"s","prompt_id":prompt}))
        };
        let ages = [30, 120, 200, 1800, 3500];
        let interrupted = [
            row("user", 0, json!({"role":"user","content":"run"})),
            row(
                "assistant",
                1,
                json!({"role":"assistant","stop_reason":"tool_use","content":[{"type":"tool_use","id":"t","name":"Bash"}]}),
            ),
            row(
                "user",
                2,
                json!({"role":"user","content":[{"type":"tool_result","tool_use_id":"t"}]}),
            ),
            row(
                "user",
                3,
                json!({"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}),
            ),
        ];
        let hooks = [
            hook("UserPromptSubmit", 0, "p1"),
            hook("PreToolUse", 1, "p1"),
            hook("PostToolUse", 2, "p1"),
            hook("SessionEnd", 5, "p2"),
        ];
        assert_eq!(
            settled(&interrupted, &hooks, EXITED, t0, &ages),
            [vec![Phase::Interrupted], vec![], vec![], vec![], vec![]]
        );
        // Prompt-less SessionEnd after the user leaves with an exit command.
        let exited = [
            row("user", 0, json!({"role":"user","content":"hi"})),
            row(
                "assistant",
                1,
                json!({"role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":"ok"}]}),
            ),
            row(
                "user",
                3,
                json!({"role":"user","content":"<command-name>/exit</command-name>"}),
            ),
        ];
        let hooks = [
            hook("UserPromptSubmit", 0, "p1"),
            hook("Stop", 1, "p1"),
            hook("SessionEnd", 4, "p2"),
        ];
        let polls = settled(&exited, &hooks, EXITED, t0, &ages);
        assert!(
            polls[1..].iter().all(Vec::is_empty),
            "a settled hook must outlive no stale transcript: {polls:?}"
        );
    }

    #[test]
    fn claude_interrupt_marker_and_local_commands_do_not_open_a_turn() {
        let t0 = seconds(SystemTime::now()) - 10;
        let row = rows(t0);
        let alive = (std::process::id(), 0);
        let done = [
            row("user", 0, json!({"role":"user","content":"hi"})),
            row(
                "assistant",
                1,
                json!({"role":"assistant","stop_reason":"end_turn","content":[{"type":"text","text":"ok"}]}),
            ),
        ];
        // Esc while the model works: no Stop hook follows, the process stays open.
        let interrupted = [
            row("user", 0, json!({"role":"user","content":"run"})),
            row(
                "user",
                1,
                json!({"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}),
            ),
        ];
        let hooks = [(
            "UserPromptSubmit",
            0,
            json!({"session_id":"s","prompt_id":"p1"}),
        )];
        assert_eq!(
            settled(&interrupted, &hooks, alive, t0, &[5, 200, 4000]),
            [vec![Phase::Interrupted], vec![], vec![]]
        );
        // `/model` writes its output; `/clear` writes a system record.
        for result in [
            row(
                "user",
                3,
                json!({"role":"user","content":"<local-command-stdout>Set model</local-command-stdout>"}),
            ),
            row("system", 3, Value::Null),
        ] {
            let mut result = result;
            if result["type"] == "system" {
                result["subtype"] = json!("local_command");
            }
            let mut rows = done.to_vec();
            rows.push(row(
                "user",
                2,
                json!({"role":"user","content":"<command-name>/model</command-name>"}),
            ));
            rows.push(result);
            let mut activity = session_events::Activity::default();
            for event in rows.iter().flat_map(session_events::claude) {
                activity.apply(event);
            }
            assert_eq!(activity.phase, None, "{rows:?}");
        }
        // A prompt command continues with a model request.
        let mut activity = session_events::Activity::default();
        for event in [
            row(
                "user",
                2,
                json!({"role":"user","content":"<command-name>/goal</command-name>"}),
            ),
            row(
                "assistant",
                3,
                json!({"role":"assistant","stop_reason":null,"content":[{"type":"thinking"}]}),
            ),
        ]
        .iter()
        .flat_map(session_events::claude)
        {
            activity.apply(event);
        }
        assert_eq!(activity.phase, Some(Phase::Thinking));
    }

    #[test]
    fn qoder_desktop_message_status_reaches_the_live_phase() {
        let temp = tempfile::tempdir().unwrap();
        let now = seconds(SystemTime::now());
        let db = rusqlite::Connection::open(temp.path().join("main.sqlite")).unwrap();
        db.execute_batch(
            "CREATE TABLE chat_sessions(session_id TEXT,updated_at INTEGER,owner_session_id TEXT,deleted_at INTEGER);
             CREATE TABLE chat_session_turn_states(revision INTEGER,session_id TEXT,turn_id TEXT,status TEXT);
             CREATE TABLE chat_session_messages(session_id TEXT,turn_id TEXT,sequence INTEGER,role TEXT,status TEXT,updated_at INTEGER);",
        )
        .unwrap();
        let cases = [
            ("completed", "assistant", 5, Some(Phase::Complete)),
            ("completed", "assistant", 200, None),
            ("failed", "assistant", 5, Some(Phase::Failed)),
            ("cancelled", "assistant", 5, Some(Phase::Interrupted)),
            (
                "waiting_for_approval",
                "assistant",
                200,
                Some(Phase::NeedsInput),
            ),
            ("streaming", "assistant", 5, Some(Phase::Working)),
            ("streaming", "assistant", 200, Some(Phase::Unknown)),
            ("completed", "user", 5, Some(Phase::Working)),
        ];
        for (status, role, age, expected) in cases {
            db.execute_batch("DELETE FROM chat_sessions; DELETE FROM chat_session_messages;")
                .unwrap();
            let at = ((now - age) * 1000) as i64;
            db.execute("INSERT INTO chat_sessions VALUES('s',?1,NULL,NULL)", [at])
                .unwrap();
            db.execute(
                "INSERT INTO chat_session_messages VALUES('s','t',1,?1,?2,?3)",
                rusqlite::params![role, status, at],
            )
            .unwrap();
            for provider in ["qoder", "qoder-cn"] {
                let settings = Settings {
                    sources: vec![Source {
                        id: provider.into(),
                        provider: provider.into(),
                        name: provider.into(),
                        path: temp.path().to_string_lossy().into(),
                        enabled: true,
                        ..Default::default()
                    }],
                    ..Default::default()
                };
                let snapshot = SessionMonitor::default().read(&settings, SystemTime::now());
                assert_eq!(
                    snapshot.phase(),
                    expected,
                    "{provider} {status}/{role} {age}s"
                );
            }
        }
    }
}
