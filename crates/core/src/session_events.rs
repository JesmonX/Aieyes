//! Provider-neutral lifecycle reduction. No prompts, tool arguments or output are retained;
//! only identifiers, timing, state and the absolute working directory path cross this boundary.
use crate::sessions::{ControlProcess, Phase};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet, VecDeque};

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Event {
    pub kind: String,
    pub session: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub session_source: String,
    /// `interactive`, `headless` or `internal` from process argv, hook payload
    /// or `AIEYES_INTERNAL`. Empty means no signal.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub classification: String,
    /// Verified CLI ancestor when a Node-hosted hook has no focusable process.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub classification_process: Option<ControlProcess>,
    /// Codex `session_meta.originator`; only `codex_work_desktop` changes the
    /// displayed provider. It does not decide whether a session is interactive.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub originator: String,
    /// Native Codex model provider for this process; used for quota badge routing.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub model_provider: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub parent_session: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub parent_session_path: String,
    pub turn: String,
    pub record: String,
    pub parent: String,
    pub call: String,
    pub tool: String,
    pub at: u64,
    pub pid: u32,
    pub process_start: u64,
    pub fully_idle: Option<bool>,
    pub failed: bool,
    /// Project a Claude subscription error without retaining the error message.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub subscription_exhausted: bool,
    pub interrupted: bool,
    pub notification: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub question_accepted: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub answered_calls: Vec<String>,
    /// Absolute working directory from a hook payload; the session header reads it back.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub workspace: String,
    /// Explicit session title from native logs (e.g. `custom-title`, `ai-title`, `session_info`).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub title: String,
    /// Higher priority titles (e.g. explicit rename = 3) are not overwritten by lower ones (e.g. summary = 1).
    #[serde(skip_serializing_if = "is_zero_u8")]
    pub title_priority: u8,
}
fn is_zero_u8(value: &u8) -> bool {
    *value == 0
}
fn field(v: &Value, names: &[&str]) -> String {
    names
        .iter()
        .find_map(|k| v[*k].as_str())
        .unwrap_or("")
        .chars()
        .take(256)
        .collect()
}

pub(crate) fn claude_subscription_error(text: &str) -> bool {
    let text = text.to_ascii_lowercase();
    [
        "you've hit your limit",
        "you’ve hit your limit",
        "you've reached your usage limit",
        "claude usage limit reached",
        "usage limit reached",
    ]
    .iter()
    .any(|prefix| text.starts_with(prefix))
        && text.contains("reset")
}
pub const HEADLESS: &str = "headless";
pub const INTERACTIVE: &str = "interactive";
pub const INTERNAL: &str = "internal";
const UNKNOWN: &str = "unknown";
/// Session source of processes Aieyes spawns itself (`AIEYES_INTERNAL=1`).
pub const INTERNAL_SOURCE: &str = "aieyes-internal";

/// Executable basenames and npm package directories that identify a provider CLI.
fn programs(provider: &str) -> (&'static [&'static str], &'static [&'static str]) {
    match provider {
        "claude" => (&["claude"], &["@anthropic-ai/claude-code"]),
        "codex" => (&["codex"], &["@openai/codex"]),
        "deepseek-harness" => (&["dsh"], &["@deepseek-ai/dsh"]),
        "kimi" => (
            &["kimi", "kimi-cli", "kimi-code"],
            &["@moonshot-ai/kimi-code"],
        ),
        "cursor" => (&["cursor-agent", "agent"], &[]),
        "opencode" => (&["opencode"], &["opencode-ai", "@opencode/cli"]),
        "codebuddy" => (&["codebuddy"], &["@tencent-ai/codebuddy-code"]),
        "antigravity" => (&["agy"], &[]),
        "qoder" => (&["qodercli", "qoder"], &["@qoder-ai/qodercli"]),
        "qoder-cn" => (
            &["qoderclicn", "qodercn", "qoder-cn"],
            &["@qoder-ai/qoderclicn"],
        ),
        "zcode" => (&["zcode"], &[]),
        "grok" => (&["grok"], &[]),
        "pi" => (
            &["pi"],
            &[
                "@mariozechner/pi-coding-agent",
                "@earendil-works/pi-coding-agent",
            ],
        ),
        "omp" => (&["omp"], &["@oh-my-pi/pi-coding-agent"]),
        "copilot" => (&["copilot"], &["@github/copilot"]),
        "kiro" => (&["kiro-cli"], &[]),
        "cline" => (&["cline"], &["cline", "@cline/cli"]),
        "kilo" => (&["kilo", "kilocode"], &["@kilocode/cli"]),
        // The `trae-agent` console script, or `python -m trae_agent.cli`.
        "trae" | "trae-cn" => (&["trae-cli", "trae_agent.cli"], &[]),
        _ => (&[], &[]),
    }
}
fn program_index(provider: &str, argv: &[String]) -> Option<usize> {
    let (names, packages) = programs(provider);
    // Interpreters (node, bun, python, uv) precede the script within a few tokens.
    argv.iter().take(4).position(|token| {
        let token = token.replace('\\', "/");
        let base = token.rsplit('/').next().unwrap_or("").to_lowercase();
        let base = [".exe", ".cmd", ".js", ".mjs", ".cjs"]
            .iter()
            .find_map(|x| base.strip_suffix(x))
            .unwrap_or(&base);
        names.contains(&base)
            || packages
                .iter()
                .any(|p| token.contains(&format!("node_modules/{p}/")))
    })
}
/// Whether `argv` runs the provider's own CLI (its rule table applies).
pub(crate) fn is_program(provider: &str, argv: &[String]) -> bool {
    program_index(provider, argv).is_some()
}

/// Parse only CLI option tokens. Prompt text and values such as a model named
/// `acp` must never become flags or subcommands themselves.
pub(crate) struct CliArgs<'a> {
    options: Vec<(&'a str, Option<&'a str>)>,
    pub(crate) positional: Vec<&'a str>,
}
impl<'a> CliArgs<'a> {
    pub(crate) fn value(&self, flags: &[&str]) -> Option<&'a str> {
        self.options
            .iter()
            .find_map(|(key, value)| flags.contains(key).then_some(*value).flatten())
    }
    pub(crate) fn has(&self, flags: &[&str]) -> bool {
        self.options.iter().any(|(key, _)| flags.contains(key))
    }
}
pub(crate) fn cli_args<'a>(provider: &str, argv: &'a [String]) -> Option<CliArgs<'a>> {
    let args = &argv[program_index(provider, argv)? + 1..];
    let mut parsed = CliArgs {
        options: Vec::new(),
        positional: Vec::new(),
    };
    let mut index = 0;
    while index < args.len() {
        let arg = args[index].as_str();
        index += 1;
        if arg == "--" {
            parsed
                .positional
                .extend(args[index..].iter().map(String::as_str));
            break;
        }
        if !arg.starts_with('-') || arg == "-" {
            parsed.positional.push(arg);
            continue;
        }
        if let Some((key, value)) = arg.split_once('=') {
            parsed.options.push((key, Some(value)));
            continue;
        }
        let takes_value = matches!(
            arg,
            "--model"
                | "-m"
                | "--provider"
                | "--api-key"
                | "--config"
                | "--config-file"
                | "--config-dir"
                | "--cwd"
                | "--directory"
                | "--workdir"
                | "--work-dir"
                | "-C"
                | "--profile"
                | "--output-format"
                | "--input-format"
                | "--format"
                | "--mode"
                | "--session"
                | "--session-id"
                | "--session-dir"
                | "--resume"
                | "-S"
                | "--log-level"
                | "--log-file"
                | "--agent"
                | "--agent-file"
                | "--add-dir"
                | "--tools"
                | "--allowed-tools"
                | "--allowedTools"
                | "--system-prompt"
                | "--append-system-prompt"
                | "--prompt"
                | "--prompt-interactive"
                | "--target"
                | "--print-timeout"
                | "--json-schema"
                | "--max-turns"
                | "--setting-sources"
                | "--thinking"
                | "--theme"
                | "--title"
                | "--hostname"
                | "--port"
                | "--trajectory-file"
        ) || (provider == "codex"
            && matches!(
                arg,
                "--remote"
                    | "--ask-for-approval"
                    | "--sandbox"
                    | "-a"
                    | "-s"
                    | "-c"
                    | "--enable"
                    | "--disable"
            ))
            || (provider == "antigravity" && arg == "--conversation")
            || (arg == "-p" && !matches!(provider, "pi" | "omp"))
            || (arg == "-o" && crate::qoder_family::is_qoder(provider))
            || (arg == "-i" && provider == "antigravity")
            || (arg == "-t" && matches!(provider, "trae" | "trae-cn"));
        let value = takes_value
            .then(|| args.get(index).map(String::as_str))
            .flatten();
        if value.is_some() {
            index += 1;
        }
        parsed.options.push((arg, value));
    }
    Some(parsed)
}
/// The headless rule table (research doc (c)). `None` means the argv carries no
/// signal; the session is then counted as `unknown`.
pub fn headless_argv(provider: &str, argv: &[String]) -> Option<&'static str> {
    let args = cli_args(provider, argv)?;
    let has = |flags: &[&str]| args.has(flags);
    let value = |flag: &str| args.value(&[flag]);
    let command = args.positional.first().copied();
    let verdict = |headless: bool| Some(if headless { HEADLESS } else { INTERACTIVE });
    match provider {
        "claude" => verdict(has(&["-p", "--print"])),
        "codebuddy" => verdict(has(&["-p", "--print", "--acp"])),
        "codex" => match command {
            Some("exec" | "e" | "mcp-server") => Some(HEADLESS),
            None | Some("resume" | "fork") => Some(INTERACTIVE),
            _ => None,
        },
        "deepseek-harness" => {
            let profile = value("--profile").or(command);
            match profile {
                Some("headless" | "sdk" | "acp") => Some(HEADLESS),
                Some("tui" | "web" | "desktop") => Some(INTERACTIVE),
                _ => None,
            }
        }
        "kimi" => verdict(
            has(&["-p", "--prompt"])
                || matches!(command, Some("acp" | "web" | "server" | "rc" | "remote")),
        ),
        "cursor" => verdict(has(&["-p", "--print"])),
        "opencode" => match command {
            Some("run" | "acp" | "api") => Some(HEADLESS),
            // The TUI's background service hosts TUI sessions; the TUI client classifies them.
            Some("serve") if has(&["--service"]) => None,
            Some("serve") => Some(HEADLESS),
            None => Some(INTERACTIVE),
            _ => None,
        },
        "antigravity" => {
            if has(&["-i", "--prompt-interactive"]) {
                Some(INTERACTIVE)
            } else if has(&[
                "-p",
                "--print",
                "--prompt",
                "--output-format",
                "--input-format",
                "--print-timeout",
                "--json-schema",
            ]) || matches!(command, Some("remote-control" | "mic-serve"))
            {
                Some(HEADLESS)
            } else {
                None
            }
        }
        "qoder" | "qoder-cn" => verdict(has(&[
            "-p",
            "--print",
            "-o",
            "--output-format",
            "--remote-control",
        ])),
        "zcode" => (has(&["-p", "--prompt", "--target"]) || command == Some("app-server"))
            .then_some(HEADLESS),
        "grok" => has(&["-p", "--single", "--output-format", "--json-schema"]).then_some(HEADLESS),
        "pi" | "omp" => (has(&["-p", "--print"])
            || matches!(value("--mode"), Some("json" | "rpc")))
        .then_some(HEADLESS),
        "copilot" => has(&["-p", "--prompt", "--acp"]).then_some(HEADLESS),
        // kiro-cli 2.36: `--output-format stream-json` implies `--no-interactive`.
        "kiro" => (command == Some("chat")
            && (has(&["--no-interactive", "--non-interactive"])
                || value("--output-format") == Some("stream-json")))
        .then_some(HEADLESS),
        "cline" => {
            if has(&["-i", "--tui"]) {
                Some(INTERACTIVE)
            } else if has(&["--json", "-z", "--zen", "--oneshot", "-y", "--yolo"])
                || command.is_some()
            {
                // A positional prompt without -i, or `schedule`, runs unattended.
                Some(HEADLESS)
            } else {
                None
            }
        }
        "kilo" => {
            if matches!(command, Some("run" | "acp"))
                || has(&["--auto"])
                || value("--format") == Some("json")
            {
                Some(HEADLESS)
            } else {
                None
            }
        }
        "trae" | "trae-cn" => match command {
            Some("run") => Some(HEADLESS),
            Some("interactive") => Some(INTERACTIVE),
            _ => args
                .options
                .iter()
                .any(|(a, _)| a.starts_with("--docker-") || *a == "--must-patch")
                .then_some(HEADLESS),
        },
        _ => None,
    }
}
/// `source` records how Codex created the thread. An exact process association
/// can prove that an old exec thread is now resumed in the interactive TUI.
pub(crate) fn codex_interactive_source(activity: &Activity) -> bool {
    matches!(activity.session_source.as_str(), "cli" | "vscode")
        || activity.session_source == "exec" && activity.classification.value == Some(INTERACTIVE)
}

/// Creation class of a session: `internal` (Aieyes spawned it) and `headless`
/// are not monitored; `unknown` (no signal) is counted.
pub fn classify(provider: &str, activity: &Activity) -> &'static str {
    let source = activity.session_source.as_str();
    if source == INTERNAL_SOURCE || activity.classification.value == Some(INTERNAL) {
        return INTERNAL;
    }
    // Explicit log fields outrank argv, except a proved interactive Codex resume.
    match provider {
        "claude"
            if matches!(
                source,
                "sdk-cli" | "sdk-ts" | "sdk-py" | "mcp" | "claude-code-github-action"
            ) =>
        {
            return HEADLESS;
        }
        "claude" if !source.is_empty() => return INTERACTIVE,
        "codex" if codex_interactive_source(activity) => return INTERACTIVE,
        "codex"
            if activity.parent_session.is_empty() && !matches!(source, "" | "cli" | "vscode") =>
        {
            return HEADLESS;
        }
        _ => {}
    }
    activity.classification.value.unwrap_or(UNKNOWN)
}

pub fn hook(provider: &str, kind: &str, input: &Value, at: u64) -> Event {
    if provider == "cursor" {
        let terminal = |status: &str| match status {
            "completed" => "complete",
            "error" => "failed",
            "aborted" | "window_close" | "user_close" => "interrupted",
            _ => "unknown",
        };
        let kind = match kind {
            "sessionStart" => "SessionStart",
            "beforeSubmitPrompt" => "start",
            "preToolUse" => "PreToolUse",
            "postToolUse" => "PostToolUse",
            "postToolUseFailure" => "PostToolUseFailure",
            "afterAgentThought" => "thinking",
            "stop" => terminal(input["status"].as_str().unwrap_or("")),
            "sessionEnd" => terminal(input["reason"].as_str().unwrap_or("")),
            _ => "unknown",
        };
        let tool = field(input, &["tool_name"]);
        return Event {
            kind: kind.into(),
            at,
            // Cloud background agents are not local conversations.
            classification: if input["is_background_agent"] == true {
                HEADLESS.into()
            } else {
                String::new()
            },
            session: field(input, &["conversation_id", "session_id"]),
            turn: field(input, &["generation_id"]),
            call: field(input, &["tool_use_id", "tool_call_id"]),
            tool: if tool == "AskQuestion" {
                "ask_question".into()
            } else {
                tool
            },
            ..Event::default()
        };
    }
    let termination = input["terminationReason"]
        .as_str()
        .map(str::to_ascii_lowercase);
    let mut event = Event {
        kind: kind.into(),
        at,
        session_source: if provider == "claude" {
            field(input, &["entrypoint"])
        } else {
            String::new()
        },
        session: field(input, &["session_id", "conversationId", "sessionId"]),
        parent_session: field(input, &["parent_session_id", "parentSessionId"]),
        turn: field(input, &["turn_id", "turnId", "prompt_id"]),
        call: if provider == "claude" && !matches!(kind, "SubagentStart" | "SubagentStop") {
            field(input, &["tool_use_id", "toolUseId", "elicitation_id"])
        } else {
            field(
                input,
                &["tool_use_id", "toolUseId", "agent_id", "elicitation_id"],
            )
        },
        tool: if provider == "antigravity" {
            field(&input["toolCall"], &["name"])
        } else {
            field(input, &["tool_name"])
        },
        fully_idle: input["fullyIdle"].as_bool().or_else(|| {
            (provider == "codebuddy")
                .then(|| input["background_tasks"].as_array().map(Vec::is_empty))
                .flatten()
        }),
        failed: kind == "StopFailure"
            || (kind == "Stop"
                && (termination.as_deref() == Some("error")
                    || input["error"].as_str().is_some_and(|s| !s.is_empty()))),
        subscription_exhausted: provider == "claude"
            && kind == "StopFailure"
            && input["error"] == "rate_limit"
            && input["last_assistant_message"]
                .as_str()
                .is_some_and(claude_subscription_error),
        interrupted: termination
            .as_deref()
            .is_some_and(|s| s.contains("cancel") || s.contains("interrupt")),
        notification: field(input, &["notification_type"]),
        workspace: input["cwd"]
            .as_str()
            .filter(|cwd| cwd.len() <= 4096 && std::path::Path::new(cwd).is_absolute())
            .unwrap_or("")
            .into(),
        ..Event::default()
    };
    if matches!(provider, "codebuddy" | "claude")
        && !matches!(kind, "SubagentStart" | "SubagentStop")
        && let Some(agent) = input["agent_id"].as_str().filter(|s| !s.is_empty())
    {
        event.parent_session = event.session.clone();
        event.session = format!("{}:{agent}", event.session);
    }
    if kind == "PostToolUseFailure" && input["is_interrupt"] == true {
        event.kind = "interrupted".into();
        event.interrupted = true;
    }
    event
}

/// ChatGPT Work threads share Codex logs, account and quota pool.
pub const CODEX_WORK_ORIGINATOR: &str = "codex_work_desktop";

/// Provider shown for a session. Identity and parent hashes keep the log provider.
pub fn display_provider<'a>(provider: &'a str, activity: &Activity) -> &'a str {
    if provider == "codex" && activity.originator == CODEX_WORK_ORIGINATOR {
        "chatgpt-work"
    } else {
        provider
    }
}

/// Only request identifiers cross the lifecycle boundary, never answer text.
pub(crate) fn codex_async_answers(row: &Value) -> Vec<String> {
    let p = &row["payload"];
    if row["type"] != "response_item" || p["type"] != "message" || p["role"] != "user" {
        return Vec::new();
    }
    p["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|part| {
            let text = part["text"].as_str()?.trim();
            let body = text
                .strip_prefix("<send_user_message_question_reply>")?
                .strip_suffix("</send_user_message_question_reply>")?;
            serde_json::from_str::<Value>(body).ok()
        })
        .flat_map(|items| items.as_array().cloned().unwrap_or_default())
        .filter_map(|item| {
            let id: Value = serde_json::from_str(item["questionItemId"].as_str()?).ok()?;
            (id[0] == "request_user_input_async")
                .then(|| id[1].as_str().map(str::to_owned))
                .flatten()
        })
        .filter(|id| !id.is_empty() && id.len() <= 256)
        .collect()
}

pub fn codex(row: &Value) -> Option<Event> {
    let p = &row["payload"];
    let answered_calls = codex_async_answers(row);
    let kind = match (row["type"].as_str()?, p["type"].as_str().unwrap_or("")) {
        ("session_meta", _) => "identity",
        ("event_msg", "task_started") => "start",
        ("event_msg", "task_complete") if p["error"].is_object() => "failed",
        ("event_msg", "task_complete") => "complete",
        ("event_msg", "turn_aborted") => "interrupted",
        ("event_msg", "error") => "failed",
        ("response_item", "reasoning") => "thinking",
        ("response_item", "function_call" | "custom_tool_call") => "tool",
        ("response_item", "function_call_output" | "custom_tool_call_output") => "output",
        ("response_item", "message") if !answered_calls.is_empty() => "async_answers",
        _ => return None,
    };
    Some(Event {
        kind: kind.into(),
        session: if kind == "identity" {
            field(p, &["id"])
        } else {
            String::new()
        },
        session_source: if kind == "identity" {
            field(p, &["source"])
        } else {
            String::new()
        },
        originator: if kind == "identity" {
            field(p, &["originator"])
        } else {
            String::new()
        },
        model_provider: if kind == "identity" {
            field(p, &["model_provider"])
        } else {
            String::new()
        },
        parent_session: if kind == "identity" {
            field(
                &p["source"]["subagent"]["thread_spawn"],
                &["parent_thread_id"],
            )
        } else {
            String::new()
        },
        turn: {
            let turn = field(p, &["turn_id"]);
            if turn.is_empty() {
                field(
                    &p["internal_chat_message_metadata_passthrough"],
                    &["turn_id"],
                )
            } else {
                turn
            }
        },
        call: field(p, &["call_id"]),
        tool: field(p, &["name"]),
        // An async question's immediate receipt is not the user's answer.
        question_accepted: kind == "output"
            && p["output"]
                .as_str()
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                .is_some_and(|v| v["accepted"] == true),
        answered_calls,
        at: row["timestamp"]
            .as_str()
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .map(|t| t.timestamp_millis().max(0) as u64)
            .unwrap_or(0),
        ..Event::default()
    })
}

/// Native lifecycle records. Only identifiers and state cross this boundary.
pub fn native(provider: &str, row: &Value) -> Option<Event> {
    if provider == "deepseek-harness" && row["_aieyesInherited"] == true {
        return None;
    }
    let mut event = Event {
        parent_session: field(row, &["parentSessionId", "parent_session_id"]),
        ..Default::default()
    };
    let kind =
        match provider {
            "kimi" => {
                event.at = row["time"].as_u64().unwrap_or(0);
                event.turn = row["turnId"]
                    .as_u64()
                    .map(|v| v.to_string())
                    .unwrap_or_default();
                match row["type"].as_str() {
                    Some("interaction.request" | "interaction.resolved") => {
                        event.call = field(row, &["id", "interactionId"]);
                        event.tool = field(row, &["toolName"]);
                        if row["type"] == "interaction.resolved" {
                            "ElicitationResult"
                        } else {
                            // Kimi 2.4 says what it opened: a tool approval or a question menu.
                            match row["kind"].as_str() {
                                Some("approval") => "PermissionRequest",
                                Some("question") => "Question",
                                _ => "Elicitation",
                            }
                        }
                    }
                    Some("turn.prompt") => "start",
                    Some("llm.request") => "thinking",
                    Some("turn.ended") => match row["reason"].as_str() {
                        Some("completed") => "complete",
                        Some("interrupted" | "cancelled" | "canceled") => "interrupted",
                        Some("error" | "failed") => "failed",
                        Some("blocked") => "PermissionRequest",
                        _ => return None,
                    },
                    Some("context.append_loop_event") => match row["event"]["type"].as_str() {
                        Some("tool.call") => "tool",
                        Some("tool.result") => "output",
                        _ => return None,
                    },
                    _ => {
                        event.at = row["timestamp"]
                            .as_f64()
                            .map(|v| (v * 1000.) as u64)
                            .unwrap_or(0);
                        match row["message"]["type"].as_str()? {
                            "TurnBegin" => "start",
                            "StepBegin" => "thinking",
                            "ToolCall" => "tool",
                            "ToolResult" => "output",
                            "TurnEnd" => "complete",
                            "TurnInterrupted" => "interrupted",
                            _ => return None,
                        }
                    }
                }
            }
            "grok" => {
                event.at = row["ts"]
                    .as_str()
                    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                    .map(|t| t.timestamp_millis().max(0) as u64)
                    .unwrap_or(0);
                event.session = field(row, &["session_id"]);
                event.turn = row["turn_number"]
                    .as_u64()
                    .map(|v| v.to_string())
                    .unwrap_or_default();
                match row["type"].as_str()? {
                    "session_meta" | "session" | "session_title" => {
                        if let Some(title) = row["title"]
                            .as_str()
                            .and_then(crate::session_titles::normalize)
                        {
                            event.title = title;
                            event.title_priority = 2;
                        }
                        "identity"
                    }
                    "turn_started" => "start",
                    "phase_changed" if row["phase"] == "waiting_for_model" => "thinking",
                    "phase_changed" if row["phase"] == "tool_execution" => "tool_phase",
                    "tool_started" => "tool",
                    "tool_completed" | "tool_finished" | "tool_failed" => "output",
                    "permission_requested"
                    | "permission_resolved"
                    | "permission_response"
                    | "permission_responded" => {
                        event.call = field(
                            row,
                            &["permission_id", "request_id", "tool_call_id", "call_id"],
                        );
                        // Grok 1.0 names only the tool. A wait of its own keeps an automatically
                        // allowed `ask_user_question` from closing the question it opens, and a
                        // wait per tool keeps the automatic permission of one tool from closing
                        // the dialog that is still open for another.
                        if event.call.is_empty() {
                            event.call = match row["tool_name"].as_str() {
                                Some(tool) if !tool.is_empty() && tool.len() <= 128 => {
                                    format!("permission:{tool}")
                                }
                                _ => "permission".into(),
                            };
                        }
                        if row["type"] == "permission_requested" {
                            "PermissionRequest"
                        } else {
                            "ElicitationResult"
                        }
                    }
                    "turn_ended" => match row["outcome"].as_str()? {
                        "completed" => "complete",
                        "cancelled" | "interrupted" => "interrupted",
                        "failed" | "error" => "failed",
                        _ => return None,
                    },
                    _ => return None,
                }
            }
            "codebuddy" => {
                event.at = row["timestamp"].as_u64().unwrap_or(0);
                event.session = field(row, &["sessionId"]);
                event.turn = field(&row["providerData"], &["conversationRequestId"]);
                event.record = field(row, &["id"]);
                event.parent = field(row, &["parentId"]);
                if row["isSidechain"] == true
                    && let Some(agent) = row["agentId"].as_str().filter(|s| !s.is_empty())
                {
                    event.parent_session = event.session.clone();
                    event.session = format!("{}:{agent}", event.session);
                }
                if row["type"] == "message" && row["role"] == "user" && event.turn.is_empty() {
                    event.turn = event.record.clone();
                }
                match (row["type"].as_str()?, row["role"].as_str()) {
                    ("custom-title", _) => {
                        if let Some(title) = ["customTitle", "title"].iter().find_map(|k| {
                            row[*k].as_str().and_then(crate::session_titles::normalize)
                        }) {
                            event.title = title;
                            event.title_priority = 3;
                        }
                        "identity"
                    }
                    ("ai-title", _) => {
                        if let Some(title) = ["aiTitle", "title"].iter().find_map(|k| {
                            row[*k].as_str().and_then(crate::session_titles::normalize)
                        }) {
                            event.title = title;
                            event.title_priority = 2;
                        }
                        "identity"
                    }
                    ("session-meta", _) => {
                        if let Some(title) = row["meta"]["title"]
                            .as_str()
                            .or_else(|| row["meta"]["name"].as_str())
                            .or_else(|| row["title"].as_str())
                            .and_then(crate::session_titles::normalize)
                        {
                            event.title = title;
                            event.title_priority = 2;
                        }
                        "identity"
                    }
                    ("message", Some("user")) => "start",
                    ("reasoning", _) => "thinking",
                    ("function_call", _) => "tool",
                    ("message" | "function_call_output" | "function_call_result", _)
                        if row["status"] == "incomplete"
                            && row["providerData"]["skipRun"] == true
                            && row["providerData"]["error"]["message"] == "Interrupted by user" =>
                    {
                        "interrupted"
                    }
                    ("function_call_output" | "function_call_result", _) => "output",
                    ("message", Some("assistant"))
                        if row["status"] == "incomplete"
                            && row["providerData"]["skipRun"] == true
                            && row["providerData"]["error"].is_object() =>
                    {
                        // Native cancellation persists this fixed diagnostic,
                        // then emits a generic Stop without an outcome flag.
                        if row["providerData"]["error"]["message"] == "Interrupted by user" {
                            "interrupted"
                        } else if row["providerData"]["error"]["isRetryable"] == false {
                            "failed"
                        } else {
                            "unknown"
                        }
                    }
                    ("message", Some("assistant")) if row["status"] == "completed" => {
                        // Current CodeBuddy persists commentary as a completed
                        // message before its following tool call. Only the final
                        // message carries this model step's settled usage.
                        let p = &row["providerData"];
                        if p["messageId"].is_string()
                            && p["rawUsage"].is_null()
                            && p["usage"].is_null()
                        {
                            "thinking"
                        } else {
                            "complete"
                        }
                    }
                    _ if !event.record.is_empty() => "identity",
                    _ => return None,
                }
            }
            // Copilot CLI `session-state/<id>/events.jsonl`. `assistant.turn_end` closes one
            // model call, not the user's turn; a reply without tool requests does.
            "copilot" => {
                let data = &row["data"];
                event.at = row["timestamp"]
                    .as_str()
                    .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
                    .map(|t| t.timestamp_millis().max(0) as u64)
                    .unwrap_or(0);
                event.turn = field(data, &["interactionId"]);
                match row["type"].as_str()? {
                    "session.start" | "session.resume" => {
                        event.session = field(data, &["sessionId"]);
                        if let Some(title) = ["title", "summary"].iter().find_map(|k| {
                            data[*k].as_str().and_then(crate::session_titles::normalize)
                        }) {
                            event.title = title;
                            event.title_priority = 2;
                        }
                        "identity"
                    }
                    "session.title_changed" => {
                        if let Some(title) = ["title", "summary"].iter().find_map(|k| {
                            data[*k].as_str().and_then(crate::session_titles::normalize)
                        }) {
                            event.title = title;
                            event.title_priority = 3;
                        }
                        "identity"
                    }
                    // `copilot -p` writes this fixed system prompt (observed in 1.0.105).
                    "system.message"
                        if data["content"].as_str().is_some_and(|c| {
                            c.contains("You are running in non-interactive mode")
                        }) =>
                    {
                        event.classification = HEADLESS.into();
                        "identity"
                    }
                    "user.message" => "start",
                    "assistant.turn_start" => "thinking",
                    "assistant.message"
                        if data["toolRequests"].as_array().is_none_or(|a| a.is_empty()) =>
                    {
                        "complete"
                    }
                    "tool.execution_start" => "tool",
                    "tool.execution_complete" => "output",
                    // A permission is keyed by its own identifier, as its completion is.
                    "permission.requested" | "permission.completed" => {
                        event.call = format!("permission:{}", field(data, &["requestId"]));
                        if row["type"] == "permission.requested" {
                            "PermissionRequest"
                        } else {
                            "ElicitationResult"
                        }
                    }
                    "abort" | "session.abort" | "assistant.abort" => "interrupted",
                    "session.error" => "failed",
                    _ => return None,
                }
            }
            "deepseek-harness" => {
                event.at = row["time"].as_u64().unwrap_or(0);
                event.turn = row["data"]["turn"]
                    .as_u64()
                    .map(|v| v.to_string())
                    .unwrap_or_default();
                match row["type"].as_str()? {
                    "session" => {
                        event.session = field(row, &["id"]);
                        if let Some(title) = row["title"]
                            .as_str()
                            .and_then(crate::session_titles::normalize)
                        {
                            event.title = title;
                            event.title_priority = 2;
                        }
                        "identity"
                    }
                    "turn/start" => "start",
                    "step/start" => "thinking",
                    "tool/call" => "tool",
                    "tool/result" => "output",
                    // An approval is keyed by its own identifier; the decision carries no call.
                    "approval/asked" => {
                        event.call = format!("approval:{}", field(&row["data"], &["id"]));
                        "PermissionRequest"
                    }
                    "approval/decided" => {
                        event.call = format!("approval:{}", field(&row["data"], &["id"]));
                        "ElicitationResult"
                    }
                    "turn/end" => match row["data"]["reason"]["kind"].as_str() {
                        Some("completed") => "complete",
                        Some("cancelled" | "interrupted" | "aborted") => "interrupted",
                        Some("failed" | "error" | "max-tokens") => "failed",
                        Some("blocked") => "PermissionRequest",
                        _ => return None,
                    },
                    _ => return None,
                }
            }
            _ => return None,
        };
    if kind == "tool" || kind == "output" {
        let p = if provider == "kimi" {
            &row["event"]
        } else if provider == "deepseek-harness" && kind == "output" {
            // A result names its call inside the tool message.
            &row["data"]["message"]
        } else if matches!(provider, "deepseek-harness" | "copilot") {
            &row["data"]
        } else {
            row
        };
        event.call = field(
            p,
            &["toolCallId", "tool_call_id", "callId", "call_id", "id"],
        );
        event.tool = field(p, &["name", "tool_name", "toolName"]);
    }
    event.kind = if provider == "grok" && kind == "tool" && event.call.is_empty() {
        "anonymous_tool"
    } else {
        kind
    }
    .into();
    Some(event)
}
/// Pi-family transcripts preserve tool calls inside assistant content arrays.
pub fn pi(row: &Value) -> Vec<Event> {
    let at = row["timestamp"]
        .as_str()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|t| t.timestamp_millis().max(0) as u64)
        .unwrap_or(0);
    let base = Event {
        at,
        record: field(row, &["id"]),
        parent: field(row, &["parentId"]),
        parent_session: field(row, &["parentSessionId", "parent_session_id"]),
        parent_session_path: if row["type"] == "session" {
            field(row, &["parentSession"])
        } else {
            String::new()
        },
        ..Default::default()
    };
    if row["type"] == "session" {
        let title = ["name", "title"]
            .iter()
            .find_map(|k| row[*k].as_str().and_then(crate::session_titles::normalize))
            .unwrap_or_default();
        let title_priority = if title.is_empty() { 0 } else { 2 };
        return vec![Event {
            kind: "identity".into(),
            session: field(row, &["id"]),
            title,
            title_priority,
            ..base
        }];
    }
    if row["type"] == "session_info" || row["type"] == "title" {
        if let Some(title) = ["name", "title"]
            .iter()
            .find_map(|k| row[*k].as_str().and_then(crate::session_titles::normalize))
        {
            return vec![Event {
                kind: "identity".into(),
                title,
                title_priority: if row["type"] == "session_info" { 3 } else { 2 },
                ..base
            }];
        }
        return vec![Event {
            kind: "identity".into(),
            ..base
        }];
    }
    if row["type"] == "custom" && row["customType"] == "tool_execution_start" {
        return vec![Event {
            kind: "tool".into(),
            call: field(&row["data"], &["toolCallId"]),
            tool: field(&row["data"], &["toolName"]),
            ..base
        }];
    }
    if row["type"] == "custom" && row["customType"] == "session_exit" {
        let data = &row["data"];
        let kind = match data["kind"].as_str() {
            Some("fatal") => "failed",
            Some("signal") => "interrupted",
            Some("normal")
                if data["pendingToolCalls"]
                    .as_array()
                    .is_none_or(Vec::is_empty) =>
            {
                "complete"
            }
            _ => "interrupted",
        };
        return vec![Event {
            kind: kind.into(),
            ..base
        }];
    }
    if row["type"] != "message" {
        return vec![Event {
            kind: "identity".into(),
            ..base
        }];
    }
    let message = &row["message"];
    match message["role"].as_str() {
        Some("user") => vec![Event {
            kind: "start".into(),
            turn: base.record.clone(),
            ..base
        }],
        Some("toolResult") => vec![Event {
            kind: "output".into(),
            call: field(message, &["toolCallId"]),
            tool: field(message, &["toolName"]),
            ..base
        }],
        Some("assistant") => {
            let mut events = Vec::new();
            for part in message["content"].as_array().into_iter().flatten() {
                if part["type"] == "toolCall" {
                    events.push(Event {
                        kind: "tool".into(),
                        call: field(part, &["id"]),
                        tool: field(part, &["name"]),
                        ..base.clone()
                    });
                }
            }
            let kind = match message["stopReason"].as_str() {
                Some("stop") => Some("complete"),
                Some("error" | "length") => Some("failed"),
                Some("aborted") => Some("interrupted"),
                Some("toolUse") => None,
                _ => Some("unknown"),
            };
            if let Some(kind) = kind {
                events.push(Event {
                    kind: kind.into(),
                    ..base
                });
            }
            events
        }
        _ => vec![Event {
            kind: "identity".into(),
            ..base
        }],
    }
}

pub fn qoder(row: &Value) -> Vec<Event> {
    // Compaction logs the synthesized conversation prefix as a user record.
    // Subsequent tool activity still belongs to the original user turn.
    if row["type"] == "user"
        && (row["isCompactSummary"] == true || row["isCompactionPrefix"] == true)
    {
        return vec![];
    }
    claude(row)
}

/// Read-only Claude recovery when hooks were not present at session start.
pub fn claude(row: &Value) -> Vec<Event> {
    let session = field(row, &["sessionId"]);
    let at = row["timestamp"]
        .as_str()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|t| t.timestamp_millis().max(0) as u64)
        .unwrap_or(0);
    let mut base = Event {
        session,
        session_source: field(row, &["entrypoint"]),
        at,
        parent_session: field(row, &["parentSessionId", "parent_session_id"]),
        ..Event::default()
    };
    if row["isSidechain"] == true
        && let Some(agent) = row["agentId"].as_str().filter(|s| !s.is_empty())
    {
        base.parent_session = base.session.clone();
        base.session = format!("{}:{agent}", base.session);
    }
    let content = row["message"]["content"].as_array();
    let mut out = Vec::new();
    if !base.session_source.is_empty() {
        out.push(Event {
            kind: "identity".into(),
            ..base.clone()
        });
    }
    match row["type"].as_str() {
        Some("user") => {
            let results: Vec<_> = content
                .into_iter()
                .flatten()
                .filter(|v| v["type"] == "tool_result")
                .collect();
            // Only the line prefix is inspected; message text is never kept.
            let text = match &row["message"]["content"] {
                Value::String(s) => s.as_str(),
                Value::Array(parts) => parts
                    .iter()
                    .find_map(|p| (p["type"] == "text").then(|| p["text"].as_str()).flatten())
                    .unwrap_or(""),
                _ => "",
            }
            .trim_start();
            if results.is_empty() && row["isMeta"] != true {
                if text.starts_with("[Request interrupted by user") {
                    // Esc writes this marker and fires no Stop hook.
                    out.push(Event {
                        kind: "interrupted".into(),
                        ..base
                    });
                } else if text.starts_with("<local-command-stdout>")
                    || text.starts_with("<local-command-stderr>")
                {
                    out.push(Event {
                        kind: "local_command".into(),
                        turn: field(row, &["parentUuid"]),
                        ..base
                    });
                } else {
                    // Prompt slash commands (skills, `/goal`) continue with a
                    // model request, so a command line still opens a turn.
                    out.push(Event {
                        kind: "start".into(),
                        turn: field(row, &["uuid"]),
                        ..base
                    });
                }
            } else {
                for r in results {
                    out.push(Event {
                        kind: "output".into(),
                        call: field(r, &["tool_use_id"]),
                        ..base.clone()
                    });
                }
            }
        }
        Some("assistant") => {
            if row["isApiErrorMessage"] == true {
                return vec![Event {
                    kind: "failed".into(),
                    ..base
                }];
            }
            for part in content.into_iter().flatten() {
                let kind = match part["type"].as_str() {
                    Some("thinking") => "thinking",
                    Some("tool_use") => "tool",
                    _ => continue,
                };
                out.push(Event {
                    kind: kind.into(),
                    tool: field(part, &["name"]),
                    call: field(part, &["id"]),
                    ..base.clone()
                });
            }
            if row["message"]["stop_reason"] == "end_turn" {
                out.push(Event {
                    kind: "complete".into(),
                    ..base
                });
            }
        }
        Some("system") if row["subtype"] == "local_command" => out.push(Event {
            kind: "local_command".into(),
            turn: field(row, &["parentUuid"]),
            ..base
        }),
        Some("custom-title") => {
            if let Some(title) = ["customTitle", "title"]
                .iter()
                .find_map(|k| row[*k].as_str().and_then(crate::session_titles::normalize))
            {
                out.push(Event {
                    kind: "identity".into(),
                    title,
                    title_priority: 3,
                    ..base
                });
            }
        }
        Some("ai-title") => {
            if let Some(title) = ["aiTitle", "title"]
                .iter()
                .find_map(|k| row[*k].as_str().and_then(crate::session_titles::normalize))
            {
                out.push(Event {
                    kind: "identity".into(),
                    title,
                    title_priority: 2,
                    ..base
                });
            }
        }
        Some("agent-name") => {
            if let Some(title) = ["agentName", "name"]
                .iter()
                .find_map(|k| row[*k].as_str().and_then(crate::session_titles::normalize))
            {
                out.push(Event {
                    kind: "identity".into(),
                    title,
                    title_priority: 2,
                    ..base
                });
            }
        }
        Some("summary") => {
            if let Some(title) = row["summary"]
                .as_str()
                .and_then(crate::session_titles::normalize)
            {
                out.push(Event {
                    kind: "identity".into(),
                    title,
                    title_priority: 1,
                    ..base
                });
            }
        }
        _ => {}
    }
    out
}

/// Keep an argv verdict across quiet polls, scoped to the process that supplied it.
#[derive(Default, Clone, Copy)]
pub(crate) struct RunClassification {
    pub(crate) value: Option<&'static str>,
    process: Option<ControlProcess>,
    // Legacy Node hooks recorded argv and event time but no CLI process identity.
    unbound_hook_at: u64,
}

impl RunClassification {
    fn applies_to(&self, process: ControlProcess) -> bool {
        self.process.map_or(
            self.unbound_hook_at == 0 || process.start <= self.unbound_hook_at / 1000,
            |previous| previous == process,
        )
    }

    pub(crate) fn observe(&mut self, process: Option<ControlProcess>, verdict: &str) {
        if self.value == Some(INTERNAL) {
            return;
        }
        if !verdict.is_empty() {
            self.value = Some(match verdict {
                INTERNAL => INTERNAL,
                HEADLESS => HEADLESS,
                INTERACTIVE => INTERACTIVE,
                _ => UNKNOWN,
            });
            self.process = process;
            self.unbound_hook_at = 0;
        } else if let Some(process) = process {
            if !self.applies_to(process) {
                self.value = None;
                self.unbound_hook_at = 0;
            }
            if self.value.is_none() {
                self.process = Some(process);
            }
        }
    }

    pub(crate) fn inherit_after_reset(&mut self, prior: Self) {
        if self.value.is_none()
            && prior.value.is_some()
            && (prior.value == Some(INTERNAL) || self.process.is_none_or(|p| prior.applies_to(p)))
        {
            *self = prior;
        }
    }
}

#[derive(Default, Clone)]
pub struct Activity {
    pub phase: Option<Phase>,
    pub session: String,
    pub session_source: String,
    pub(crate) classification: RunClassification,
    pub originator: String,
    pub model_provider: String,
    pub parent_session: String,
    pub parent_session_path: String,
    pub turn: String,
    pub at: u64,
    pub pid: u32,
    pub process_start: u64,
    pub title: String,
    title_priority: u8,
    waiting: HashSet<String>,
    /// What each entry of `waiting` is waiting for; entries without a kind are questions.
    waiting_kinds: HashMap<String, &'static str>,
    claude_approvals: HashMap<String, u64>,
    unbound_claude_approvals: HashMap<String, u64>,
    async_questions: HashSet<String>,
    tools: HashMap<String, String>,
    anonymous_tools: u16,
    background: HashSet<String>,
    generation: u64,
    turn_started: u64,
    pending_stop: bool,
    external_background: bool,
    record_turns: HashMap<String, String>,
    record_order: VecDeque<String>,
}
impl Activity {
    pub fn input_request(&self) -> String {
        let mut ids = self
            .waiting
            .iter()
            .filter(|id| !id.is_empty())
            .cloned()
            .chain(self.claude_approvals.keys().cloned())
            .chain(
                self.unbound_claude_approvals
                    .keys()
                    .map(|tool| format!("approval:{tool}")),
            )
            .collect::<Vec<_>>();
        ids.sort();
        ids.dedup();
        ids.join(":")
    }
    /// What the session is waiting for, most restrictive first: `approval`, `elicitation`,
    /// `question`, `notification`, or empty when unknown. Metadata only, never prompt content.
    pub fn input_kind(&self) -> &'static str {
        let kinds = self
            .waiting
            .iter()
            .map(|id| self.waiting_kinds.get(id).copied().unwrap_or("question"))
            .chain(self.claude_approvals.keys().map(|_| "approval"))
            .chain(
                self.unbound_claude_approvals
                    .values()
                    .map(|at| if *at == 0 { "question" } else { "approval" }),
            )
            .collect::<HashSet<_>>();
        ["approval", "elicitation", "question", "notification"]
            .into_iter()
            .find(|kind| kinds.contains(kind))
            .unwrap_or("")
    }
    fn wait_for(&mut self, id: String, kind: &'static str) {
        self.waiting_kinds.retain(|id, _| self.waiting.contains(id));
        self.waiting_kinds.insert(id.clone(), kind);
        self.waiting.insert(id);
    }
    pub fn has_claude_approvals(&self) -> bool {
        self.claude_approvals
            .values()
            .chain(self.unbound_claude_approvals.values())
            .any(|at| *at > 0)
    }
    pub fn settle_claude_approvals(&mut self, status_at: u64) {
        self.claude_approvals
            .retain(|_, at| *at == 0 || *at >= status_at);
        self.unbound_claude_approvals
            .retain(|_, at| *at == 0 || *at >= status_at);
        if self.phase == Some(Phase::NeedsInput) && !self.has_waiting() {
            self.phase = Some(self.tool_phase());
        }
    }
    /// Drops approvals whose reply the interaction hook has already handed to the agent.
    /// Claude can leave a wait open until the result arrives, which a long command or a
    /// deny-and-interrupt can delay or omit. A later wait for the same call stays open.
    pub fn settle_answered_approvals(&mut self, answered: &HashMap<String, u64>) {
        self.claude_approvals.retain(|call, at| {
            *at == 0 || answered.get(call).is_none_or(|delivered| *delivered <= *at)
        });
        if self.phase == Some(Phase::NeedsInput) && !self.has_waiting() {
            self.phase = Some(self.tool_phase());
        }
    }
    fn has_waiting(&self) -> bool {
        !self.waiting.is_empty()
            || !self.claude_approvals.is_empty()
            || !self.unbound_claude_approvals.is_empty()
    }
    fn clear_waiting(&mut self) {
        self.waiting.clear();
        self.waiting_kinds.clear();
        self.claude_approvals.clear();
        self.unbound_claude_approvals.clear();
        self.async_questions.clear();
    }
    fn tool_phase(&self) -> Phase {
        if self.tools.is_empty() && self.anonymous_tools == 0 {
            Phase::Working
        } else {
            Phase::Tool
        }
    }
    pub fn turn_started_at(&self) -> u64 {
        self.turn_started
    }
    pub fn background_active(&self) -> bool {
        self.external_background || !self.background.is_empty()
    }
    pub fn apply(&mut self, e: Event) {
        self.apply_event(e, None);
    }
    pub(crate) fn apply_log(&mut self, provider: &str, event: Event) {
        let generation = self.generation;
        let unbound_start = provider == "codex" && event.kind == "start" && event.pid == 0;
        self.apply(event);
        // A desktop client can resume a CLI transcript. Only a newly accepted
        // turn releases the previous writer; process matching runs again below.
        if unbound_start && self.generation != generation {
            self.pid = 0;
            self.process_start = 0;
        }
    }
    pub fn apply_hook(&mut self, provider: &str, mut event: Event) {
        let claude = provider == "claude";
        if claude {
            // Claude can send this notification on the parent for a child
            // approval. PermissionRequest carries the scope and owns the wait.
            if event.kind == "Notification" && event.notification == "permission_prompt" {
                return;
            }
            // Installed older helpers used the child ID as a fallback call ID.
            if event.kind == "PermissionRequest"
                && !event.parent_session.is_empty()
                && event
                    .session
                    .strip_prefix(&event.parent_session)
                    .and_then(|child| child.strip_prefix(':'))
                    == Some(event.call.as_str())
            {
                event.call.clear();
            }
        }
        self.apply_event(event, Some(provider));
    }
    fn apply_event(&mut self, mut e: Event, hook: Option<&str>) {
        let claude_hook = hook == Some("claude");
        // Older CodeBuddy prompts have no conversationRequestId. Model steps
        // acquire one later; the native parent chain ties them to the prompt,
        // including late events from an earlier turn.
        if !matches!(e.kind.as_str(), "start" | "UserPromptSubmit")
            && let Some(turn) = self.record_turns.get(&e.parent)
        {
            e.turn = turn.clone();
        }
        if !e.record.is_empty() && !e.turn.is_empty() {
            if !self.record_turns.contains_key(&e.record) {
                self.record_order.push_back(e.record.clone());
            }
            self.record_turns.insert(e.record.clone(), e.turn.clone());
            while self.record_order.len() > 256 {
                if let Some(old) = self.record_order.pop_front() {
                    self.record_turns.remove(&old);
                }
            }
        }
        if !e.session.is_empty() {
            self.session = e.session.clone();
        }
        if !e.parent_session.is_empty() {
            self.parent_session = e.parent_session.clone();
        }
        if !e.parent_session_path.is_empty() {
            self.parent_session_path = e.parent_session_path.clone();
        }
        if !e.session_source.is_empty() {
            self.session_source = e.session_source.clone();
        }
        if !e.originator.is_empty() {
            self.originator = e.originator.clone();
        }
        if !e.model_provider.is_empty() {
            self.model_provider = e.model_provider.clone();
        }
        if !e.title.is_empty() && e.title_priority >= self.title_priority {
            self.title = e.title.clone();
            self.title_priority = e.title_priority;
        }
        if e.at == 0 || e.at >= self.at {
            let owner = e
                .classification_process
                .filter(|p| p.pid > 0 && p.start > 0)
                .or_else(|| ControlProcess::verified(e.pid, e.process_start));
            self.classification.observe(owner, &e.classification);
            if hook.is_some() && owner.is_none() && !e.classification.is_empty() {
                self.classification.unbound_hook_at = e.at;
            }
            if e.pid > 0 {
                self.pid = e.pid;
                self.process_start = e.process_start;
            }
        }
        if e.kind == "identity" {
            return;
        }
        if e.at > 0 && e.at < self.at.max(self.turn_started) {
            return;
        }
        let starting = matches!(e.kind.as_str(), "start" | "UserPromptSubmit");
        // A cold tail can start after task_started. Native per-record attribution
        // still identifies the turn; its start time remains unknown.
        if self.turn.is_empty() && !e.turn.is_empty() && !starting {
            self.turn = e.turn.clone();
        }
        if starting {
            if !e.turn.is_empty() && self.turn == e.turn {
                return;
            }
            self.generation += 1;
            self.turn = if e.turn.is_empty() {
                format!("{}-{}", e.at, self.generation)
            } else {
                e.turn.clone()
            };
            self.turn_started = e.at;
            self.clear_waiting();
            self.tools.clear();
            self.anonymous_tools = 0;
            self.background.clear();
            self.pending_stop = false;
            self.external_background = false;
            self.phase = Some(Phase::Working);
        } else {
            // Session lifecycle events are not tied to a turn. Claude's
            // SessionEnd carries the ID of the next, never-submitted prompt.
            let session_event = matches!(e.kind.as_str(), "SessionStart" | "SessionEnd");
            if !session_event && !e.turn.is_empty() && !self.turn.is_empty() && self.turn != e.turn
            {
                return;
            }
            if e.kind == "SessionStart" {
                self.phase = None;
                self.clear_waiting();
                self.tools.clear();
                self.anonymous_tools = 0;
                self.background.clear();
                self.turn.clear();
                self.turn_started = e.at;
                self.pending_stop = false;
                self.external_background = false;
            } else if e.kind == "PreInvocation" {
                // Each invocation may belong to the same AGY turn. A model call is not a new user turn.
                if self.phase.is_none_or(Phase::terminal) {
                    self.generation += 1;
                    self.turn = format!("{}-{}", e.at, self.generation);
                    self.turn_started = e.at;
                    self.phase = Some(Phase::Working);
                }
            } else if !self.phase.is_some_and(Phase::terminal) {
                match e.kind.as_str() {
                    "async_answers" => {
                        for call in &e.answered_calls {
                            if self.async_questions.remove(call) {
                                self.waiting.remove(call);
                            }
                        }
                        self.phase = Some(self.tool_phase());
                    }
                    "unknown" => self.phase = Some(Phase::Unknown),
                    // A local slash command (`/model`, `/clear`) ran without a
                    // model request: the turn its command line opened is idle.
                    "local_command" => {
                        self.phase = None;
                        self.clear_waiting();
                        self.tools.clear();
                        self.anonymous_tools = 0;
                    }
                    "thinking" => self.phase = Some(Phase::Thinking),
                    "tool_phase" => self.phase = Some(Phase::Tool),
                    "tool" | "anonymous_tool" | "PreToolUse" => {
                        if !e.call.is_empty() {
                            self.tools.insert(e.call.clone(), e.tool.clone());
                        } else if e.kind == "anonymous_tool" {
                            self.anonymous_tools = self.anonymous_tools.saturating_add(1).min(256);
                        }
                        let tool = e.tool.rsplit(['.', ':']).next().unwrap_or("");
                        if matches!(
                            tool,
                            "request_user_input"
                                | "request_user_input_async"
                                | "AskUserQuestion"
                                | "ask_question"
                                | "ask_user_question"
                                | "ask_user"
                                | "ask_permission"
                        ) {
                            self.wait_for(
                                e.call.clone(),
                                if tool == "ask_permission" {
                                    "approval"
                                } else {
                                    "question"
                                },
                            );
                            if tool == "request_user_input_async" {
                                self.async_questions.insert(e.call.clone());
                            }
                        }
                        self.phase = Some(Phase::Tool);
                    }
                    "PermissionRequest" if claude_hook => {
                        if e.call.is_empty() {
                            let mut candidates =
                                self.tools.iter().filter(|(_, tool)| **tool == e.tool);
                            if let (Some((call, _)), None) = (candidates.next(), candidates.next())
                            {
                                e.call.clone_from(call);
                            }
                        }
                        let question = e.tool == "AskUserQuestion";
                        if e.call.is_empty() {
                            self.unbound_claude_approvals
                                .insert(e.tool, if question { 0 } else { e.at });
                        } else if question {
                            self.wait_for(e.call, "question");
                        } else {
                            self.claude_approvals.insert(e.call, e.at);
                        }
                    }
                    "PermissionRequest" | "Elicitation" | "Question" => {
                        self.wait_for(
                            e.call.clone(),
                            match e.kind.as_str() {
                                "Elicitation" => "elicitation",
                                "Question" => "question",
                                _ => "approval",
                            },
                        );
                        self.phase = Some(Phase::NeedsInput);
                    }
                    "Notification"
                        if matches!(
                            e.notification.as_str(),
                            "permission_prompt" | "elicitation_dialog" | "idle_prompt"
                        ) =>
                    {
                        self.wait_for(
                            "notification".into(),
                            match e.notification.as_str() {
                                "permission_prompt" => "approval",
                                "elicitation_dialog" => "elicitation",
                                _ => "notification",
                            },
                        );
                    }
                    "output" | "PostToolUse" | "PostToolUseFailure" | "PermissionDenied"
                    | "ElicitationResult" => {
                        if !e.question_accepted || !self.async_questions.contains(&e.call) {
                            self.waiting.remove(&e.call);
                            self.async_questions.remove(&e.call);
                        }
                        // CodeBuddy's permission hook may omit the call ID;
                        // its subsequent tool result still answers that prompt.
                        if e.kind != "ElicitationResult" {
                            self.waiting.remove("");
                        }
                        self.waiting.remove("notification");
                        if e.kind != "ElicitationResult" && self.tools.remove(&e.call).is_none() {
                            // Grok only assigns a call ID at completion.
                            self.anonymous_tools = self.anonymous_tools.saturating_sub(1);
                        }
                        if claude_hook
                            && matches!(
                                e.kind.as_str(),
                                "PostToolUse" | "PostToolUseFailure" | "PermissionDenied"
                            )
                        {
                            self.claude_approvals.remove(&e.call);
                            if !self.tools.values().any(|tool| *tool == e.tool) {
                                self.unbound_claude_approvals.remove(&e.tool);
                            }
                        }
                        // An individual tool failure is recoverable. Only a terminal event can fail a turn.
                        self.phase = Some(self.tool_phase());
                    }
                    "SubagentStart" => {
                        self.background.insert(e.call.clone());
                        self.phase = Some(Phase::Working);
                    }
                    "SubagentStop" => {
                        self.background.remove(&e.call);
                        if let Some(idle) = e.fully_idle {
                            self.external_background = !idle;
                        }
                        if self.pending_stop && !self.background_active() {
                            self.phase = Some(Phase::Complete);
                            self.pending_stop = false;
                        }
                    }
                    "PostInvocation" => { /* Never mark the whole turn complete here. */ }
                    "Stop" | "complete" => {
                        if let Some(idle) = e.fully_idle {
                            self.external_background = !idle;
                        }
                        if e.fully_idle == Some(false) || !self.background.is_empty() {
                            self.pending_stop = true;
                            self.phase = Some(Phase::Working);
                        } else {
                            self.phase = Some(if e.failed {
                                Phase::Failed
                            } else if e.interrupted {
                                Phase::Interrupted
                            } else {
                                Phase::Complete
                            });
                            self.clear_waiting();
                            self.tools.clear();
                            self.anonymous_tools = 0;
                        }
                    }
                    "failed" | "StopFailure" => {
                        self.phase = Some(Phase::Failed);
                        self.clear_waiting();
                        self.tools.clear();
                        self.anonymous_tools = 0;
                    }
                    "interrupted" | "SessionEnd" => {
                        self.phase = Some(Phase::Interrupted);
                        self.clear_waiting();
                        self.tools.clear();
                        self.anonymous_tools = 0;
                    }
                    _ => {}
                }
            }
        }
        if self.has_waiting() {
            self.phase = Some(Phase::NeedsInput);
        }
        self.at = self.at.max(e.at);
    }
}

/// AGY step enums from its metadata schema. Completed tools alone cannot finish a turn.
pub fn agy_steps(rows: &[(i64, i64, i64)]) -> (Option<Phase>, String) {
    let start = rows
        .iter()
        .filter(|(_, kind, _)| *kind == 14)
        .map(|(idx, _, _)| *idx)
        .max()
        .unwrap_or(-1);
    let rows: Vec<_> = rows.iter().filter(|(idx, _, _)| *idx >= start).collect();
    let phase = if rows
        .iter()
        .any(|(_, kind, status)| *status == 9 || (*kind == 138 && matches!(status, 1 | 2 | 8 | 11)))
    {
        Some(Phase::NeedsInput)
    } else if rows
        .iter()
        .any(|(_, _, status)| matches!(status, 1 | 2 | 8 | 11))
    {
        Some(
            if rows.iter().any(|(_, kind, status)| {
                !matches!(kind, 14 | 15) && matches!(status, 1 | 2 | 8 | 11)
            }) {
                Phase::Tool
            } else {
                Phase::Thinking
            },
        )
    } else {
        rows.last().map(|(_, kind, status)| match (kind, status) {
            (_, 6 | 12) => Phase::Interrupted,
            (2 | 17, 7) => Phase::Failed,
            (2, 3) => Phase::Complete,
            _ => Phase::Unknown,
        })
    };
    (phase, format!("step-{start}"))
}

/// Refine AGY's settled step phase with the latest executor termination record.
pub(crate) fn agy_steps_with_termination(
    rows: &[(i64, i64, i64)],
    termination: Option<(u64, i64)>,
) -> (Option<Phase>, String) {
    let (mut phase, turn) = agy_steps(rows);
    if phase != Some(Phase::NeedsInput)
        && let (Some((reason, end_idx)), Some(&(last_idx, last_kind, last_status))) =
            (termination, rows.last())
        && !matches!(last_status, 1 | 2 | 8 | 11)
    {
        match reason {
            // ERROR writes step_type=17 at end_idx + 1 (or end_idx), even when an earlier
            // detached background step still reports status=2.
            1 if last_kind == 17 && (last_idx == end_idx + 1 || last_idx == end_idx) => {
                phase = Some(Phase::Failed);
            }
            // USER_CANCELED terminates right at end_idx even without a canceled step or Stop hook.
            2 if last_idx == end_idx => {
                phase = Some(Phase::Interrupted);
            }
            _ => {}
        }
    }
    (phase, turn)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hook_events_keep_only_an_absolute_working_directory() {
        // Windows only treats a path with a drive or UNC prefix as absolute.
        let root = if cfg!(windows) {
            r"C:\work\project"
        } else {
            "/work/project"
        };
        let input = serde_json::json!({"session_id":"s","cwd":root,"prompt":"PRIVATE PROMPT","tool_input":{"command":"PRIVATE"}});
        let event = hook("claude", "UserPromptSubmit", &input, 1);
        assert_eq!(event.workspace, root);
        let row = serde_json::to_string(&event).unwrap();
        assert!(
            row.contains(&format!("\"workspace\":{}", serde_json::json!(root)))
                && !row.contains("PRIVATE")
        );
        for cwd in [
            serde_json::json!("relative/path"),
            serde_json::json!(7),
            serde_json::json!("/".repeat(4097)),
        ] {
            assert!(
                hook(
                    "claude",
                    "Stop",
                    &serde_json::json!({"session_id":"s","cwd":cwd}),
                    1
                )
                .workspace
                .is_empty()
            );
        }
        // The session header supplies the workspace back to the monitor.
        let dir = tempfile::tempdir().unwrap();
        let journal = dir.path().join("hook.jsonl");
        std::fs::write(&journal, row + "\n").unwrap();
        let context = crate::session_processes::context("claude", &journal.to_string_lossy(), "s");
        assert_eq!(
            context.workspace.as_deref(),
            Some(std::path::Path::new(root))
        );
    }
    #[test]
    fn headless_argv_table_matches_fixture() {
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("../../../scripts/fixtures/headless-argv.json"))
                .unwrap();
        assert!(cases.len() > 60);
        for case in cases {
            let argv: Vec<String> = serde_json::from_value(case["argv"].clone()).unwrap();
            let provider = case["provider"].as_str().unwrap();
            assert_eq!(
                headless_argv(provider, &argv),
                case["expected"].as_str(),
                "{provider} {argv:?}"
            );
        }
    }
    #[test]
    fn classification_is_sticky_for_internal_runs_and_unknown_without_signal() {
        let tagged = |classification: &str| Event {
            kind: "start".into(),
            classification: classification.into(),
            ..Event::default()
        };
        let mut a = Activity::default();
        assert_eq!(classify("kimi", &a), UNKNOWN);
        a.apply(tagged(HEADLESS));
        a.apply(tagged(""));
        assert_eq!(classify("kimi", &a), HEADLESS);
        // An interactive resume of the same session replaces a headless verdict.
        a.apply(tagged(INTERACTIVE));
        assert_eq!(classify("kimi", &a), INTERACTIVE);
        a.apply(tagged(INTERNAL));
        a.apply(tagged(INTERACTIVE));
        assert_eq!(classify("kimi", &a), INTERNAL);
        // Explicit log fields outrank argv.
        let mut claude = Activity {
            classification: RunClassification {
                value: Some(INTERACTIVE),
                ..Default::default()
            },
            session_source: "sdk-cli".into(),
            ..Activity::default()
        };
        assert_eq!(classify("claude", &claude), HEADLESS);
        claude.session_source = INTERNAL_SOURCE.into();
        assert_eq!(classify("codex", &claude), INTERNAL);
        let cursor = hook(
            "cursor",
            "sessionStart",
            &serde_json::json!({"conversation_id":"c","is_background_agent":true}),
            1,
        );
        assert_eq!(cursor.classification, HEADLESS);
        let local = hook(
            "cursor",
            "sessionStart",
            &serde_json::json!({"conversation_id":"c","is_background_agent":false}),
            1,
        );
        assert!(local.classification.is_empty());
    }
    #[test]
    fn interactive_codex_resume_can_override_exec_creation_but_not_unknown_or_internal_sources() {
        let mut activity = Activity {
            session_source: "exec".into(),
            ..Default::default()
        };
        assert_eq!(classify("codex", &activity), HEADLESS);
        activity.classification.observe(None, INTERACTIVE);
        assert_eq!(classify("codex", &activity), INTERACTIVE);
        activity.session_source = "future-source".into();
        assert_eq!(classify("codex", &activity), HEADLESS);
        activity.session_source = "guardian_review".into();
        assert_eq!(classify("codex", &activity), HEADLESS);
        activity.session_source = "exec".into();
        activity.classification.observe(None, INTERNAL);
        assert_eq!(classify("codex", &activity), INTERNAL);
    }
    fn event(kind: &str, call: &str, at: u64) -> Event {
        Event {
            kind: kind.into(),
            call: call.into(),
            at,
            ..Event::default()
        }
    }
    #[test]
    fn parallel_wait_and_old_turns_are_safe() {
        let mut a = Activity::default();
        a.apply(event("start", "", 100));
        a.apply(event("PermissionRequest", "ask", 101));
        a.apply(event("PostToolUse", "other", 102));
        assert_eq!(a.phase, Some(Phase::NeedsInput));
        a.apply(event("PostToolUse", "ask", 103));
        assert_eq!(a.phase, Some(Phase::Working));
        a.apply(event("start", "", 200));
        a.apply(event("Stop", "", 150));
        assert_eq!(a.phase, Some(Phase::Working));
        a.apply(event("PostToolUseFailure", "tool", 201));
        assert_ne!(a.phase, Some(Phase::Failed));
    }
    #[test]
    fn input_kind_reports_the_most_restrictive_open_wait() {
        let notice = |kind: &str, at: u64| Event {
            notification: kind.into(),
            ..event("Notification", "", at)
        };
        let mut a = Activity::default();
        a.apply(event("start", "", 100));
        assert_eq!(a.input_kind(), "");
        a.apply(notice("idle_prompt", 101));
        assert_eq!(a.input_kind(), "notification");
        a.apply(event("Elicitation", "form", 102));
        assert_eq!(a.input_kind(), "elicitation");
        a.apply(event("PermissionRequest", "ask", 103));
        assert_eq!(a.input_kind(), "approval");
        // Settling the approval leaves the form as what the session waits for.
        a.apply(event("PostToolUse", "ask", 104));
        assert_eq!(a.input_kind(), "elicitation");
        a.apply(event("ElicitationResult", "form", 105));
        assert_ne!(a.input_kind(), "elicitation");

        let mut b = Activity::default();
        b.apply(event("start", "", 100));
        b.apply(notice("permission_prompt", 101));
        assert_eq!(b.input_kind(), "approval");
        let mut c = Activity::default();
        c.apply(event("start", "", 100));
        c.apply(notice("elicitation_dialog", 101));
        assert_eq!(c.input_kind(), "elicitation");
    }
    #[test]
    fn claude_unbound_approval_waits_until_matching_parallel_tools_settle() {
        let mut activity = Activity::default();
        let mut at = 100;
        let mut apply = |kind: &str, call: &str, tool: &str| {
            at += 1;
            activity.apply_hook(
                "claude",
                Event {
                    tool: tool.into(),
                    ..event(kind, call, at)
                },
            );
            activity.phase
        };
        apply("PreToolUse", "a", "Bash");
        apply("PreToolUse", "b", "Bash");
        assert_eq!(
            apply("PermissionRequest", "", "Bash"),
            Some(Phase::NeedsInput)
        );
        assert_eq!(apply("PostToolUse", "a", "Bash"), Some(Phase::NeedsInput));
        assert_eq!(apply("PostToolUse", "c", "Read"), Some(Phase::NeedsInput));
        assert_eq!(
            apply("PostToolUseFailure", "b", "Bash"),
            Some(Phase::Working)
        );
        assert_eq!(
            apply("PermissionRequest", "", "Read"),
            Some(Phase::NeedsInput)
        );
        assert_eq!(apply("PostToolUse", "read", "Read"), Some(Phase::Working));
        assert_eq!(
            apply("PermissionRequest", "ask", "Bash"),
            Some(Phase::NeedsInput)
        );
        assert_eq!(
            apply("PostToolUse", "other", "Bash"),
            Some(Phase::NeedsInput)
        );
        assert_eq!(apply("PostToolUse", "ask", "Bash"), Some(Phase::Working));
    }
    #[test]
    fn harness_questions_and_approvals_wait_until_their_own_result() {
        use serde_json::json;
        let mut activity = Activity::default();
        let mut at = 100;
        let mut apply = |mut row: Value| {
            at += 1;
            row["time"] = json!(at);
            activity.apply(native("deepseek-harness", &row).unwrap());
            activity.phase
        };
        apply(json!({"type":"turn/start","data":{"turn":1}}));
        let call = |id: &str, name: &str| json!({"type":"tool/call","data":{"turn":1,"step":0,"callId":id,"name":name,"arguments":"{}"}});
        let result = |id: &str| json!({"type":"tool/result","data":{"turn":1,"step":0,"message":{"role":"tool","id":"m","toolCallId":id,"content":[],"isError":false}}});
        assert_eq!(apply(call("bash", "bash")), Some(Phase::Tool));
        assert_eq!(
            apply(call("ask", "ask_user_question")),
            Some(Phase::NeedsInput)
        );
        // Another tool's result neither answers the question nor leaves its own call running.
        assert_eq!(apply(result("bash")), Some(Phase::NeedsInput));
        assert_eq!(apply(result("ask")), Some(Phase::Working));
        assert_eq!(apply(call("write", "write")), Some(Phase::Tool));
        assert_eq!(
            apply(
                json!({"type":"approval/asked","data":{"id":"a1","toolName":"write","callId":"write"}})
            ),
            Some(Phase::NeedsInput)
        );
        assert_eq!(
            apply(json!({"type":"approval/decided","data":{"id":"a1","outcome":"allowed-once"}})),
            Some(Phase::Tool)
        );
        assert_eq!(apply(result("write")), Some(Phase::Working));
    }
    /// Rows as written by Kimi Code 2.4.1, Grok CLI 1.0.92 and Copilot CLI 1.0.105.
    #[test]
    fn kimi_grok_and_copilot_prompts_report_their_kind_and_end_with_their_own_answer() {
        use serde_json::json;
        let mut kimi = Activity::default();
        let mut at = 100;
        let mut apply = |mut row: Value| {
            at += 1;
            row["time"] = json!(at);
            kimi.apply(native("kimi", &row).unwrap());
            (kimi.phase, kimi.input_kind())
        };
        apply(json!({"type":"turn.prompt","turnId":0,"input":[{"type":"text","text":"PRIVATE"}]}));
        assert_eq!(
            apply(
                json!({"type":"interaction.request","id":"approval_1","kind":"approval","toolCallId":"c1","request":{"toolName":"Bash"}})
            ),
            (Some(Phase::NeedsInput), "approval")
        );
        assert_ne!(
            apply(
                json!({"type":"interaction.resolved","id":"approval_1","response":{"decision":"approved"}})
            )
            .0,
            Some(Phase::NeedsInput)
        );
        assert_eq!(
            apply(
                json!({"type":"interaction.request","id":"question_1","kind":"question","toolCallId":"c2","request":{"questions":[]}})
            ),
            (Some(Phase::NeedsInput), "question")
        );
        // A row of an older Kimi without a kind keeps its previous meaning.
        assert_eq!(
            apply(json!({"type":"interaction.request","id":"old_1"})).1,
            "elicitation"
        );

        let mut grok = Activity::default();
        let mut apply = |row: Value| {
            grok.apply(native("grok", &row).unwrap());
            (grok.phase, grok.input_kind())
        };
        let ts = "2026-11-25T18:36:41.112Z";
        apply(json!({"ts":ts,"type":"turn_started","session_id":"s","turn_number":0}));
        apply(json!({"ts":ts,"type":"tool_started","tool_name":"ask_user_question"}));
        apply(json!({"ts":ts,"type":"permission_requested","tool_name":"ask_user_question"}));
        // The automatic permission of the question tool does not answer the question.
        assert_eq!(
            apply(
                json!({"ts":ts,"type":"permission_resolved","tool_name":"ask_user_question","decision":"allow","wait_ms":0})
            ),
            (Some(Phase::NeedsInput), "question")
        );
        assert_ne!(
            apply(
                json!({"ts":ts,"type":"tool_completed","tool_name":"ask_user_question","outcome":"success","tool_call_id":"c1"})
            )
            .0,
            Some(Phase::NeedsInput)
        );
        apply(json!({"ts":ts,"type":"tool_started","tool_name":"run_terminal_command"}));
        assert_eq!(
            apply(
                json!({"ts":ts,"type":"permission_requested","tool_name":"run_terminal_command"})
            ),
            (Some(Phase::NeedsInput), "approval")
        );
        assert_eq!(
            apply(
                json!({"ts":ts,"type":"permission_resolved","tool_name":"run_terminal_command","decision":"allow"})
            )
            .0,
            Some(Phase::Tool)
        );
        // Parallel calls: the automatic permission of one tool leaves the other's dialog open.
        apply(json!({"ts":ts,"type":"tool_started","tool_name":"run_terminal_command"}));
        apply(json!({"ts":ts,"type":"tool_started","tool_name":"list_dir"}));
        apply(json!({"ts":ts,"type":"permission_requested","tool_name":"run_terminal_command"}));
        apply(json!({"ts":ts,"type":"permission_requested","tool_name":"list_dir"}));
        assert_eq!(
            apply(
                json!({"ts":ts,"type":"permission_resolved","tool_name":"list_dir","decision":"allow","wait_ms":0})
            ),
            (Some(Phase::NeedsInput), "approval")
        );
        assert_eq!(
            apply(
                json!({"ts":ts,"type":"tool_completed","tool_name":"list_dir","tool_call_id":"c2"})
            ),
            (Some(Phase::NeedsInput), "approval")
        );
        assert_ne!(
            apply(
                json!({"ts":ts,"type":"permission_resolved","tool_name":"run_terminal_command","decision":"allow"})
            )
            .0,
            Some(Phase::NeedsInput)
        );

        let mut copilot = Activity::default();
        let mut apply = |kind: &str, data: Value| {
            copilot.apply(
                native(
                    "copilot",
                    &json!({"type":kind,"data":data,"timestamp":"2026-11-25T18:56:26.573Z"}),
                )
                .unwrap(),
            );
            (copilot.phase, copilot.input_kind())
        };
        apply(
            "user.message",
            json!({"content":"PRIVATE","interactionId":"i1"}),
        );
        apply(
            "tool.execution_start",
            json!({"toolCallId":"c1","toolName":"bash"}),
        );
        assert_eq!(
            apply(
                "permission.requested",
                json!({"requestId":"r1","permissionRequest":{"kind":"shell","toolCallId":"c1"}})
            ),
            (Some(Phase::NeedsInput), "approval")
        );
        assert_eq!(
            apply(
                "permission.completed",
                json!({"requestId":"r1","toolCallId":"c1","result":{"kind":"approved"}})
            )
            .0,
            Some(Phase::Tool)
        );
        apply("tool.execution_complete", json!({"toolCallId":"c1"}));
        assert_eq!(
            apply(
                "tool.execution_start",
                json!({"toolCallId":"c2","toolName":"ask_user"})
            ),
            (Some(Phase::NeedsInput), "question")
        );
        assert_ne!(
            apply("tool.execution_complete", json!({"toolCallId":"c2"})).0,
            Some(Phase::NeedsInput)
        );
    }
    #[test]
    fn codebuddy_parent_chain_binds_legacy_prompts_without_finishing_a_new_turn() {
        let mut activity = Activity::default();
        let mut apply = |row: Value| activity.apply(native("codebuddy", &row).unwrap());
        apply(
            serde_json::json!({"id":"user-1","type":"message","role":"user","timestamp":100,"content":"PRIVATE_PROMPT"}),
        );
        apply(
            serde_json::json!({"id":"reason-1","parentId":"user-1","type":"reasoning","timestamp":101,"providerData":{"conversationRequestId":"request-1"}}),
        );
        assert_eq!(activity.phase, Some(Phase::Thinking));
        assert_eq!(activity.turn, "user-1");
        activity.apply(
            native(
                "codebuddy",
                &serde_json::json!({"id":"user-2","type":"message","role":"user","timestamp":200}),
            )
            .unwrap(),
        );
        let stale = native("codebuddy", &serde_json::json!({"id":"answer-1","parentId":"reason-1","type":"message","role":"assistant","status":"completed","timestamp":201,"providerData":{"conversationRequestId":"request-1"}})).unwrap();
        activity.apply(stale);
        assert_eq!(activity.phase, Some(Phase::Working));
        let row = serde_json::json!({"id":"reason-2","parentId":"user-2","type":"reasoning","timestamp":202,"content":"PRIVATE_REASONING","providerData":{"conversationRequestId":"request-2"}});
        let event = native("codebuddy", &row).unwrap();
        assert!(!serde_json::to_string(&event).unwrap().contains("PRIVATE"));
        activity.apply(event);
        activity.apply(native("codebuddy", &serde_json::json!({"id":"answer-2","parentId":"reason-2","type":"message","role":"assistant","status":"completed","timestamp":203,"providerData":{"conversationRequestId":"request-2"}})).unwrap());
        assert_eq!(activity.phase, Some(Phase::Complete));
        assert_eq!(activity.turn, "user-2");
        let mut parent = "answer-2".to_string();
        for n in 0..300 {
            let id = format!("metadata-{n}");
            activity.apply(native("codebuddy", &serde_json::json!({"id":id,"parentId":parent,"type":"credit-usage","timestamp":204+n})).unwrap());
            parent = id;
        }
        assert_eq!(activity.record_turns.len(), 256);
        assert_eq!(activity.record_order.len(), 256);
        assert_eq!(
            activity.record_turns.get(&parent).map(String::as_str),
            Some("user-2")
        );
    }
    #[test]
    fn agy_model_return_and_background_work_do_not_finish_turn() {
        let mut a = Activity::default();
        a.apply(event("PreInvocation", "", 1));
        a.apply(event("PostInvocation", "", 2));
        assert_eq!(a.phase, Some(Phase::Working));
        a.apply(Event {
            fully_idle: Some(false),
            ..event("Stop", "", 3)
        });
        assert_eq!(a.phase, Some(Phase::Working));
        a.apply(Event {
            fully_idle: Some(true),
            ..event("Stop", "", 4)
        });
        assert_eq!(a.phase, Some(Phase::Complete));
        a.apply(event("PreInvocation", "", 5));
        assert_eq!(a.phase, Some(Phase::Working));
        assert_eq!(agy_steps(&[(0, 14, 3), (1, 21, 3)]).0, Some(Phase::Unknown));
        assert_eq!(
            agy_steps(&[(0, 14, 3), (1, 21, 2), (2, 2, 3)]).0,
            Some(Phase::Tool)
        );
        assert_eq!(
            agy_steps_with_termination(&[(0, 14, 3)], Some((2, 0))).0,
            Some(Phase::Interrupted)
        );
        assert_eq!(
            agy_steps_with_termination(&[(0, 14, 3), (1, 17, 3)], Some((1, 0))).0,
            Some(Phase::Failed)
        );
        // Detached background step still running (status=2) does not hide a fatal Error 524 at the next step.
        assert_eq!(
            agy_steps_with_termination(&[(0, 14, 3), (365, 132, 2), (366, 17, 3)], Some((1, 365)))
                .0,
            Some(Phase::Failed)
        );
        // An actively running final step itself is never overwritten by an older termination record.
        assert_eq!(
            agy_steps_with_termination(&[(0, 14, 3), (365, 132, 2)], Some((2, 365))).0,
            Some(Phase::Tool)
        );
        assert_eq!(
            agy_steps_with_termination(&[(0, 14, 3), (1, 138, 9)], Some((2, 1))).0,
            Some(Phase::NeedsInput)
        );
        let stop_cancel = hook(
            "antigravity",
            "Stop",
            &serde_json::json!({"session_id":"s","terminationReason":"USER_CANCELED","fullyIdle":true}),
            6,
        );
        assert!(stop_cancel.interrupted && !stop_cancel.failed);
        let stop_err = hook(
            "antigravity",
            "Stop",
            &serde_json::json!({"session_id":"s","terminationReason":"ERROR","fullyIdle":true}),
            7,
        );
        assert!(stop_err.failed && !stop_err.interrupted);
    }
    #[test]
    fn hook_metadata_drops_all_content() {
        let e = hook(
            "claude",
            "PreToolUse",
            &serde_json::json!({"session_id":"s","tool_name":"Bash","tool_input":{"command":"SECRET"},"prompt":"SECRET","tool_response":"SECRET"}),
            1,
        );
        assert!(!serde_json::to_string(&e).unwrap().contains("SECRET"));
    }
}
