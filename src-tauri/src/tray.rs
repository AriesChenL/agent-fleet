use crate::config;
use crate::metrics::{
    collect_quick_memory_summary, format_bytes_compact, format_speed_compact, NetworkSpeed,
    NetworkSpeedSampler,
};
use crate::pty_manager::PtyManager;
use crate::quota;
use fleet_core::{
    AgentKind, AgentQuotaProvider, AgentQuotaReport, AppConfig, ProxyCheckResult, ProxyHealth,
    SessionStatus,
};
use parking_lot::RwLock;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::image::Image;
use tauri::menu::{MenuBuilder, MenuItem, PredefinedMenuItem};
#[cfg(not(target_os = "macos"))]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, Wry};
use tokio::sync::Notify;

const TRAY_ID: &str = "agent-fleet-tray";
const ID_TOGGLE_WINDOW: &str = "tray_toggle_window";
const ID_SESSIONS: &str = "tray_sessions";
const ID_NETWORK: &str = "tray_network";
const ID_MEMORY: &str = "tray_memory";
const ID_PROXY: &str = "tray_proxy";
const ID_USAGE_HEADER: &str = "tray_usage_header";
const ID_USAGE_AGY: &str = "tray_usage_agy";
const ID_USAGE_CODEX: &str = "tray_usage_codex";
const ID_USAGE_CLAUDE: &str = "tray_usage_claude";
const ID_REFRESH: &str = "tray_refresh";
const ID_QUIT: &str = "tray_quit";

pub struct TrayDeps {
    pub pty: Arc<PtyManager>,
    pub config: Arc<RwLock<AppConfig>>,
    pub proxy_health: Arc<RwLock<ProxyHealth>>,
    pub proxy_egress: Arc<RwLock<Option<ProxyCheckResult>>>,
    pub quota_cache: Arc<RwLock<Option<AgentQuotaReport>>>,
    pub quitting: Arc<AtomicBool>,
}

struct TrayMenuHandles {
    toggle_window: MenuItem<Wry>,
    sessions: MenuItem<Wry>,
    network: MenuItem<Wry>,
    memory: MenuItem<Wry>,
    proxy: MenuItem<Wry>,
    usage_agy: MenuItem<Wry>,
    usage_codex: MenuItem<Wry>,
    usage_claude: MenuItem<Wry>,
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn hide_main_window(app: &AppHandle) {
    if let Some(win) = app.get_window("main") {
        let _ = win.hide();
    }
    crate::metrics::trim_process_working_set();
}

fn is_main_window_shown(app: &AppHandle) -> bool {
    app.get_window("main")
        .map(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
        .unwrap_or(false)
}

/// Loads the platform-optimized crisp tray icon (keeps macOS app bundle icon.icns untouched).
fn load_tray_icon() -> Image<'static> {
    #[cfg(target_os = "macos")]
    {
        tauri::include_image!("icons/tray-mac.png")
    }
    #[cfg(not(target_os = "macos"))]
    {
        tauri::include_image!("icons/tray-win.png")
    }
}

/// On Windows, also apply the full-bleed (96% fill) crisp icon to the main window & taskbar
/// so both dev mode and installed builds match standard Windows desktop/taskbar icon sizes.
#[cfg(target_os = "windows")]
pub fn apply_windows_window_icon(app: &AppHandle) {
    if let Some(win) = app.get_window("main") {
        let _ = win.set_icon(tauri::include_image!("icons/icon.ico"));
    }
}

#[cfg(not(target_os = "windows"))]
pub fn apply_windows_window_icon(_app: &AppHandle) {}

pub fn setup_tray(app: &AppHandle, deps: TrayDeps) -> tauri::Result<()> {
    apply_windows_window_icon(app);

    let toggle_window = MenuItem::with_id(app, ID_TOGGLE_WINDOW, "隐藏主窗口到托盘", true, None::<&str>)?;
    let sessions = MenuItem::with_id(app, ID_SESSIONS, "会话：读取中…", true, None::<&str>)?;
    let network = MenuItem::with_id(app, ID_NETWORK, "网速：↓ 0 B/s · ↑ 0 B/s", false, None::<&str>)?;
    let memory = MenuItem::with_id(app, ID_MEMORY, "内存：读取中…", false, None::<&str>)?;
    let proxy = MenuItem::with_id(app, ID_PROXY, "代理：检测中…", true, None::<&str>)?;
    let usage_header = MenuItem::with_id(app, ID_USAGE_HEADER, "Agent 用量 (Usage)", false, None::<&str>)?;
    let usage_agy = MenuItem::with_id(app, ID_USAGE_AGY, "  Antigravity：读取中…", true, None::<&str>)?;
    let usage_codex = MenuItem::with_id(app, ID_USAGE_CODEX, "  Codex：读取中…", true, None::<&str>)?;
    let usage_claude = MenuItem::with_id(app, ID_USAGE_CLAUDE, "  Claude Code：读取中…", true, None::<&str>)?;
    let refresh = MenuItem::with_id(app, ID_REFRESH, "立即刷新状态与用量", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, ID_QUIT, "退出 Agent Fleet", true, None::<&str>)?;

    let sep1 = PredefinedMenuItem::separator(app)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let sep3 = PredefinedMenuItem::separator(app)?;

    let menu = MenuBuilder::new(app)
        .item(&toggle_window)
        .item(&sep1)
        .item(&sessions)
        .item(&network)
        .item(&memory)
        .item(&proxy)
        .item(&sep2)
        .item(&usage_header)
        .item(&usage_agy)
        .item(&usage_codex)
        .item(&usage_claude)
        .item(&sep3)
        .item(&refresh)
        .item(&quit)
        .build()?;

    let refresh_notify = Arc::new(Notify::new());
    let force_quota_refresh = Arc::new(AtomicBool::new(false));

    let pty_click = deps.pty.clone();
    let quitting_click = deps.quitting.clone();
    let refresh_notify_click = refresh_notify.clone();
    let force_quota_click = force_quota_refresh.clone();

    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("Agent Fleet")
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(move |app, event| match event.id().as_ref() {
            ID_TOGGLE_WINDOW => {
                if is_main_window_shown(app) {
                    hide_main_window(app);
                } else {
                    show_main_window(app);
                }
            }
            ID_SESSIONS => {
                show_main_window(app);
                let list = pty_click.list_sessions();
                if let Some(att) = list
                    .iter()
                    .find(|s| s.status == SessionStatus::NeedsAttention || s.unread_count > 0)
                {
                    let _ = app.emit("fleet://focus-session", att.id.clone());
                }
            }
            ID_PROXY => {
                show_main_window(app);
                let _ = app.emit("fleet://open-launcher", "proxy");
            }
            ID_USAGE_AGY | ID_USAGE_CODEX | ID_USAGE_CLAUDE => {
                show_main_window(app);
            }
            ID_REFRESH => {
                force_quota_click.store(true, Ordering::Release);
                refresh_notify_click.notify_one();
            }
            ID_QUIT => {
                quitting_click.store(true, Ordering::Release);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            #[cfg(not(target_os = "macos"))]
            match event {
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
                | TrayIconEvent::DoubleClick {
                    button: MouseButton::Left,
                    ..
                } => {
                    show_main_window(tray.app_handle());
                }
                _ => {}
            }
            #[cfg(target_os = "macos")]
            let _ = (tray, event);
        });

    let builder = builder.icon(load_tray_icon());

    let _tray = builder.build(app)?;

    let handles = TrayMenuHandles {
        toggle_window,
        sessions,
        network,
        memory,
        proxy,
        usage_agy,
        usage_codex,
        usage_claude,
    };

    spawn_tray_telemetry_loop(
        app.clone(),
        deps,
        handles,
        refresh_notify,
        force_quota_refresh,
    );

    Ok(())
}

fn spawn_tray_telemetry_loop(
    app: AppHandle,
    deps: TrayDeps,
    handles: TrayMenuHandles,
    refresh_notify: Arc<Notify>,
    force_quota_refresh: Arc<AtomicBool>,
) {
    tauri::async_runtime::spawn(async move {
        let mut net_sampler = NetworkSpeedSampler::new();
        // Prime the network counter immediately so the very next tick yields an accurate delta
        let _ = net_sampler.sample();

        let mut last_mem: Option<(u64, u64, u64, u32)> = None;
        let mut last_mem_at = Instant::now() - Duration::from_secs(60);
        let mut last_quota_attempt = Instant::now() - Duration::from_secs(600);
        let quota_in_flight = Arc::new(AtomicBool::new(false));

        let mut prev_toggle = String::new();
        let mut prev_sessions = String::new();
        let mut prev_net = String::new();
        let mut prev_mem = String::new();
        let mut prev_proxy = String::new();
        let mut prev_agy = String::new();
        let mut prev_codex = String::new();
        let mut prev_claude = String::new();
        let mut prev_tooltip = String::new();

        let mut tick_count: u64 = 0;

        loop {
            if deps.quitting.load(Ordering::Acquire) {
                break;
            }

            let forced = force_quota_refresh.swap(false, Ordering::AcqRel);

            // 1. Window visibility label
            let shown = is_main_window_shown(&app);
            let toggle_text = if shown {
                "隐藏主窗口到托盘".to_string()
            } else {
                "显示主窗口 (Agent Fleet)".to_string()
            };
            update_if_changed(&handles.toggle_window, &mut prev_toggle, toggle_text);

            // 2. Sessions summary
            let sess_list = deps.pty.list_sessions();
            let total_s = sess_list.len();
            let running_s = sess_list
                .iter()
                .filter(|s| matches!(s.status, SessionStatus::Running | SessionStatus::Starting))
                .count();
            let att_s = sess_list
                .iter()
                .filter(|s| s.status == SessionStatus::NeedsAttention || s.unread_count > 0)
                .count();
            let sessions_text = if total_s == 0 {
                "会话：暂无活跃会话".to_string()
            } else if att_s > 0 {
                format!("会话：{} 个 · {} 运行中 · {} 待处理", total_s, running_s, att_s)
            } else if running_s > 0 {
                format!("会话：{} 个 · {} 运行中", total_s, running_s)
            } else {
                format!("会话：{} 个", total_s)
            };
            update_if_changed(&handles.sessions, &mut prev_sessions, sessions_text);

            // 3. Real-time network speed (fast OS counter, ~0.1ms)
            let speed: NetworkSpeed = net_sampler.sample();
            let rx_str = format_speed_compact(speed.rx_bytes_per_sec);
            let tx_str = format_speed_compact(speed.tx_bytes_per_sec);
            let net_text = format!("网速：↓ {} · ↑ {}", rx_str, tx_str);
            update_if_changed(&handles.network, &mut prev_net, net_text);

            // 4. Memory usage (refresh every 6s or immediately on manual refresh)
            if forced || last_mem.is_none() || last_mem_at.elapsed() >= Duration::from_secs(6) {
                let pty_c = deps.pty.clone();
                if let Ok(summary) =
                    tokio::task::spawn_blocking(move || collect_quick_memory_summary(&pty_c)).await
                {
                    last_mem = Some(summary);
                    last_mem_at = Instant::now();
                }
            }
            let (mem_text, mem_short) = match last_mem {
                Some((total, app_rss, agents_rss, _procs)) => {
                    let tot_s = format_bytes_compact(total);
                    let detail = if agents_rss > 0 {
                        format!(
                            "内存：{}（主程序 {} · Agent {}）",
                            tot_s,
                            format_bytes_compact(app_rss),
                            format_bytes_compact(agents_rss)
                        )
                    } else {
                        format!("内存：{}", tot_s)
                    };
                    (detail, tot_s)
                }
                None => ("内存：读取中…".to_string(), "…".to_string()),
            };
            update_if_changed(&handles.memory, &mut prev_mem, mem_text);

            // 5. Proxy status & egress (also re-probe egress on forced refresh)
            if forced {
                let mut pcfg = deps.config.read().proxy.clone();
                let health_ref = deps.proxy_health.clone();
                let egress_ref = deps.proxy_egress.clone();
                let pty_sink = deps.pty.clone();
                tauri::async_runtime::spawn(async move {
                    let probe_cfg = pcfg.clone();
                    if let Ok(health) =
                        tokio::task::spawn_blocking(move || config::probe_proxy_health(&probe_cfg))
                            .await
                    {
                        let alive = health.http_alive || health.socks_alive;
                        *health_ref.write() = health.clone();
                        pty_sink.sink().emit_proxy_health(health);
                        if alive {
                            pcfg.enabled = true;
                            if let Ok(res) =
                                tokio::task::spawn_blocking(move || config::check_proxy(&pcfg))
                                    .await
                            {
                                *egress_ref.write() = Some(res.clone());
                                pty_sink.sink().emit_proxy_egress(res);
                            }
                        }
                    }
                });
            }

            let proxy_cfg = deps.config.read().proxy.clone();
            let health = deps.proxy_health.read().clone();
            let egress = deps.proxy_egress.read().clone();
            let (proxy_text, proxy_short) = format_proxy_line(&proxy_cfg, &health, egress.as_ref());
            update_if_changed(&handles.proxy, &mut prev_proxy, proxy_text);

            // 6. Agent Quota / Usage (warm up shortly after startup, refresh every 3 min or on demand)
            let need_quota = forced
                || (tick_count >= 1
                    && deps.quota_cache.read().is_none()
                    && last_quota_attempt.elapsed() >= Duration::from_secs(30))
                || last_quota_attempt.elapsed() >= Duration::from_secs(180);

            if need_quota && !quota_in_flight.swap(true, Ordering::AcqRel) {
                last_quota_attempt = Instant::now();
                let cfg_for_q = deps.config.read().proxy.clone();
                let cache_for_q = deps.quota_cache.clone();
                let inflight_for_q = quota_in_flight.clone();
                let notify_for_q = refresh_notify.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(report) =
                        tokio::task::spawn_blocking(move || quota::collect_agent_quotas(&cfg_for_q))
                            .await
                    {
                        *cache_for_q.write() = Some(report);
                    }
                    inflight_for_q.store(false, Ordering::Release);
                    notify_for_q.notify_one();
                });
            }

            let quota_snap = deps.quota_cache.read().clone();
            let (agy_line, codex_line, claude_line) = format_quota_lines(quota_snap.as_ref());
            update_if_changed(&handles.usage_agy, &mut prev_agy, agy_line);
            update_if_changed(&handles.usage_codex, &mut prev_codex, codex_line);
            update_if_changed(&handles.usage_claude, &mut prev_claude, claude_line);

            // 7. Compact hover tooltip (strictly under Windows 127-char limit)
            let tooltip = if att_s > 0 {
                format!(
                    "Agent Fleet · {} 会话 ({} 待处理)\n网速 ↓ {} ↑ {}\n内存 {} · 代理 {}",
                    total_s, att_s, rx_str, tx_str, mem_short, proxy_short
                )
            } else {
                format!(
                    "Agent Fleet · {} 会话\n网速 ↓ {} ↑ {}\n内存 {} · 代理 {}",
                    total_s, rx_str, tx_str, mem_short, proxy_short
                )
            };
            if tooltip != prev_tooltip {
                if let Some(tray) = app.tray_by_id(TRAY_ID) {
                    let _ = tray.set_tooltip(Some(&tooltip));
                }
                prev_tooltip = tooltip;
            }

            tick_count = tick_count.wrapping_add(1);

            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(2)) => {}
                _ = refresh_notify.notified() => {}
            }
        }
    });
}

fn update_if_changed(item: &MenuItem<Wry>, prev: &mut String, next: String) {
    if *prev != next {
        let _ = item.set_text(&next);
        *prev = next;
    }
}

fn format_proxy_line(
    cfg: &fleet_core::ProxyConfig,
    health: &ProxyHealth,
    egress: Option<&ProxyCheckResult>,
) -> (String, String) {
    let configured = !cfg.http_proxy.trim().is_empty()
        || !cfg.https_proxy.trim().is_empty()
        || !cfg.all_proxy.trim().is_empty();
    if !configured {
        return ("代理：未配置（点击设置）".into(), "未配置".into());
    }

    let alive = health.http_alive || health.socks_alive;
    let port_label = health
        .http_addr
        .as_deref()
        .or(health.socks_addr.as_deref())
        .unwrap_or("");

    if !alive {
        let text = if port_label.is_empty() {
            "代理：端口离线（点击配置）".to_string()
        } else {
            format!("代理：离线 ({})", port_label)
        };
        return (text, "离线".into());
    }

    if let Some(eg) = egress {
        if eg.ok {
            let loc = eg.country.as_deref().unwrap_or("");
            let ip = eg.ip.as_deref().unwrap_or("");
            let lat = if eg.latency_ms > 0 {
                format!(" {}ms", eg.latency_ms)
            } else {
                String::new()
            };
            let detail = match (loc.is_empty(), ip.is_empty()) {
                (false, false) => format!("{} {}{}", loc, ip, lat),
                (false, true) => format!("{}{}", loc, lat),
                (true, false) => format!("{}{}", ip, lat),
                (true, true) => format!("在线{}", lat),
            };
            let short = if !loc.is_empty() {
                format!("在线 ({})", loc)
            } else {
                "在线".to_string()
            };
            return (format!("代理：在线 · {}", detail), short);
        }
    }

    let text = if port_label.is_empty() {
        "代理：在线".to_string()
    } else {
        format!("代理：在线 ({})", port_label)
    };
    (text, "在线".into())
}

fn format_tokens_compact(n: u64) -> String {
    if n >= 1_000_000_000 {
        format!("{:.1}B", n as f64 / 1_000_000_000.0)
    } else if n >= 1_000_000 {
        format!("{:.1}M", n as f64 / 1_000_000.0)
    } else if n >= 1_000 {
        format!("{:.1}K", n as f64 / 1_000.0)
    } else {
        n.to_string()
    }
}

fn format_provider_line(label: &str, provider: Option<&AgentQuotaProvider>) -> String {
    let Some(p) = provider else {
        return format!("  {}：读取中…", label);
    };

    if !p.available {
        return format!("  {}：未检测到", label);
    }

    if p.status == "error" {
        return format!("  {}：查询失败（点刷新重试）", label);
    }

    let mut parts: Vec<String> = Vec::new();

    // Quota percentage windows (e.g. Antigravity 5h/weekly, Codex 5h/7d)
    for w in p.windows.iter().take(2) {
        if let Some(rem) = w.remaining_percent {
            let short_lbl = w
                .label
                .replace("5 小时额度", "5h")
                .replace("周额度 (7 天)", "周")
                .replace("周额度", "周")
                .replace(" · ", " ");
            parts.push(format!("{} 剩 {:.0}%", short_lbl, rem));
        }
    }

    // Token usage summary (Codex & Claude Code)
    if let Some(u) = p.usage.as_ref() {
        if u.today_tokens > 0 {
            let mut s = format!("今日 {}", format_tokens_compact(u.today_tokens));
            if let Some(usd) = u.estimated_today_usd {
                if usd >= 0.01 {
                    s.push_str(&format!(" (~${:.2})", usd));
                }
            }
            parts.push(s);
            if parts.len() < 2 && u.window_5h_tokens > 0 {
                parts.push(format!("5h {}", format_tokens_compact(u.window_5h_tokens)));
            }
        } else if u.week_tokens > 0 {
            parts.push(format!("今日 0 · 7d {}", format_tokens_compact(u.week_tokens)));
        } else if parts.is_empty() {
            parts.push("今日暂无消耗".to_string());
        }
    }

    if parts.is_empty() {
        format!("  {}：正常", label)
    } else {
        format!("  {}：{}", label, parts.join(" · "))
    }
}

fn format_quota_lines(report: Option<&AgentQuotaReport>) -> (String, String, String) {
    let Some(rep) = report else {
        return (
            "  Antigravity：读取中…".into(),
            "  Codex：读取中…".into(),
            "  Claude Code：读取中…".into(),
        );
    };

    let agy = rep.providers.iter().find(|p| p.kind == AgentKind::Agy);
    let codex = rep.providers.iter().find(|p| p.kind == AgentKind::Codex);
    let claude = rep.providers.iter().find(|p| p.kind == AgentKind::Claude);

    (
        format_provider_line("Antigravity", agy),
        format_provider_line("Codex", codex),
        format_provider_line("Claude Code", claude),
    )
}
