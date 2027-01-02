use crate::launcher::{
    build_inplace_agent_command, build_proxy_toggle_command, build_resume_args, detect_git_branch,
    detect_shell_family, prepare_command, strip_resume_args, ShellFamily,
};
use anyhow::{anyhow, Context, Result};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use chrono::Utc;
use fleet_core::{
    AppConfig, SavedSessionSnapshot, SessionInfo, SessionStatus, SpawnSessionRequest,
};
use parking_lot::{Mutex, RwLock};
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::time::{Duration, Instant};
use uuid::Uuid;

const MAX_REPLAY_BYTES: usize = 256 * 1024;
const MAX_SNAPSHOT_REPLAY_BYTES: usize = 128 * 1024;
const MAX_SNAPSHOT_TEXT_LINES: usize = 80;
const MAX_TEXT_LINES: usize = 400;
const PTY_COALESCE_WINDOW_MS: u64 = 10;
const PTY_COALESCE_MAX_BYTES: usize = 32 * 1024;
const PTY_CHANNEL_CAPACITY: usize = 64;

#[derive(Debug, Clone, Serialize)]
pub struct PtyDataEvent {
    pub session_id: String,
    pub data_b64: String,
}

pub trait EventSink: Send + Sync {
    fn emit_pty_data(&self, event: PtyDataEvent);
    fn emit_session_update(&self, session: SessionInfo);
    fn emit_session_removed(&self, session_id: String);
    fn emit_message(&self, msg: fleet_core::AgentMessage);
    fn emit_proxy_health(&self, health: fleet_core::ProxyHealth);
    fn emit_proxy_egress(&self, result: fleet_core::ProxyCheckResult);
    fn emit_config_update(&self, config: AppConfig);
    fn emit_focus_session(&self, session_id: String);
}

pub struct NoopEventSink;
impl EventSink for NoopEventSink {
    fn emit_pty_data(&self, _event: PtyDataEvent) {}
    fn emit_session_update(&self, _session: SessionInfo) {}
    fn emit_session_removed(&self, _session_id: String) {}
    fn emit_message(&self, _msg: fleet_core::AgentMessage) {}
    fn emit_proxy_health(&self, _health: fleet_core::ProxyHealth) {}
    fn emit_proxy_egress(&self, _result: fleet_core::ProxyCheckResult) {}
    fn emit_config_update(&self, _config: AppConfig) {}
    fn emit_focus_session(&self, _session_id: String) {}
}

struct SessionRuntime {
    info: SessionInfo,
    master: Option<Box<dyn MasterPty + Send>>,
    writer: Option<Arc<Mutex<Box<dyn Write + Send>>>>,
    child: Option<Box<dyn Child + Send + Sync>>,
    child_pid: Option<u32>,
    pgid: Option<i32>,
    closed: Arc<AtomicBool>,
    replay_buf: VecDeque<u8>,
    text_lines: VecDeque<String>,
    partial_line: String,
    pending_cr: bool,
    output_seq: u64,
    watchdog_checked_seq: u64,
    last_output_at: Instant,
    explicit_status_until: Option<Instant>,
    temp_files: Vec<PathBuf>,
    orig_req: SpawnSessionRequest,
    shell_family: ShellFamily,
    shell_program: String,
}

pub struct PtyManager {
    sessions: Arc<RwLock<HashMap<String, Arc<Mutex<SessionRuntime>>>>>,
    order: Arc<RwLock<Vec<String>>>,
    config: Arc<RwLock<AppConfig>>,
    ipc_url: Arc<RwLock<String>>,
    ipc_token: String,
    fleet_bin: Arc<RwLock<Option<PathBuf>>>,
    sink: Arc<dyn EventSink>,
}

impl PtyManager {
    pub fn new(
        ipc_token: String,
        fleet_bin: Option<PathBuf>,
        config: Arc<RwLock<AppConfig>>,
        sink: Arc<dyn EventSink>,
    ) -> Self {
        Self {
            sessions: Arc::new(RwLock::new(HashMap::new())),
            order: Arc::new(RwLock::new(Vec::new())),
            config,
            ipc_url: Arc::new(RwLock::new(String::new())),
            ipc_token,
            fleet_bin: Arc::new(RwLock::new(fleet_bin)),
            sink,
        }
    }

    pub fn set_ipc_url(&self, url: String) {
        *self.ipc_url.write() = url;
    }

    pub fn ipc_url(&self) -> String {
        self.ipc_url.read().clone()
    }

    pub fn ipc_token(&self) -> &str {
        &self.ipc_token
    }

    pub fn fleet_bin_path(&self) -> Option<PathBuf> {
        self.fleet_bin.read().clone()
    }

    pub fn sink(&self) -> &Arc<dyn EventSink> {
        &self.sink
    }

    pub fn spawn_session(&self, req: SpawnSessionRequest) -> Result<SessionInfo> {
        let session_id = Uuid::new_v4().to_string();
        let cols = req.cols.unwrap_or(120).max(20);
        let rows = req.rows.unwrap_or(36).max(8);

        // Deduplicate session name if another live session already uses it
        let unique_name = self.ensure_unique_name(&req.name);
        let cwd = if req.cwd.trim().is_empty() {
            crate::config::default_home_dir()
        } else {
            expand_tilde(&req.cwd)
        };

        let ipc_url = self.ipc_url();
        let fleet_bin = self.fleet_bin_path();
        let (proxy_cfg, default_shell) = {
            let cfg = self.config.read();
            (cfg.proxy.clone(), cfg.default_shell.clone())
        };
        let prepared = prepare_command(
            &session_id,
            &unique_name,
            &req.workspace,
            &req.kind,
            req.command.as_deref(),
            &req.args,
            &req.env,
            req.inject_comms,
            &proxy_cfg,
            req.use_proxy,
            default_shell.as_deref(),
            &ipc_url,
            &self.ipc_token,
            fleet_bin.as_deref(),
        );

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .context("Failed to open native PTY")?;

        let mut cmd = CommandBuilder::new(&prepared.program);
        for arg in &prepared.args {
            cmd.arg(arg);
        }
        cmd.cwd(&cwd);
        for key in &prepared.env_remove {
            cmd.env_remove(key);
        }
        for (k, v) in &prepared.env {
            cmd.env(k, v);
        }

        let child = pair
            .slave
            .spawn_command(cmd)
            .with_context(|| format!("Failed to spawn '{}'", prepared.program))?;
        drop(pair.slave);

        let child_pid = child.process_id();
        #[cfg(unix)]
        let pgid = pair
            .master
            .process_group_leader()
            .or_else(|| child_pid.map(|p| p as i32));
        #[cfg(not(unix))]
        let pgid: Option<i32> = None;

        let reader = pair
            .master
            .try_clone_reader()
            .context("Failed to clone PTY reader")?;
        let writer = pair
            .master
            .take_writer()
            .context("Failed to take PTY writer")?;
        let writer = Arc::new(Mutex::new(writer));

        let now_ms = Utc::now().timestamp_millis();
        let git_branch = detect_git_branch(&cwd);

        let info = SessionInfo {
            id: session_id.clone(),
            name: unique_name,
            workspace: if req.workspace.trim().is_empty() {
                "Default".into()
            } else {
                req.workspace.clone()
            },
            role: req.role.clone(),
            kind: req.kind.clone(),
            command: prepared.display_command.clone(),
            args: req.args.clone(),
            cwd: cwd.clone(),
            git_branch,
            status: SessionStatus::Starting,
            attention_reason: None,
            last_preview: format!("Starting {}…", prepared.display_command),
            unread_count: 0,
            exit_code: None,
            created_at: now_ms,
            last_activity_at: now_ms,
            inject_comms: req.inject_comms,
            proxy_enabled: prepared.proxy_enabled,
        };

        let initial_prompt = req.initial_prompt.clone();
        let mut stored_req = req;
        stored_req.cwd = cwd.clone();
        stored_req.use_proxy = Some(prepared.proxy_enabled);
        let closed_flag = Arc::new(AtomicBool::new(false));

        let runtime = Arc::new(Mutex::new(SessionRuntime {
            info: info.clone(),
            master: Some(pair.master),
            writer: Some(writer.clone()),
            child: Some(child),
            child_pid,
            pgid,
            closed: closed_flag.clone(),
            replay_buf: VecDeque::with_capacity(64 * 1024),
            text_lines: VecDeque::with_capacity(MAX_TEXT_LINES),
            partial_line: String::new(),
            pending_cr: false,
            output_seq: 0,
            watchdog_checked_seq: 0,
            last_output_at: Instant::now(),
            explicit_status_until: None,
            temp_files: prepared.temp_files,
            orig_req: stored_req,
            shell_family: prepared.shell_family,
            shell_program: prepared.shell_program,
        }));

        self.sessions.write().insert(session_id.clone(), runtime.clone());
        self.order.write().push(session_id.clone());
        self.sink.emit_session_update(info.clone());

        self.spawn_io_threads(&session_id, reader, runtime, closed_flag.clone())?;

        // Optional initial prompt delivered shortly after launch
        if let Some(prompt) = initial_prompt.filter(|p| !p.trim().is_empty()) {
            let writer_clone = writer.clone();
            let closed_prompt = closed_flag.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(1600));
                if !closed_prompt.load(Ordering::Acquire) {
                    let _ = write_bracketed_paste(&writer_clone, &prompt);
                }
            });
        }

        Ok(info)
    }

    fn spawn_io_threads(
        &self,
        session_id: &str,
        mut reader: Box<dyn Read + Send>,
        runtime: Arc<Mutex<SessionRuntime>>,
        closed_flag: Arc<AtomicBool>,
    ) -> Result<()> {
        let short_id: String = session_id.chars().take(8).collect();
        // Bounded PTY output coalescer (merges bursts up to 10ms / 32 KiB per IPC frame)
        let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(PTY_CHANNEL_CAPACITY);
        let sink_flush = self.sink.clone();
        let sid_flush = session_id.to_string();
        let closed_flush = closed_flag.clone();
        std::thread::Builder::new()
            .name(format!("pty-flush-{}", short_id))
            .spawn(move || {
                let mut acc: Vec<u8> = Vec::with_capacity(PTY_COALESCE_MAX_BYTES);
                let window = Duration::from_millis(PTY_COALESCE_WINDOW_MS);
                loop {
                    let first = match rx.recv() {
                        Ok(chunk) => chunk,
                        Err(_) => break,
                    };
                    if closed_flush.load(Ordering::Acquire) {
                        break;
                    }
                    acc.clear();
                    acc.extend_from_slice(&first);
                    let deadline = Instant::now() + window;
                    while acc.len() < PTY_COALESCE_MAX_BYTES {
                        let rem = deadline.saturating_duration_since(Instant::now());
                        if rem.is_zero() {
                            break;
                        }
                        match rx.recv_timeout(rem) {
                            Ok(more) => acc.extend_from_slice(&more),
                            Err(mpsc::RecvTimeoutError::Timeout) => break,
                            Err(mpsc::RecvTimeoutError::Disconnected) => break,
                        }
                    }
                    if !acc.is_empty() && !closed_flush.load(Ordering::Acquire) {
                        let b64 = BASE64.encode(&acc);
                        sink_flush.emit_pty_data(PtyDataEvent {
                            session_id: sid_flush.clone(),
                            data_b64: b64,
                        });
                    }
                }
            })
            .context("Failed to spawn PTY coalescer thread")?;

        // Spawn dedicated blocking reader thread for PTY output
        let sink = self.sink.clone();
        let rt_clone = runtime;
        let closed_read = closed_flag;
        std::thread::Builder::new()
            .name(format!("pty-reader-{}", short_id))
            .spawn(move || {
                let mut buf = [0u8; 8192];
                let mut last_emit = Instant::now() - Duration::from_secs(1);
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            if closed_read.load(Ordering::Acquire) {
                                break;
                            }
                            let slice = &buf[..n];
                            let _ = tx.send(slice.to_vec());

                            let should_emit = {
                                let mut rt_guard = rt_clone.lock();
                                if rt_guard.closed.load(Ordering::Acquire) {
                                    break;
                                }
                                let rt = &mut *rt_guard;
                                // Bulk circular replay buffer update (O(1) amortized, no byte-by-byte loop)
                                if slice.len() >= MAX_REPLAY_BYTES {
                                    rt.replay_buf.clear();
                                    rt.replay_buf.extend(&slice[slice.len() - MAX_REPLAY_BYTES..]);
                                } else {
                                    let overflow =
                                        (rt.replay_buf.len() + slice.len()).saturating_sub(MAX_REPLAY_BYTES);
                                    if overflow > 0 {
                                        rt.replay_buf.drain(..overflow);
                                    }
                                    rt.replay_buf.extend(slice);
                                }
                                // Maintain plain-text line buffer for peek & preview
                                let chunk = String::from_utf8_lossy(slice);
                                append_stripped_lines(
                                    &mut rt.text_lines,
                                    &mut rt.partial_line,
                                    &mut rt.pending_cr,
                                    &chunk,
                                );
                                rt.output_seq = rt.output_seq.wrapping_add(1);
                                rt.last_output_at = Instant::now();
                                rt.info.last_activity_at = Utc::now().timestamp_millis();

                                let prev_status = rt.info.status.clone();
                                let prev_proxy = rt.info.proxy_enabled;
                                let prev_preview = rt.info.last_preview.clone();
                                if rt.explicit_status_until.map(|u| Instant::now() >= u).unwrap_or(true) {
                                    rt.info.status = SessionStatus::Running;
                                    rt.info.attention_reason = None;
                                }
                                let status_changed = prev_status != rt.info.status;
                                if status_changed || last_emit.elapsed() >= Duration::from_millis(300) {
                                    if let Some(preview) = latest_meaningful_line(&rt.text_lines, &rt.partial_line) {
                                        // Sense manual `proxyon` / `proxyoff` commands run inside a shell
                                        let low = preview.to_lowercase();
                                        if low.contains("proxy on ->") || low.starts_with("export http_proxy=") {
                                            rt.info.proxy_enabled = true;
                                        } else if low.contains("proxy off") || low.starts_with("unset http_proxy") {
                                            rt.info.proxy_enabled = false;
                                        }
                                        rt.info.last_preview = preview;
                                    }
                                    let meaningful_change = status_changed
                                        || prev_proxy != rt.info.proxy_enabled
                                        || prev_preview != rt.info.last_preview;
                                    if meaningful_change {
                                        last_emit = Instant::now();
                                        Some(rt.info.clone())
                                    } else {
                                        None
                                    }
                                } else {
                                    None
                                }
                            };

                            if let Some(updated) = should_emit {
                                if !closed_read.load(Ordering::Acquire) {
                                    sink.emit_session_update(updated);
                                }
                            }
                        }
                        Err(_) => break,
                    }
                }
                drop(tx);

                // Process exited naturally — release master & writer FDs immediately, and NEVER
                // emit a ghost update if the session was explicitly closed or replaced.
                if closed_read.load(Ordering::Acquire) {
                    return;
                }
                let updated = {
                    let mut rt = rt_clone.lock();
                    if rt.closed.load(Ordering::Acquire) || !Arc::ptr_eq(&rt.closed, &closed_read) {
                        return;
                    }
                    let exit_code = rt
                        .child
                        .as_mut()
                        .and_then(|c| c.wait().ok())
                        .map(|s| s.exit_code() as i32);
                    rt.child.take();
                    rt.master.take();
                    rt.writer.take();
                    rt.info.status = SessionStatus::Exited;
                    rt.info.exit_code = exit_code;
                    rt.info.attention_reason = None;
                    rt.info.last_preview = match exit_code {
                        Some(0) => "Process exited (0)".into(),
                        Some(c) => format!("Process exited with code {}", c),
                        None => "Process exited".into(),
                    };
                    rt.info.clone()
                };
                if !closed_read.load(Ordering::Acquire) {
                    sink.emit_session_update(updated);
                }
            })
            .context("Failed to spawn PTY reader thread")?;

        Ok(())
    }

    /// Restores previously persisted sessions into memory as dormant (zero-process) sessions
    /// carrying their exact sidebar order, group, CWD, proxy state, and colored terminal scrollback.
    pub fn restore_from_snapshots(&self, saved: Vec<SavedSessionSnapshot>) {
        let mut sessions = self.sessions.write();
        let mut order = self.order.write();
        let divider = b"\r\n\x1b[2m\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80 \xe5\xb7\xb2\xe6\x81\xa2\xe5\xa4\x8d\xe4\xb8\x8a\xe6\xac\xa1\xe4\xbc\x9a\xe8\xaf\x9d\xe8\xae\xb0\xe5\xbd\x95 \xc2\xb7 \xe7\x82\xb9\xe5\x87\xbb\xe3\x80\x8c\xe6\x81\xa2\xe5\xa4\x8d\xe8\xbf\x90\xe8\xa1\x8c\xe3\x80\x8d\xe5\x8d\xb3\xe5\x8f\xaf\xe5\x8e\x9f\xe5\x9c\xb0\xe7\xbb\xad\xe6\x8e\xa5 \xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\x1b[0m\r\n";

        for item in saved {
            if sessions.contains_key(&item.info.id) {
                continue;
            }
            let mut info = item.info;
            info.status = SessionStatus::Exited;
            info.attention_reason = None;
            info.unread_count = 0;
            info.git_branch = detect_git_branch(&info.cwd);
            if info.last_preview.trim().is_empty() {
                info.last_preview = "已恢复上次记录 · 点击恢复运行".into();
            }

            let mut replay_buf = VecDeque::with_capacity(64 * 1024);
            if !item.replay_b64.is_empty() {
                if let Ok(raw) = BASE64.decode(&item.replay_b64) {
                    let start = raw.len().saturating_sub(MAX_REPLAY_BYTES);
                    let slice = &raw[start..];
                    replay_buf.extend(slice.iter().copied());
                    // Avoid stacking duplicate restore banners across repeated restarts
                    let tail_start = slice.len().saturating_sub(divider.len() + 32);
                    let tail_str = String::from_utf8_lossy(&slice[tail_start..]);
                    if !replay_buf.is_empty() && !tail_str.contains("已恢复上次会话记录") {
                        replay_buf.extend(divider.iter().copied());
                    }
                }
            }

            let mut text_lines = VecDeque::with_capacity(MAX_TEXT_LINES);
            for line in item.text_lines.into_iter().take(MAX_TEXT_LINES) {
                text_lines.push_back(line);
            }

            let sid = info.id.clone();
            let restored_shell_prog = if matches!(info.kind, fleet_core::AgentKind::Shell) {
                info.command.clone()
            } else {
                self.config
                    .read()
                    .default_shell
                    .clone()
                    .unwrap_or_else(|| fleet_core::AgentKind::Shell.default_command().to_string())
            };
            let restored_shell_family = detect_shell_family(&restored_shell_prog);
            let mut restored_orig_req = item.orig_req;
            restored_orig_req.cwd = info.cwd.clone();
            restored_orig_req.use_proxy = Some(info.proxy_enabled);
            let runtime = Arc::new(Mutex::new(SessionRuntime {
                info,
                master: None,
                writer: None,
                child: None,
                child_pid: None,
                pgid: None,
                closed: Arc::new(AtomicBool::new(false)),
                replay_buf,
                text_lines,
                partial_line: String::new(),
                pending_cr: false,
                output_seq: 0,
                watchdog_checked_seq: 0,
                last_output_at: Instant::now(),
                explicit_status_until: None,
                temp_files: Vec::new(),
                orig_req: restored_orig_req,
                shell_family: restored_shell_family,
                shell_program: restored_shell_prog,
            }));

            sessions.insert(sid.clone(), runtime);
            order.push(sid);
        }
    }

    /// Captures a lightweight snapshot of all open/restored sessions for persistence across restarts.
    pub fn snapshot_sessions(&self) -> Vec<SavedSessionSnapshot> {
        let runtimes: Vec<Arc<Mutex<SessionRuntime>>> = {
            let order = self.order.read();
            let map = self.sessions.read();
            order.iter().filter_map(|id| map.get(id).cloned()).collect()
        };

        let mut raw_entries = Vec::with_capacity(runtimes.len());
        for rt in runtimes {
            let guard = rt.lock();
            if guard.closed.load(Ordering::Acquire) {
                continue;
            }
            let replay_len = guard.replay_buf.len();
            let start = replay_len.saturating_sub(MAX_SNAPSHOT_REPLAY_BYTES);
            let replay_bytes: Vec<u8> = guard.replay_buf.iter().skip(start).copied().collect();

            let text_len = guard.text_lines.len();
            let tstart = text_len.saturating_sub(MAX_SNAPSHOT_TEXT_LINES);
            let text_lines: Vec<String> = guard.text_lines.iter().skip(tstart).cloned().collect();

            raw_entries.push((
                guard.info.clone(),
                guard.orig_req.clone(),
                replay_bytes,
                text_lines,
            ));
        }

        // Base64-encode outside all locks
        raw_entries
            .into_iter()
            .map(|(info, orig_req, replay_bytes, text_lines)| SavedSessionSnapshot {
                info,
                orig_req,
                replay_b64: if replay_bytes.is_empty() {
                    String::new()
                } else {
                    BASE64.encode(&replay_bytes)
                },
                text_lines,
            })
            .collect()
    }

    /// Resumes an exited or restored session IN-PLACE on the exact same `session_id`, preserving
    /// its sidebar position, split slot, group, proxy/env state, and previous terminal scrollback.
    /// Automatically applies the native resume/continue CLI command for Claude, Codex, and
    /// Antigravity when `continue_session` is enabled (the default for Agent sessions).
    pub fn resume_session(
        &self,
        session_id: &str,
        extra_args: Vec<String>,
        use_proxy_override: Option<bool>,
        continue_session: Option<bool>,
    ) -> Result<SessionInfo> {
        let rt = {
            let map = self.sessions.read();
            map.get(session_id)
                .cloned()
                .ok_or_else(|| anyhow!("Session '{}' not found", session_id))?
        };

        let (mut orig_req, cur_name, cur_ws, cur_cwd, cur_proxy_enabled, recent_lines) = {
            let guard = rt.lock();
            if guard.info.status != SessionStatus::Exited {
                return Ok(guard.info.clone());
            }
            let mut lines: Vec<String> = guard.text_lines.iter().cloned().collect();
            if !guard.partial_line.trim().is_empty() {
                lines.push(guard.partial_line.clone());
            }
            (
                guard.orig_req.clone(),
                guard.info.name.clone(),
                guard.info.workspace.clone(),
                guard.info.cwd.clone(),
                guard.info.proxy_enabled,
                lines,
            )
        };

        // Preserve exact previous proxy state unless caller explicitly overrides it
        let effective_use_proxy = use_proxy_override
            .unwrap_or_else(|| orig_req.use_proxy.unwrap_or(cur_proxy_enabled));
        orig_req.use_proxy = Some(effective_use_proxy);

        // Default to native conversation resume for Agent CLIs unless explicitly starting fresh
        let should_continue = continue_session.unwrap_or(extra_args.is_empty());
        let (merged_args, resume_label) = build_resume_args(
            &orig_req.kind,
            &orig_req.args,
            &extra_args,
            should_continue,
            &recent_lines,
        );

        let cols = orig_req.cols.unwrap_or(120).max(20);
        let rows = orig_req.rows.unwrap_or(36).max(8);
        let cwd = if cur_cwd.trim().is_empty() {
            crate::config::default_home_dir()
        } else {
            expand_tilde(&cur_cwd)
        };

        let ipc_url = self.ipc_url();
        let fleet_bin = self.fleet_bin_path();
        let (proxy_cfg, default_shell) = {
            let cfg = self.config.read();
            (cfg.proxy.clone(), cfg.default_shell.clone())
        };
        let prepared = prepare_command(
            session_id,
            &cur_name,
            &cur_ws,
            &orig_req.kind,
            orig_req.command.as_deref(),
            &merged_args,
            &orig_req.env,
            orig_req.inject_comms,
            &proxy_cfg,
            Some(effective_use_proxy),
            default_shell.as_deref(),
            &ipc_url,
            &self.ipc_token,
            fleet_bin.as_deref(),
        );

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .context("Failed to open native PTY for resume")?;

        let mut cmd = CommandBuilder::new(&prepared.program);
        for arg in &prepared.args {
            cmd.arg(arg);
        }
        cmd.cwd(&cwd);
        for key in &prepared.env_remove {
            cmd.env_remove(key);
        }
        for (k, v) in &prepared.env {
            cmd.env(k, v);
        }

        let child = pair
            .slave
            .spawn_command(cmd)
            .with_context(|| format!("Failed to resume '{}'", prepared.program))?;
        drop(pair.slave);

        let child_pid = child.process_id();
        #[cfg(unix)]
        let pgid = pair
            .master
            .process_group_leader()
            .or_else(|| child_pid.map(|p| p as i32));
        #[cfg(not(unix))]
        let pgid: Option<i32> = None;

        let reader = pair
            .master
            .try_clone_reader()
            .context("Failed to clone PTY reader")?;
        let writer = pair
            .master
            .take_writer()
            .context("Failed to take PTY writer")?;
        let writer = Arc::new(Mutex::new(writer));

        let new_closed_flag = Arc::new(AtomicBool::new(false));
        let now_ms = Utc::now().timestamp_millis();
        let git_branch = detect_git_branch(&cwd);

        let proxy_tag = if prepared.proxy_enabled {
            "带代理"
        } else {
            "直连"
        };
        let banner_text = match &resume_label {
            Some(flag) => format!(
                "\r\n\x1b[2m─── 已原地续接上次对话（{} · {} {}） ───\x1b[0m\r\n",
                proxy_tag, prepared.display_command, flag
            ),
            None => format!(
                "\r\n\x1b[2m─── 已原地恢复运行（{} · {}） ───\x1b[0m\r\n",
                proxy_tag, prepared.display_command
            ),
        };
        let resume_banner = banner_text.as_bytes();

        let clean_orig_args = strip_resume_args(&orig_req.kind, &orig_req.args);
        let updated_info = {
            let mut guard = rt.lock();
            // Mark any previous thread's closed flag just in case
            guard.closed.store(true, Ordering::Release);
            guard.closed = new_closed_flag.clone();
            guard.master = Some(pair.master);
            guard.writer = Some(writer);
            guard.child = Some(child);
            guard.child_pid = child_pid;
            guard.pgid = pgid;
            guard.last_output_at = Instant::now();
            guard.explicit_status_until = None;
            guard.temp_files.extend(prepared.temp_files);
            guard.orig_req.args = clean_orig_args;
            guard.orig_req.cwd = cwd.clone();
            guard.orig_req.use_proxy = Some(prepared.proxy_enabled);
            guard.shell_family = prepared.shell_family;
            guard.shell_program = prepared.shell_program;
            guard.replay_buf.extend(resume_banner.iter().copied());
            while guard.replay_buf.len() > MAX_REPLAY_BYTES {
                guard.replay_buf.pop_front();
            }

            guard.info.status = SessionStatus::Starting;
            guard.info.exit_code = None;
            guard.info.attention_reason = None;
            guard.info.git_branch = git_branch;
            guard.info.proxy_enabled = prepared.proxy_enabled;
            guard.info.last_activity_at = now_ms;
            guard.info.last_preview = match &resume_label {
                Some(flag) => format!("Resuming {} {}…", prepared.display_command, flag),
                None => format!("Starting {}…", prepared.display_command),
            };
            guard.info.clone()
        };

        // Emit subtle divider into live terminal before new output streams in
        self.sink.emit_pty_data(PtyDataEvent {
            session_id: session_id.to_string(),
            data_b64: BASE64.encode(resume_banner),
        });
        self.sink.emit_session_update(updated_info.clone());

        self.spawn_io_threads(session_id, reader, rt, new_closed_flag)?;
        Ok(updated_info)
    }

    fn ensure_unique_name(&self, desired: &str) -> String {
        self.ensure_unique_name_excluding(desired, None)
    }

    fn ensure_unique_name_excluding(&self, desired: &str, exclude_id: Option<&str>) -> String {
        let base = if desired.trim().is_empty() {
            "agent".to_string()
        } else {
            desired.trim().to_string()
        };
        let existing: Vec<String> = self
            .sessions
            .read()
            .iter()
            .filter(|(id, _)| exclude_id.map(|ex| ex != id.as_str()).unwrap_or(true))
            .map(|(_, rt)| rt.lock().info.name.to_lowercase())
            .collect();
        if !existing.contains(&base.to_lowercase()) {
            return base;
        }
        for idx in 2..=999 {
            let candidate = format!("{}-{}", base, idx);
            if !existing.contains(&candidate.to_lowercase()) {
                return candidate;
            }
        }
        format!("{}-{}", base, &Uuid::new_v4().to_string()[..4])
    }

    pub fn list_sessions(&self) -> Vec<SessionInfo> {
        let order = self.order.read();
        let map = self.sessions.read();
        order
            .iter()
            .filter_map(|id| map.get(id).map(|rt| rt.lock().info.clone()))
            .collect()
    }

    /// Lightweight snapshot of live sessions' PIDs, PGIDs, Rust buffer sizes, and active temp files
    /// for real-time memory & storage telemetry.
    pub fn resource_snapshots(
        &self,
    ) -> (
        Vec<(String, String, fleet_core::AgentKind, Option<u32>, Option<i32>, u64)>,
        std::collections::HashSet<PathBuf>,
    ) {
        let runtimes: Vec<Arc<Mutex<SessionRuntime>>> = {
            let order = self.order.read();
            let map = self.sessions.read();
            order.iter().filter_map(|id| map.get(id).cloned()).collect()
        };
        let mut out = Vec::with_capacity(runtimes.len());
        let mut temp_set = std::collections::HashSet::new();
        for rt in runtimes {
            let guard = rt.lock();
            if guard.closed.load(Ordering::Acquire) {
                continue;
            }
            let text_bytes: u64 = guard.text_lines.iter().map(|s| s.capacity() as u64).sum();
            let buf_bytes =
                guard.replay_buf.len() as u64 + text_bytes + guard.partial_line.capacity() as u64;
            for p in &guard.temp_files {
                temp_set.insert(p.clone());
            }
            let live_pid = if guard.info.status == SessionStatus::Exited {
                None
            } else {
                guard.child_pid
            };
            let live_pgid = if guard.info.status == SessionStatus::Exited {
                None
            } else {
                guard.pgid
            };
            out.push((
                guard.info.id.clone(),
                guard.info.name.clone(),
                guard.info.kind.clone(),
                live_pid,
                live_pgid,
                buf_bytes,
            ));
        }
        (out, temp_set)
    }

    pub fn get_session(&self, id: &str) -> Option<SessionInfo> {
        self.sessions.read().get(id).map(|rt| rt.lock().info.clone())
    }

    /// Resolves a session by exact ID or case-insensitive name.
    pub fn resolve_session_id(&self, target: &str) -> Option<String> {
        let map = self.sessions.read();
        if map.contains_key(target) {
            return Some(target.to_string());
        }
        let needle = target.trim().to_lowercase();
        for (id, rt) in map.iter() {
            if rt.lock().info.name.to_lowercase() == needle {
                return Some(id.clone());
            }
        }
        None
    }

    pub fn write_pty(&self, session_id: &str, data: &[u8]) -> Result<()> {
        let writer = {
            let map = self.sessions.read();
            let rt = map
                .get(session_id)
                .ok_or_else(|| anyhow!("Session '{}' not found", session_id))?;
            let guard = rt.lock();
            guard
                .writer
                .clone()
                .ok_or_else(|| anyhow!("Session '{}' has already exited", guard.info.name))?
        };
        let mut w = writer.lock();
        w.write_all(data)?;
        w.flush()?;
        Ok(())
    }

    /// Injects a clean message into a session's PTY using Bracketed Paste + Enter.
    pub fn inject_pty_message(&self, session_id: &str, text: &str) -> Result<()> {
        let writer = {
            let map = self.sessions.read();
            let rt = map
                .get(session_id)
                .ok_or_else(|| anyhow!("Session '{}' not found", session_id))?;
            let guard = rt.lock();
            if guard.info.status == SessionStatus::Exited {
                return Err(anyhow!("Session '{}' has already exited", guard.info.name));
            }
            guard
                .writer
                .clone()
                .ok_or_else(|| anyhow!("Session '{}' has already exited", guard.info.name))?
        };
        write_bracketed_paste(&writer, text)
    }

    pub fn resize_pty(&self, session_id: &str, cols: u16, rows: u16) -> Result<()> {
        let rt = {
            let map = self.sessions.read();
            map.get(session_id)
                .cloned()
                .ok_or_else(|| anyhow!("Session '{}' not found", session_id))?
        };
        let guard = rt.lock();
        if let Some(master) = guard.master.as_ref() {
            master.resize(PtySize {
                rows: rows.max(4),
                cols: cols.max(10),
                pixel_width: 0,
                pixel_height: 0,
            })?;
        }
        Ok(())
    }

    pub fn get_replay_b64(&self, session_id: &str) -> Result<String> {
        let bytes: Vec<u8> = {
            let rt = {
                let map = self.sessions.read();
                map.get(session_id)
                    .cloned()
                    .ok_or_else(|| anyhow!("Session '{}' not found", session_id))?
            };
            let guard = rt.lock();
            guard.replay_buf.iter().copied().collect()
        };
        Ok(BASE64.encode(&bytes))
    }

    pub fn peek_lines(&self, target: &str, count: usize) -> Result<(SessionInfo, Vec<String>)> {
        let sid = self
            .resolve_session_id(target)
            .ok_or_else(|| anyhow!("Session '{}' not found", target))?;
        let map = self.sessions.read();
        let rt = map
            .get(&sid)
            .ok_or_else(|| anyhow!("Session '{}' not found", target))?;
        let guard = rt.lock();
        let mut lines: Vec<String> = guard.text_lines.iter().cloned().collect();
        if !guard.partial_line.trim().is_empty() {
            lines.push(guard.partial_line.clone());
        }
        let take_n = count.clamp(1, 300);
        let start = lines.len().saturating_sub(take_n);
        Ok((guard.info.clone(), lines[start..].to_vec()))
    }

    pub fn rename_session(
        &self,
        session_id: &str,
        name: Option<String>,
        role: Option<String>,
        workspace: Option<String>,
    ) -> Result<SessionInfo> {
        let deduped_name = name
            .filter(|s| !s.trim().is_empty())
            .map(|n| self.ensure_unique_name_excluding(&n, Some(session_id)));

        let updated = {
            let map = self.sessions.read();
            let rt = map
                .get(session_id)
                .ok_or_else(|| anyhow!("Session '{}' not found", session_id))?;
            let mut guard = rt.lock();
            if let Some(n) = deduped_name {
                guard.info.name = n.clone();
                guard.orig_req.name = n;
            }
            if let Some(r) = role {
                guard.info.role = r.trim().to_string();
                guard.orig_req.role = guard.info.role.clone();
            }
            if let Some(w) = workspace.filter(|s| !s.trim().is_empty()) {
                guard.info.workspace = w.trim().to_string();
                guard.orig_req.workspace = guard.info.workspace.clone();
            }
            guard.info.clone()
        };
        self.sink.emit_session_update(updated.clone());
        Ok(updated)
    }

    /// Reassigns all live sessions from `old_workspace` to `new_workspace` (used when renaming or deleting a group).
    pub fn reassign_workspace(&self, old_workspace: &str, new_workspace: &str) -> Vec<SessionInfo> {
        let mut updated = Vec::new();
        {
            let map = self.sessions.read();
            for rt in map.values() {
                let mut guard = rt.lock();
                if guard.info.workspace == old_workspace {
                    guard.info.workspace = new_workspace.to_string();
                    guard.orig_req.workspace = new_workspace.to_string();
                    updated.push(guard.info.clone());
                }
            }
        }
        for info in &updated {
            self.sink.emit_session_update(info.clone());
        }
        updated
    }

    /// Resets a session's UI metadata back to Shell without killing its live PTY
    /// (useful after pressing Ctrl+C inside a promoted agent to drop back to shell).
    pub fn reset_to_shell(&self, session_id: &str) -> Result<SessionInfo> {
        let updated = {
            let map = self.sessions.read();
            let rt = map
                .get(session_id)
                .ok_or_else(|| anyhow!("Session '{}' not found", session_id))?;
            let mut guard = rt.lock();
            guard.info.kind = fleet_core::AgentKind::Shell;
            guard.info.command = if guard.shell_program.trim().is_empty() {
                fleet_core::AgentKind::Shell.default_command().to_string()
            } else {
                guard.shell_program.clone()
            };
            guard.info.args.clear();
            if guard.info.role == "主开发" || guard.info.role == "自主执行" {
                guard.info.role = "终端".to_string();
            }
            guard.info.clone()
        };
        self.sink.emit_session_update(updated.clone());
        Ok(updated)
    }

    /// Dismisses a NeedsAttention banner (e.g. false-positive prompt heuristic) back to Idle.
    pub fn dismiss_attention(&self, session_id: &str) -> Result<SessionInfo> {
        let updated = {
            let map = self.sessions.read();
            let rt = map
                .get(session_id)
                .ok_or_else(|| anyhow!("Session '{}' not found", session_id))?;
            let mut guard = rt.lock();
            guard.info.attention_reason = None;
            guard.info.unread_count = 0;
            if guard.info.status == SessionStatus::NeedsAttention {
                guard.info.status = SessionStatus::Idle;
                guard.explicit_status_until = Some(Instant::now() + Duration::from_secs(60));
            }
            guard.info.clone()
        };
        self.sink.emit_session_update(updated.clone());
        Ok(updated)
    }

    /// Toggles proxy env vars in-place inside a running Shell session using that shell's exact syntax.
    pub fn toggle_shell_proxy(&self, session_id: &str, enable: bool) -> Result<SessionInfo> {
        let proxy = self.config.read().proxy.clone();
        let (writer, shell_family, updated) = {
            let map = self.sessions.read();
            let rt = map
                .get(session_id)
                .ok_or_else(|| anyhow!("Session '{}' not found", session_id))?;
            let mut guard = rt.lock();
            if guard.info.status == SessionStatus::Exited {
                return Err(anyhow!("Session has exited"));
            }
            guard.info.proxy_enabled = enable;
            guard.orig_req.use_proxy = Some(enable);
            let w = guard
                .writer
                .clone()
                .ok_or_else(|| anyhow!("Session has exited"))?;
            (w, guard.shell_family, guard.info.clone())
        };

        let cmd = build_proxy_toggle_command(shell_family, &proxy, enable);

        {
            let mut w = writer.lock();
            w.write_all(cmd.as_bytes())?;
            w.flush()?;
        }

        self.sink.emit_session_update(updated.clone());
        Ok(updated)
    }

    /// Launches a native Agent CLI directly inside an existing live terminal session
    /// (e.g. turning an interactive Shell into Claude Code / Codex / Agy in-place,
    /// preserving current `cd` directory, proxy env, and `FLEET_*` identity).
    pub fn promote_to_agent(
        &self,
        session_id: &str,
        kind: fleet_core::AgentKind,
        command: Option<String>,
        args: Vec<String>,
        role: Option<String>,
        inject_comms: bool,
    ) -> Result<SessionInfo> {
        let ipc_url = self.ipc_url();
        let fleet_bin = self.fleet_bin_path();

        let (writer, cmd_line, updated) = {
            let map = self.sessions.read();
            let rt = map
                .get(session_id)
                .ok_or_else(|| anyhow!("Session '{}' not found", session_id))?;
            let mut guard = rt.lock();
            if guard.info.status == SessionStatus::Exited {
                return Err(anyhow!(
                    "Session '{}' has exited; relaunch it first",
                    guard.info.name
                ));
            }

            let (cmd_line, display_cmd, temp_files) = build_inplace_agent_command(
                &guard.info.id,
                &guard.info.name,
                &guard.info.workspace,
                &kind,
                command.as_deref(),
                &args,
                inject_comms,
                guard.shell_family,
                &ipc_url,
                &self.ipc_token,
                fleet_bin.as_deref(),
            );

            for tf in temp_files {
                if !guard.temp_files.contains(&tf) {
                    guard.temp_files.push(tf);
                }
            }
            guard.info.kind = kind.clone();
            guard.info.command = display_cmd.clone();
            guard.info.args = args.clone();
            guard.info.inject_comms = inject_comms;
            if let Some(r) = role.filter(|s| !s.trim().is_empty()) {
                if guard.info.role.is_empty() || guard.info.role == "终端" {
                    guard.info.role = r.clone();
                    guard.orig_req.role = r;
                }
            }
            guard.orig_req.kind = kind;
            guard.orig_req.command = Some(display_cmd);
            guard.orig_req.args = args;
            guard.orig_req.inject_comms = inject_comms;

            let w = guard
                .writer
                .clone()
                .ok_or_else(|| anyhow!("Session '{}' has exited", guard.info.name))?;
            (w, cmd_line, guard.info.clone())
        };

        {
            let mut w = writer.lock();
            w.write_all(cmd_line.as_bytes())?;
            w.write_all(b"\r")?;
            w.flush()?;
        }

        self.sink.emit_session_update(updated.clone());
        Ok(updated)
    }

    pub fn increment_unread(&self, session_id: &str) {
        let updated = {
            let map = self.sessions.read();
            map.get(session_id).map(|rt| {
                let mut guard = rt.lock();
                guard.info.unread_count += 1;
                guard.info.clone()
            })
        };
        if let Some(info) = updated {
            self.sink.emit_session_update(info);
        }
    }

    pub fn clear_unread(&self, session_id: &str) -> Option<SessionInfo> {
        let updated = {
            let map = self.sessions.read();
            map.get(session_id).map(|rt| {
                let mut guard = rt.lock();
                guard.info.unread_count = 0;
                guard.info.clone()
            })
        };
        if let Some(ref info) = updated {
            self.sink.emit_session_update(info.clone());
        }
        updated
    }

    pub fn report_explicit_status(
        &self,
        session_id: &str,
        status: SessionStatus,
        reason: Option<String>,
    ) -> Result<SessionInfo> {
        let updated = {
            let map = self.sessions.read();
            let rt = map
                .get(session_id)
                .ok_or_else(|| anyhow!("Session '{}' not found", session_id))?;
            let mut guard = rt.lock();
            guard.info.status = status;
            guard.info.attention_reason = reason;
            guard.explicit_status_until = Some(Instant::now() + Duration::from_secs(12));
            guard.info.clone()
        };
        self.sink.emit_session_update(updated.clone());
        Ok(updated)
    }

    pub fn close_session(&self, session_id: &str) -> Result<()> {
        let removed = self.sessions.write().remove(session_id);
        self.order.write().retain(|id| id != session_id);
        if let Some(rt) = removed {
            let (child_to_reap, pgid, child_pid, temp_files) = {
                let mut guard = rt.lock();
                guard.closed.store(true, Ordering::Release);
                // Drop master + writer FDs immediately so the kernel delivers SIGHUP/EOF to the PTY
                guard.master.take();
                guard.writer.take();
                let mut child = guard.child.take();
                if let Some(c) = child.as_mut() {
                    let _ = c.kill();
                }
                let tfs = std::mem::take(&mut guard.temp_files);
                (child, guard.pgid, guard.child_pid, tfs)
            };

            // On Unix, terminate the entire process group so wrapped sub-agents (claude/codex/mcp)
            // never survive as orphans holding the slave PTY open.
            #[cfg(unix)]
            {
                let mut killed_pgids = Vec::new();
                if let Some(pg) = pgid.filter(|&p| p > 1) {
                    killed_pgids.push(pg);
                }
                if let Some(pid) = child_pid.filter(|&p| p > 1) {
                    let ipid = pid as i32;
                    if !killed_pgids.contains(&ipid) {
                        killed_pgids.push(ipid);
                    }
                }
                for pg in killed_pgids {
                    unsafe {
                        libc::kill(-pg, libc::SIGHUP);
                        libc::kill(-pg, libc::SIGKILL);
                    }
                }
            }

            #[cfg(not(unix))]
            let _ = (&pgid, &child_pid);

            // Reap the child process asynchronously so zero <defunct> zombies ever remain
            if let Some(mut child) = child_to_reap {
                std::thread::spawn(move || {
                    let _ = child.wait();
                });
            }

            for path in &temp_files {
                let _ = fs::remove_file(path);
            }
        }
        self.sink.emit_session_removed(session_id.to_string());
        Ok(())
    }

    pub fn relaunch_session(
        &self,
        session_id: &str,
        use_proxy_override: Option<bool>,
    ) -> Result<SessionInfo> {
        let (mut orig_req, cur_proxy_enabled, recent_lines) = {
            let map = self.sessions.read();
            let rt = map
                .get(session_id)
                .ok_or_else(|| anyhow!("Session '{}' not found", session_id))?;
            let guard = rt.lock();
            let mut lines: Vec<String> = guard.text_lines.iter().cloned().collect();
            if !guard.partial_line.trim().is_empty() {
                lines.push(guard.partial_line.clone());
            }
            (guard.orig_req.clone(), guard.info.proxy_enabled, lines)
        };
        let effective_proxy = use_proxy_override
            .unwrap_or_else(|| orig_req.use_proxy.unwrap_or(cur_proxy_enabled));
        orig_req.use_proxy = Some(effective_proxy);
        if use_proxy_override.is_some() {
            // Switching proxy on a live Agent preserves the ongoing conversation via native resume
            let (resumed_args, _) = build_resume_args(
                &orig_req.kind,
                &orig_req.args,
                &[],
                true,
                &recent_lines,
            );
            orig_req.args = resumed_args;
        } else {
            orig_req.args = strip_resume_args(&orig_req.kind, &orig_req.args);
        }
        self.close_session(session_id)?;
        self.spawn_session(orig_req)
    }

    pub fn shutdown_all(&self) {
        let ids: Vec<String> = self.order.read().clone();
        for id in ids {
            let _ = self.close_session(&id);
        }
    }

    /// Periodic watchdog to transition Running -> Idle (stopped) once PTY output settles.
    /// Intentionally avoids brittle heuristic "needs attention / waiting for confirmation" guesses
    /// so sessions report a clean binary Running vs Stopped state.
    pub fn tick_status_watchdog(&self) {
        let runtimes: Vec<Arc<Mutex<SessionRuntime>>> = {
            let map = self.sessions.read();
            map.values().cloned().collect()
        };

        let mut updates: Vec<SessionInfo> = Vec::new();
        let mut branch_checks: Vec<(Arc<Mutex<SessionRuntime>>, String)> = Vec::new();

        for rt in runtimes {
            let mut guard = rt.lock();
            if guard.closed.load(Ordering::Acquire) || guard.info.status == SessionStatus::Exited {
                continue;
            }
            if guard
                .explicit_status_until
                .map(|u| Instant::now() < u)
                .unwrap_or(false)
            {
                continue;
            }

            let elapsed = guard.last_output_at.elapsed();
            if elapsed >= Duration::from_millis(1800) {
                // Skip redundant updates if no new output arrived since last settled evaluation
                if guard.output_seq == guard.watchdog_checked_seq
                    && guard.info.status == SessionStatus::Idle
                    && guard.info.attention_reason.is_none()
                {
                    continue;
                }
                guard.watchdog_checked_seq = guard.output_seq;

                let new_status = SessionStatus::Idle;
                if guard.info.status != new_status || guard.info.attention_reason.is_some() {
                    guard.info.status = new_status;
                    guard.info.attention_reason = None;
                    branch_checks.push((rt.clone(), guard.info.cwd.clone()));
                    updates.push(guard.info.clone());
                }
            }
        }

        // Refresh `.git/HEAD` completely outside all locks
        for (rt, cwd) in branch_checks {
            let branch = detect_git_branch(&cwd);
            let mut guard = rt.lock();
            if !guard.closed.load(Ordering::Acquire) && guard.info.git_branch != branch {
                guard.info.git_branch = branch;
                let updated_info = guard.info.clone();
                if let Some(existing) = updates.iter_mut().find(|u| u.id == updated_info.id) {
                    *existing = updated_info;
                } else {
                    updates.push(updated_info);
                }
            }
        }

        for info in updates {
            self.sink.emit_session_update(info);
        }
    }
}

fn write_bracketed_paste(writer: &Arc<Mutex<Box<dyn Write + Send>>>, text: &str) -> Result<()> {
    let mut w = writer.lock();
    w.write_all(b"\x1b[200~")?;
    w.write_all(text.as_bytes())?;
    w.write_all(b"\x1b[201~")?;
    w.flush()?;
    drop(w);

    std::thread::sleep(Duration::from_millis(65));

    let mut w = writer.lock();
    w.write_all(b"\r")?;
    w.flush()?;
    Ok(())
}

fn expand_tilde(path: &str) -> String {
    if path == "~" {
        return crate::config::default_home_dir();
    }
    if let Some(rest) = path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        if let Some(home) = dirs::home_dir() {
            return home.join(rest).to_string_lossy().to_string();
        }
    }
    path.to_string()
}

/// Strips ANSI CSI/OSC escape sequences so peek output and status detection stay clean.
pub fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            match chars.peek() {
                Some('[') => {
                    chars.next();
                    // CSI sequence ends at 0x40..=0x7E
                    while let Some(&nc) = chars.peek() {
                        chars.next();
                        if ('@'..='~').contains(&nc) {
                            break;
                        }
                    }
                }
                Some(']') => {
                    chars.next();
                    // OSC sequence ends at BEL or ST (ESC \)
                    while let Some(nc) = chars.next() {
                        if nc == '\x07' {
                            break;
                        }
                        if nc == '\x1b' && chars.peek() == Some(&'\\') {
                            chars.next();
                            break;
                        }
                    }
                }
                Some('(') | Some(')') => {
                    chars.next();
                    chars.next();
                }
                Some(_) => {
                    chars.next();
                }
                None => {}
            }
        } else if c == '\r' || c == '\n' || c == '\t' || !c.is_control() {
            out.push(c);
        }
    }
    out
}

fn append_stripped_lines(
    lines: &mut VecDeque<String>,
    partial: &mut String,
    pending_cr: &mut bool,
    raw_chunk: &str,
) {
    let clean = strip_ansi(raw_chunk);
    for ch in clean.chars() {
        match ch {
            '\n' => {
                *pending_cr = false;
                let mut finished = std::mem::take(partial);
                let trimmed_len = finished.trim_end().len();
                finished.truncate(trimmed_len);
                if !finished.is_empty() {
                    if lines.len() >= MAX_TEXT_LINES {
                        lines.pop_front();
                    }
                    lines.push_back(finished);
                }
            }
            '\r' => {
                // Defer clearing until a non-newline character arrives so normal `\r\n`
                // line endings commit the completed line instead of erasing it.
                *pending_cr = true;
            }
            _ => {
                if *pending_cr {
                    partial.clear();
                    *pending_cr = false;
                }
                if partial.len() < 4096 {
                    partial.push(ch);
                }
            }
        }
    }
}

fn latest_meaningful_line(lines: &VecDeque<String>, partial: &str) -> Option<String> {
    let is_noise = |s: &str| {
        let t = s.trim();
        if t.len() < 2 {
            return true;
        }
        t.chars()
            .all(|c| "─━═│┃╭╮╰╯┌┐└┘├┤┬┴┼·•⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏ ".contains(c))
    };

    if !is_noise(partial) {
        return Some(truncate_preview(partial.trim(), 90));
    }
    for line in lines.iter().rev().take(15) {
        if !is_noise(line) {
            return Some(truncate_preview(line.trim(), 90));
        }
    }
    None
}

fn truncate_preview(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max.saturating_sub(1)).collect();
        out.push('…');
        out
    }
}

/// Detects interactive permission/approval prompts from Claude Code, Codex, Gemini, Agy, or shells.
pub fn detect_attention_prompt(lines: &VecDeque<String>, partial: &str) -> Option<String> {
    let mut tail: Vec<&str> = lines.iter().rev().take(8).map(|s| s.as_str()).collect();
    if !partial.trim().is_empty() {
        tail.insert(0, partial);
    }
    let joined = tail.join("\n").to_lowercase();

    let patterns: &[(&str, &str)] = &[
        ("do you want to proceed", "等待操作确认"),
        ("do you want to allow", "等待权限审批"),
        ("yes, allow", "等待权限审批"),
        ("allow once", "等待权限审批"),
        ("approve this", "等待审批"),
        ("waiting for approval", "等待审批"),
        ("permission required", "需要权限确认"),
        ("esc to cancel", "等待输入确认"),
        ("(y/n)", "等待 Y/N 确认"),
        ("[y/n]", "等待 Y/N 确认"),
        ("press enter to continue", "按 Enter 继续"),
    ];

    for (pat, label) in patterns {
        if joined.contains(pat) {
            return Some((*label).to_string());
        }
    }
    None
}
