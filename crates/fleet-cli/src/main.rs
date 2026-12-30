use anyhow::{anyhow, Context, Result};
use fleet_core::{
    env_keys, AgentMessage, DeliveryMode, PeekResponse, SendMessageRequest, SendMessageResponse,
    SessionInfo, SessionStatus, StatusReportRequest,
};
use serde_json::{json, Value};
use std::env;
use std::io::{self, BufRead, Write};

struct BridgeClient {
    base_url: String,
    token: String,
    session_id: Option<String>,
    session_name: Option<String>,
}

impl BridgeClient {
    fn from_env() -> Result<Self> {
        let base_url = env::var(env_keys::IPC_URL).context(
            "FLEET_IPC_URL is not set. Run `fleet` inside an Agent Fleet terminal or MCP server.",
        )?;
        let token = env::var(env_keys::TOKEN).unwrap_or_default();
        let session_id = env::var(env_keys::SESSION_ID).ok();
        let session_name = env::var(env_keys::SESSION_NAME).ok();
        Ok(Self {
            base_url: base_url.trim_end_matches('/').to_string(),
            token,
            session_id,
            session_name,
        })
    }

    fn list_sessions(&self) -> Result<Vec<SessionInfo>> {
        let url = format!("{}/api/sessions", self.base_url);
        let resp = ureq::get(&url)
            .set("Authorization", &format!("Bearer {}", self.token))
            .call()
            .map_err(|e| anyhow!("Failed to reach Agent Fleet IPC at {}: {}", url, e))?;
        let sessions: Vec<SessionInfo> = resp.into_json()?;
        Ok(sessions)
    }

    fn send_message(
        &self,
        target: String,
        content: String,
        mode: DeliveryMode,
        when_idle: bool,
        timeout_secs: Option<u64>,
    ) -> Result<SendMessageResponse> {
        let url = format!("{}/api/send", self.base_url);
        let req = SendMessageRequest {
            from_id: self.session_id.clone(),
            from_name: self.session_name.clone(),
            target,
            content,
            mode,
            when_idle,
            timeout_secs,
        };
        let resp = ureq::post(&url)
            .set("Authorization", &format!("Bearer {}", self.token))
            .send_json(&req)
            .map_err(|e| anyhow!("Failed to send message: {}", e))?;
        let body: SendMessageResponse = resp.into_json()?;
        Ok(body)
    }

    fn peek(&self, target: &str, lines: usize) -> Result<PeekResponse> {
        let url = format!(
            "{}/api/peek?target={}&lines={}",
            self.base_url,
            url_encode(target),
            lines
        );
        let resp = ureq::get(&url)
            .set("Authorization", &format!("Bearer {}", self.token))
            .call()
            .map_err(|e| anyhow!("Failed to peek session '{}': {}", target, e))?;
        let body: PeekResponse = resp.into_json()?;
        Ok(body)
    }

    fn read_inbox(&self, mark_read: bool) -> Result<Vec<AgentMessage>> {
        let sid = self
            .session_id
            .as_deref()
            .ok_or_else(|| anyhow!("FLEET_SESSION_ID is not set"))?;
        let url = format!(
            "{}/api/inbox?session_id={}&mark_read={}",
            self.base_url,
            url_encode(sid),
            mark_read
        );
        let resp = ureq::get(&url)
            .set("Authorization", &format!("Bearer {}", self.token))
            .call()
            .map_err(|e| anyhow!("Failed to read inbox: {}", e))?;
        let body: Vec<AgentMessage> = resp.into_json()?;
        Ok(body)
    }

    fn report_status(&self, status: SessionStatus, reason: Option<String>) -> Result<()> {
        let sid = self
            .session_id
            .as_deref()
            .ok_or_else(|| anyhow!("FLEET_SESSION_ID is not set"))?;
        let url = format!("{}/api/status", self.base_url);
        let req = StatusReportRequest {
            session_id: sid.to_string(),
            status,
            reason,
        };
        ureq::post(&url)
            .set("Authorization", &format!("Bearer {}", self.token))
            .send_json(&req)
            .map_err(|e| anyhow!("Failed to report status: {}", e))?;
        Ok(())
    }
}

fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn print_help() {
    println!(
        r#"fleet — Agent Fleet inter-session CLI & MCP bridge

USAGE:
  fleet ls [--json]
      List all active agent sessions, status, workspace, git branch, and preview.

  fleet send <target> <message...> [--mode pty|inbox] [--when-idle] [--timeout <sec>]
      Send a message to another session by name or id (use "*" for broadcast).
      Default mode is "pty" (delivers cleanly into target's prompt via bracketed paste).

  fleet broadcast <message...> [--mode pty|inbox] [--when-idle]
      Broadcast a message to all other sessions in your workspace.

  fleet peek <target> [--lines <n>]
      Read the last N cleaned output lines from another session (default 40).

  fleet inbox [--keep-unread]
      Read messages delivered to this session's inbox.

  fleet status <running|idle|needs_attention> [reason...]
      Report explicit session status back to Agent Fleet (useful in CLI hooks).

  fleet mcp
      Start the Model Context Protocol (MCP) JSON-RPC 2.0 stdio server."#
    );
}

fn main() {
    if let Err(err) = run() {
        eprintln!("fleet error: {:#}", err);
        std::process::exit(1);
    }
}

fn run() -> Result<()> {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() || matches!(args[0].as_str(), "-h" | "--help" | "help") {
        print_help();
        return Ok(());
    }

    let sub = args[0].as_str();
    let rest = &args[1..];

    match sub {
        "mcp" => run_mcp_server(),
        "ls" | "list" => {
            let client = BridgeClient::from_env()?;
            let as_json = rest.iter().any(|a| a == "--json");
            let sessions = client.list_sessions()?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&sessions)?);
            } else if sessions.is_empty() {
                println!("No active sessions.");
            } else {
                let me = client.session_id.as_deref().unwrap_or("");
                println!(
                    "{:<18} {:<10} {:<15} {:<14} {:<18} {}",
                    "NAME", "CLI", "STATUS", "WORKSPACE", "BRANCH", "CWD"
                );
                for s in sessions {
                    let marker = if s.id == me { "*" } else { " " };
                    let branch = s.git_branch.unwrap_or_else(|| "-".into());
                    println!(
                        "{}{:<17} {:<10} {:<15} {:<14} {:<18} {}",
                        marker,
                        truncate(&s.name, 17),
                        format!("{:?}", s.kind).to_lowercase(),
                        format!("{:?}", s.status).to_lowercase(),
                        truncate(&s.workspace, 14),
                        truncate(&branch, 18),
                        s.cwd
                    );
                }
            }
            Ok(())
        }
        "send" => {
            if rest.len() < 2 {
                return Err(anyhow!(
                    "Usage: fleet send <target> <message...> [--mode pty|inbox] [--when-idle]"
                ));
            }
            let client = BridgeClient::from_env()?;
            let target = rest[0].clone();
            let (mode, when_idle, timeout_secs, msg_parts) = parse_send_flags(&rest[1..])?;
            let content = msg_parts.join(" ");
            if content.trim().is_empty() {
                return Err(anyhow!("Message content cannot be empty."));
            }
            let res = client.send_message(target, content, mode, when_idle, timeout_secs)?;
            if res.ok {
                println!("Delivered to: {}", res.delivered_to.join(", "));
            } else {
                return Err(anyhow!(
                    "{}",
                    res.error.unwrap_or_else(|| "Delivery failed".into())
                ));
            }
            Ok(())
        }
        "broadcast" => {
            if rest.is_empty() {
                return Err(anyhow!(
                    "Usage: fleet broadcast <message...> [--mode pty|inbox] [--when-idle]"
                ));
            }
            let client = BridgeClient::from_env()?;
            let (mode, when_idle, timeout_secs, msg_parts) = parse_send_flags(rest)?;
            let content = msg_parts.join(" ");
            if content.trim().is_empty() {
                return Err(anyhow!("Message content cannot be empty."));
            }
            let res = client.send_message("*".into(), content, mode, when_idle, timeout_secs)?;
            if res.ok {
                println!("Broadcast delivered to: {}", res.delivered_to.join(", "));
            } else {
                return Err(anyhow!(
                    "{}",
                    res.error.unwrap_or_else(|| "Broadcast failed".into())
                ));
            }
            Ok(())
        }
        "peek" => {
            if rest.is_empty() {
                return Err(anyhow!("Usage: fleet peek <target> [--lines <n>]"));
            }
            let client = BridgeClient::from_env()?;
            let target = &rest[0];
            let mut lines = 40usize;
            let mut i = 1;
            while i < rest.len() {
                if rest[i] == "--lines" || rest[i] == "-n" {
                    if let Some(v) = rest.get(i + 1) {
                        lines = v.parse().unwrap_or(40);
                        i += 2;
                        continue;
                    }
                }
                i += 1;
            }
            let res = client.peek(target, lines)?;
            println!(
                "=== {} ({:?}) — last {} lines ===",
                res.session_name,
                res.status,
                res.lines.len()
            );
            for line in res.lines {
                println!("{}", line);
            }
            Ok(())
        }
        "inbox" => {
            let client = BridgeClient::from_env()?;
            let keep_unread = rest.iter().any(|a| a == "--keep-unread");
            let msgs = client.read_inbox(!keep_unread)?;
            if msgs.is_empty() {
                println!("Inbox is empty.");
            } else {
                for m in msgs {
                    println!("[From {} ({:?})]: {}", m.from_name, m.mode, m.content);
                }
            }
            Ok(())
        }
        "status" => {
            if rest.is_empty() {
                return Err(anyhow!(
                    "Usage: fleet status <running|idle|needs_attention> [reason...]"
                ));
            }
            let client = BridgeClient::from_env()?;
            let status = match rest[0].to_lowercase().as_str() {
                "running" | "busy" => SessionStatus::Running,
                "idle" | "ready" => SessionStatus::Idle,
                "needs_attention" | "attention" | "waiting" | "permission" => {
                    SessionStatus::NeedsAttention
                }
                other => return Err(anyhow!("Unknown status '{}'", other)),
            };
            let reason = if rest.len() > 1 {
                Some(rest[1..].join(" "))
            } else {
                None
            };
            client.report_status(status, reason)?;
            Ok(())
        }
        other => Err(anyhow!("Unknown subcommand '{}'. Run `fleet --help`.", other)),
    }
}

fn parse_send_flags(args: &[String]) -> Result<(DeliveryMode, bool, Option<u64>, Vec<String>)> {
    let mut mode = DeliveryMode::Pty;
    let mut when_idle = false;
    let mut timeout_secs = None;
    let mut msg_parts = Vec::new();

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--mode" | "-m" => {
                let val = args
                    .get(i + 1)
                    .ok_or_else(|| anyhow!("--mode requires 'pty' or 'inbox'"))?;
                mode = match val.to_lowercase().as_str() {
                    "pty" => DeliveryMode::Pty,
                    "inbox" => DeliveryMode::Inbox,
                    other => return Err(anyhow!("Invalid mode '{}', expected pty or inbox", other)),
                };
                i += 2;
            }
            "--when-idle" => {
                when_idle = true;
                i += 1;
            }
            "--timeout" => {
                let val = args
                    .get(i + 1)
                    .ok_or_else(|| anyhow!("--timeout requires seconds"))?;
                timeout_secs = Some(val.parse().context("Invalid timeout seconds")?);
                i += 2;
            }
            other => {
                msg_parts.push(other.to_string());
                i += 1;
            }
        }
    }

    Ok((mode, when_idle, timeout_secs, msg_parts))
}

fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

/// Runs a standards-compliant MCP JSON-RPC 2.0 server over stdio.
/// Gives native CLIs (Claude Code, Codex, Gemini) first-class tools to coordinate
/// with sibling terminal sessions without modifying their native subagent harness.
fn run_mcp_server() -> Result<()> {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = stdout.lock();

    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(e) => {
                let err_resp = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("Parse error: {}", e) }
                });
                writeln!(out, "{}", err_resp)?;
                out.flush()?;
                continue;
            }
        };

        let id = req.get("id").cloned();
        let method = req.get("method").and_then(|m| m.as_str()).unwrap_or("");

        // Notifications have no id and expect no response.
        if id.is_none() {
            continue;
        }
        let id = id.unwrap();

        let response = match method {
            "initialize" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {
                        "tools": {}
                    },
                    "serverInfo": {
                        "name": "agent-fleet",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }
            }),
            "ping" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {}
            }),
            "tools/list" => json!({
                "jsonrpc": "2.0",
                "id": id,
                "result": {
                    "tools": mcp_tool_definitions()
                }
            }),
            "tools/call" => {
                let params = req.get("params").cloned().unwrap_or_else(|| json!({}));
                let name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let arguments = params
                    .get("arguments")
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                match handle_mcp_tool(name, &arguments) {
                    Ok(text) => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [{ "type": "text", "text": text }],
                            "isError": false
                        }
                    }),
                    Err(e) => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [{ "type": "text", "text": format!("Error: {:#}", e) }],
                            "isError": true
                        }
                    }),
                }
            }
            _ => json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": {
                    "code": -32601,
                    "message": format!("Method not found: {}", method)
                }
            }),
        };

        writeln!(out, "{}", response)?;
        out.flush()?;
    }

    Ok(())
}

fn mcp_tool_definitions() -> Value {
    json!([
        {
            "name": "list_sessions",
            "description": "List all active agent CLI sessions in Agent Fleet (their name, role, CLI type, workspace, working directory, git branch, live status, and latest output preview).",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "send_message",
            "description": "Send a message to another active CLI agent session by its name or session ID. Use mode='pty' (default) to deliver directly into the target agent's terminal prompt, or mode='inbox' to queue quietly in its inbox.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": {
                        "type": "string",
                        "description": "Target session name (e.g. 'backend-claude') or session ID."
                    },
                    "message": {
                        "type": "string",
                        "description": "The message or request to send to the target session."
                    },
                    "mode": {
                        "type": "string",
                        "enum": ["pty", "inbox"],
                        "default": "pty",
                        "description": "pty injects directly into the target prompt; inbox stores asynchronously without interrupting."
                    },
                    "when_idle": {
                        "type": "boolean",
                        "default": false,
                        "description": "When mode is pty, wait until the target session becomes idle before injecting."
                    }
                },
                "required": ["target", "message"],
                "additionalProperties": false
            }
        },
        {
            "name": "broadcast_message",
            "description": "Broadcast a message to all sibling sessions in your current workspace.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "message": {
                        "type": "string",
                        "description": "Message to broadcast to sibling sessions."
                    },
                    "mode": {
                        "type": "string",
                        "enum": ["pty", "inbox"],
                        "default": "inbox"
                    }
                },
                "required": ["message"],
                "additionalProperties": false
            }
        },
        {
            "name": "peek_session",
            "description": "Read the latest cleaned terminal output lines from another session to check its progress or results without interrupting it.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": {
                        "type": "string",
                        "description": "Target session name or ID."
                    },
                    "lines": {
                        "type": "integer",
                        "default": 40,
                        "minimum": 1,
                        "maximum": 300
                    }
                },
                "required": ["target"],
                "additionalProperties": false
            }
        },
        {
            "name": "read_inbox",
            "description": "Read messages delivered to this session's inbox from sibling agents or the user.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "mark_read": {
                        "type": "boolean",
                        "default": true
                    }
                },
                "additionalProperties": false
            }
        }
    ])
}

fn handle_mcp_tool(name: &str, args: &Value) -> Result<String> {
    let client = BridgeClient::from_env()?;
    match name {
        "list_sessions" => {
            let sessions = client.list_sessions()?;
            Ok(serde_json::to_string_pretty(&sessions)?)
        }
        "send_message" => {
            let target = args
                .get("target")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing required parameter 'target'"))?
                .to_string();
            let message = args
                .get("message")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing required parameter 'message'"))?
                .to_string();
            let mode = match args.get("mode").and_then(|v| v.as_str()).unwrap_or("pty") {
                "inbox" => DeliveryMode::Inbox,
                _ => DeliveryMode::Pty,
            };
            let when_idle = args
                .get("when_idle")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let res = client.send_message(target, message, mode, when_idle, Some(30))?;
            Ok(serde_json::to_string_pretty(&res)?)
        }
        "broadcast_message" => {
            let message = args
                .get("message")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing required parameter 'message'"))?
                .to_string();
            let mode = match args.get("mode").and_then(|v| v.as_str()).unwrap_or("inbox") {
                "pty" => DeliveryMode::Pty,
                _ => DeliveryMode::Inbox,
            };
            let res = client.send_message("*".into(), message, mode, false, Some(30))?;
            Ok(serde_json::to_string_pretty(&res)?)
        }
        "peek_session" => {
            let target = args
                .get("target")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing required parameter 'target'"))?;
            let lines = args.get("lines").and_then(|v| v.as_u64()).unwrap_or(40) as usize;
            let res = client.peek(target, lines)?;
            Ok(format!(
                "Session: {} (status: {:?})\n---\n{}",
                res.session_name,
                res.status,
                res.lines.join("\n")
            ))
        }
        "read_inbox" => {
            let mark_read = args
                .get("mark_read")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let msgs = client.read_inbox(mark_read)?;
            Ok(serde_json::to_string_pretty(&msgs)?)
        }
        other => Err(anyhow!("Unknown tool: {}", other)),
    }
}
