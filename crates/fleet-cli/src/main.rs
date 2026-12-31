use anyhow::{anyhow, Context, Result};
use fleet_core::{
    env_keys, AgentKind, AgentMessage, AgentPreset, AgentQuotaReport, BrowserActionResult,
    BrowserConsoleEntry, BrowserEngine, BrowserImportResult, BrowserProfile, BrowserSnapshotResult,
    BrowserStateSummary, BrowserStorageState, BrowserTab, DeliveryMode, FleetTemplate,
    PeekResponse, ProxyCheckResult, ResourceMetrics, SendMessageRequest, SendMessageResponse,
    SessionInfo, SessionStatus, StatusReportRequest,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::env;
use std::io::{self, BufRead, Write};
use std::time::{Duration, Instant};

struct BridgeClient {
    base_url: String,
    token: String,
    session_id: Option<String>,
    session_name: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
struct GroupSummary {
    name: String,
    session_count: usize,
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

    fn get_json<T: serde::de::DeserializeOwned>(&self, path: &str) -> Result<T> {
        let url = format!("{}{}", self.base_url, path);
        match ureq::get(&url)
            .set("Authorization", &format!("Bearer {}", self.token))
            .call()
        {
            Ok(resp) => Ok(resp.into_json()?),
            Err(ureq::Error::Status(code, resp)) => {
                let body = resp.into_string().unwrap_or_default();
                Err(anyhow!(
                    "IPC GET {} failed ({}): {}",
                    path,
                    code,
                    body.trim()
                ))
            }
            Err(e) => Err(anyhow!("Failed to reach Agent Fleet IPC at {}: {}", url, e)),
        }
    }

    fn post_json<B: serde::Serialize, T: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        body: &B,
    ) -> Result<T> {
        let url = format!("{}{}", self.base_url, path);
        match ureq::post(&url)
            .set("Authorization", &format!("Bearer {}", self.token))
            .send_json(body)
        {
            Ok(resp) => Ok(resp.into_json()?),
            Err(ureq::Error::Status(code, resp)) => {
                let text = resp.into_string().unwrap_or_default();
                Err(anyhow!(
                    "IPC POST {} failed ({}): {}",
                    path,
                    code,
                    text.trim()
                ))
            }
            Err(e) => Err(anyhow!("Failed to call Agent Fleet IPC at {}: {}", url, e)),
        }
    }

    fn list_sessions(&self) -> Result<Vec<SessionInfo>> {
        self.get_json("/api/sessions")
    }

    fn spawn_session(&self, payload: &Value) -> Result<SessionInfo> {
        self.post_json("/api/sessions/spawn", payload)
    }

    fn close_session(&self, target: &str) -> Result<Value> {
        self.post_json("/api/sessions/close", &json!({ "target": target }))
    }

    fn relaunch_session(&self, target: &str, use_proxy: Option<bool>) -> Result<SessionInfo> {
        self.post_json(
            "/api/sessions/relaunch",
            &json!({ "target": target, "use_proxy": use_proxy }),
        )
    }

    fn rename_or_move(
        &self,
        target: &str,
        name: Option<String>,
        workspace: Option<String>,
    ) -> Result<SessionInfo> {
        self.post_json(
            "/api/sessions/rename",
            &json!({ "target": target, "name": name, "workspace": workspace }),
        )
    }

    fn promote_session(
        &self,
        target: &str,
        kind: AgentKind,
        command: Option<String>,
        args: Vec<String>,
        inject_comms: bool,
    ) -> Result<SessionInfo> {
        self.post_json(
            "/api/sessions/promote",
            &json!({
                "target": target,
                "kind": kind,
                "command": command,
                "args": args,
                "inject_comms": inject_comms,
            }),
        )
    }

    fn focus_session(&self, target: &str) -> Result<SessionInfo> {
        self.post_json("/api/sessions/focus", &json!({ "target": target }))
    }

    fn set_session_proxy(&self, target: &str, enable: bool) -> Result<SessionInfo> {
        self.post_json(
            "/api/sessions/proxy",
            &json!({ "target": target, "enable": enable }),
        )
    }

    fn list_groups(&self) -> Result<Vec<GroupSummary>> {
        self.get_json("/api/groups")
    }

    fn create_group(&self, name: &str) -> Result<Vec<String>> {
        self.post_json("/api/groups/create", &json!({ "name": name }))
    }

    fn rename_group(&self, old_name: &str, new_name: &str) -> Result<Vec<String>> {
        self.post_json(
            "/api/groups/rename",
            &json!({ "old_name": old_name, "new_name": new_name }),
        )
    }

    fn delete_group(&self, name: &str) -> Result<Vec<String>> {
        self.post_json("/api/groups/delete", &json!({ "name": name }))
    }

    fn list_fleets(&self) -> Result<Vec<FleetTemplate>> {
        self.get_json("/api/fleets")
    }

    fn launch_fleet(
        &self,
        fleet: &str,
        cwd: Option<String>,
        use_proxy: Option<bool>,
    ) -> Result<Vec<SessionInfo>> {
        self.post_json(
            "/api/fleets/launch",
            &json!({ "fleet": fleet, "cwd": cwd, "use_proxy": use_proxy }),
        )
    }

    fn list_presets(&self) -> Result<Vec<AgentPreset>> {
        self.get_json("/api/presets")
    }

    fn proxy_status(&self) -> Result<Value> {
        self.get_json("/api/proxy")
    }

    fn proxy_check(&self) -> Result<ProxyCheckResult> {
        self.post_json("/api/proxy/check", &json!({}))
    }

    fn metrics(&self) -> Result<ResourceMetrics> {
        self.get_json("/api/metrics")
    }

    fn quota(&self) -> Result<AgentQuotaReport> {
        self.get_json("/api/quota")
    }

    // --- Embedded Browser IPC ---

    fn browser_state(&self) -> Result<BrowserStateSummary> {
        self.get_json("/api/browser/state")
    }

    fn browser_open(
        &self,
        url: &str,
        engine: Option<BrowserEngine>,
        profile: Option<String>,
        focus: bool,
    ) -> Result<BrowserTab> {
        self.post_json(
            "/api/browser/open",
            &json!({ "url": url, "engine": engine, "profile": profile, "focus": focus }),
        )
    }

    fn browser_switch_tab(&self, tab_id: &str) -> Result<BrowserTab> {
        self.post_json("/api/browser/switch", &json!({ "tab_id": tab_id }))
    }

    fn browser_close_tab(&self, tab_id: Option<&str>) -> Result<BrowserStateSummary> {
        self.post_json("/api/browser/close", &json!({ "tab_id": tab_id }))
    }

    fn browser_goto(&self, tab_id: Option<&str>, url: &str) -> Result<BrowserTab> {
        self.post_json("/api/browser/goto", &json!({ "tab_id": tab_id, "url": url }))
    }

    fn browser_snapshot(
        &self,
        tab_id: Option<&str>,
        interactive: bool,
        selector: Option<&str>,
    ) -> Result<BrowserSnapshotResult> {
        self.post_json(
            "/api/browser/snapshot",
            &json!({ "tab_id": tab_id, "interactive": interactive, "selector": selector }),
        )
    }

    fn browser_click(&self, tab_id: Option<&str>, target: &str) -> Result<BrowserActionResult> {
        self.post_json(
            "/api/browser/click",
            &json!({ "tab_id": tab_id, "target": target }),
        )
    }

    fn browser_fill(
        &self,
        tab_id: Option<&str>,
        target: &str,
        value: &str,
    ) -> Result<BrowserActionResult> {
        self.post_json(
            "/api/browser/fill",
            &json!({ "tab_id": tab_id, "target": target, "value": value }),
        )
    }

    fn browser_type(&self, tab_id: Option<&str>, text: &str) -> Result<BrowserActionResult> {
        self.post_json(
            "/api/browser/type",
            &json!({ "tab_id": tab_id, "text": text }),
        )
    }

    fn browser_press(&self, tab_id: Option<&str>, key: &str) -> Result<BrowserActionResult> {
        self.post_json(
            "/api/browser/press",
            &json!({ "tab_id": tab_id, "key": key }),
        )
    }

    fn browser_scroll(
        &self,
        tab_id: Option<&str>,
        direction: &str,
        amount: Option<i32>,
    ) -> Result<BrowserActionResult> {
        self.post_json(
            "/api/browser/scroll",
            &json!({ "tab_id": tab_id, "direction": direction, "amount": amount }),
        )
    }

    fn browser_read(
        &self,
        tab_id: Option<&str>,
        max_chars: Option<usize>,
    ) -> Result<BrowserActionResult> {
        self.post_json(
            "/api/browser/read",
            &json!({ "tab_id": tab_id, "max_chars": max_chars }),
        )
    }

    fn browser_eval(&self, tab_id: Option<&str>, expression: &str) -> Result<BrowserActionResult> {
        self.post_json(
            "/api/browser/eval",
            &json!({ "tab_id": tab_id, "expression": expression }),
        )
    }

    fn browser_console(
        &self,
        tab_id: Option<&str>,
        limit: Option<usize>,
    ) -> Result<Vec<BrowserConsoleEntry>> {
        self.post_json(
            "/api/browser/console",
            &json!({ "tab_id": tab_id, "limit": limit }),
        )
    }

    fn browser_screenshot(&self, tab_id: Option<&str>, format: Option<&str>) -> Result<Value> {
        self.post_json(
            "/api/browser/screenshot",
            &json!({ "tab_id": tab_id, "format": format }),
        )
    }

    fn browser_switch_engine(
        &self,
        engine: BrowserEngine,
        attach_port: Option<u16>,
    ) -> Result<BrowserStateSummary> {
        self.post_json(
            "/api/browser/engine",
            &json!({ "engine": engine, "attach_port": attach_port }),
        )
    }

    fn browser_profiles(&self) -> Result<Vec<BrowserProfile>> {
        self.get_json("/api/browser/profiles")
    }

    fn browser_profile_create(&self, name: &str) -> Result<BrowserProfile> {
        self.post_json("/api/browser/profiles/create", &json!({ "name": name }))
    }

    fn browser_profile_select(&self, profile_id: &str) -> Result<BrowserStateSummary> {
        self.post_json(
            "/api/browser/profiles/select",
            &json!({ "profile_id": profile_id }),
        )
    }

    fn browser_import_state(
        &self,
        profile_id: Option<&str>,
        raw_input: &str,
        source_label: Option<String>,
    ) -> Result<BrowserImportResult> {
        self.post_json(
            "/api/browser/state/import",
            &json!({
                "profile_id": profile_id,
                "raw_input": raw_input,
                "source_label": source_label,
            }),
        )
    }

    fn browser_export_state(&self, tab_id: Option<&str>) -> Result<BrowserStorageState> {
        self.post_json("/api/browser/state/export", &json!({ "tab_id": tab_id }))
    }

    fn send_message(
        &self,
        target: String,
        content: String,
        mode: DeliveryMode,
        when_idle: bool,
        timeout_secs: Option<u64>,
    ) -> Result<SendMessageResponse> {
        let req = SendMessageRequest {
            from_id: self.session_id.clone(),
            from_name: self.session_name.clone(),
            target,
            content,
            mode,
            when_idle,
            timeout_secs,
        };
        self.post_json("/api/send", &req)
    }

    fn peek(&self, target: &str, lines: usize) -> Result<PeekResponse> {
        let path = format!("/api/peek?target={}&lines={}", url_encode(target), lines);
        self.get_json(&path)
    }

    fn read_inbox(&self, mark_read: bool) -> Result<Vec<AgentMessage>> {
        let sid = self
            .session_id
            .as_deref()
            .ok_or_else(|| anyhow!("FLEET_SESSION_ID is not set"))?;
        let path = format!(
            "/api/inbox?session_id={}&mark_read={}",
            url_encode(sid),
            mark_read
        );
        self.get_json(&path)
    }

    fn report_status(&self, status: SessionStatus, reason: Option<String>) -> Result<()> {
        let sid = self
            .session_id
            .as_deref()
            .ok_or_else(|| anyhow!("FLEET_SESSION_ID is not set"))?;
        let req = StatusReportRequest {
            session_id: sid.to_string(),
            status,
            reason,
        };
        let _: SessionInfo = self.post_json("/api/status", &req)?;
        Ok(())
    }

    fn wait_until_settled(
        &self,
        target: &str,
        timeout_secs: u64,
        tail_lines: usize,
    ) -> Result<(SessionInfo, Vec<String>)> {
        let deadline = Instant::now() + Duration::from_secs(timeout_secs.max(1));
        loop {
            let sessions = self.list_sessions()?;
            let needle = target.trim().to_lowercase();
            let found = sessions
                .into_iter()
                .find(|s| s.id == target || s.name.to_lowercase() == needle);
            let Some(info) = found else {
                return Err(anyhow!("Session '{}' not found or closed", target));
            };
            let settled = matches!(
                info.status,
                SessionStatus::Idle | SessionStatus::NeedsAttention | SessionStatus::Exited
            );
            if settled {
                let lines = self
                    .peek(&info.id, tail_lines)
                    .map(|p| p.lines)
                    .unwrap_or_default();
                return Ok((info, lines));
            }
            if Instant::now() >= deadline {
                let lines = self
                    .peek(&info.id, tail_lines)
                    .map(|p| p.lines)
                    .unwrap_or_default();
                return Err(anyhow!(
                    "Timed out after {}s waiting for '{}' (still {:?}). Last output:\n{}",
                    timeout_secs,
                    info.name,
                    info.status,
                    lines.join("\n")
                ));
            }
            std::thread::sleep(Duration::from_millis(350));
        }
    }
}

fn parse_kind(s: &str) -> Result<AgentKind> {
    match s.trim().to_lowercase().as_str() {
        "claude" | "claude-code" => Ok(AgentKind::Claude),
        "codex" => Ok(AgentKind::Codex),
        "agy" | "antigravity" => Ok(AgentKind::Agy),
        "shell" | "zsh" | "bash" | "pwsh" => Ok(AgentKind::Shell),
        "custom" => Ok(AgentKind::Custom),
        "gemini" => Ok(AgentKind::Gemini),
        other => Err(anyhow!(
            "Unknown CLI kind '{}'. Expected: claude, codex, agy, shell, or custom",
            other
        )),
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

fn format_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut val = bytes as f64;
    let mut idx = 0;
    while val >= 1024.0 && idx < UNITS.len() - 1 {
        val /= 1024.0;
        idx += 1;
    }
    if idx == 0 {
        format!("{} B", bytes)
    } else {
        format!("{:.1} {}", val, UNITS[idx])
    }
}

fn print_help() {
    println!(
        r#"fleet — Agent Fleet CLI & MCP orchestration bridge

SESSION & WINDOW ORCHESTRATION:
  fleet ls [--group <name>] [--json]
      List active sessions, CLI type, status, group, proxy state, branch, and CWD.

  fleet spawn [--kind claude|codex|agy|shell|custom] [--name <name>] [--group <group>]
              [--cwd <dir>] [--cmd <bin>] [--arg <arg>]... [--proxy|--no-proxy]
              [--no-comms] [--prompt <text>] [--focus] [--json]
      Spawn a new native CLI agent or shell window in Agent Fleet (inherits preset defaults).

  fleet close <target>
      Terminate and close a session window by name or ID.

  fleet relaunch <target> [--proxy|--no-proxy]
      Restart a session window (optionally toggling proxy).

  fleet promote <target> --kind <claude|codex|agy|custom> [--cmd <bin>] [--arg <arg>]...
      Promote an existing live shell window into a native Agent CLI in-place.

  fleet move <target> <group>
      Move a session into a workspace group (auto-creates group if missing).

  fleet rename <target> <new-name>
      Rename a live session.

  fleet focus <target>
      Bring and focus a session in the Agent Fleet desktop stage.

  fleet wait <target> [--timeout <sec>] [--lines <n>]
      Wait until target session becomes idle / needs_attention / exited and print its tail.

GROUPS, FLEETS & PRESETS:
  fleet group ls [--json]                (alias: `fleet groups`)
  fleet group create <name>
  fleet group rename <old> <new>
  fleet group delete <name>

  fleet fleets [--json]                  List saved multi-agent fleet templates.
  fleet launch-fleet <id-or-name> [--cwd <dir>] [--proxy|--no-proxy] [--json]
  fleet presets [--json]                 List configured quick-launch CLI presets.

INTER-AGENT MESSAGING:
  fleet send <target> <message...> [--mode pty|inbox] [--when-idle] [--timeout <sec>]
  fleet broadcast <message...> [--group <name>] [--mode pty|inbox] [--when-idle]
  fleet peek <target> [--lines <n>]
  fleet inbox [--keep-unread] [--json]
  fleet status <running|idle|needs_attention> [reason...]

RUNTIME & PROXY DIAGNOSTICS:
  fleet proxy status [--json]            Show local proxy port health & cached egress.
  fleet proxy check                      Probe proxy ports & public egress IP (proxycheck).
  fleet proxy on|off <target>            Toggle proxy for a session.
  fleet stats [--json]                   Show real-time memory (RSS) & disk storage usage.
  fleet quota [--json]                   Show account quota & token usage across Claude, Codex & Antigravity.

EMBEDDED BROWSER AUTOMATION (Hybrid Native WebView + Chrome CDP):
  fleet browser tabs [--json]            List open browser tabs, engine & active profile.
  fleet browser open <url> [--engine native|cdp] [--profile <id>] [--json]
  fleet browser goto <url> [--tab <id>]
  fleet browser switch <tab_id> | close [tab_id]
  fleet browser snapshot [--tab <id>] [--full] [--selector <css>] [--json]
      Capture compact interactive tree with @e1, @e2 refs + login wall detection.
  fleet browser click <@eN|css> [--tab <id>]
  fleet browser fill <@eN|css> <value> [--tab <id>]
  fleet browser type <text> [--tab <id>]
  fleet browser press <key> [--tab <id>]
  fleet browser scroll [up|down|top|bottom] [--amount <px>] [--tab <id>]
  fleet browser read [--tab <id>] [--max <chars>]
  fleet browser eval <js> [--tab <id>] [--json]
  fleet browser console [--tab <id>] [--limit <n>] [--json]
  fleet browser screenshot [--tab <id>] [--out <file.png>]
  fleet browser engine <native|cdp> [--port <cdp_port>]
  fleet browser profile ls|create <name>|use <id>
  fleet browser import <cookies.json|state.json|cookies.txt> [--profile <id>]
  fleet browser export [--tab <id>] [--out <state.json>]

MCP SERVER:
  fleet mcp                              Start JSON-RPC 2.0 MCP stdio server."#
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
            let mut group_filter: Option<String> = None;
            let mut i = 0;
            while i < rest.len() {
                if matches!(rest[i].as_str(), "--group" | "-g" | "--workspace") {
                    if let Some(v) = rest.get(i + 1) {
                        group_filter = Some(v.clone());
                        i += 2;
                        continue;
                    }
                }
                i += 1;
            }
            let mut sessions = client.list_sessions()?;
            if let Some(ref g) = group_filter {
                sessions.retain(|s| s.workspace.eq_ignore_ascii_case(g));
            }
            if as_json {
                println!("{}", serde_json::to_string_pretty(&sessions)?);
            } else if sessions.is_empty() {
                println!("No active sessions.");
            } else {
                let me = client.session_id.as_deref().unwrap_or("");
                println!(
                    "{:<18} {:<8} {:<15} {:<14} {:<6} {:<16} {}",
                    "NAME", "CLI", "STATUS", "GROUP", "PROXY", "BRANCH", "CWD"
                );
                for s in sessions {
                    let marker = if s.id == me { "*" } else { " " };
                    let branch = s.git_branch.unwrap_or_else(|| "-".into());
                    let proxy_col = if s.proxy_enabled { "on" } else { "off" };
                    println!(
                        "{}{:<17} {:<8} {:<15} {:<14} {:<6} {:<16} {}",
                        marker,
                        truncate(&s.name, 17),
                        format!("{:?}", s.kind).to_lowercase(),
                        format!("{:?}", s.status).to_lowercase(),
                        truncate(&s.workspace, 14),
                        proxy_col,
                        truncate(&branch, 16),
                        s.cwd
                    );
                }
            }
            Ok(())
        }

        "spawn" | "new" | "open" => {
            let client = BridgeClient::from_env()?;
            let mut kind: Option<AgentKind> = None;
            let mut name: Option<String> = None;
            let mut group: Option<String> = None;
            let mut cwd: Option<String> = None;
            let mut command: Option<String> = None;
            let mut spawn_args: Vec<String> = Vec::new();
            let mut use_proxy: Option<bool> = None;
            let mut inject_comms: Option<bool> = None;
            let mut initial_prompt: Option<String> = None;
            let mut focus = false;
            let mut as_json = false;

            let mut i = 0;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--kind" | "-k" => {
                        let v = rest.get(i + 1).ok_or_else(|| anyhow!("--kind requires a value"))?;
                        kind = Some(parse_kind(v)?);
                        i += 2;
                    }
                    "--name" | "-n" => {
                        let v = rest.get(i + 1).ok_or_else(|| anyhow!("--name requires a value"))?;
                        name = Some(v.clone());
                        i += 2;
                    }
                    "--group" | "-g" | "--workspace" => {
                        let v = rest.get(i + 1).ok_or_else(|| anyhow!("--group requires a value"))?;
                        group = Some(v.clone());
                        i += 2;
                    }
                    "--cwd" | "-d" => {
                        let v = rest.get(i + 1).ok_or_else(|| anyhow!("--cwd requires a directory"))?;
                        cwd = Some(v.clone());
                        i += 2;
                    }
                    "--cmd" | "--command" => {
                        let v = rest.get(i + 1).ok_or_else(|| anyhow!("--cmd requires a command"))?;
                        command = Some(v.clone());
                        i += 2;
                    }
                    "--arg" | "-a" => {
                        let v = rest.get(i + 1).ok_or_else(|| anyhow!("--arg requires a value"))?;
                        spawn_args.push(v.clone());
                        i += 2;
                    }
                    "--prompt" | "-p" => {
                        let v = rest.get(i + 1).ok_or_else(|| anyhow!("--prompt requires text"))?;
                        initial_prompt = Some(v.clone());
                        i += 2;
                    }
                    "--proxy" => {
                        use_proxy = Some(true);
                        i += 1;
                    }
                    "--no-proxy" | "--direct" => {
                        use_proxy = Some(false);
                        i += 1;
                    }
                    "--no-comms" => {
                        inject_comms = Some(false);
                        i += 1;
                    }
                    "--focus" => {
                        focus = true;
                        i += 1;
                    }
                    "--json" => {
                        as_json = true;
                        i += 1;
                    }
                    other => {
                        // Allow shorthand positional kind like `fleet spawn codex`
                        if kind.is_none() && !other.starts_with('-') {
                            kind = Some(parse_kind(other)?);
                            i += 1;
                        } else {
                            return Err(anyhow!("Unknown option '{}'. Run `fleet --help`.", other));
                        }
                    }
                }
            }

            let payload = json!({
                "kind": kind.unwrap_or(AgentKind::Claude),
                "name": name,
                "workspace": group,
                "cwd": cwd,
                "command": command,
                "args": spawn_args,
                "use_proxy": use_proxy,
                "inject_comms": inject_comms,
                "initial_prompt": initial_prompt,
                "focus": focus,
            });
            let info = client.spawn_session(&payload)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&info)?);
            } else {
                println!(
                    "Spawned @{} ({:?}) in group '{}' [{}] — {}",
                    info.name,
                    info.kind,
                    info.workspace,
                    if info.proxy_enabled { "proxy" } else { "direct" },
                    info.cwd
                );
            }
            Ok(())
        }

        "close" | "kill" | "rm" => {
            let target = rest
                .first()
                .ok_or_else(|| anyhow!("Usage: fleet close <target>"))?;
            let client = BridgeClient::from_env()?;
            client.close_session(target)?;
            println!("Closed session '{}'.", target);
            Ok(())
        }

        "relaunch" | "restart" => {
            let target = rest
                .first()
                .ok_or_else(|| anyhow!("Usage: fleet relaunch <target> [--proxy|--no-proxy]"))?;
            let mut use_proxy = None;
            for a in &rest[1..] {
                match a.as_str() {
                    "--proxy" => use_proxy = Some(true),
                    "--no-proxy" | "--direct" => use_proxy = Some(false),
                    _ => {}
                }
            }
            let client = BridgeClient::from_env()?;
            let info = client.relaunch_session(target, use_proxy)?;
            println!(
                "Relaunched @{} in '{}' [{}].",
                info.name,
                info.workspace,
                if info.proxy_enabled { "proxy" } else { "direct" }
            );
            Ok(())
        }

        "promote" => {
            if rest.is_empty() {
                return Err(anyhow!(
                    "Usage: fleet promote <target> --kind <claude|codex|agy|custom> [--cmd <bin>] [--arg <arg>]..."
                ));
            }
            let target = &rest[0];
            let mut kind: Option<AgentKind> = None;
            let mut command: Option<String> = None;
            let mut p_args: Vec<String> = Vec::new();
            let mut inject_comms = true;
            let mut i = 1;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--kind" | "-k" => {
                        let v = rest.get(i + 1).ok_or_else(|| anyhow!("--kind requires a value"))?;
                        kind = Some(parse_kind(v)?);
                        i += 2;
                    }
                    "--cmd" | "--command" => {
                        let v = rest.get(i + 1).ok_or_else(|| anyhow!("--cmd requires a value"))?;
                        command = Some(v.clone());
                        i += 2;
                    }
                    "--arg" | "-a" => {
                        let v = rest.get(i + 1).ok_or_else(|| anyhow!("--arg requires a value"))?;
                        p_args.push(v.clone());
                        i += 2;
                    }
                    "--no-comms" => {
                        inject_comms = false;
                        i += 1;
                    }
                    other if kind.is_none() && !other.starts_with('-') => {
                        kind = Some(parse_kind(other)?);
                        i += 1;
                    }
                    other => return Err(anyhow!("Unknown option '{}'", other)),
                }
            }
            let kind = kind.ok_or_else(|| anyhow!("Missing --kind (claude|codex|agy|custom)"))?;
            let client = BridgeClient::from_env()?;
            let info = client.promote_session(target, kind, command, p_args, inject_comms)?;
            println!("Promoted @{} to {:?} ({}).", info.name, info.kind, info.command);
            Ok(())
        }

        "move" | "mv" => {
            if rest.len() < 2 {
                return Err(anyhow!("Usage: fleet move <target> <group>"));
            }
            let client = BridgeClient::from_env()?;
            let info = client.rename_or_move(&rest[0], None, Some(rest[1].clone()))?;
            println!("Moved @{} -> group '{}'.", info.name, info.workspace);
            Ok(())
        }

        "rename" => {
            if rest.len() < 2 {
                return Err(anyhow!("Usage: fleet rename <target> <new-name>"));
            }
            let client = BridgeClient::from_env()?;
            let info = client.rename_or_move(&rest[0], Some(rest[1].clone()), None)?;
            println!("Renamed session to @{}.", info.name);
            Ok(())
        }

        "focus" => {
            let target = rest
                .first()
                .ok_or_else(|| anyhow!("Usage: fleet focus <target>"))?;
            let client = BridgeClient::from_env()?;
            let info = client.focus_session(target)?;
            println!("Focused @{} ({}).", info.name, info.workspace);
            Ok(())
        }

        "wait" => {
            let target = rest
                .first()
                .ok_or_else(|| anyhow!("Usage: fleet wait <target> [--timeout <sec>] [--lines <n>]"))?;
            let mut timeout_secs = 120u64;
            let mut lines = 25usize;
            let mut i = 1;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--timeout" | "-t" => {
                        if let Some(v) = rest.get(i + 1) {
                            timeout_secs = v.parse().context("Invalid timeout seconds")?;
                            i += 2;
                            continue;
                        }
                    }
                    "--lines" | "-n" => {
                        if let Some(v) = rest.get(i + 1) {
                            lines = v.parse().context("Invalid lines count")?;
                            i += 2;
                            continue;
                        }
                    }
                    _ => {}
                }
                i += 1;
            }
            let client = BridgeClient::from_env()?;
            let (info, tail) = client.wait_until_settled(target, timeout_secs, lines)?;
            println!(
                "=== @{} settled ({:?}) ===",
                info.name, info.status
            );
            for l in tail {
                println!("{}", l);
            }
            Ok(())
        }

        "groups" => {
            let client = BridgeClient::from_env()?;
            let as_json = rest.iter().any(|a| a == "--json");
            let groups = client.list_groups()?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&groups)?);
            } else {
                println!("{:<22} {}", "GROUP", "SESSIONS");
                for g in groups {
                    println!("{:<22} {}", truncate(&g.name, 22), g.session_count);
                }
            }
            Ok(())
        }

        "group" => {
            let action = rest.first().map(|s| s.as_str()).unwrap_or("ls");
            let client = BridgeClient::from_env()?;
            match action {
                "ls" | "list" => {
                    let as_json = rest.iter().any(|a| a == "--json");
                    let groups = client.list_groups()?;
                    if as_json {
                        println!("{}", serde_json::to_string_pretty(&groups)?);
                    } else {
                        println!("{:<22} {}", "GROUP", "SESSIONS");
                        for g in groups {
                            println!("{:<22} {}", truncate(&g.name, 22), g.session_count);
                        }
                    }
                    Ok(())
                }
                "create" | "add" | "new" => {
                    let name = rest
                        .get(1)
                        .ok_or_else(|| anyhow!("Usage: fleet group create <name>"))?;
                    let groups = client.create_group(name)?;
                    println!("Group '{}' ready. Total groups: {}", name, groups.len());
                    Ok(())
                }
                "rename" | "mv" => {
                    if rest.len() < 3 {
                        return Err(anyhow!("Usage: fleet group rename <old> <new>"));
                    }
                    client.rename_group(&rest[1], &rest[2])?;
                    println!("Renamed group '{}' -> '{}'.", rest[1], rest[2]);
                    Ok(())
                }
                "delete" | "rm" => {
                    let name = rest
                        .get(1)
                        .ok_or_else(|| anyhow!("Usage: fleet group delete <name>"))?;
                    client.delete_group(name)?;
                    println!("Deleted group '{}' (sessions safely moved to Default).", name);
                    Ok(())
                }
                other => Err(anyhow!(
                    "Unknown group subcommand '{}'. Expected: ls, create, rename, delete.",
                    other
                )),
            }
        }

        "fleets" => {
            let client = BridgeClient::from_env()?;
            let as_json = rest.iter().any(|a| a == "--json");
            let fleets = client.list_fleets()?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&fleets)?);
            } else {
                println!("{:<18} {:<18} {:<12} {}", "ID", "NAME", "GROUP", "MEMBERS");
                for f in fleets {
                    let members: Vec<String> = f.members.iter().map(|m| m.name.clone()).collect();
                    println!(
                        "{:<18} {:<18} {:<12} {}",
                        truncate(&f.id, 18),
                        truncate(&f.name, 18),
                        truncate(&f.workspace, 12),
                        members.join(", ")
                    );
                }
            }
            Ok(())
        }

        "launch-fleet" => {
            let fleet_ref = rest.first().ok_or_else(|| {
                anyhow!("Usage: fleet launch-fleet <id-or-name> [--cwd <dir>] [--proxy|--no-proxy]")
            })?;
            let mut cwd: Option<String> = None;
            let mut use_proxy: Option<bool> = None;
            let mut as_json = false;
            let mut i = 1;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--cwd" | "-d" => {
                        if let Some(v) = rest.get(i + 1) {
                            cwd = Some(v.clone());
                            i += 2;
                            continue;
                        }
                    }
                    "--proxy" => use_proxy = Some(true),
                    "--no-proxy" | "--direct" => use_proxy = Some(false),
                    "--json" => as_json = true,
                    _ => {}
                }
                i += 1;
            }
            let client = BridgeClient::from_env()?;
            let launched = client.launch_fleet(fleet_ref, cwd, use_proxy)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&launched)?);
            } else {
                let names: Vec<String> = launched.iter().map(|s| format!("@{}", s.name)).collect();
                println!("Launched fleet ({} sessions): {}", launched.len(), names.join(", "));
            }
            Ok(())
        }

        "presets" => {
            let client = BridgeClient::from_env()?;
            let as_json = rest.iter().any(|a| a == "--json");
            let presets = client.list_presets()?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&presets)?);
            } else {
                println!("{:<12} {:<16} {:<8} {}", "ID", "LABEL", "PROXY", "COMMAND");
                for p in presets {
                    println!(
                        "{:<12} {:<16} {:<8} {} {}",
                        truncate(&p.id, 12),
                        truncate(&p.label, 16),
                        if p.use_proxy { "on" } else { "off" },
                        p.command,
                        p.args.join(" ")
                    );
                }
            }
            Ok(())
        }

        "proxy" => {
            let action = rest.first().map(|s| s.as_str()).unwrap_or("status");
            let client = BridgeClient::from_env()?;
            match action {
                "status" => {
                    let as_json = rest.iter().any(|a| a == "--json");
                    let v = client.proxy_status()?;
                    if as_json {
                        println!("{}", serde_json::to_string_pretty(&v)?);
                    } else {
                        let http_alive = v["health"]["http_alive"].as_bool().unwrap_or(false);
                        let socks_alive = v["health"]["socks_alive"].as_bool().unwrap_or(false);
                        let http_addr = v["health"]["http_addr"].as_str().unwrap_or("-");
                        let socks_addr = v["health"]["socks_addr"].as_str().unwrap_or("-");
                        println!(
                            "HTTP  {} : {}",
                            http_addr,
                            if http_alive { "ONLINE" } else { "OFFLINE" }
                        );
                        println!(
                            "SOCKS {} : {}",
                            socks_addr,
                            if socks_alive { "ONLINE" } else { "OFFLINE" }
                        );
                        if let Some(ip) = v["egress"]["ip"].as_str() {
                            let country = v["egress"]["country"].as_str().unwrap_or("");
                            let city = v["egress"]["city"].as_str().unwrap_or("");
                            let ms = v["egress"]["latency_ms"].as_u64().unwrap_or(0);
                            println!("Egress: {} ({}, {}) — {}ms", ip, city, country, ms);
                        }
                    }
                    Ok(())
                }
                "check" => {
                    let res = client.proxy_check()?;
                    if res.ok {
                        println!(
                            "Proxy OK: {} ({}, {}) — {}ms",
                            res.ip.unwrap_or_default(),
                            res.city.unwrap_or_default(),
                            res.country.unwrap_or_default(),
                            res.latency_ms
                        );
                    } else {
                        return Err(anyhow!(
                            "Proxy check failed: {}",
                            res.error.unwrap_or_else(|| "unknown error".into())
                        ));
                    }
                    Ok(())
                }
                "on" | "off" => {
                    let enable = action == "on";
                    let target = rest
                        .get(1)
                        .cloned()
                        .or_else(|| client.session_id.clone())
                        .ok_or_else(|| anyhow!("Usage: fleet proxy {} <target>", action))?;
                    let info = client.set_session_proxy(&target, enable)?;
                    println!(
                        "Session @{} proxy is now {}.",
                        info.name,
                        if info.proxy_enabled { "ON" } else { "OFF" }
                    );
                    Ok(())
                }
                other => Err(anyhow!(
                    "Unknown proxy subcommand '{}'. Expected: status, check, on, off.",
                    other
                )),
            }
        }

        "stats" | "metrics" => {
            let client = BridgeClient::from_env()?;
            let as_json = rest.iter().any(|a| a == "--json");
            let m = client.metrics()?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&m)?);
            } else {
                println!(
                    "Memory (RSS): {} total (App: {}, Agents: {}, Buffers: {}, {} procs)",
                    format_bytes(m.total_rss_bytes),
                    format_bytes(m.app_rss_bytes),
                    format_bytes(m.agents_rss_bytes),
                    format_bytes(m.rust_buffers_bytes),
                    m.total_process_count
                );
                println!(
                    "Storage:      App {}, Config {} ({}), Temp {} ({} files)",
                    format_bytes(m.app_bundle_bytes),
                    format_bytes(m.config_dir_bytes),
                    m.config_dir_path,
                    format_bytes(m.temp_files_bytes),
                    m.temp_files_count
                );
                if !m.sessions.is_empty() {
                    println!("\n{:<18} {:<10} {:<10} {}", "SESSION", "RSS", "BUFFER", "PROCS");
                    for s in m.sessions {
                        println!(
                            "{:<18} {:<10} {:<10} {}",
                            truncate(&format!("@{}", s.session_name), 18),
                            format_bytes(s.rss_bytes),
                            format_bytes(s.buffer_bytes),
                            s.process_count
                        );
                    }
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
            let (mode, when_idle, timeout_secs, _group, msg_parts) = parse_send_flags(&rest[1..])?;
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
                    "Usage: fleet broadcast <message...> [--group <name>] [--mode pty|inbox] [--when-idle]"
                ));
            }
            let client = BridgeClient::from_env()?;
            let (mode, when_idle, timeout_secs, group, msg_parts) = parse_send_flags(rest)?;
            let content = msg_parts.join(" ");
            if content.trim().is_empty() {
                return Err(anyhow!("Message content cannot be empty."));
            }
            let target = match group {
                Some(g) => format!("group:{}", g),
                None => "*".to_string(),
            };
            let res = client.send_message(target, content, mode, when_idle, timeout_secs)?;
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
            let as_json = rest.iter().any(|a| a == "--json");
            let msgs = client.read_inbox(!keep_unread)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&msgs)?);
            } else if msgs.is_empty() {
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

        "browser" => run_browser_cli(rest),

        "quota" | "usage" => {
            let client = BridgeClient::from_env()?;
            let as_json = rest.iter().any(|a| a == "--json");
            let report = client.quota()?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&report)?);
            } else {
                for p in &report.providers {
                    let plan = p.plan.as_deref().unwrap_or("-");
                    println!("=== {} [{} | {}] ===", p.name, p.status, plan);
                    for w in &p.windows {
                        if let Some(rem) = w.remaining_percent {
                            println!("  {:<24} {:>5.1}% remaining", w.label, rem);
                        }
                    }
                    if let Some(u) = &p.usage {
                        println!(
                            "  5h: {} tok ({} turns) | Today: {} tok | 7d: {} tok",
                            u.window_5h_tokens, u.window_5h_messages, u.today_tokens, u.week_tokens
                        );
                    }
                    if let Some(err) = &p.error {
                        println!("  error: {}", err);
                    }
                }
            }
            Ok(())
        }

        other => Err(anyhow!("Unknown subcommand '{}'. Run `fleet --help`.", other)),
    }
}

fn parse_engine_flag(s: &str) -> Result<BrowserEngine> {
    match s.trim().to_lowercase().as_str() {
        "native" | "webview" => Ok(BrowserEngine::Native),
        "cdp" | "chrome" | "chromium" => Ok(BrowserEngine::Cdp),
        other => Err(anyhow!("Unknown browser engine '{}'. Expected 'native' or 'cdp'", other)),
    }
}

fn save_screenshot_from_value(val: &Value, out_path: Option<&str>) -> Result<String> {
    let b64 = val
        .get("image_b64")
        .and_then(|v| v.as_str())
        .ok_or_else(|| anyhow!("No image_b64 returned from screenshot"))?;
    let bytes = decode_base64_std(b64)?;
    let path = match out_path {
        Some(p) => std::path::PathBuf::from(p),
        None => {
            let ts = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis();
            std::env::temp_dir().join(format!("agent-fleet-shot-{}.png", ts))
        }
    };
    std::fs::write(&path, bytes)?;
    Ok(path.to_string_lossy().to_string())
}

fn decode_base64_std(input: &str) -> Result<Vec<u8>> {
    // Minimal RFC 4648 decoder so fleet-cli stays ultra-lightweight without extra deps
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;
    for b in input.bytes() {
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' | b'\n' | b'\r' | b' ' | b'\t' => continue,
            _ => return Err(anyhow!("Invalid base64 character in screenshot payload")),
        };
        buf = (buf << 6) | (val as u32);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Ok(out)
}

fn run_browser_cli(rest: &[String]) -> Result<()> {
    let client = BridgeClient::from_env()?;
    let cmd = rest.first().map(|s| s.as_str()).unwrap_or("tabs");
    let sub_args = if rest.len() > 1 { &rest[1..] } else { &[] };
    let as_json = sub_args.iter().any(|a| a == "--json");

    // Extract common --tab <id> flag
    let mut tab_id: Option<String> = None;
    let mut pos: Vec<String> = Vec::new();
    let mut i = 0;
    while i < sub_args.len() {
        match sub_args[i].as_str() {
            "--tab" | "--page" => {
                let v = sub_args
                    .get(i + 1)
                    .ok_or_else(|| anyhow!("--tab requires a tab ID"))?;
                tab_id = Some(v.clone());
                i += 2;
            }
            "--json" => i += 1,
            other => {
                pos.push(other.to_string());
                i += 1;
            }
        }
    }

    match cmd {
        "state" | "tabs" | "ls" => {
            let st = client.browser_state()?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&st)?);
            } else {
                println!(
                    "Engine: {:?} | Profile: {} | CDP: {} | Tabs: {}",
                    st.engine,
                    st.active_profile_id,
                    st.cdp_port
                        .map(|p| format!("127.0.0.1:{}", p))
                        .unwrap_or_else(|| "off".into()),
                    st.tabs.len()
                );
                for t in &st.tabs {
                    let active = if st.active_tab_id.as_deref() == Some(t.id.as_str()) {
                        "*"
                    } else {
                        " "
                    };
                    println!(
                        "{}{:<8} [{:<6}] ({}) {} — {}",
                        active,
                        t.id,
                        format!("{:?}", t.engine).to_lowercase(),
                        t.profile_id,
                        truncate(&t.title, 36),
                        t.url
                    );
                }
            }
            Ok(())
        }

        "open" => {
            let mut url: Option<String> = None;
            let mut engine: Option<BrowserEngine> = None;
            let mut profile: Option<String> = None;
            let mut j = 0;
            while j < pos.len() {
                match pos[j].as_str() {
                    "--engine" => {
                        let v = pos.get(j + 1).ok_or_else(|| anyhow!("--engine requires native|cdp"))?;
                        engine = Some(parse_engine_flag(v)?);
                        j += 2;
                    }
                    "--profile" => {
                        let v = pos.get(j + 1).ok_or_else(|| anyhow!("--profile requires a profile id"))?;
                        profile = Some(v.clone());
                        j += 2;
                    }
                    other => {
                        if url.is_none() && !other.starts_with('-') {
                            url = Some(other.to_string());
                        }
                        j += 1;
                    }
                }
            }
            let url = url.ok_or_else(|| anyhow!("Usage: fleet browser open <url> [--engine native|cdp] [--profile <id>]"))?;
            let tab = client.browser_open(&url, engine, profile, true)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&tab)?);
            } else {
                println!("Opened {} ({:?}, profile={}): {}", tab.id, tab.engine, tab.profile_id, tab.url);
            }
            Ok(())
        }

        "goto" | "navigate" => {
            let url = pos
                .first()
                .ok_or_else(|| anyhow!("Usage: fleet browser goto <url> [--tab <id>]"))?;
            let tab = client.browser_goto(tab_id.as_deref(), url)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&tab)?);
            } else {
                println!("Navigated {} -> {}", tab.id, tab.url);
            }
            Ok(())
        }

        "switch" => {
            let tid = pos
                .first()
                .ok_or_else(|| anyhow!("Usage: fleet browser switch <tab_id>"))?;
            let tab = client.browser_switch_tab(tid)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&tab)?);
            } else {
                println!("Switched to {} ({})", tab.id, tab.url);
            }
            Ok(())
        }

        "close" => {
            let tid = pos.first().map(|s| s.as_str()).or(tab_id.as_deref());
            let st = client.browser_close_tab(tid)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&st)?);
            } else {
                println!("Closed tab. Remaining tabs: {}", st.tabs.len());
            }
            Ok(())
        }

        "snapshot" => {
            let mut interactive = true;
            let mut selector: Option<String> = None;
            let mut j = 0;
            while j < pos.len() {
                match pos[j].as_str() {
                    "--full" => {
                        interactive = false;
                        j += 1;
                    }
                    "--interactive" | "-i" => {
                        interactive = true;
                        j += 1;
                    }
                    "--selector" => {
                        let v = pos.get(j + 1).ok_or_else(|| anyhow!("--selector requires CSS"))?;
                        selector = Some(v.clone());
                        j += 2;
                    }
                    _ => j += 1,
                }
            }
            let snap = client.browser_snapshot(tab_id.as_deref(), interactive, selector.as_deref())?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&snap)?);
            } else {
                println!("Tab: {} ({:?}) | {} — {}", snap.tab_id, snap.engine, snap.title, snap.url);
                if let Some(notice) = &snap.auth_notice {
                    println!("AuthNotice: {}", notice);
                }
                println!("--- ({} interactive elements) ---", snap.element_count);
                println!("{}", snap.snapshot);
            }
            Ok(())
        }

        "click" => {
            let target = pos
                .first()
                .ok_or_else(|| anyhow!("Usage: fleet browser click <@eN|css> [--tab <id>]"))?;
            let res = client.browser_click(tab_id.as_deref(), target)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else if res.ok {
                println!("Clicked {} on {} ({})", target, res.tab_id, res.url);
            } else {
                return Err(anyhow!("{}", res.error.unwrap_or_else(|| "Click failed".into())));
            }
            Ok(())
        }

        "fill" => {
            if pos.len() < 2 {
                return Err(anyhow!("Usage: fleet browser fill <@eN|css> <value> [--tab <id>]"));
            }
            let target = &pos[0];
            let value = pos[1..].join(" ");
            let res = client.browser_fill(tab_id.as_deref(), target, &value)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else if res.ok {
                println!("Filled {} on {}", target, res.tab_id);
            } else {
                return Err(anyhow!("{}", res.error.unwrap_or_else(|| "Fill failed".into())));
            }
            Ok(())
        }

        "type" => {
            if pos.is_empty() {
                return Err(anyhow!("Usage: fleet browser type <text> [--tab <id>]"));
            }
            let text = pos.join(" ");
            let res = client.browser_type(tab_id.as_deref(), &text)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else if res.ok {
                println!("Typed into {}", res.tab_id);
            } else {
                return Err(anyhow!("{}", res.error.unwrap_or_else(|| "Type failed".into())));
            }
            Ok(())
        }

        "press" | "keypress" => {
            let key = pos
                .first()
                .ok_or_else(|| anyhow!("Usage: fleet browser press <Enter|Tab|Escape|...> [--tab <id>]"))?;
            let res = client.browser_press(tab_id.as_deref(), key)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else {
                println!("Pressed {} on {}", key, res.tab_id);
            }
            Ok(())
        }

        "scroll" => {
            let mut dir = "down".to_string();
            let mut amount: Option<i32> = None;
            let mut j = 0;
            while j < pos.len() {
                match pos[j].as_str() {
                    "--amount" => {
                        let v = pos.get(j + 1).ok_or_else(|| anyhow!("--amount requires pixels"))?;
                        amount = Some(v.parse()?);
                        j += 2;
                    }
                    other => {
                        if !other.starts_with('-') {
                            dir = other.to_string();
                        }
                        j += 1;
                    }
                }
            }
            let res = client.browser_scroll(tab_id.as_deref(), &dir, amount)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else {
                println!("Scrolled {} on {}", dir, res.tab_id);
            }
            Ok(())
        }

        "read" => {
            let mut max_chars = None;
            let mut j = 0;
            while j < pos.len() {
                if pos[j] == "--max" {
                    if let Some(v) = pos.get(j + 1) {
                        max_chars = Some(v.parse()?);
                    }
                    j += 2;
                } else {
                    j += 1;
                }
            }
            let res = client.browser_read(tab_id.as_deref(), max_chars)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else {
                println!(
                    "{}\n",
                    res.data.get("text").and_then(|v| v.as_str()).unwrap_or("")
                );
            }
            Ok(())
        }

        "eval" => {
            if pos.is_empty() {
                return Err(anyhow!("Usage: fleet browser eval <js-expression> [--tab <id>]"));
            }
            let expr = pos.join(" ");
            let res = client.browser_eval(tab_id.as_deref(), &expr)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else {
                println!("{}", serde_json::to_string_pretty(&res.data)?);
            }
            Ok(())
        }

        "console" => {
            let mut limit = None;
            let mut j = 0;
            while j < pos.len() {
                if pos[j] == "--limit" {
                    if let Some(v) = pos.get(j + 1) {
                        limit = Some(v.parse()?);
                    }
                    j += 2;
                } else {
                    j += 1;
                }
            }
            let logs = client.browser_console(tab_id.as_deref(), limit)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&logs)?);
            } else if logs.is_empty() {
                println!("No console messages captured.");
            } else {
                for entry in logs {
                    println!("[{}] {}", entry.level, entry.text);
                }
            }
            Ok(())
        }

        "screenshot" => {
            let mut out_path: Option<String> = None;
            let mut j = 0;
            while j < pos.len() {
                if pos[j] == "--out" || pos[j] == "-o" {
                    if let Some(v) = pos.get(j + 1) {
                        out_path = Some(v.clone());
                    }
                    j += 2;
                } else {
                    j += 1;
                }
            }
            let val = client.browser_screenshot(tab_id.as_deref(), Some("png"))?;
            let saved = save_screenshot_from_value(&val, out_path.as_deref())?;
            if as_json {
                println!("{}", json!({ "ok": true, "path": saved, "tab_id": val.get("tab_id"), "url": val.get("url") }));
            } else {
                println!("{}", saved);
            }
            Ok(())
        }

        "engine" => {
            let eng_str = pos
                .first()
                .ok_or_else(|| anyhow!("Usage: fleet browser engine <native|cdp> [--port <port>]"))?;
            let eng = parse_engine_flag(eng_str)?;
            let mut attach_port: Option<u16> = None;
            let mut j = 1;
            while j < pos.len() {
                if pos[j] == "--port" {
                    if let Some(v) = pos.get(j + 1) {
                        attach_port = Some(v.parse()?);
                    }
                    j += 2;
                } else {
                    j += 1;
                }
            }
            let st = client.browser_switch_engine(eng, attach_port)?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&st)?);
            } else {
                println!(
                    "Browser engine switched to {:?} (CDP port: {})",
                    st.engine,
                    st.cdp_port
                        .map(|p| p.to_string())
                        .unwrap_or_else(|| "none".into())
                );
            }
            Ok(())
        }

        "profile" | "profiles" => {
            let action = pos.first().map(|s| s.as_str()).unwrap_or("ls");
            match action {
                "ls" | "list" => {
                    let list = client.browser_profiles()?;
                    if as_json {
                        println!("{}", serde_json::to_string_pretty(&list)?);
                    } else {
                        for p in list {
                            println!(
                                "{:<16} {:<20} {}",
                                p.id,
                                p.name,
                                p.imported_from.unwrap_or_default()
                            );
                        }
                    }
                }
                "create" | "new" => {
                    let name = pos
                        .get(1)
                        .ok_or_else(|| anyhow!("Usage: fleet browser profile create <name>"))?;
                    let p = client.browser_profile_create(name)?;
                    println!("Created browser profile '{}' (id={})", p.name, p.id);
                }
                "use" | "select" => {
                    let id = pos
                        .get(1)
                        .ok_or_else(|| anyhow!("Usage: fleet browser profile use <id>"))?;
                    let st = client.browser_profile_select(id)?;
                    println!("Active browser profile: {}", st.active_profile_id);
                }
                other => return Err(anyhow!("Unknown profile subcommand '{}'", other)),
            }
            Ok(())
        }

        "import" => {
            let mut file_path: Option<String> = None;
            let mut profile: Option<String> = None;
            let mut j = 0;
            while j < pos.len() {
                if pos[j] == "--profile" {
                    profile = pos.get(j + 1).cloned();
                    j += 2;
                } else {
                    if file_path.is_none() {
                        file_path = Some(pos[j].clone());
                    }
                    j += 1;
                }
            }
            let fp = file_path
                .ok_or_else(|| anyhow!("Usage: fleet browser import <file.json|cookies.txt> [--profile <id>]"))?;
            let raw = std::fs::read_to_string(&fp)
                .with_context(|| format!("Failed to read '{}'", fp))?;
            let res = client.browser_import_state(profile.as_deref(), &raw, Some(fp))?;
            if as_json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else {
                println!(
                    "Imported {} cookies & {} origins into profile '{}'",
                    res.cookies_imported, res.origins_imported, res.profile_id
                );
            }
            Ok(())
        }

        "export" => {
            let mut out_path: Option<String> = None;
            let mut j = 0;
            while j < pos.len() {
                if pos[j] == "--out" || pos[j] == "-o" {
                    out_path = pos.get(j + 1).cloned();
                    j += 2;
                } else {
                    j += 1;
                }
            }
            let st = client.browser_export_state(tab_id.as_deref())?;
            let json_str = serde_json::to_string_pretty(&st)?;
            if let Some(p) = out_path {
                std::fs::write(&p, &json_str)?;
                println!(
                    "Exported {} cookies & {} origins to {}",
                    st.cookies.len(),
                    st.origins.len(),
                    p
                );
            } else {
                println!("{}", json_str);
            }
            Ok(())
        }

        other => Err(anyhow!(
            "Unknown browser command '{}'. Run `fleet --help` for usage.",
            other
        )),
    }
}

fn parse_send_flags(
    args: &[String],
) -> Result<(DeliveryMode, bool, Option<u64>, Option<String>, Vec<String>)> {
    let mut mode = DeliveryMode::Pty;
    let mut when_idle = false;
    let mut timeout_secs = None;
    let mut group = None;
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
            "--group" | "-g" | "--workspace" => {
                let val = args
                    .get(i + 1)
                    .ok_or_else(|| anyhow!("--group requires a group name"))?;
                group = Some(val.clone());
                i += 2;
            }
            other => {
                msg_parts.push(other.to_string());
                i += 1;
            }
        }
    }

    Ok((mode, when_idle, timeout_secs, group, msg_parts))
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
/// Gives native CLIs (Claude Code, Codex, Antigravity) first-class tools to coordinate,
/// organize groups, and autonomously spawn/orchestrate sibling native CLI windows.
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
            "description": "List all active native CLI agent sessions in Agent Fleet (name, CLI type, workspace group, CWD, git branch, proxy status, live status, and latest output preview).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "group": {
                        "type": "string",
                        "description": "Optional workspace group name to filter by."
                    }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "spawn_session",
            "description": "Spawn a new native CLI agent window (Claude Code, Codex, Antigravity, or Shell) inside Agent Fleet, optionally placing it in a workspace group, setting proxy, and delivering an initial prompt.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "kind": {
                        "type": "string",
                        "enum": ["claude", "codex", "agy", "shell", "custom"],
                        "default": "claude"
                    },
                    "name": {
                        "type": "string",
                        "description": "Short session name (e.g. 'review-codex')."
                    },
                    "group": {
                        "type": "string",
                        "description": "Target workspace group name (auto-created if it does not exist)."
                    },
                    "cwd": {
                        "type": "string",
                        "description": "Working directory path (defaults to app default_cwd or preset default)."
                    },
                    "command": {
                        "type": "string",
                        "description": "Optional custom CLI binary override."
                    },
                    "args": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Optional CLI arguments."
                    },
                    "use_proxy": {
                        "type": "boolean",
                        "description": "Override proxy on/off (omit to inherit matching preset setting)."
                    },
                    "initial_prompt": {
                        "type": "string",
                        "description": "Optional initial task prompt delivered after the CLI boots."
                    },
                    "focus": {
                        "type": "boolean",
                        "default": false,
                        "description": "Focus the newly created window in the desktop UI."
                    }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "close_session",
            "description": "Terminate and close an existing session window by name or ID.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": { "type": "string", "description": "Target session name or ID." }
                },
                "required": ["target"],
                "additionalProperties": false
            }
        },
        {
            "name": "move_session",
            "description": "Move a session into a workspace group (creates the group automatically if missing).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": { "type": "string", "description": "Target session name or ID." },
                    "group": { "type": "string", "description": "Destination workspace group name." }
                },
                "required": ["target", "group"],
                "additionalProperties": false
            }
        },
        {
            "name": "rename_session",
            "description": "Rename a live session.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": { "type": "string", "description": "Current session name or ID." },
                    "name": { "type": "string", "description": "New session name." }
                },
                "required": ["target", "name"],
                "additionalProperties": false
            }
        },
        {
            "name": "focus_session",
            "description": "Focus a session window in the Agent Fleet desktop UI.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": { "type": "string", "description": "Target session name or ID." }
                },
                "required": ["target"],
                "additionalProperties": false
            }
        },
        {
            "name": "manage_groups",
            "description": "List, create, rename, or delete sidebar workspace groups.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["list", "create", "rename", "delete"]
                    },
                    "name": {
                        "type": "string",
                        "description": "Group name (for create/delete) or existing name (for rename)."
                    },
                    "new_name": {
                        "type": "string",
                        "description": "New group name (required when action='rename')."
                    }
                },
                "required": ["action"],
                "additionalProperties": false
            }
        },
        {
            "name": "launch_fleet",
            "description": "Launch a saved multi-agent fleet template by its ID or name.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "fleet": { "type": "string", "description": "Fleet template ID or name." },
                    "cwd": { "type": "string", "description": "Optional working directory override." },
                    "use_proxy": { "type": "boolean", "description": "Optional proxy override." }
                },
                "required": ["fleet"],
                "additionalProperties": false
            }
        },
        {
            "name": "wait_session",
            "description": "Wait until another session finishes running (transitions to idle, needs_attention, or exited) and return its status + latest terminal output.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": { "type": "string", "description": "Target session name or ID." },
                    "timeout_secs": { "type": "integer", "default": 120, "minimum": 1, "maximum": 600 },
                    "lines": { "type": "integer", "default": 30, "minimum": 1, "maximum": 200 }
                },
                "required": ["target"],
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
                        "default": "pty"
                    },
                    "when_idle": {
                        "type": "boolean",
                        "default": false
                    }
                },
                "required": ["target", "message"],
                "additionalProperties": false
            }
        },
        {
            "name": "broadcast_message",
            "description": "Broadcast a message to all sibling sessions in your current workspace (or a specific group).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "message": {
                        "type": "string",
                        "description": "Message to broadcast."
                    },
                    "group": {
                        "type": "string",
                        "description": "Optional target group name (defaults to sender's workspace)."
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
        },
        {
            "name": "browser_tabs",
            "description": "Inspect the Agent Fleet embedded browser status, open tabs, active profile, and engine (native WebView or Chrome CDP).",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "browser_open",
            "description": "Open a URL in a new tab inside Agent Fleet's embedded browser (inherits the selected user profile's cookies & login state).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "url": { "type": "string", "description": "Target URL to open." },
                    "engine": { "type": "string", "enum": ["native", "cdp"], "description": "Optional engine override." },
                    "profile": { "type": "string", "description": "Optional browser profile ID." }
                },
                "required": ["url"],
                "additionalProperties": false
            }
        },
        {
            "name": "browser_goto",
            "description": "Navigate an existing embedded browser tab to a new URL.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "url": { "type": "string", "description": "Target URL." },
                    "tab_id": { "type": "string", "description": "Optional tab ID (defaults to active tab)." }
                },
                "required": ["url"],
                "additionalProperties": false
            }
        },
        {
            "name": "browser_snapshot",
            "description": "Capture a compact accessibility/DOM snapshot of the webpage with interactive element refs (@e1, @e2, ...) and login-wall detection. Always snapshot before clicking or filling.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string", "description": "Optional tab ID." },
                    "interactive": { "type": "boolean", "default": true, "description": "When true, lists interactive controls only; set false to also include headings and text." },
                    "selector": { "type": "string", "description": "Optional CSS selector to scope snapshot." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "browser_click",
            "description": "Click a webpage element by @ref (from browser_snapshot) or CSS selector.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": { "type": "string", "description": "Element ref (e.g. '@e3') or CSS selector." },
                    "tab_id": { "type": "string", "description": "Optional tab ID." }
                },
                "required": ["target"],
                "additionalProperties": false
            }
        },
        {
            "name": "browser_fill",
            "description": "Fill an input, textarea, select, or contenteditable element by @ref or CSS selector (works with React/Vue controlled inputs).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": { "type": "string", "description": "Element ref (e.g. '@e5') or CSS selector." },
                    "value": { "type": "string", "description": "Text value to enter." },
                    "tab_id": { "type": "string", "description": "Optional tab ID." }
                },
                "required": ["target", "value"],
                "additionalProperties": false
            }
        },
        {
            "name": "browser_press",
            "description": "Press a keyboard key (e.g. Enter, Tab, Escape) on the active webpage element.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "key": { "type": "string", "description": "Key name such as Enter, Tab, Escape." },
                    "tab_id": { "type": "string", "description": "Optional tab ID." }
                },
                "required": ["key"],
                "additionalProperties": false
            }
        },
        {
            "name": "browser_scroll",
            "description": "Scroll the webpage up, down, top, or bottom.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "direction": { "type": "string", "enum": ["down", "up", "top", "bottom"], "default": "down" },
                    "amount": { "type": "integer", "description": "Optional scroll distance in pixels." },
                    "tab_id": { "type": "string", "description": "Optional tab ID." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "browser_read",
            "description": "Extract clean visible text from the current webpage for reading docs, dashboards, or search results.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string", "description": "Optional tab ID." },
                    "max_chars": { "type": "integer", "default": 12000 }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "browser_eval",
            "description": "Evaluate a JavaScript expression in the webpage context and return its JSON result.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "expression": { "type": "string", "description": "JavaScript expression to evaluate." },
                    "tab_id": { "type": "string", "description": "Optional tab ID." }
                },
                "required": ["expression"],
                "additionalProperties": false
            }
        },
        {
            "name": "browser_console",
            "description": "Read captured console.log / warn / error entries from the webpage.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string", "description": "Optional tab ID." },
                    "limit": { "type": "integer", "default": 50 }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "browser_screenshot",
            "description": "Capture a PNG screenshot of the webpage (in Chrome CDP mode) and return the saved file path.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tab_id": { "type": "string", "description": "Optional tab ID." }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "browser_engine",
            "description": "Switch the embedded browser between 'native' (lightweight WebView) and 'cdp' (full Chrome DevTools Protocol with screenshots & Chrome profiles).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "engine": { "type": "string", "enum": ["native", "cdp"] },
                    "attach_port": { "type": "integer", "description": "Optional existing Chrome remote debugging port." }
                },
                "required": ["engine"],
                "additionalProperties": false
            }
        }
    ])
}

fn handle_mcp_tool(name: &str, args: &Value) -> Result<String> {
    let client = BridgeClient::from_env()?;
    match name {
        "list_sessions" => {
            let mut sessions = client.list_sessions()?;
            if let Some(g) = args.get("group").and_then(|v| v.as_str()) {
                sessions.retain(|s| s.workspace.eq_ignore_ascii_case(g));
            }
            Ok(serde_json::to_string_pretty(&sessions)?)
        }
        "spawn_session" => {
            let kind = match args.get("kind").and_then(|v| v.as_str()) {
                Some(k) => parse_kind(k)?,
                None => AgentKind::Claude,
            };
            let payload = json!({
                "kind": kind,
                "name": args.get("name").and_then(|v| v.as_str()),
                "workspace": args.get("group").and_then(|v| v.as_str()),
                "cwd": args.get("cwd").and_then(|v| v.as_str()),
                "command": args.get("command").and_then(|v| v.as_str()),
                "args": args.get("args").cloned().unwrap_or_else(|| json!([])),
                "use_proxy": args.get("use_proxy").and_then(|v| v.as_bool()),
                "initial_prompt": args.get("initial_prompt").and_then(|v| v.as_str()),
                "focus": args.get("focus").and_then(|v| v.as_bool()).unwrap_or(false),
            });
            let info = client.spawn_session(&payload)?;
            Ok(serde_json::to_string_pretty(&info)?)
        }
        "close_session" => {
            let target = args
                .get("target")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing required parameter 'target'"))?;
            let res = client.close_session(target)?;
            Ok(serde_json::to_string_pretty(&res)?)
        }
        "move_session" => {
            let target = args
                .get("target")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing required parameter 'target'"))?;
            let group = args
                .get("group")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing required parameter 'group'"))?;
            let info = client.rename_or_move(target, None, Some(group.to_string()))?;
            Ok(serde_json::to_string_pretty(&info)?)
        }
        "rename_session" => {
            let target = args
                .get("target")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing required parameter 'target'"))?;
            let new_name = args
                .get("name")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing required parameter 'name'"))?;
            let info = client.rename_or_move(target, Some(new_name.to_string()), None)?;
            Ok(serde_json::to_string_pretty(&info)?)
        }
        "focus_session" => {
            let target = args
                .get("target")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing required parameter 'target'"))?;
            let info = client.focus_session(target)?;
            Ok(serde_json::to_string_pretty(&info)?)
        }
        "manage_groups" => {
            let action = args
                .get("action")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing required parameter 'action'"))?;
            match action {
                "list" => {
                    let groups = client.list_groups()?;
                    let out: Vec<Value> = groups
                        .into_iter()
                        .map(|g| json!({ "name": g.name, "session_count": g.session_count }))
                        .collect();
                    Ok(serde_json::to_string_pretty(&out)?)
                }
                "create" => {
                    let name = args
                        .get("name")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| anyhow!("Missing 'name' for create"))?;
                    let groups = client.create_group(name)?;
                    Ok(serde_json::to_string_pretty(&groups)?)
                }
                "rename" => {
                    let old_name = args
                        .get("name")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| anyhow!("Missing 'name' for rename"))?;
                    let new_name = args
                        .get("new_name")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| anyhow!("Missing 'new_name' for rename"))?;
                    let groups = client.rename_group(old_name, new_name)?;
                    Ok(serde_json::to_string_pretty(&groups)?)
                }
                "delete" => {
                    let name = args
                        .get("name")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| anyhow!("Missing 'name' for delete"))?;
                    let groups = client.delete_group(name)?;
                    Ok(serde_json::to_string_pretty(&groups)?)
                }
                other => Err(anyhow!("Unknown manage_groups action '{}'", other)),
            }
        }
        "launch_fleet" => {
            let fleet = args
                .get("fleet")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing required parameter 'fleet'"))?;
            let cwd = args
                .get("cwd")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let use_proxy = args.get("use_proxy").and_then(|v| v.as_bool());
            let launched = client.launch_fleet(fleet, cwd, use_proxy)?;
            Ok(serde_json::to_string_pretty(&launched)?)
        }
        "wait_session" => {
            let target = args
                .get("target")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing required parameter 'target'"))?;
            let timeout = args
                .get("timeout_secs")
                .and_then(|v| v.as_u64())
                .unwrap_or(120);
            let lines = args.get("lines").and_then(|v| v.as_u64()).unwrap_or(30) as usize;
            let (info, tail) = client.wait_until_settled(target, timeout, lines)?;
            Ok(format!(
                "Session: @{} (status: {:?}, group: {})\n---\n{}",
                info.name,
                info.status,
                info.workspace,
                tail.join("\n")
            ))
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
            let target = match args.get("group").and_then(|v| v.as_str()) {
                Some(g) if !g.trim().is_empty() => format!("group:{}", g.trim()),
                _ => "*".to_string(),
            };
            let mode = match args.get("mode").and_then(|v| v.as_str()).unwrap_or("inbox") {
                "pty" => DeliveryMode::Pty,
                _ => DeliveryMode::Inbox,
            };
            let res = client.send_message(target, message, mode, false, Some(30))?;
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
        "browser_tabs" => {
            let st = client.browser_state()?;
            Ok(serde_json::to_string_pretty(&st)?)
        }
        "browser_open" => {
            let url = args
                .get("url")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing 'url'"))?;
            let engine = match args.get("engine").and_then(|v| v.as_str()) {
                Some(e) => Some(parse_engine_flag(e)?),
                None => None,
            };
            let profile = args
                .get("profile")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let tab = client.browser_open(url, engine, profile, true)?;
            Ok(serde_json::to_string_pretty(&tab)?)
        }
        "browser_goto" => {
            let url = args
                .get("url")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing 'url'"))?;
            let tab_id = args.get("tab_id").and_then(|v| v.as_str());
            let tab = client.browser_goto(tab_id, url)?;
            Ok(serde_json::to_string_pretty(&tab)?)
        }
        "browser_snapshot" => {
            let tab_id = args.get("tab_id").and_then(|v| v.as_str());
            let interactive = args
                .get("interactive")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let selector = args.get("selector").and_then(|v| v.as_str());
            let snap = client.browser_snapshot(tab_id, interactive, selector)?;
            let mut out = format!(
                "Tab: {} ({:?})\nURL: {}\nTitle: {}\nElements: {}\n",
                snap.tab_id, snap.engine, snap.url, snap.title, snap.element_count
            );
            if let Some(notice) = snap.auth_notice {
                out.push_str(&format!("AuthNotice: {}\n", notice));
            }
            out.push_str("---\n");
            out.push_str(&snap.snapshot);
            Ok(out)
        }
        "browser_click" => {
            let target = args
                .get("target")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing 'target'"))?;
            let tab_id = args.get("tab_id").and_then(|v| v.as_str());
            let res = client.browser_click(tab_id, target)?;
            Ok(serde_json::to_string_pretty(&res)?)
        }
        "browser_fill" => {
            let target = args
                .get("target")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing 'target'"))?;
            let value = args
                .get("value")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing 'value'"))?;
            let tab_id = args.get("tab_id").and_then(|v| v.as_str());
            let res = client.browser_fill(tab_id, target, value)?;
            Ok(serde_json::to_string_pretty(&res)?)
        }
        "browser_press" => {
            let key = args
                .get("key")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing 'key'"))?;
            let tab_id = args.get("tab_id").and_then(|v| v.as_str());
            let res = client.browser_press(tab_id, key)?;
            Ok(serde_json::to_string_pretty(&res)?)
        }
        "browser_scroll" => {
            let dir = args
                .get("direction")
                .and_then(|v| v.as_str())
                .unwrap_or("down");
            let amount = args
                .get("amount")
                .and_then(|v| v.as_i64())
                .map(|n| n as i32);
            let tab_id = args.get("tab_id").and_then(|v| v.as_str());
            let res = client.browser_scroll(tab_id, dir, amount)?;
            Ok(serde_json::to_string_pretty(&res)?)
        }
        "browser_read" => {
            let tab_id = args.get("tab_id").and_then(|v| v.as_str());
            let max_chars = args
                .get("max_chars")
                .and_then(|v| v.as_u64())
                .map(|n| n as usize);
            let res = client.browser_read(tab_id, max_chars)?;
            Ok(serde_json::to_string_pretty(&res)?)
        }
        "browser_eval" => {
            let expression = args
                .get("expression")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow!("Missing 'expression'"))?;
            let tab_id = args.get("tab_id").and_then(|v| v.as_str());
            let res = client.browser_eval(tab_id, expression)?;
            Ok(serde_json::to_string_pretty(&res)?)
        }
        "browser_console" => {
            let tab_id = args.get("tab_id").and_then(|v| v.as_str());
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .map(|n| n as usize);
            let logs = client.browser_console(tab_id, limit)?;
            Ok(serde_json::to_string_pretty(&logs)?)
        }
        "browser_screenshot" => {
            let tab_id = args.get("tab_id").and_then(|v| v.as_str());
            let val = client.browser_screenshot(tab_id, Some("png"))?;
            let path = save_screenshot_from_value(&val, None)?;
            Ok(serde_json::to_string_pretty(&json!({
                "ok": true,
                "path": path,
                "tab_id": val.get("tab_id"),
                "url": val.get("url"),
                "title": val.get("title"),
            }))?)
        }
        "browser_engine" => {
            let eng = parse_engine_flag(
                args.get("engine")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| anyhow!("Missing 'engine'"))?,
            )?;
            let port = args
                .get("attach_port")
                .and_then(|v| v.as_u64())
                .map(|p| p as u16);
            let st = client.browser_switch_engine(eng, port)?;
            Ok(serde_json::to_string_pretty(&st)?)
        }
        other => Err(anyhow!("Unknown tool: {}", other)),
    }
}
