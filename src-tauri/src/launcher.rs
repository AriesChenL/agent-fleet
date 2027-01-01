use crate::config::normalized_no_proxy;
use fleet_core::{env_keys, AgentKind, ProxyConfig, ShellProfile};
use serde_json::json;
use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellFamily {
    PowerShell,
    Cmd,
    Posix,
}

impl ShellFamily {
    pub fn as_str(&self) -> &'static str {
        match self {
            ShellFamily::PowerShell => "powershell",
            ShellFamily::Cmd => "cmd",
            ShellFamily::Posix => "posix",
        }
    }
}

#[derive(Debug, Clone)]
pub struct PreparedCommand {
    pub program: String,
    pub display_command: String,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
    pub env_remove: Vec<String>,
    pub temp_files: Vec<PathBuf>,
    pub proxy_enabled: bool,
    pub shell_family: ShellFamily,
    pub shell_program: String,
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

/// Classifies any shell command or executable path into its command-syntax family.
pub fn detect_shell_family(program: &str) -> ShellFamily {
    let trimmed = program.trim();
    if trimmed.eq_ignore_ascii_case("cmd") {
        return ShellFamily::Cmd;
    }
    if trimmed.eq_ignore_ascii_case("pwsh") || trimmed.eq_ignore_ascii_case("powershell") {
        return ShellFamily::PowerShell;
    }
    if trimmed.eq_ignore_ascii_case("git-bash")
        || trimmed.eq_ignore_ascii_case("bash")
        || trimmed.eq_ignore_ascii_case("zsh")
        || trimmed.eq_ignore_ascii_case("fish")
        || trimmed.eq_ignore_ascii_case("sh")
        || trimmed.eq_ignore_ascii_case("wsl")
    {
        return ShellFamily::Posix;
    }
    let file_name = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed);
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(file_name)
        .to_ascii_lowercase();
    match stem.as_str() {
        "cmd" => ShellFamily::Cmd,
        "pwsh" | "powershell" => ShellFamily::PowerShell,
        "bash" | "zsh" | "fish" | "sh" | "dash" | "wsl" | "ash" | "ksh" => ShellFamily::Posix,
        _ => {
            #[cfg(target_os = "windows")]
            {
                ShellFamily::PowerShell
            }
            #[cfg(not(target_os = "windows"))]
            {
                ShellFamily::Posix
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn find_command_path(program: &str, enriched_path: &str) -> Option<PathBuf> {
    let p = Path::new(program);
    if p.is_absolute() {
        return p.is_file().then(|| p.to_path_buf());
    }
    for dir in env::split_paths(enriched_path) {
        let candidate = dir.join(program);
        if candidate.is_file() {
            return Some(candidate);
        }
        if !program.contains('.') {
            for ext in ["exe", "cmd", "bat"] {
                let with_ext = dir.join(format!("{}.{}", program, ext));
                if with_ext.is_file() {
                    return Some(with_ext);
                }
            }
        }
    }
    None
}

/// Auto-detects interactive terminals actually installed on this machine.
/// On Windows, intentionally keeps only PowerShell (7 / Windows PowerShell) and CMD.
pub fn detect_available_shells(fleet_bin: Option<&Path>) -> Vec<ShellProfile> {
    let mut shells: Vec<ShellProfile> = Vec::new();

    #[cfg(target_os = "windows")]
    {
        let enriched = build_enriched_path(fleet_bin);
        // 1. PowerShell 7+ (pwsh), if installed
        let pwsh = find_command_path("pwsh.exe", &enriched).or_else(|| {
            let p = PathBuf::from(r"C:\Program Files\PowerShell\7\pwsh.exe");
            p.is_file().then_some(p)
        });
        if let Some(p) = pwsh {
            shells.push(ShellProfile {
                id: "pwsh".into(),
                label: "PowerShell 7".into(),
                short: "PWSH".into(),
                program: p.to_string_lossy().to_string(),
                args: vec!["-NoLogo".into()],
                family: "powershell".into(),
            });
        }

        // 2. Windows PowerShell 5.1
        let win_ps = find_command_path("powershell.exe", &enriched).or_else(|| {
            let p = PathBuf::from(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe");
            p.is_file().then_some(p)
        });
        if let Some(p) = win_ps {
            shells.push(ShellProfile {
                id: "powershell".into(),
                label: "PowerShell".into(),
                short: "PS".into(),
                program: p.to_string_lossy().to_string(),
                args: vec!["-NoLogo".into()],
                family: "powershell".into(),
            });
        }

        // 3. Command Prompt (CMD)
        let cmd_exe = find_command_path("cmd.exe", &enriched).or_else(|| {
            let p = PathBuf::from(r"C:\Windows\System32\cmd.exe");
            p.is_file().then_some(p)
        });
        if let Some(p) = cmd_exe {
            shells.push(ShellProfile {
                id: "cmd".into(),
                label: "CMD".into(),
                short: "CMD".into(),
                program: p.to_string_lossy().to_string(),
                args: vec![],
                family: "cmd".into(),
            });
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = fleet_bin;
        let mut seen_ids: Vec<String> = Vec::new();
        let mut push_unix = |path_str: &str| {
            let p = Path::new(path_str);
            if !p.is_file() {
                return;
            }
            let name = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("sh")
                .to_ascii_lowercase();
            if seen_ids.contains(&name) {
                return;
            }
            seen_ids.push(name.clone());
            let (label, short) = match name.as_str() {
                "zsh" => ("Zsh", "ZSH"),
                "bash" => ("Bash", "BASH"),
                "fish" => ("Fish", "FISH"),
                "nu" => ("Nushell", "NU"),
                "sh" => ("POSIX sh", "SH"),
                _ => ("Shell", "SH"),
            };
            shells.push(ShellProfile {
                id: name,
                label: label.into(),
                short: short.into(),
                program: path_str.to_string(),
                args: vec![],
                family: "posix".into(),
            });
        };

        if let Ok(user_shell) = env::var("SHELL") {
            let trimmed = user_shell.trim();
            if !trimmed.is_empty() {
                push_unix(trimmed);
            }
        }
        for cand in [
            "/bin/zsh",
            "/opt/homebrew/bin/zsh",
            "/usr/local/bin/zsh",
            "/bin/bash",
            "/opt/homebrew/bin/bash",
            "/usr/local/bin/bash",
            "/opt/homebrew/bin/fish",
            "/usr/local/bin/fish",
            "/usr/bin/fish",
        ] {
            push_unix(cand);
        }
    }

    shells
}

/// Resolves a shell specification (profile id, executable name, or custom path) against detected shells.
pub fn resolve_shell_profile(spec: Option<&str>, fleet_bin: Option<&Path>) -> ShellProfile {
    let available = detect_available_shells(fleet_bin);
    if let Some(raw) = spec.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(found) = available.iter().find(|p| {
            p.id.eq_ignore_ascii_case(raw)
                || p.program.eq_ignore_ascii_case(raw)
                || Path::new(&p.program)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.eq_ignore_ascii_case(raw))
                    .unwrap_or(false)
        }) {
            return found.clone();
        }
        let fam = detect_shell_family(raw);
        let stem = Path::new(raw)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(raw)
            .to_string();
        let short = match fam {
            ShellFamily::Cmd => "CMD".into(),
            ShellFamily::PowerShell => {
                if stem.eq_ignore_ascii_case("pwsh") {
                    "PWSH".into()
                } else {
                    "PS".into()
                }
            }
            ShellFamily::Posix => stem.to_uppercase().chars().take(4).collect(),
        };
        let args = match fam {
            ShellFamily::PowerShell => vec!["-NoLogo".into()],
            _ => vec![],
        };
        return ShellProfile {
            id: stem.to_ascii_lowercase(),
            label: stem,
            short,
            program: raw.to_string(),
            args,
            family: fam.as_str().into(),
        };
    }

    if let Some(first) = available.into_iter().next() {
        return first;
    }

    #[cfg(target_os = "windows")]
    {
        ShellProfile {
            id: "powershell".into(),
            label: "Windows PowerShell".into(),
            short: "PS".into(),
            program: "powershell.exe".into(),
            args: vec!["-NoLogo".into()],
            family: "powershell".into(),
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let sh = env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
        ShellProfile {
            id: "zsh".into(),
            label: "Shell".into(),
            short: "SH".into(),
            program: sh,
            args: vec![],
            family: "posix".into(),
        }
    }
}

/// Formats a shell-safe in-place command for toggling proxy environment variables inside a live Shell.
pub fn build_proxy_toggle_command(
    shell_family: ShellFamily,
    proxy: &ProxyConfig,
    enable: bool,
) -> String {
    let np = normalized_no_proxy(&proxy.no_proxy);
    let http = proxy.http_proxy.trim();
    let https = proxy.https_proxy.trim();
    let all = proxy.all_proxy.trim();

    match shell_family {
        ShellFamily::PowerShell => {
            if enable {
                format!(
                    "$env:http_proxy='{}'; $env:HTTP_PROXY='{}'; $env:https_proxy='{}'; $env:HTTPS_PROXY='{}'; $env:all_proxy='{}'; $env:ALL_PROXY='{}'; $env:no_proxy='{}'; $env:NO_PROXY='{}'\r",
                    http, http, https, https, all, all, np, np
                )
            } else {
                "Remove-Item Env:http_proxy,Env:HTTP_PROXY,Env:https_proxy,Env:HTTPS_PROXY,Env:all_proxy,Env:ALL_PROXY -ErrorAction SilentlyContinue\r".to_string()
            }
        }
        ShellFamily::Cmd => {
            if enable {
                format!(
                    "set \"http_proxy={}\" & set \"HTTP_PROXY={}\" & set \"https_proxy={}\" & set \"HTTPS_PROXY={}\" & set \"all_proxy={}\" & set \"ALL_PROXY={}\" & set \"no_proxy={}\" & set \"NO_PROXY={}\"\r",
                    http, http, https, https, all, all, np, np
                )
            } else {
                "set \"http_proxy=\" & set \"HTTP_PROXY=\" & set \"https_proxy=\" & set \"HTTPS_PROXY=\" & set \"all_proxy=\" & set \"ALL_PROXY=\"\r".to_string()
            }
        }
        ShellFamily::Posix => {
            if enable {
                format!(
                    "export http_proxy='{}' HTTP_PROXY='{}' https_proxy='{}' HTTPS_PROXY='{}' all_proxy='{}' ALL_PROXY='{}' no_proxy='{}' NO_PROXY='{}'\r",
                    http, http, https, https, all, all, np, np
                )
            } else {
                "unset http_proxy HTTP_PROXY https_proxy HTTPS_PROXY all_proxy ALL_PROXY\r"
                    .to_string()
            }
        }
    }
}

fn quote_posix_arg(s: &str) -> String {
    if !s.is_empty()
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_./:=@".contains(c))
    {
        s.to_string()
    } else {
        format!("'{}'", s.replace('\'', "'\\''"))
    }
}

fn quote_cmd_arg(s: &str) -> String {
    // Safe quoting for cmd.exe / .cmd batch files (escapes % -> %% and wraps in double quotes when needed)
    let escaped = s.replace('%', "%%").replace('"', "\"\"");
    if !escaped.is_empty()
        && escaped
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_./:\\=@".contains(c))
    {
        escaped
    } else {
        format!("\"{}\"", escaped)
    }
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

/// Detects an explicit CLI resume/conversation ID printed in recent terminal lines
/// (e.g. `codex resume <uuid>`, `claude --resume <uuid>`, `agy --resume <id>`).
pub fn extract_cli_resume_id(kind: &AgentKind, lines: &[String]) -> Option<String> {
    let is_valid_id = |s: &str| {
        let len = s.len();
        len >= 6
            && len <= 128
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            && !matches!(
                s.to_ascii_lowercase().as_str(),
                "latest" | "last" | "continue" | "resume" | "help" | "true" | "false"
            )
    };

    let clean_token = |raw: &str| -> String {
        raw.trim_matches(|c: char| {
            matches!(
                c,
                '"' | '\'' | '`' | ',' | '.' | ';' | ')' | '(' | ']' | '[' | '>' | '<'
            )
        })
        .to_string()
    };

    for line in lines.iter().rev().take(60) {
        let tokens: Vec<String> = line.split_whitespace().map(clean_token).collect();
        if tokens.len() < 2 {
            continue;
        }
        match kind {
            AgentKind::Codex => {
                for w in tokens.windows(3) {
                    let b = w[0].to_ascii_lowercase();
                    if (b == "codex" || b == "codex.cmd" || b == "codex.exe")
                        && w[1].eq_ignore_ascii_case("resume")
                        && !w[2].starts_with('-')
                        && is_valid_id(&w[2])
                    {
                        return Some(w[2].clone());
                    }
                }
            }
            AgentKind::Claude => {
                for w in tokens.windows(3) {
                    let b = w[0].to_ascii_lowercase();
                    if (b == "claude" || b == "claude.exe" || b == "claude.cmd")
                        && (w[1] == "--resume" || w[1] == "-r")
                        && !w[2].starts_with('-')
                        && is_valid_id(&w[2])
                    {
                        return Some(w[2].clone());
                    }
                }
            }
            AgentKind::Agy => {
                for w in tokens.windows(3) {
                    let b = w[0].to_ascii_lowercase();
                    if (b == "agy" || b == "agy.exe" || b == "agy.cmd")
                        && (w[1] == "--resume" || w[1] == "-r" || w[1] == "--conversation")
                        && !w[2].starts_with('-')
                        && is_valid_id(&w[2])
                    {
                        return Some(w[2].clone());
                    }
                }
            }
            _ => {}
        }
    }
    None
}

/// Removes any previously injected CLI resume flags/subcommands from `args` so repeated
/// resumes or fresh restarts never duplicate flags.
pub fn strip_resume_args(kind: &AgentKind, args: &[String]) -> Vec<String> {
    let mut out = Vec::with_capacity(args.len());
    let mut i = 0usize;

    // For Codex, `resume` is a leading subcommand: `codex resume [--last | <id>] [options...]`
    if matches!(kind, AgentKind::Codex) && args.first().map(|s| s.as_str()) == Some("resume") {
        i = 1;
        if let Some(next) = args.get(i) {
            if next == "--last" {
                i += 1;
            } else if !next.starts_with('-') {
                // Skip previously injected session ID argument
                i += 1;
            }
        }
    }

    while i < args.len() {
        let cur = args[i].as_str();
        if matches!(cur, "--continue" | "-c" | "--last") {
            i += 1;
            continue;
        }
        if matches!(cur, "--resume" | "-r" | "--conversation") {
            i += 1;
            // Also skip its value token if it does not look like another flag
            if let Some(next) = args.get(i) {
                if !next.starts_with('-') {
                    i += 1;
                }
            }
            continue;
        }
        if cur.starts_with("--resume=") || cur.starts_with("--conversation=") {
            i += 1;
            continue;
        }
        out.push(args[i].clone());
        i += 1;
    }
    out
}

/// Builds the exact native CLI arguments for resuming a session in-place (or starting fresh).
/// Returns `(final_args, human_summary)`.
pub fn build_resume_args(
    kind: &AgentKind,
    orig_args: &[String],
    extra_args: &[String],
    continue_session: bool,
    recent_lines: &[String],
) -> (Vec<String>, Option<String>) {
    let base = strip_resume_args(kind, orig_args);

    // If caller supplied explicit extra_args (e.g. legacy `--continue` or custom resume args),
    // merge cleanly without duplicating base flags.
    if !extra_args.is_empty() {
        let mut merged = if matches!(kind, AgentKind::Codex)
            && extra_args.first().map(|s| s.as_str()) == Some("resume")
        {
            let mut v = extra_args.to_vec();
            for a in base {
                if !v.contains(&a) {
                    v.push(a);
                }
            }
            v
        } else {
            let mut v = base;
            for a in extra_args {
                if !v.contains(a) {
                    v.push(a.clone());
                }
            }
            v
        };
        let label = if extra_args.iter().any(|a| {
            matches!(
                a.as_str(),
                "--continue" | "-c" | "--resume" | "-r" | "resume" | "--conversation"
            )
        }) {
            Some(extra_args.join(" "))
        } else {
            None
        };
        // Avoid accidental empty entries
        merged.retain(|s| !s.is_empty());
        return (merged, label);
    }

    if !continue_session {
        return (base, None);
    }

    let captured_id = extract_cli_resume_id(kind, recent_lines);
    match kind {
        AgentKind::Claude => {
            let mut args = if let Some(ref id) = captured_id {
                vec!["--resume".into(), id.clone()]
            } else {
                vec!["--continue".into()]
            };
            args.extend(base);
            let label = captured_id
                .map(|id| format!("--resume {}", id))
                .unwrap_or_else(|| "--continue".into());
            (args, Some(label))
        }
        AgentKind::Codex => {
            let mut args = if let Some(ref id) = captured_id {
                vec!["resume".into(), id.clone()]
            } else {
                vec!["resume".into(), "--last".into()]
            };
            args.extend(base);
            let label = captured_id
                .map(|id| format!("resume {}", id))
                .unwrap_or_else(|| "resume --last".into());
            (args, Some(label))
        }
        AgentKind::Agy => {
            let mut args = if let Some(ref id) = captured_id {
                vec!["--resume".into(), id.clone()]
            } else {
                vec!["--continue".into()]
            };
            args.extend(base);
            let label = captured_id
                .map(|id| format!("--resume {}", id))
                .unwrap_or_else(|| "--continue".into());
            (args, Some(label))
        }
        _ => (base, None),
    }
}

/// On Windows PowerShell, npm-installed CLIs like `codex` ship both `.ps1` and `.cmd`;
/// when ExecutionPolicy blocks `.ps1`, preferring the `.cmd` / `.exe` avoids script-policy failures.
#[cfg(target_os = "windows")]
fn resolve_powershell_cli_program(program: &str, enriched_path: &str) -> String {
    let p = Path::new(program);
    if p.extension().is_some() {
        return program.to_string();
    }
    for dir in env::split_paths(enriched_path) {
        if dir.join(format!("{}.exe", program)).is_file() {
            return program.to_string();
        }
        let cmd_shim = dir.join(format!("{}.cmd", program));
        if cmd_shim.is_file() {
            return format!("{}.cmd", program);
        }
    }
    program.to_string()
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
    default_shell: Option<&str>,
    ipc_url: &str,
    ipc_token: &str,
    fleet_bin: Option<&Path>,
) -> PreparedCommand {
    let resolved_default_shell = resolve_shell_profile(default_shell, fleet_bin);
    let resolved_shell_for_session = if matches!(kind, AgentKind::Shell) {
        if custom_command.map(str::trim).filter(|s| !s.is_empty()).is_some() {
            resolve_shell_profile(custom_command, fleet_bin)
        } else {
            resolved_default_shell.clone()
        }
    } else {
        resolved_default_shell.clone()
    };

    let program = if matches!(kind, AgentKind::Shell) {
        resolved_shell_for_session.program.clone()
    } else {
        custom_command
            .filter(|c| !c.trim().is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| kind.default_command().to_string())
    };

    let mut args = if matches!(kind, AgentKind::Shell) && user_args.is_empty() {
        resolved_shell_for_session.args.clone()
    } else {
        user_args.to_vec()
    };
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

    // Keep non-Shell CLI sessions wrapped in the user's chosen interactive shell so pressing
    // Ctrl+C or /exit drops cleanly back into their preferred terminal (PowerShell / CMD / Git Bash / zsh),
    // preserving cwd, proxy env, enriched PATH, and `fleet` CLI/env vars.
    let display_command = program.clone();
    let final_program: String;
    let final_args: Vec<String>;
    let shell_family: ShellFamily;
    let shell_program: String;

    if matches!(kind, AgentKind::Shell) {
        shell_family = detect_shell_family(&program);
        shell_program = program.clone();
        #[cfg(target_os = "windows")]
        if shell_family == ShellFamily::Posix
            && !resolved_shell_for_session.id.eq_ignore_ascii_case("wsl")
        {
            // Keep Git Bash in the exact requested working directory and inherit full Windows PATH
            env_map
                .entry("CHERE_INVOKING".into())
                .or_insert_with(|| "1".into());
            env_map
                .entry("MSYS2_PATH_TYPE".into())
                .or_insert_with(|| "inherit".into());
        }
        final_program = program;
        final_args = args;
    } else {
        #[cfg(not(target_os = "windows"))]
        {
            let interactive_shell = if default_shell.map(str::trim).filter(|s| !s.is_empty()).is_some() {
                resolved_default_shell.program.clone()
            } else {
                env::var("SHELL")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "/bin/zsh".to_string())
            };
            shell_family = detect_shell_family(&interactive_shell);
            shell_program = interactive_shell.clone();
            env_map.insert("FLEET_INTERACTIVE_SHELL".into(), interactive_shell);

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
            // If user chose WSL as default shell, fall back to PowerShell for wrapping Windows-host Agent CLIs
            let wrapper_profile = if resolved_default_shell.id.eq_ignore_ascii_case("wsl") {
                resolve_shell_profile(Some("powershell"), fleet_bin)
            } else {
                resolved_default_shell.clone()
            };
            let wrapper_fam = detect_shell_family(&wrapper_profile.program);
            shell_family = wrapper_fam;
            shell_program = wrapper_profile.program.clone();

            match wrapper_fam {
                ShellFamily::Cmd => {
                    // Use a temporary .cmd launcher so cmd.exe /K cleanly executes .cmd/.exe agents
                    // with arbitrary prompt/JSON args without cmd quoting mangling, then drops to interactive CMD.
                    let mut call_parts = vec!["call".to_string(), quote_cmd_arg(&program)];
                    for a in &args {
                        call_parts.push(quote_cmd_arg(a));
                    }
                    let script_path =
                        env::temp_dir().join(format!("agent-fleet-run-{}.cmd", session_id));
                    let script_body = format!("@echo off\r\n{}\r\n", call_parts.join(" "));
                    if fs::write(&script_path, script_body).is_ok() {
                        temp_files.push(script_path.clone());
                        final_program = wrapper_profile.program;
                        final_args = vec![
                            "/K".to_string(),
                            script_path.to_string_lossy().to_string(),
                        ];
                    } else {
                        final_program = wrapper_profile.program;
                        final_args = vec!["/K".to_string(), program];
                    }
                }
                ShellFamily::Posix => {
                    // Git Bash wrapper: stay in exact cwd, inherit enriched Windows PATH,
                    // and exec the exact Git Bash binary ($0) interactively after Ctrl+C / exit.
                    env_map
                        .entry("CHERE_INVOKING".into())
                        .or_insert_with(|| "1".into());
                    env_map
                        .entry("MSYS2_PATH_TYPE".into())
                        .or_insert_with(|| "inherit".into());
                    let bash_bin = wrapper_profile.program;
                    let mut wrapped = vec![
                        "-c".to_string(),
                        r#"trap ':' INT; "$@"; trap - INT; exec "$0" --login -i"#.to_string(),
                        bash_bin.clone(),
                        program,
                    ];
                    wrapped.extend(args);
                    final_program = bash_bin;
                    final_args = wrapped;
                }
                ShellFamily::PowerShell => {
                    let quote_ps = |s: &str| format!("'{}'", s.replace('\'', "''"));
                    let ps_program = resolve_powershell_cli_program(
                        &program,
                        env_map.get("PATH").map(|s| s.as_str()).unwrap_or(""),
                    );
                    let mut cmd_parts = vec!["&".to_string(), quote_ps(&ps_program)];
                    for a in &args {
                        cmd_parts.push(quote_ps(a));
                    }
                    let ps_cmd = cmd_parts.join(" ");

                    final_program = wrapper_profile.program;
                    final_args = vec![
                        "-NoLogo".to_string(),
                        "-NoExit".to_string(),
                        "-Command".to_string(),
                        ps_cmd,
                    ];
                }
            }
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
        shell_family,
        shell_program,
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
    shell_family: ShellFamily,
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

    let cmd_line = match shell_family {
        ShellFamily::Posix => {
            let mut parts = vec![quote_posix_arg(&program)];
            for a in &args {
                parts.push(quote_posix_arg(a));
            }
            parts.join(" ")
        }
        ShellFamily::Cmd => {
            let mut parts = vec![quote_cmd_arg(&program)];
            for a in &args {
                parts.push(quote_cmd_arg(a));
            }
            parts.join(" ")
        }
        ShellFamily::PowerShell => {
            let quote_ps = |s: &str| format!("'{}'", s.replace('\'', "''"));
            let enriched = build_enriched_path(fleet_bin);
            #[cfg(target_os = "windows")]
            let ps_program = resolve_powershell_cli_program(&program, &enriched);
            #[cfg(not(target_os = "windows"))]
            let ps_program = {
                let _ = enriched;
                program.clone()
            };
            let mut parts = vec!["&".to_string(), quote_ps(&ps_program)];
            for a in &args {
                parts.push(quote_ps(a));
            }
            parts.join(" ")
        }
    };

    (cmd_line, program, temp_files)
}
