use chrono::Utc;
use fleet_core::{
    AgentKind, AgentPreset, AppConfig, DetectedProxy, FleetMemberTemplate, FleetTemplate,
    ProxyCheckResult, ProxyConfig, ProxyHealth, WorkspaceSnapshot,
};
use std::collections::HashMap;
use std::fs;
use std::net::{TcpStream, ToSocketAddrs};
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

pub fn config_dir() -> PathBuf {
    let base = dirs::config_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."));
    base.join("agent-fleet")
}

pub fn config_file_path() -> PathBuf {
    config_dir().join("config.json")
}

pub fn workspace_state_path() -> PathBuf {
    config_dir().join("workspace-state.json")
}

pub fn default_browser_data_dir() -> PathBuf {
    config_dir().join("browser-profiles").join("default")
}

pub fn expand_path_tilde(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        return dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    }
    if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest);
        }
    }
    PathBuf::from(trimmed)
}

pub fn effective_browser_data_dir(cfg: &AppConfig) -> PathBuf {
    match cfg
        .browser_data_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(custom) => expand_path_tilde(custom),
        None => default_browser_data_dir(),
    }
}

pub fn open_directory_in_os(path: &str) -> anyhow::Result<()> {
    let resolved = expand_path_tilde(path);
    if !resolved.exists() {
        let _ = fs::create_dir_all(&resolved);
    }
    let target = resolved.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer.exe").arg(&target).spawn()?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg(&target).spawn()?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open").arg(&target).spawn()?;
    }
    Ok(())
}

pub fn dir_size_bytes(path: &std::path::Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.file_type().is_symlink() {
        return 0;
    }
    if meta.is_file() {
        return meta.len();
    }
    let mut total = 0u64;
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            total = total.saturating_add(dir_size_bytes(&entry.path()));
        }
    }
    total
}

pub fn load_workspace_snapshot() -> WorkspaceSnapshot {
    let path = workspace_state_path();
    if let Ok(content) = fs::read_to_string(&path) {
        if let Ok(snap) = serde_json::from_str::<WorkspaceSnapshot>(&content) {
            return snap;
        }
    }
    WorkspaceSnapshot::default()
}

/// Atomically persists the current workspace sessions, terminal scrollback tails, layout, and recent messages.
pub fn save_workspace_snapshot(snap: &WorkspaceSnapshot) -> anyhow::Result<()> {
    let path = workspace_state_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_string(snap)?;
    fs::write(&tmp, json)?;
    fs::rename(&tmp, &path)?;
    Ok(())
}

pub fn default_home_dir() -> String {
    dirs::home_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| ".".to_string())
}

pub fn default_config() -> AppConfig {
    let cwd = default_home_dir();

    let presets = vec![
        AgentPreset {
            id: "claude".into(),
            label: "Claude Code".into(),
            kind: AgentKind::Claude,
            command: "claude".into(),
            args: vec![],
            role: "".into(),
            default_cwd: None,
            env: HashMap::new(),
            inject_comms: true,
            use_proxy: false,
        },
        AgentPreset {
            id: "codex".into(),
            label: "Codex".into(),
            kind: AgentKind::Codex,
            command: "codex".into(),
            args: vec![],
            role: "".into(),
            default_cwd: None,
            env: HashMap::new(),
            inject_comms: true,
            use_proxy: false,
        },
        AgentPreset {
            id: "agy".into(),
            label: "Antigravity".into(),
            kind: AgentKind::Agy,
            command: "agy".into(),
            args: vec![],
            role: "".into(),
            default_cwd: None,
            env: HashMap::new(),
            inject_comms: true,
            use_proxy: false,
        },
        AgentPreset {
            id: "shell".into(),
            label: "普通 Shell".into(),
            kind: AgentKind::Shell,
            command: AgentKind::Shell.default_command().into(),
            args: vec![],
            role: "".into(),
            default_cwd: None,
            env: HashMap::new(),
            inject_comms: true,
            use_proxy: false,
        },
    ];

    let fleets = vec![
        FleetTemplate {
            id: "pair-dev-review".into(),
            name: "开发 + 审查双编队".into(),
            description: "一键拉起 Claude 负责实现 + Codex 负责 Review，双方可直接用原生能力互发消息。".into(),
            workspace: "Default".into(),
            layout: "split2".into(),
            members: vec![
                FleetMemberTemplate {
                    name: "dev-claude".into(),
                    role: "主力实现".into(),
                    kind: AgentKind::Claude,
                    command: None,
                    args: vec![],
                    cwd: cwd.clone(),
                    env: HashMap::new(),
                    inject_comms: true,
                    initial_prompt: None,
                },
                FleetMemberTemplate {
                    name: "review-codex".into(),
                    role: "代码审查".into(),
                    kind: AgentKind::Codex,
                    command: None,
                    args: vec![],
                    cwd: cwd.clone(),
                    env: HashMap::new(),
                    inject_comms: true,
                    initial_prompt: None,
                },
            ],
        },
        FleetTemplate {
            id: "fullstack-trio".into(),
            name: "全栈三人编队".into(),
            description: "后端 Claude + 前端 Claude + Antigravity 联调测试，分屏或四屏随时切换协作。".into(),
            workspace: "Fullstack".into(),
            layout: "grid4".into(),
            members: vec![
                FleetMemberTemplate {
                    name: "backend-claude".into(),
                    role: "后端开发".into(),
                    kind: AgentKind::Claude,
                    command: None,
                    args: vec![],
                    cwd: cwd.clone(),
                    env: HashMap::new(),
                    inject_comms: true,
                    initial_prompt: None,
                },
                FleetMemberTemplate {
                    name: "frontend-claude".into(),
                    role: "前端开发".into(),
                    kind: AgentKind::Claude,
                    command: None,
                    args: vec![],
                    cwd: cwd.clone(),
                    env: HashMap::new(),
                    inject_comms: true,
                    initial_prompt: None,
                },
                FleetMemberTemplate {
                    name: "ops-agy".into(),
                    role: "联调与测试".into(),
                    kind: AgentKind::Agy,
                    command: None,
                    args: vec![],
                    cwd,
                    env: HashMap::new(),
                    inject_comms: true,
                    initial_prompt: None,
                },
            ],
        },
    ];

    AppConfig {
        presets,
        fleets,
        groups: vec!["Default".into()],
        default_cwd: default_home_dir(),
        default_shell: None,
        font_size: 13,
        font_family: "\"JetBrains Mono\", \"Microsoft YaHei UI\", \"PingFang SC\", ui-monospace, Menlo, Consolas, monospace".into(),
        line_height: 1.28,
        proxy: ProxyConfig::default(),
        browser_data_dir: None,
        browser_use_proxy: false,
    }
}

/// Ensures loopback addresses are always present in NO_PROXY so local IPC & dev servers never break.
pub fn normalized_no_proxy(no_proxy: &str) -> String {
    let mut parts: Vec<String> = no_proxy
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    for required in ["127.0.0.1", "localhost", "::1"] {
        if !parts.iter().any(|p| p.eq_ignore_ascii_case(required)) {
            parts.push(required.to_string());
        }
    }
    parts.join(",")
}

/// Extracts `host:port` from a proxy URL like `http://127.0.0.1:7001` or `socks5://127.0.0.1:7002`.
fn parse_host_port(proxy_url: &str) -> Option<String> {
    let trimmed = proxy_url.trim();
    if trimmed.is_empty() {
        return None;
    }
    let without_scheme = trimmed
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(trimmed);
    let authority = without_scheme.split('/').next().unwrap_or(without_scheme);
    let host_port = authority
        .rsplit_once('@')
        .map(|(_, hp)| hp)
        .unwrap_or(authority);
    if host_port.contains(':') {
        Some(host_port.to_string())
    } else {
        None
    }
}

fn probe_tcp_alive(host_port: &str, timeout_ms: u64) -> bool {
    if let Ok(mut addrs) = host_port.to_socket_addrs() {
        if let Some(addr) = addrs.next() {
            return TcpStream::connect_timeout(&addr, Duration::from_millis(timeout_ms)).is_ok();
        }
    }
    false
}

/// Auto-detects the user's local proxy configuration cleanly across platforms:
/// 1. OS system proxy (`scutil --proxy` on macOS, Internet Settings registry on Windows)
/// 2. Inherited shell environment (`http_proxy` / `https_proxy` / `all_proxy`)
/// 3. Fast loopback TCP probe of well-known local proxy clients (Clash, Clash Verge, Surge, V2Ray, etc.)
pub fn detect_local_proxy() -> DetectedProxy {
    // 1. OS System Proxy
    if let Some(sys) = detect_os_system_proxy() {
        return sys;
    }

    // 2. Environment variables
    let env_http = std::env::var("http_proxy")
        .or_else(|_| std::env::var("HTTP_PROXY"))
        .unwrap_or_default()
        .trim()
        .to_string();
    let env_https = std::env::var("https_proxy")
        .or_else(|_| std::env::var("HTTPS_PROXY"))
        .unwrap_or_default()
        .trim()
        .to_string();
    let env_all = std::env::var("all_proxy")
        .or_else(|_| std::env::var("ALL_PROXY"))
        .unwrap_or_default()
        .trim()
        .to_string();
    if !env_http.is_empty() || !env_https.is_empty() || !env_all.is_empty() {
        let http = if !env_http.is_empty() {
            env_http.clone()
        } else {
            env_https.clone()
        };
        let https = if !env_https.is_empty() {
            env_https
        } else {
            http.clone()
        };
        return DetectedProxy {
            found: true,
            source: "环境变量".into(),
            http_proxy: http,
            https_proxy: https,
            all_proxy: env_all,
        };
    }

    // 3. Fast loopback TCP probe of common local proxy clients (120ms timeout each)
    let candidates: &[(u16, u16, &str)] = &[
        (7897, 7897, "Clash Verge / Mihomo (7897)"),
        (7890, 7890, "Clash (7890)"),
        (6152, 6153, "Surge (6152/6153)"),
        (10809, 10808, "V2Ray / v2rayN (10809/10808)"),
        (1087, 1086, "Shadowsocks (1087/1086)"),
        (7001, 7002, "本机代理 (7001/7002)"),
        (2080, 2080, "Sing-box / Nekoray (2080)"),
    ];
    for &(http_port, socks_port, label) in candidates {
        let http_ok = probe_tcp_alive(&format!("127.0.0.1:{http_port}"), 120);
        let socks_ok = if socks_port == http_port {
            http_ok
        } else {
            probe_tcp_alive(&format!("127.0.0.1:{socks_port}"), 120)
        };
        if http_ok || socks_ok {
            let http_url = if http_ok {
                format!("http://127.0.0.1:{http_port}")
            } else {
                String::new()
            };
            let socks_url = if socks_ok {
                format!("socks5://127.0.0.1:{socks_port}")
            } else {
                String::new()
            };
            return DetectedProxy {
                found: true,
                source: label.into(),
                http_proxy: http_url.clone(),
                https_proxy: http_url,
                all_proxy: socks_url,
            };
        }
    }

    DetectedProxy {
        found: false,
        source: "未检测到运行中的本机代理".into(),
        http_proxy: String::new(),
        https_proxy: String::new(),
        all_proxy: String::new(),
    }
}

#[cfg(target_os = "macos")]
fn detect_os_system_proxy() -> Option<DetectedProxy> {
    let output = Command::new("scutil").arg("--proxy").output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    parse_macos_scutil_proxy(&text)
}

#[cfg(any(target_os = "macos", test))]
pub(crate) fn parse_macos_scutil_proxy(text: &str) -> Option<DetectedProxy> {
    let mut kv: HashMap<String, String> = HashMap::new();
    for line in text.lines() {
        if let Some((k, v)) = line.split_once(':') {
            kv.insert(k.trim().to_string(), v.trim().to_string());
        }
    }

    let get_bool = |k: &str| kv.get(k).map(|v| v == "1").unwrap_or(false);
    let make_url = |scheme: &str, host_k: &str, port_k: &str| -> String {
        let host = kv.get(host_k).map(|s| s.as_str()).unwrap_or("");
        let port = kv.get(port_k).map(|s| s.as_str()).unwrap_or("");
        if !host.is_empty() && !port.is_empty() && port != "0" {
            format!("{}://{}:{}", scheme, host, port)
        } else {
            String::new()
        }
    };

    let http_proxy = if get_bool("HTTPEnable") {
        make_url("http", "HTTPProxy", "HTTPPort")
    } else {
        String::new()
    };
    let https_proxy = if get_bool("HTTPSEnable") {
        make_url("http", "HTTPSProxy", "HTTPSPort")
    } else {
        http_proxy.clone()
    };
    let all_proxy = if get_bool("SOCKSEnable") {
        make_url("socks5", "SOCKSProxy", "SOCKSPort")
    } else {
        String::new()
    };

    if http_proxy.is_empty() && https_proxy.is_empty() && all_proxy.is_empty() {
        return None;
    }
    Some(DetectedProxy {
        found: true,
        source: "macOS 系统代理".into(),
        http_proxy: if http_proxy.is_empty() {
            https_proxy.clone()
        } else {
            http_proxy
        },
        https_proxy,
        all_proxy,
    })
}

#[cfg(target_os = "windows")]
fn detect_os_system_proxy() -> Option<DetectedProxy> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let output = Command::new("reg")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    parse_windows_reg_proxy(&text)
}

#[cfg(any(target_os = "windows", test))]
pub(crate) fn parse_windows_reg_proxy(text: &str) -> Option<DetectedProxy> {
    let mut enabled = false;
    let mut server = String::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("ProxyEnable") && trimmed.ends_with("0x1") {
            enabled = true;
        } else if trimmed.starts_with("ProxyServer") {
            if let Some(val) = trimmed.split_whitespace().last() {
                server = val.to_string();
            }
        }
    }
    if !enabled || server.is_empty() {
        return None;
    }

    let mut http_proxy = String::new();
    let mut https_proxy = String::new();
    let mut all_proxy = String::new();

    if server.contains('=') {
        for part in server.split(';') {
            if let Some((proto, addr)) = part.split_once('=') {
                let addr = addr.trim();
                match proto.trim().to_lowercase().as_str() {
                    "http" => http_proxy = format!("http://{addr}"),
                    "https" => https_proxy = format!("http://{addr}"),
                    "socks" | "socks5" => all_proxy = format!("socks5://{addr}"),
                    _ => {}
                }
            }
        }
    } else {
        let url = if server.contains("://") {
            server
        } else {
            format!("http://{server}")
        };
        http_proxy = url.clone();
        https_proxy = url;
    }

    if http_proxy.is_empty() && https_proxy.is_empty() && all_proxy.is_empty() {
        return None;
    }
    let final_http = if http_proxy.is_empty() {
        https_proxy.clone()
    } else {
        http_proxy.clone()
    };
    let final_https = if https_proxy.is_empty() {
        http_proxy
    } else {
        https_proxy
    };
    Some(DetectedProxy {
        found: true,
        source: "Windows 系统代理".into(),
        http_proxy: final_http,
        https_proxy: final_https,
        all_proxy,
    })
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn detect_os_system_proxy() -> Option<DetectedProxy> {
    None
}

/// Fast local TCP port reachability probe for real-time proxy status awareness (zero external traffic).
pub fn probe_proxy_health(cfg: &ProxyConfig) -> ProxyHealth {
    let http_addr = if !cfg.https_proxy.trim().is_empty() {
        parse_host_port(&cfg.https_proxy)
    } else {
        parse_host_port(&cfg.http_proxy)
    };
    let socks_addr = parse_host_port(&cfg.all_proxy);

    let http_alive = http_addr
        .as_deref()
        .map(|hp| probe_tcp_alive(hp, 250))
        .unwrap_or(false);
    let socks_alive = socks_addr
        .as_deref()
        .map(|hp| probe_tcp_alive(hp, 250))
        .unwrap_or(false);

    ProxyHealth {
        http_addr,
        http_alive,
        socks_addr,
        socks_alive,
        checked_at: Utc::now().timestamp_millis(),
    }
}

/// Built-in cross-platform `proxycheck`: probes local proxy reachability first, then queries
/// public egress IP & geo info (defaults to https://ipinfo.io/json) using the configured proxy.
pub fn check_proxy(cfg: &ProxyConfig) -> ProxyCheckResult {
    let started = Instant::now();
    let checked_at = Utc::now().timestamp_millis();

    // Fast TCP reachability pre-check for local proxy ports when proxy is enabled
    if cfg.enabled {
        let probe_target = if !cfg.https_proxy.trim().is_empty() {
            parse_host_port(&cfg.https_proxy)
        } else if !cfg.http_proxy.trim().is_empty() {
            parse_host_port(&cfg.http_proxy)
        } else {
            parse_host_port(&cfg.all_proxy)
        };

        if let Some(host_port) = probe_target {
            if let Ok(mut addrs) = host_port.to_socket_addrs() {
                if let Some(addr) = addrs.next() {
                    if TcpStream::connect_timeout(&addr, Duration::from_millis(900)).is_err() {
                        return ProxyCheckResult {
                            ok: false,
                            proxy_enabled: true,
                            ip: None,
                            city: None,
                            region: None,
                            country: None,
                            org: None,
                            timezone: None,
                            latency_ms: started.elapsed().as_millis() as u64,
                            raw_json: None,
                            error: Some(format!(
                                "代理端口 {} 无法连接，请确认代理客户端已启动。",
                                host_port
                            )),
                            checked_at,
                        };
                    }
                }
            }
        }
    }

    let check_url = if cfg.check_url.trim().is_empty() {
        "https://ipinfo.io/json"
    } else {
        cfg.check_url.trim()
    };

    #[cfg(target_os = "windows")]
    let curl_bin = "curl.exe";
    #[cfg(not(target_os = "windows"))]
    let curl_bin = "curl";

    let mut cmd = Command::new(curl_bin);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd.args(["--fail", "--silent", "--show-error", "--max-time", "10", check_url]);

    // Clear inherited proxy vars first for deterministic testing
    for k in [
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "no_proxy",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "NO_PROXY",
    ] {
        cmd.env_remove(k);
    }

    if cfg.enabled {
        let np = normalized_no_proxy(&cfg.no_proxy);
        if !cfg.http_proxy.trim().is_empty() {
            cmd.env("http_proxy", cfg.http_proxy.trim());
            cmd.env("HTTP_PROXY", cfg.http_proxy.trim());
        }
        if !cfg.https_proxy.trim().is_empty() {
            cmd.env("https_proxy", cfg.https_proxy.trim());
            cmd.env("HTTPS_PROXY", cfg.https_proxy.trim());
        }
        if !cfg.all_proxy.trim().is_empty() {
            cmd.env("all_proxy", cfg.all_proxy.trim());
            cmd.env("ALL_PROXY", cfg.all_proxy.trim());
        }
        cmd.env("no_proxy", &np);
        cmd.env("NO_PROXY", &np);
    }

    let output = match cmd.output() {
        Ok(o) => o,
        Err(e) => {
            return ProxyCheckResult {
                ok: false,
                proxy_enabled: cfg.enabled,
                ip: None,
                city: None,
                region: None,
                country: None,
                org: None,
                timezone: None,
                latency_ms: started.elapsed().as_millis() as u64,
                raw_json: None,
                error: Some(format!("无法执行 curl 检测出口 IP: {}", e)),
                checked_at,
            };
        }
    };

    let latency_ms = started.elapsed().as_millis() as u64;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return ProxyCheckResult {
            ok: false,
            proxy_enabled: cfg.enabled,
            ip: None,
            city: None,
            region: None,
            country: None,
            org: None,
            timezone: None,
            latency_ms,
            raw_json: None,
            error: Some(if stderr.is_empty() {
                "查询出口 IP 失败，请检查代理服务或网络连接。".into()
            } else {
                stderr
            }),
            checked_at,
        };
    }

    let body = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let parsed: Option<serde_json::Value> = serde_json::from_str(&body).ok();
    let str_field = |k: &str| {
        parsed
            .as_ref()
            .and_then(|v| v.get(k))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
    };

    ProxyCheckResult {
        ok: true,
        proxy_enabled: cfg.enabled,
        ip: str_field("ip"),
        city: str_field("city"),
        region: str_field("region"),
        country: str_field("country"),
        org: str_field("org"),
        timezone: str_field("timezone"),
        latency_ms,
        raw_json: Some(body),
        error: None,
        checked_at,
    }
}

pub fn load_config() -> AppConfig {
    let path = config_file_path();
    if let Ok(content) = fs::read_to_string(&path) {
        if let Ok(mut cfg) = serde_json::from_str::<AppConfig>(&content) {
            // Migrate old v0.1.0 default preset list (which included gemini/claude-auto) cleanly
            let has_old_defaults = cfg.presets.iter().any(|p| {
                p.id == "gemini"
                    || p.id == "claude-auto"
                    || p.label == "Native Shell"
                    || p.label == "反重力"
            });
            if has_old_defaults {
                let mut migrated = default_config().presets;
                for p in cfg.presets {
                    if !matches!(
                        p.id.as_str(),
                        "claude" | "claude-auto" | "codex" | "agy" | "gemini" | "shell"
                    ) {
                        migrated.push(p);
                    }
                }
                cfg.presets = migrated;
                let _ = save_config(&cfg);
            }
            return cfg;
        }
    }
    let mut cfg = default_config();
    // On first launch (no existing config.json), opportunistically detect local system/client proxy
    let detected = detect_local_proxy();
    if detected.found {
        cfg.proxy.http_proxy = detected.http_proxy;
        cfg.proxy.https_proxy = detected.https_proxy;
        cfg.proxy.all_proxy = detected.all_proxy;
    }
    let _ = save_config(&cfg);
    cfg
}

pub fn save_config(cfg: &AppConfig) -> anyhow::Result<()> {
    let path = config_file_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(cfg)?;
    fs::write(&path, json)?;
    Ok(())
}
