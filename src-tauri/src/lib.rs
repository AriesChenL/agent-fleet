pub mod broker;
pub mod commands;
pub mod config;
pub mod launcher;
pub mod pty_manager;

use broker::{start_ipc_server, MessageBroker};
use commands::AppState;
use fleet_core::{AgentMessage, SessionInfo};
use parking_lot::RwLock;
use pty_manager::{EventSink, PtyDataEvent, PtyManager};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, RunEvent};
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
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let handle = app.handle().clone();
            let sink: Arc<dyn EventSink> = Arc::new(TauriEventSink { app: handle });
            let token = Uuid::new_v4().to_string();
            let fleet_bin = launcher::resolve_fleet_cli_path();

            let cfg = Arc::new(RwLock::new(config::load_config()));
            let pty = Arc::new(PtyManager::new(token, fleet_bin, cfg.clone(), sink));
            let broker = Arc::new(MessageBroker::new(pty.clone()));

            // Start the local IPC HTTP broker on loopback
            let pty_ipc = pty.clone();
            let broker_ipc = broker.clone();
            tauri::async_runtime::block_on(async move {
                let _ = start_ipc_server(pty_ipc, broker_ipc).await;
            });

            // Background status & attention watchdog (500ms tick)
            let pty_watch = pty.clone();
            tauri::async_runtime::spawn(async move {
                let mut interval = tokio::time::interval(Duration::from_millis(500));
                loop {
                    interval.tick().await;
                    pty_watch.tick_status_watchdog();
                }
            });

            app.manage(AppState {
                pty,
                broker,
                config: cfg,
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_bootstrap_state,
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
        ])
        .build(tauri::generate_context!())
        .expect("error while building Agent Fleet");

    app.run(|app_handle, event| {
        if let RunEvent::Exit = event {
            if let Some(state) = app_handle.try_state::<AppState>() {
                state.pty.shutdown_all();
            }
        }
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
        let proxy = fleet_core::ProxyConfig::default();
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
            "http://127.0.0.1:9999",
            "tok",
            None,
        );
        assert!(on_cmd.proxy_enabled);
        assert_eq!(
            on_cmd.env.get("http_proxy").map(|s| s.as_str()),
            Some("http://127.0.0.1:7001")
        );
        assert_eq!(
            on_cmd.env.get("HTTPS_PROXY").map(|s| s.as_str()),
            Some("http://127.0.0.1:7001")
        );
        assert_eq!(
            on_cmd.env.get("all_proxy").map(|s| s.as_str()),
            Some("socks5://127.0.0.1:7002")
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
        let pty = Arc::new(PtyManager::new("test-token".into(), None, cfg, sink));
        let broker = Arc::new(MessageBroker::new(pty.clone()));
        let addr = start_ipc_server(pty.clone(), broker.clone())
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
        let cfg = Arc::new(RwLock::new(config::default_config()));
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
            if joined.contains("SHELL_READY:http://127.0.0.1:7001") {
                break;
            }
        }
        assert!(
            joined.contains("SHELL_READY:http://127.0.0.1:7001"),
            "Expected interactive shell output with proxy env, got:\n{}",
            joined
        );

        pty.shutdown_all();
    }

    #[tokio::test]
    async fn shell_session_can_promote_to_agent_in_place() {
        let sink: Arc<dyn EventSink> = Arc::new(NoopEventSink);
        let cfg = Arc::new(RwLock::new(config::default_config()));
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
}
