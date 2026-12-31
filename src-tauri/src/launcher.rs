use crate::config::normalized_no_proxy;
use fleet_core::{env_keys, AgentKind, ProxyConfig};
use serde_json::json;
use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone)]
pub struct PreparedCommand {
    pub program: String,
    pub display_command: String,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
    pub env_remove: Vec<String>,
    pub temp_files: Vec<PathBuf>,
    pub proxy_enabled: bool,
}

/// Binary filename for the companion `fleet` CLI across macOS and Windows.
pub fn fleet_bin_name() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "fleet.exe"
    }
    #[cfg(not(target_os = "windows"))]
    {
        "fleet"
    }
}

/// Ensures the `fleet` companion CLI binary is located and copied into a clean
/// `~/.agent-fleet/bin/fleet(.exe)` directory so MCP configs and PTY PATHs always find it.
pub fn resolve_fleet_cli_path() -> Option<PathBuf> {
    let bin_name = fleet_bin_name();
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(bin_name));
            // When running inside a macOS .app bundle or Cargo target subdir:
            if let Some(parent) = dir.parent() {
                candidates.push(parent.join(bin_name));
                candidates.push(parent.join("Resources").join(bin_name));
            }
        }
    }

    // Dev workspace fallback:
    if let Ok(cwd) = env::current_dir() {
        candidates.push(cwd.join("target").join("debug").join(bin_name));
        candidates.push(cwd.join("target").join("release").join(bin_name));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("target").join("debug").join(bin_name));
            candidates.push(parent.join("target").join("release").join(bin_name));
        }
    }

    let source = candidates.into_iter().find(|p| p.is_file());

    let stable_dir = dirs::home_dir()?.join(".agent-fleet").join("bin");
    let stable_path = stable_dir.join(bin_name);

    if let Some(src) = source {
        if fs::create_dir_all(&stable_dir).is_ok() {
            let needs_copy = match (fs::metadata(&src), fs::metadata(&stable_path)) {
                (Ok(sm), Ok(dm)) => {
                    sm.len() != dm.len()
                        || sm.modified().ok() > dm.modified().ok()
                }
                (Ok(_), Err(_)) => true,
                _ => false,
            };
            if needs_copy {
                let _ = fs::copy(&src, &stable_path);
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = fs::set_permissions(&stable_path, fs::Permissions::from_mode(0o755));
                }
            }
            if stable_path.is_file() {
                return Some(stable_path);
            }
        }
        return Some(src);
    }

    if stable_path.is_file() {
        return Some(stable_path);
    }
    None
}

/// Builds an enriched cross-platform PATH so GUI-launched apps on macOS/Windows
/// still find user-installed CLIs (`claude`, `codex`, `gemini`, `agy`, `fleet`, `node`, etc.).
pub fn build_enriched_path(fleet_bin: Option<&Path>) -> String {
    let mut paths: Vec<PathBuf> = Vec::new();

    if let Some(bin) = fleet_bin {
        if let Some(dir) = bin.parent() {
            paths.push(dir.to_path_buf());
        }
    }

    if let Some(home) = dirs::home_dir() {
        paths.push(home.join(".agent-fleet").join("bin"));
        paths.push(home.join(".local").join("bin"));
        paths.push(home.join(".cargo").join("bin"));
        paths.push(home.join(".npm-global").join("bin"));
        paths.push(home.join(".bun").join("bin"));

        #[cfg(target_os = "windows")]
        {
            if let Ok(appdata) = env::var("APPDATA") {
                paths.push(PathBuf::from(appdata).join("npm"));
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        paths.push(PathBuf::from("/opt/homebrew/bin"));
        paths.push(PathBuf::from("/opt/homebrew/sbin"));
        paths.push(PathBuf::from("/usr/local/bin"));
    }

    if let Some(existing) = env::var_os("PATH") {
        for p in env::split_paths(&existing) {
            if !paths.contains(&p) {
                paths.push(p);
            }
        }
    }

    env::join_paths(paths)
        .map(|os| os.to_string_lossy().to_string())
        .unwrap_or_else(|_| env::var("PATH").unwrap_or_default())
}

/// Checks if a given command exists on the enriched PATH.
pub fn command_exists(program: &str, enriched_path: &str) -> bool {
    let p = Path::new(program);
    if p.is_absolute() {
        return p.is_file();
    }

    for dir in env::split_paths(enriched_path) {
        let candidate = dir.join(program);
        if candidate.is_file() {
            return true;
        }
        #[cfg(target_os = "windows")]
        {
            for ext in ["exe", "cmd", "bat", "ps1"] {
                let with_ext = dir.join(format!("{}.{}", program, ext));
                if with_ext.is_file() {
                    return true;
                }
            }
        }
    }
    false
}

/// Detects which well-known agent CLIs are available on this machine.
pub fn detect_available_clis(fleet_bin: Option<&Path>) -> HashMap<String, bool> {
    let path = build_enriched_path(fleet_bin);
    let mut map = HashMap::new();
    for cmd in ["claude", "codex", "agy"] {
        map.insert(cmd.to_string(), command_exists(cmd, &path));
    }
    map
}

/// Fast, zero-subprocess Git branch detector supporting regular repos and git worktrees.
pub fn detect_git_branch(cwd: &str) -> Option<String> {
    let mut dir = PathBuf::from(cwd);
    loop {
        let dot_git = dir.join(".git");
        if dot_git.is_dir() {
            return parse_git_head(&dot_git.join("HEAD"));
        } else if dot_git.is_file() {
            // Worktree or submodule: `.git` contains `gitdir: <path>`
            if let Ok(content) = fs::read_to_string(&dot_git) {
                if let Some(rest) = content.trim().strip_prefix("gitdir:") {
                    let gitdir_raw = PathBuf::from(rest.trim());
                    let gitdir = if gitdir_raw.is_absolute() {
                        gitdir_raw
                    } else {
                        dir.join(gitdir_raw)
                    };
                    return parse_git_head(&gitdir.join("HEAD"));
                }
            }
        }
        if !dir.pop() {
            break;
        }
    }
    None
}

fn parse_git_head(head_path: &Path) -> Option<String> {
    let content = fs::read_to_string(head_path).ok()?;
    let trimmed = content.trim();
    if let Some(branch) = trimmed.strip_prefix("ref: refs/heads/") {
        Some(branch.to_string())
    } else if trimmed.chars().count() >= 7 {
        Some(trimmed.chars().take(7).collect())
    } else {
        None
    }
}

/// Prepares the real native CLI command with zero-intrusion comms bridge injection.
/// Never replaces the native CLI runtime, subagents, or user config.
pub fn prepare_command(
    session_id: &str,
    session_name: &str,
    workspace: &str,
    kind: &AgentKind,
    custom_command: Option<&str>,
    user_args: &[String],
    user_env: &HashMap<String, String>,
    inject_comms: bool,
    proxy: &ProxyConfig,
    use_proxy_override: Option<bool>,
    ipc_url: &str,
    ipc_token: &str,
    fleet_bin: Option<&Path>,
) -> PreparedCommand {
    let program = custom_command
        .filter(|c| !c.trim().is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            if matches!(kind, AgentKind::Shell) {
                #[cfg(not(target_os = "windows"))]
                {
                    env::var("SHELL").unwrap_or_else(|_| kind.default_command().to_string())
                }
                #[cfg(target_os = "windows")]
                {
                    let enriched = build_enriched_path(fleet_bin);
                    if command_exists("pwsh.exe", &enriched) {
                        "pwsh.exe".to_string()
                    } else {
                        "powershell.exe".to_string()
                    }
                }
            } else {
                kind.default_command().to_string()
            }
        });

    let mut args = user_args.to_vec();
    let mut env_map = user_env.clone();
    let mut env_remove = Vec::new();
    let mut temp_files = Vec::new();

    // Opt-in per-session proxy injection: defaults to OFF unless explicitly requested at launch
    // (or user opted into default-on in Proxy settings).
    let enable_proxy = use_proxy_override.unwrap_or(false);
    if enable_proxy {
        if !proxy.http_proxy.trim().is_empty() {
            env_map
                .entry("http_proxy".into())
                .or_insert_with(|| proxy.http_proxy.trim().to_string());
            env_map
                .entry("HTTP_PROXY".into())
                .or_insert_with(|| proxy.http_proxy.trim().to_string());
        }
        if !proxy.https_proxy.trim().is_empty() {
            env_map
                .entry("https_proxy".into())
                .or_insert_with(|| proxy.https_proxy.trim().to_string());
            env_map
                .entry("HTTPS_PROXY".into())
                .or_insert_with(|| proxy.https_proxy.trim().to_string());
        }
        if !proxy.all_proxy.trim().is_empty() {
            env_map
                .entry("all_proxy".into())
                .or_insert_with(|| proxy.all_proxy.trim().to_string());
            env_map
                .entry("ALL_PROXY".into())
                .or_insert_with(|| proxy.all_proxy.trim().to_string());
        }
        let np = normalized_no_proxy(&proxy.no_proxy);
        env_map.entry("no_proxy".into()).or_insert_with(|| np.clone());
        env_map.entry("NO_PROXY".into()).or_insert(np);
    } else {
        for key in [
            "http_proxy",
            "https_proxy",
            "all_proxy",
            "HTTP_PROXY",
            "HTTPS_PROXY",
            "ALL_PROXY",
        ] {
            if !env_map.contains_key(key) {
                env_remove.push(key.to_string());
            }
        }
    }

    // Cross-platform terminal fidelity env
    env_map
        .entry("TERM".into())
        .or_insert_with(|| "xterm-256color".into());
    env_map
        .entry("COLORTERM".into())
        .or_insert_with(|| "truecolor".into());
    #[cfg(not(target_os = "windows"))]
    {
        env_map
            .entry("LANG".into())
            .or_insert_with(|| "en_US.UTF-8".into());
    }

    let enriched_path = build_enriched_path(fleet_bin);
    env_map.insert("PATH".into(), enriched_path);

    // Always inject Fleet session identity env vars so native Shell tools (`fleet ls/send/peek`) work immediately
    env_map.insert(env_keys::IPC_URL.into(), ipc_url.to_string());
    env_map.insert(env_keys::TOKEN.into(), ipc_token.to_string());
    env_map.insert(env_keys::SESSION_ID.into(), session_id.to_string());
    env_map.insert(env_keys::SESSION_NAME.into(), session_name.to_string());
    env_map.insert(env_keys::WORKSPACE.into(), workspace.to_string());

    // Zero-intrusion native MCP injection for Claude Code:
    // Uses `--mcp-config <temp_file>` (additive, does not alter `~/.claude` or subagent harness)
    // and `--append-system-prompt` so Claude knows its peer name & native tools.
    if inject_comms && matches!(kind, AgentKind::Claude) {
        if let Some(fleet_path) = fleet_bin {
            let has_mcp_flag = args.iter().any(|a| a == "--mcp-config");
            if !has_mcp_flag {
                let mcp_path = env::temp_dir()
                    .join(format!("agent-fleet-mcp-{}.json", session_id));
                let mcp_json = json!({
                    "mcpServers": {
                        "agent-fleet": {
                            "command": fleet_path.to_string_lossy(),
                            "args": ["mcp"],
                            "env": {
                                env_keys::IPC_URL: ipc_url,
                                env_keys::TOKEN: ipc_token,
                                env_keys::SESSION_ID: session_id,
                                env_keys::SESSION_NAME: session_name,
                                env_keys::WORKSPACE: workspace,
                            }
                        }
                    }
                });
                if fs::write(&mcp_path, mcp_json.to_string()).is_ok() {
                    args.push("--mcp-config".into());
                    args.push(mcp_path.to_string_lossy().to_string());
                    temp_files.push(mcp_path);
                }
            }

            let has_sys_prompt = args.iter().any(|a| a == "--append-system-prompt");
            if !has_sys_prompt {
                let note = format!(
                    "You are running natively inside Agent Fleet as session '{}' in workspace '{}'. \
                     To collaborate with sibling CLI agents in other windows, you can use either the \
                     agent-fleet MCP tools (list_sessions, send_message, peek_session, read_inbox, broadcast_message) \
                     or the `fleet` shell CLI (`fleet ls`, `fleet send <target> <msg>`, `fleet peek <target>`). \
                     Incoming messages from peer sessions arrive prefixed with `[Fleet from <name>]`.",
                    session_name, workspace
                );
                args.push("--append-system-prompt".into());
                args.push(note);
            }
        }
    }

    // Keep non-Shell CLI sessions wrapped in an interactive shell so pressing Ctrl+C or /exit
    // drops cleanly back into a normal interactive terminal (just like running `claude` in Tabby/iTerm2),
    // preserving cwd, proxy env, enriched PATH, and `fleet` CLI/env vars.
    let display_command = program.clone();
    let final_program: String;
    let final_args: Vec<String>;

    if matches!(kind, AgentKind::Shell) {
        final_program = program;
        final_args = args;
    } else {
        #[cfg(not(target_os = "windows"))]
        {
            let interactive_shell = env::var("SHELL")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "/bin/zsh".to_string());
            env_map.insert("FLEET_INTERACTIVE_SHELL".into(), interactive_shell.clone());

            let wrapper_shell = if Path::new("/bin/zsh").is_file() {
                "/bin/zsh".to_string()
            } else {
                "/bin/sh".to_string()
            };

            let mut wrapped = vec![
                "-c".to_string(),
                r#"trap ':' INT; "$@"; trap - INT; exec "${FLEET_INTERACTIVE_SHELL:-/bin/zsh}" -i"#
                    .to_string(),
                "--".to_string(),
                program,
            ];
            wrapped.extend(args);
            final_program = wrapper_shell;
            final_args = wrapped;
        }

        #[cfg(target_os = "windows")]
        {
            let enriched = env_map.get("PATH").cloned().unwrap_or_default();
            let ps_shell = if command_exists("pwsh.exe", &enriched) {
                "pwsh.exe".to_string()
            } else {
                "powershell.exe".to_string()
            };

            let quote_ps = |s: &str| format!("'{}'", s.replace('\'', "''"));
            let mut cmd_parts = vec!["&".to_string(), quote_ps(&program)];
            for a in &args {
                cmd_parts.push(quote_ps(a));
            }
            let ps_cmd = cmd_parts.join(" ");

            final_program = ps_shell;
            final_args = vec![
                "-NoLogo".to_string(),
                "-NoExit".to_string(),
                "-Command".to_string(),
                ps_cmd,
            ];
        }
    }

    PreparedCommand {
        program: final_program,
        display_command,
        args: final_args,
        env: env_map,
        env_remove,
        temp_files,
        proxy_enabled: enable_proxy,
    }
}

/// Builds a shell-safe command string to launch a native Agent CLI directly inside an
/// ALREADY-RUNNING interactive terminal session (preserving current `cd` directory,
/// proxy env, and `FLEET_*` identity, while injecting native Claude MCP config if enabled).
pub fn build_inplace_agent_command(
    session_id: &str,
    session_name: &str,
    workspace: &str,
    kind: &AgentKind,
    custom_command: Option<&str>,
    user_args: &[String],
    inject_comms: bool,
    ipc_url: &str,
    ipc_token: &str,
    fleet_bin: Option<&Path>,
) -> (String, String, Vec<PathBuf>) {
    let program = custom_command
        .filter(|c| !c.trim().is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| kind.default_command().to_string());

    let mut args = user_args.to_vec();
    let mut temp_files = Vec::new();

    if inject_comms && matches!(kind, AgentKind::Claude) {
        if let Some(fleet_path) = fleet_bin {
            if !args.iter().any(|a| a == "--mcp-config") {
                let mcp_path = env::temp_dir()
                    .join(format!("agent-fleet-mcp-{}.json", session_id));
                let mcp_json = json!({
                    "mcpServers": {
                        "agent-fleet": {
                            "command": fleet_path.to_string_lossy(),
                            "args": ["mcp"],
                            "env": {
                                env_keys::IPC_URL: ipc_url,
                                env_keys::TOKEN: ipc_token,
                                env_keys::SESSION_ID: session_id,
                                env_keys::SESSION_NAME: session_name,
                                env_keys::WORKSPACE: workspace,
                            }
                        }
                    }
                });
                if fs::write(&mcp_path, mcp_json.to_string()).is_ok() {
                    args.push("--mcp-config".into());
                    args.push(mcp_path.to_string_lossy().to_string());
                    temp_files.push(mcp_path);
                }
            }

            if !args.iter().any(|a| a == "--append-system-prompt") {
                let note = format!(
                    "You are running natively inside Agent Fleet as session '{}' in workspace '{}'. \
                     Use agent-fleet MCP tools (list_sessions, send_message, peek_session, read_inbox, broadcast_message) \
                     or the `fleet` CLI to coordinate with sibling sessions.",
                    session_name, workspace
                );
                args.push("--append-system-prompt".into());
                args.push(note);
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    let cmd_line = {
        let quote_sh = |s: &str| {
            if !s.is_empty()
                && s.chars()
                    .all(|c| c.is_ascii_alphanumeric() || "-_./:=@".contains(c))
            {
                s.to_string()
            } else {
                format!("'{}'", s.replace('\'', "'\\''"))
            }
        };
        let mut parts = vec![quote_sh(&program)];
        for a in &args {
            parts.push(quote_sh(a));
        }
        parts.join(" ")
    };

    #[cfg(target_os = "windows")]
    let cmd_line = {
        let quote_ps = |s: &str| format!("'{}'", s.replace('\'', "''"));
        let mut parts = vec!["&".to_string(), quote_ps(&program)];
        for a in &args {
            parts.push(quote_ps(a));
        }
        parts.join(" ")
    };

    (cmd_line, program, temp_files)
}
