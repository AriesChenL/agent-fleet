pub mod broker;
pub mod browser_manager;
pub mod cdp;
pub mod commands;
pub mod config;
pub mod launcher;
pub mod metrics;
pub mod pty_manager;
pub mod quota;
pub mod tray;

use broker::{start_ipc_server, MessageBroker};
use browser_manager::BrowserManager;
use commands::AppState;
use fleet_core::{
    AgentMessage, AppConfig, ProxyCheckResult, ProxyHealth, SessionInfo, WorkspaceSnapshot,
};
use parking_lot::RwLock;
use pty_manager::{EventSink, PtyDataEvent, PtyManager};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};
use uuid::Uuid;

struct TauriEventSink {
    app: AppHandle,
}

impl EventSink for TauriEventSink {
    fn emit_pty_data(&self, event: PtyDataEvent) {
        let _ = self.app.emit("fleet://pty-data", event);
    }

    fn emit_session_update(&self, session: SessionInfo) {
        let _ = self.app.emit("fleet://session-update", session);
    }

    fn emit_session_removed(&self, session_id: String) {
        let _ = self.app.emit("fleet://session-removed", session_id);
    }

    fn emit_message(&self, msg: AgentMessage) {
        let _ = self.app.emit("fleet://message", msg);
    }

    fn emit_proxy_health(&self, health: ProxyHealth) {
        let _ = self.app.emit("fleet://proxy-health", health);
    }

    fn emit_proxy_egress(&self, result: ProxyCheckResult) {
        let _ = self.app.emit("fleet://proxy-egress", result);
    }

    fn emit_config_update(&self, config: AppConfig) {
        let _ = self.app.emit("fleet://config-update", config);
    }

    fn emit_focus_session(&self, session_id: String) {
        let _ = self.app.emit("fleet://focus-session", session_id);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let sink: Arc<dyn EventSink> = Arc::new(TauriEventSink { app: handle.clone() });
            let token = Uuid::new_v4().to_string();
            let fleet_bin = launcher::resolve_fleet_cli_path();

            let cfg = Arc::new(RwLock::new(config::load_config()));
            let initial_health = fleet_core::ProxyHealth {
                http_addr: None,
                http_alive: false,
                socks_addr: None,
                socks_alive: false,
                checked_at: 0,
            };
            let proxy_health = Arc::new(RwLock::new(initial_health));
            let proxy_egress = Arc::new(RwLock::new(None));
            let quota_cache = Arc::new(RwLock::new(None));
            let pty = Arc::new(PtyManager::new(token, fleet_bin, cfg.clone(), sink.clone()));
            let broker = Arc::new(MessageBroker::new(pty.clone()));
            let browser = Arc::new(BrowserManager::new(cfg.clone()));
            browser.set_app_handle(handle.clone());
            let quitting = Arc::new(AtomicBool::new(false));

            // Restore previously saved workspace sessions, colored scrollback, layout, and recent messages
            let restored_snap = config::load_workspace_snapshot();
            let ui_layout = Arc::new(RwLock::new(restored_snap.ui.clone()));
            if !restored_snap.sessions.is_empty() {
                pty.restore_from_snapshots(restored_snap.sessions);
            }
            if !restored_snap.messages.is_empty() {
                broker.restore_messages(restored_snap.messages);
            }

            // Start the local IPC HTTP broker on loopback
            let pty_ipc = pty.clone();
            let broker_ipc = broker.clone();
            let browser_ipc = browser.clone();
            let cfg_ipc = cfg.clone();
            let ph_ipc = proxy_health.clone();
            let pe_ipc = proxy_egress.clone();
            tauri::async_runtime::block_on(async move {
                if let Err(e) =
                    start_ipc_server(pty_ipc, broker_ipc, browser_ipc, cfg_ipc, ph_ipc, pe_ipc).await
                {
                    eprintln!("[agent-fleet] failed to start IPC server: {e:#}");
                }
            });

            // Background status & attention watchdog (500ms tick, offloaded from async worker)
            let pty_watch = pty.clone();
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(Duration::from_millis(500));
                loop {
                    interval.tick().await;
                    let pty_inner = pty_watch.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        pty_inner.tick_status_watchdog();
                    })
                    .await;
                }
            });

            // Background real-time local proxy health watcher (4s local TCP probe, zero external spam).
            // Automatically runs one egress IP check when local proxy ports transition offline -> online.
            let cfg_proxy = cfg.clone();
            let health_state = proxy_health.clone();
            let egress_state = proxy_egress.clone();
            let sink_proxy = sink.clone();
            tauri::async_runtime::spawn(async move {
                let mut prev_any_alive: Option<bool> = None;
                let mut prev_addrs: Option<(Option<String>, Option<String>)> = None;
                let mut interval = tokio::time::interval(Duration::from_secs(4));
                loop {
                    interval.tick().await;
                    let proxy_cfg = cfg_proxy.read().proxy.clone();
                    let probe_cfg = proxy_cfg.clone();
                    let Ok(health) =
                        tokio::task::spawn_blocking(move || config::probe_proxy_health(&probe_cfg))
                            .await
                    else {
                        continue;
                    };

                    let any_alive = health.http_alive || health.socks_alive;
                    let cur_addrs = (health.http_addr.clone(), health.socks_addr.clone());
                    let prev_health = health_state.read().clone();
                    let changed = prev_health.http_alive != health.http_alive
                        || prev_health.socks_alive != health.socks_alive
                        || prev_health.http_addr != health.http_addr
                        || prev_health.socks_addr != health.socks_addr;

                    *health_state.write() = health.clone();
                    if changed || prev_any_alive.is_none() {
                        sink_proxy.emit_proxy_health(health.clone());
                    }

                    // Trigger egress check when proxy comes online for the first time or ports changed
                    let became_online = any_alive
                        && (prev_any_alive != Some(true) || prev_addrs.as_ref() != Some(&cur_addrs));
                    if became_online {
                        let mut check_cfg = proxy_cfg.clone();
                        check_cfg.enabled = true;
                        if let Ok(res) =
                            tokio::task::spawn_blocking(move || config::check_proxy(&check_cfg))
                                .await
                        {
                            *egress_state.write() = Some(res.clone());
                            sink_proxy.emit_proxy_egress(res);
                        }
                    } else if !any_alive && prev_any_alive == Some(true) {
                        // Proxy just went offline: clear stale OK egress so UI reflects offline immediately
                        let offline_res = ProxyCheckResult {
                            ok: false,
                            proxy_enabled: true,
                            ip: None,
                            city: None,
                            region: None,
                            country: None,
                            org: None,
                            timezone: None,
                            latency_ms: 0,
                            raw_json: None,
                            error: Some("本地代理端口已停止监听".into()),
                            checked_at: chrono::Utc::now().timestamp_millis(),
                        };
                        *egress_state.write() = Some(offline_res.clone());
                        sink_proxy.emit_proxy_egress(offline_res);
                    }

                    prev_any_alive = Some(any_alive);
                    prev_addrs = Some(cur_addrs);
                }
            });

            // Periodic background workspace snapshot (every 25s) so crashes/reboots never lose windows
            let pty_snap = pty.clone();
            let broker_snap = broker.clone();
            let ui_snap = ui_layout.clone();
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(Duration::from_secs(25));
                interval.tick().await; // skip immediate tick at t=0
                loop {
                    interval.tick().await;
                    let pty_c = pty_snap.clone();
                    let broker_c = broker_snap.clone();
                    let ui_c = ui_snap.read().clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        let snap = WorkspaceSnapshot {
                            sessions: pty_c.snapshot_sessions(),
                            messages: broker_c.recent_messages_for_snapshot(100),
                            ui: ui_c,
                            saved_at: chrono::Utc::now().timestamp_millis(),
                        };
                        let _ = config::save_workspace_snapshot(&snap);
                    })
                    .await;
                }
            });

            if let Err(e) = tray::setup_tray(
                &handle,
                tray::TrayDeps {
                    pty: pty.clone(),
                    config: cfg.clone(),
                    proxy_health: proxy_health.clone(),
                    proxy_egress: proxy_egress.clone(),
                    quota_cache: quota_cache.clone(),
                    quitting: quitting.clone(),
                },
            ) {
                eprintln!("[agent-fleet] failed to setup system tray: {e:#}");
            }

            app.manage(AppState {
                pty,
                broker,
                browser,
                config: cfg,
                proxy_health,
                proxy_egress,
                quota_cache,
                ui_layout,
                quitting,
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_bootstrap_state,
            commands::save_ui_layout,
            commands::set_window_theme,
            commands::resume_session,
            commands::spawn_session,
            commands::launch_fleet,
            commands::write_pty,
            commands::resize_pty,
            commands::get_session_replay,
            commands::close_session,
            commands::relaunch_session,
            commands::rename_session,
            commands::rename_workspace_group,
            commands::delete_workspace_group,
            commands::promote_session_to_agent,
            commands::reset_session_to_shell,
            commands::dismiss_attention,
            commands::toggle_shell_proxy,
            commands::mark_session_read,
            commands::send_agent_message,
            commands::peek_session,
            commands::save_config,
            commands::check_proxy,
            commands::detect_local_proxy,
            commands::get_resource_metrics,
            commands::cleanup_storage,
            commands::get_agent_quotas,
            commands::browser_get_state,
            commands::browser_set_panel_open,
            commands::browser_sync_bounds,
            commands::browser_sync_slots,
            commands::browser_set_use_proxy,
            commands::browser_switch_engine,
            commands::browser_create_tab,
            commands::browser_switch_tab,
            commands::browser_close_tab,
            commands::browser_navigate,
            commands::browser_back,
            commands::browser_forward,
            commands::browser_reload,
            commands::browser_snapshot,
            commands::browser_console,
            commands::browser_screenshot,
            commands::browser_cdp_interact,
            commands::browser_create_profile,
            commands::browser_delete_profile,
            commands::browser_select_profile,
            commands::browser_import_state,
            commands::browser_export_state,
            commands::browser_get_storage_info,
            commands::browser_set_data_dir,
            commands::browser_clear_data,
            commands::open_path_in_explorer,
            commands::tray_get_telemetry,
            commands::tray_refresh,
            commands::tray_action,
            commands::tray_resize_popover,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Agent Fleet");

    app.run(|app_handle, event| match event {
        // Cross-platform close-to-tray ergonomics: clicking the window close button (X)
        // hides the main window to the system tray (Windows) / Dock & menu bar (macOS) while
        // keeping all live CLI agents running in the background. Use the tray "退出 Agent Fleet"
        // action (or Cmd+Q on macOS) to save the workspace snapshot and exit cleanly.
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::CloseRequested { api, .. },
            ..
        } => {
            let is_quitting = app_handle
                .try_state::<AppState>()
                .map(|s| s.quitting.load(Ordering::Acquire))
                .unwrap_or(false);
            if !is_quitting && label == "main" {
                if let Some(win) = app_handle.get_window(&label) {
                    api.prevent_close();
                    let _ = win.hide();
                    metrics::trim_process_working_set();
                }
            } else if !is_quitting && label == tray::TRAY_POPOVER_LABEL {
                api.prevent_close();
                tray::hide_tray_popover(app_handle);
            }
        }
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Focused(false),
            ..
        } => {
            if label == tray::TRAY_POPOVER_LABEL {
                tray::handle_popover_focus_loss(app_handle);
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if !has_visible_windows {
                tray::show_main_window(app_handle);
            }
        }
        RunEvent::Exit => {
            if let Some(state) = app_handle.try_state::<AppState>() {
                state.quitting.store(true, Ordering::Release);
                // Save full workspace & terminal scrollback snapshot BEFORE terminating PTYs
                let snap = WorkspaceSnapshot {
                    sessions: state.pty.snapshot_sessions(),
                    messages: state.broker.recent_messages_for_snapshot(100),
                    ui: state.ui_layout.read().clone(),
                    saved_at: chrono::Utc::now().timestamp_millis(),
                };
                let _ = config::save_workspace_snapshot(&snap);
                state.browser.shutdown();
                state.pty.shutdown_all();
            }
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use fleet_core::{AgentKind, DeliveryMode, SendMessageRequest, SpawnSessionRequest};
    use pty_manager::NoopEventSink;
    use std::collections::HashMap;

    #[test]
    fn ansi_stripping_and_attention_detection_work() {
        let raw = "\x1b[32m✓\x1b[0m Do you want to allow \x1b[1mBash\x1b[0m? (y/n)";
        let clean = pty_manager::strip_ansi(raw);
        assert_eq!(clean, "✓ Do you want to allow Bash? (y/n)");

        let mut lines = std::collections::VecDeque::new();
        lines.push_back(clean);
        let reason = pty_manager::detect_attention_prompt(&lines, "");
        assert!(reason.is_some());
    }

    #[test]
    fn proxy_injection_and_disable_work() {
        let mut proxy = fleet_core::ProxyConfig::default();
        proxy.http_proxy = "http://127.0.0.1:7890".into();
        proxy.https_proxy = "http://127.0.0.1:7890".into();
        proxy.all_proxy = "socks5://127.0.0.1:7891".into();
        // Default (use_proxy = None) must NOT inject proxy automatically
        let default_cmd = launcher::prepare_command(
            "sid-0",
            "default-direct",
            "Default",
            &AgentKind::Shell,
            None,
            &[],
            &HashMap::new(),
            true,
            &proxy,
            None,
            None,
            "http://127.0.0.1:9999",
            "tok",
            None,
        );
        assert!(!default_cmd.proxy_enabled);
        assert!(!default_cmd.env.contains_key("http_proxy"));

        // Explicit opt-in (use_proxy = Some(true)) injects proxy + loopback NO_PROXY
        let on_cmd = launcher::prepare_command(
            "sid-1",
            "dev-claude",
            "Default",
            &AgentKind::Shell,
            None,
            &[],
            &HashMap::new(),
            true,
            &proxy,
            Some(true),
            None,
            "http://127.0.0.1:9999",
            "tok",
            None,
        );
        assert!(on_cmd.proxy_enabled);
        assert_eq!(
            on_cmd.env.get("http_proxy").map(|s| s.as_str()),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(
            on_cmd.env.get("HTTPS_PROXY").map(|s| s.as_str()),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(
            on_cmd.env.get("all_proxy").map(|s| s.as_str()),
            Some("socks5://127.0.0.1:7891")
        );
        assert!(on_cmd
            .env
            .get("NO_PROXY")
            .unwrap()
            .contains("127.0.0.1"));

        let off_cmd = launcher::prepare_command(
            "sid-2",
            "direct",
            "Default",
            &AgentKind::Shell,
            None,
            &[],
            &HashMap::new(),
            true,
            &proxy,
            Some(false),
            None,
            "http://127.0.0.1:9999",
            "tok",
            None,
        );
        assert!(!off_cmd.proxy_enabled);
        assert!(!off_cmd.env.contains_key("http_proxy"));
        assert!(off_cmd.env_remove.contains(&"https_proxy".to_string()));
        assert!(off_cmd.env_remove.contains(&"all_proxy".to_string()));
    }

    #[tokio::test]
    async fn pty_spawn_and_inter_agent_messaging_end_to_end() {
        let sink: Arc<dyn EventSink> = Arc::new(NoopEventSink);
        let cfg = Arc::new(RwLock::new(config::default_config()));
        let ph = Arc::new(RwLock::new(ProxyHealth {
            http_addr: None,
            http_alive: false,
            socks_addr: None,
            socks_alive: false,
            checked_at: 0,
        }));
        let pe = Arc::new(RwLock::new(None));
        let pty = Arc::new(PtyManager::new("test-token".into(), None, cfg.clone(), sink));
        let broker = Arc::new(MessageBroker::new(pty.clone()));
        let browser = Arc::new(BrowserManager::new(cfg.clone()));
        let addr = start_ipc_server(pty.clone(), broker.clone(), browser, cfg, ph, pe)
            .await
            .expect("broker starts");
        assert_ne!(addr.port(), 0);

        let cwd = std::env::temp_dir().to_string_lossy().to_string();
        let req_a = SpawnSessionRequest {
            name: "alpha".into(),
            workspace: "TestWS".into(),
            role: "dev".into(),
            kind: AgentKind::Shell,
            command: None,
            args: vec![],
            cwd: cwd.clone(),
            env: HashMap::new(),
            inject_comms: true,
            initial_prompt: None,
            use_proxy: Some(false),
            cols: Some(80),
            rows: Some(24),
        };
        let req_b = SpawnSessionRequest {
            name: "beta".into(),
            workspace: "TestWS".into(),
            role: "review".into(),
            kind: AgentKind::Shell,
            command: None,
            args: vec![],
            cwd,
            env: HashMap::new(),
            inject_comms: true,
            initial_prompt: None,
            use_proxy: Some(false),
            cols: Some(80),
            rows: Some(24),
        };

        let a = pty.spawn_session(req_a).expect("spawn alpha");
        let b = pty.spawn_session(req_b).expect("spawn beta");
        assert_eq!(pty.list_sessions().len(), 2);

        // Send inbox message from alpha -> beta
        let resp = broker
            .send_message(SendMessageRequest {
                from_id: Some(a.id.clone()),
                from_name: Some(a.name.clone()),
                target: "beta".into(),
                content: "ping from alpha".into(),
                mode: DeliveryMode::Inbox,
                when_idle: false,
                timeout_secs: None,
            })
            .await;
        assert!(resp.ok);
        assert_eq!(resp.delivered_to, vec!["beta".to_string()]);

        let inbox = broker.read_inbox(&b.id, true);
        assert_eq!(inbox.len(), 1);
        assert_eq!(inbox[0].content, "ping from alpha");
        assert_eq!(inbox[0].from_name, "alpha");

        // Send PTY message from alpha -> beta
        let pty_resp = broker
            .send_message(SendMessageRequest {
                from_id: Some(a.id.clone()),
                from_name: Some(a.name.clone()),
                target: "beta".into(),
                content: "echo hello-fleet".into(),
                mode: DeliveryMode::Pty,
                when_idle: false,
                timeout_secs: None,
            })
            .await;
        assert!(pty_resp.ok);

        pty.shutdown_all();
        assert_eq!(pty.list_sessions().len(), 0);
    }

    #[tokio::test]
    async fn cli_session_drops_into_interactive_shell_after_ctrl_c() {
        let sink: Arc<dyn EventSink> = Arc::new(NoopEventSink);
        let mut test_cfg = config::default_config();
        test_cfg.proxy.http_proxy = "http://127.0.0.1:7890".into();
        test_cfg.proxy.https_proxy = "http://127.0.0.1:7890".into();
        let cfg = Arc::new(RwLock::new(test_cfg));
        let pty = Arc::new(PtyManager::new("test-token".into(), None, cfg, sink));

        let cwd = std::env::temp_dir().to_string_lossy().to_string();
        let session = pty
            .spawn_session(SpawnSessionRequest {
                name: "cli-ctrlc-test".into(),
                workspace: "TestWS".into(),
                role: "dev".into(),
                kind: AgentKind::Custom,
                command: Some("sleep".into()),
                args: vec!["30".into()],
                cwd,
                env: HashMap::new(),
                inject_comms: true,
                initial_prompt: None,
                use_proxy: Some(true),
                cols: Some(80),
                rows: Some(24),
            })
            .expect("spawn sleep wrapped in shell");

        tokio::time::sleep(Duration::from_millis(350)).await;
        // Send Ctrl+C to terminate `sleep 30`
        pty.write_pty(&session.id, b"\x03").expect("send ctrl-c");

        // Wait until the interactive shell prompt finishes initializing (up to 3s)
        for _ in 0..30 {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if let Ok((_, lines)) = pty.peek_lines(&session.id, 10) {
                if lines
                    .iter()
                    .any(|l| l.contains(" %") || l.contains("$ ") || l.contains("> "))
                {
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    break;
                }
            }
        }

        // Session should STILL be alive as an interactive shell (not Exited)
        let after_ctrl_c = pty.get_session(&session.id).expect("session still exists");
        assert_ne!(after_ctrl_c.status, fleet_core::SessionStatus::Exited);

        // Run a normal shell command and confirm proxy env is preserved
        pty.write_pty(&session.id, b"echo SHELL_READY:$http_proxy\r")
            .expect("write shell cmd");

        let mut joined = String::new();
        for _ in 0..30 {
            tokio::time::sleep(Duration::from_millis(100)).await;
            let (_, lines) = pty.peek_lines(&session.id, 30).expect("peek lines");
            joined = lines.join("\n");
            if joined.contains("SHELL_READY:http://127.0.0.1:7890") {
                break;
            }
        }
        assert!(
            joined.contains("SHELL_READY:http://127.0.0.1:7890"),
            "Expected interactive shell output with proxy env, got:\n{}",
            joined
        );

        pty.shutdown_all();
    }

    #[tokio::test]
    async fn shell_session_can_promote_to_agent_in_place() {
        let sink: Arc<dyn EventSink> = Arc::new(NoopEventSink);
        let mut test_cfg = config::default_config();
        test_cfg.proxy.http_proxy = "http://127.0.0.1:7890".into();
        test_cfg.proxy.https_proxy = "http://127.0.0.1:7890".into();
        let cfg = Arc::new(RwLock::new(test_cfg));
        let pty = Arc::new(PtyManager::new("test-token".into(), None, cfg, sink));

        let cwd = std::env::temp_dir().to_string_lossy().to_string();
        let shell = pty
            .spawn_session(SpawnSessionRequest {
                name: "my-term".into(),
                workspace: "TestWS".into(),
                role: "终端".into(),
                kind: AgentKind::Shell,
                command: None,
                args: vec![],
                cwd,
                env: HashMap::new(),
                inject_comms: true,
                initial_prompt: None,
                use_proxy: Some(true),
                cols: Some(80),
                rows: Some(24),
            })
            .expect("spawn shell");

        for _ in 0..30 {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if let Ok((_, lines)) = pty.peek_lines(&shell.id, 10) {
                if lines
                    .iter()
                    .any(|l| l.contains(" %") || l.contains("$ ") || l.contains("> "))
                {
                    tokio::time::sleep(Duration::from_millis(150)).await;
                    break;
                }
            }
        }

        let promoted = pty
            .promote_to_agent(
                &shell.id,
                AgentKind::Claude,
                Some("echo".into()),
                vec!["PROMOTED_AGENT_OK".into()],
                Some("主开发".into()),
                false,
            )
            .expect("promote shell to agent");

        assert_eq!(promoted.kind, AgentKind::Claude);
        assert_eq!(promoted.role, "主开发");

        let mut joined = String::new();
        for _ in 0..20 {
            tokio::time::sleep(Duration::from_millis(100)).await;
            let (_, lines) = pty.peek_lines(&shell.id, 20).expect("peek");
            joined = lines.join("\n");
            if joined.contains("PROMOTED_AGENT_OK") {
                break;
            }
        }
        assert!(
            joined.contains("PROMOTED_AGENT_OK"),
            "Expected promoted command output, got:\n{}",
            joined
        );

        pty.shutdown_all();
    }

    #[test]
    fn proxy_health_probe_detects_listening_and_closed_ports() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
        let open_port = listener.local_addr().unwrap().port();
        // Bind and immediately drop to get a port that is almost certainly closed
        let closed_port = {
            let tmp = std::net::TcpListener::bind("127.0.0.1:0").expect("bind temp port");
            tmp.local_addr().unwrap().port()
        };

        let mut proxy_cfg = fleet_core::ProxyConfig::default();
        proxy_cfg.http_proxy = format!("http://127.0.0.1:{open_port}");
        proxy_cfg.https_proxy = format!("http://127.0.0.1:{open_port}");
        proxy_cfg.all_proxy = format!("socks5://127.0.0.1:{closed_port}");

        let health = config::probe_proxy_health(&proxy_cfg);
        assert_eq!(
            health.http_addr.as_deref(),
            Some(format!("127.0.0.1:{open_port}").as_str())
        );
        assert_eq!(
            health.socks_addr.as_deref(),
            Some(format!("127.0.0.1:{closed_port}").as_str())
        );
        assert!(
            !health.socks_alive,
            "Expected closed SOCKS port to report offline"
        );
        // Only assert live loopback TCP connect when not restricted by an outbound network sandbox
        if std::net::TcpStream::connect(("127.0.0.1", open_port)).is_ok() {
            assert!(
                health.http_alive,
                "Expected listening HTTP port to report alive"
            );
        }

        drop(listener);
    }

    #[test]
    fn macos_scutil_proxy_parser_extracts_ports() {
        let sample = r#"
<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7898
  SOCKSProxy : 127.0.0.1
}
"#;
        let parsed = config::parse_macos_scutil_proxy(sample).expect("should parse");
        assert!(parsed.found);
        assert_eq!(parsed.http_proxy, "http://127.0.0.1:7897");
        assert_eq!(parsed.https_proxy, "http://127.0.0.1:7897");
        assert_eq!(parsed.all_proxy, "socks5://127.0.0.1:7898");
    }

    #[test]
    fn windows_reg_proxy_parser_extracts_ports() {
        let sample = r#"
HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7890
"#;
        let parsed = config::parse_windows_reg_proxy(sample).expect("should parse");
        assert!(parsed.found);
        assert_eq!(parsed.http_proxy, "http://127.0.0.1:7890");
        assert_eq!(parsed.https_proxy, "http://127.0.0.1:7890");
    }

    #[tokio::test]
    async fn workspace_snapshot_restores_and_resumes_in_place() {
        let cfg = Arc::new(RwLock::new(config::default_config()));
        let pty1 = Arc::new(PtyManager::new(
            "snap-tok".into(),
            None,
            cfg.clone(),
            Arc::new(NoopEventSink),
        ));
        let cwd = std::env::temp_dir().to_string_lossy().to_string();
        let spawned = pty1
            .spawn_session(SpawnSessionRequest {
                name: "keep-me".into(),
                workspace: "ProjectX".into(),
                role: "".into(),
                kind: AgentKind::Shell,
                command: None,
                args: vec![],
                cwd,
                env: HashMap::new(),
                inject_comms: true,
                initial_prompt: None,
                use_proxy: Some(false),
                cols: Some(80),
                rows: Some(24),
            })
            .expect("spawn");

        tokio::time::sleep(Duration::from_millis(250)).await;
        let _ = pty1.write_pty(&spawned.id, b"echo SNAPSHOT_MARKER_42\r");
        for _ in 0..20 {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if let Ok((_, lines)) = pty1.peek_lines(&spawned.id, 10) {
                if lines.iter().any(|l| l.contains("SNAPSHOT_MARKER_42")) {
                    break;
                }
            }
        }

        let snapshots = pty1.snapshot_sessions();
        assert_eq!(snapshots.len(), 1);
        assert_eq!(snapshots[0].info.id, spawned.id);
        assert!(!snapshots[0].replay_b64.is_empty());
        pty1.shutdown_all();

        // Restore into a brand-new PtyManager (simulating app restart)
        let pty2 = Arc::new(PtyManager::new(
            "snap-tok-2".into(),
            None,
            cfg,
            Arc::new(NoopEventSink),
        ));
        pty2.restore_from_snapshots(snapshots);
        let restored_list = pty2.list_sessions();
        assert_eq!(restored_list.len(), 1);
        assert_eq!(restored_list[0].id, spawned.id);
        assert_eq!(restored_list[0].workspace, "ProjectX");
        assert_eq!(restored_list[0].status, fleet_core::SessionStatus::Exited);

        // Resume IN-PLACE on the exact same session ID
        let resumed = pty2
            .resume_session(&spawned.id, vec![], None, None)
            .expect("in-place resume");
        assert_eq!(resumed.id, spawned.id);
        assert_eq!(resumed.name, "keep-me");
        let replay = pty2.get_replay_b64(&spawned.id).expect("replay preserved");
        assert!(!replay.is_empty());

        pty2.shutdown_all();
    }

    #[test]
    fn resource_metrics_reports_memory_and_storage() {
        let cfg = Arc::new(RwLock::new(config::default_config()));
        let pty = Arc::new(PtyManager::new(
            "metrics-token".into(),
            None,
            cfg,
            Arc::new(NoopEventSink),
        ));
        let broker = Arc::new(MessageBroker::new(pty.clone()));
        let m = metrics::collect_resource_metrics(&pty, &broker);
        assert!(!m.config_dir_path.is_empty());
        assert!(m.app_bundle_bytes > 0, "Expected binary/app size > 0");
        assert!(m.collected_at > 0);
    }

    #[test]
    fn browser_cookie_and_storage_importers_parse_all_formats() {
        // 1) Chrome Cookie-Editor JSON array
        let cookie_editor = r#"[
          {
            "name": "session_id",
            "value": "abc123",
            "domain": ".github.com",
            "path": "/",
            "expirationDate": 1999999999,
            "httpOnly": true,
            "secure": true,
            "sameSite": "lax"
          }
        ]"#;
        let parsed1 = browser_manager::parse_storage_state_json(cookie_editor)
            .expect("cookie-editor JSON should parse");
        assert_eq!(parsed1.cookies.len(), 1);
        assert_eq!(parsed1.cookies[0].name, "session_id");
        assert!(parsed1.cookies[0].http_only);
        assert!(parsed1.cookies[0].secure);
        assert_eq!(parsed1.cookies[0].domain, ".github.com");

        // 2) Playwright storageState JSON
        let playwright = r#"{
          "cookies": [{"name": "tok", "value": "xyz", "domain": "app.example.com", "path": "/", "httpOnly": false, "secure": true}],
          "origins": [{"origin": "https://app.example.com", "localStorage": [{"name": "theme", "value": "dark"}]}]
        }"#;
        let parsed2 = browser_manager::parse_storage_state_json(playwright)
            .expect("playwright state.json should parse");
        assert_eq!(parsed2.cookies.len(), 1);
        assert_eq!(parsed2.origins.len(), 1);
        assert_eq!(parsed2.origins[0].local_storage[0].name, "theme");

        // 3) Netscape cookies.txt
        let netscape = "# Netscape HTTP Cookie File\n#HttpOnly_.example.org\tTRUE\t/\tTRUE\t1999999999\tauth\tsecret99\n";
        let parsed3 = browser_manager::parse_storage_state_json(netscape)
            .expect("netscape cookies.txt should parse");
        assert_eq!(parsed3.cookies.len(), 1);
        assert!(parsed3.cookies[0].http_only);
        assert_eq!(parsed3.cookies[0].name, "auth");
        assert_eq!(parsed3.cookies[0].value, "secret99");

        // 4) Deterministic profile UUID + URL normalization
        assert_eq!(
            browser_manager::deterministic_profile_uuid("work"),
            browser_manager::deterministic_profile_uuid("work")
        );
        assert_ne!(
            browser_manager::deterministic_profile_uuid("work"),
            browser_manager::deterministic_profile_uuid("default")
        );
        assert_eq!(
            browser_manager::normalize_url("localhost:3000"),
            "http://localhost:3000"
        );
        assert_eq!(
            browser_manager::normalize_url("github.com"),
            "https://github.com"
        );
    }

    #[test]
    fn quota_parsers_extract_agy_and_codex_windows() {
        let agy_sample = r#"{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.859,"reset_time":"2027-01-04T03:00:47Z"},{"id":"gemini-5h","window":"5h","remaining_fraction":0.9,"reset_time":"2026-12-31T13:00:37Z"}]}]}}}"#;
        let agy_wins = quota::parse_agy_usage_json(agy_sample).expect("parse agy");
        assert_eq!(agy_wins.len(), 2);
        assert!((agy_wins[0].remaining_percent.unwrap() - 85.9).abs() < 0.2);
        assert!(agy_wins[0].reset_at.is_some());

        let codex_rl: serde_json::Value = serde_json::from_str(
            r#"{"plan_type":"pro","primary":{"used_percent":18.5,"window_minutes":300,"resets_at":1801043458},"secondary":{"used_percent":40.0,"window_minutes":10080,"resets_at":1801643458}}"#,
        )
        .unwrap();
        let (plan, wins, _) = quota::parse_codex_rate_limits(&codex_rl).expect("parse codex");
        assert_eq!(plan.as_deref(), Some("Pro"));
        assert_eq!(wins.len(), 2);
        assert!((wins[0].remaining_percent.unwrap() - 81.5).abs() < 0.1);
        assert!((wins[1].remaining_percent.unwrap() - 60.0).abs() < 0.1);
    }

    #[test]
    fn quick_memory_and_network_speed_formatters_work() {
        assert_eq!(metrics::format_bytes_compact(512), "512 B");
        assert_eq!(metrics::format_bytes_compact(1536), "2 KB");
        assert_eq!(metrics::format_bytes_compact(12 * 1024 * 1024), "12.0 MB");
        assert_eq!(metrics::format_speed_compact(0), "0 B/s");
        assert_eq!(metrics::format_speed_compact(2048), "2.0 KB/s");
        assert_eq!(metrics::format_speed_compact(3 * 1024 * 1024), "3.00 MB/s");

        let cfg = Arc::new(RwLock::new(config::default_config()));
        let pty = PtyManager::new("mem-tok".into(), None, cfg, Arc::new(NoopEventSink));
        let (total_rss, rust_rss, _webview_rss, _agents_rss, proc_count) =
            metrics::collect_quick_memory_summary(&pty);
        assert!(total_rss > 0, "Expected non-zero total RSS");
        assert!(rust_rss > 0, "Expected non-zero Rust host RSS");
        assert!(proc_count >= 1, "Expected at least current process");

        let mut sampler = metrics::NetworkSpeedSampler::new();
        let _first = sampler.sample();
    }

    #[test]
    fn multi_shell_detection_and_syntax_builders_work() {
        let shells = launcher::detect_available_shells(None);
        assert!(!shells.is_empty(), "Should detect at least one shell");
        #[cfg(target_os = "windows")]
        {
            assert!(
                shells.iter().all(|s| matches!(s.id.as_str(), "pwsh" | "powershell" | "cmd")),
                "Windows should only list PowerShell and CMD, got: {:?}",
                shells
            );
            assert!(shells.iter().any(|s| s.id == "powershell"));
            assert!(shells.iter().any(|s| s.id == "cmd"));
        }
        assert_eq!(launcher::detect_shell_family("cmd.exe"), launcher::ShellFamily::Cmd);
        assert_eq!(
            launcher::detect_shell_family(r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"),
            launcher::ShellFamily::PowerShell
        );
        assert_eq!(
            launcher::detect_shell_family(r"D:\LenovoSoftstore\Git\bin\bash.exe"),
            launcher::ShellFamily::Posix
        );

        let mut proxy = fleet_core::ProxyConfig::default();
        proxy.http_proxy = "http://127.0.0.1:7001".into();
        proxy.https_proxy = "http://127.0.0.1:7001".into();
        proxy.all_proxy = "socks5://127.0.0.1:7002".into();

        let cmd_on = launcher::build_proxy_toggle_command(launcher::ShellFamily::Cmd, &proxy, true);
        assert!(cmd_on.contains("set \"http_proxy=http://127.0.0.1:7001\""));
        let ps_on = launcher::build_proxy_toggle_command(launcher::ShellFamily::PowerShell, &proxy, true);
        assert!(ps_on.contains("$env:http_proxy='http://127.0.0.1:7001'"));
        let bash_on = launcher::build_proxy_toggle_command(launcher::ShellFamily::Posix, &proxy, true);
        assert!(bash_on.contains("export http_proxy='http://127.0.0.1:7001'"));

        let (cmd_promote, _, _) = launcher::build_inplace_agent_command(
            "s1",
            "dev",
            "Default",
            &AgentKind::Codex,
            None,
            &["--model".into(), "gpt-5".into()],
            false,
            launcher::ShellFamily::Cmd,
            "",
            "",
            None,
        );
        assert_eq!(cmd_promote, "codex --model gpt-5");

        let (ps_promote, _, _) = launcher::build_inplace_agent_command(
            "s1",
            "dev",
            "Default",
            &AgentKind::Codex,
            None,
            &["--model".into(), "gpt-5".into()],
            false,
            launcher::ShellFamily::PowerShell,
            "",
            "",
            None,
        );
        assert!(
            ps_promote == "& 'codex' '--model' 'gpt-5'"
                || ps_promote == "& 'codex.cmd' '--model' 'gpt-5'",
            "Unexpected PowerShell promote cmd: {}",
            ps_promote
        );
    }

    #[test]
    fn cli_resume_args_and_id_extraction_work() {
        // 1. Default continue/resume args when no explicit session ID was printed
        let (claude_args, claude_lbl) = launcher::build_resume_args(
            &AgentKind::Claude,
            &["--model".into(), "sonnet".into()],
            &[],
            true,
            &[],
        );
        assert_eq!(claude_args, vec!["--continue", "--model", "sonnet"]);
        assert_eq!(claude_lbl.as_deref(), Some("--continue"));

        let (codex_args, codex_lbl) = launcher::build_resume_args(
            &AgentKind::Codex,
            &["--model".into(), "gpt-5".into()],
            &[],
            true,
            &[],
        );
        assert_eq!(codex_args, vec!["resume", "--last", "--model", "gpt-5"]);
        assert_eq!(codex_lbl.as_deref(), Some("resume --last"));

        let (agy_args, agy_lbl) = launcher::build_resume_args(
            &AgentKind::Agy,
            &["--mode".into(), "auto".into()],
            &[],
            true,
            &[],
        );
        assert_eq!(agy_args, vec!["--continue", "--mode", "auto"]);
        assert_eq!(agy_lbl.as_deref(), Some("--continue"));

        // 2. Exact conversation/session ID extraction from terminal exit output
        let codex_lines = vec![
            "Session finished.".into(),
            "To continue this session, run codex resume 019a1234-5678-7abc-def0-123456789abc".into(),
        ];
        let (codex_exact, _) = launcher::build_resume_args(
            &AgentKind::Codex,
            &["resume".into(), "--last".into(), "--full-auto".into()],
            &[],
            true,
            &codex_lines,
        );
        assert_eq!(
            codex_exact,
            vec!["resume", "019a1234-5678-7abc-def0-123456789abc", "--full-auto"]
        );

        let agy_lines = vec!["Resume with: agy --resume conv_92497015-97f2".into()];
        let (agy_exact, _) =
            launcher::build_resume_args(&AgentKind::Agy, &["--continue".into()], &[], true, &agy_lines);
        assert_eq!(agy_exact, vec!["--resume", "conv_92497015-97f2"]);

        // 3. Fresh conversation strips stale resume flags cleanly
        let (fresh_codex, fresh_lbl) = launcher::build_resume_args(
            &AgentKind::Codex,
            &["resume".into(), "--last".into(), "--full-auto".into()],
            &[],
            false,
            &codex_lines,
        );
        assert_eq!(fresh_codex, vec!["--full-auto"]);
        assert!(fresh_lbl.is_none());
    }
}
