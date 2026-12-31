use crate::config;
use crate::metrics;
use crate::pty_manager::PtyManager;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use fleet_core::{
    AgentKind, AgentMessage, AgentPreset, AppConfig, DeliveryMode, FleetTemplate, PeekResponse,
    ProxyCheckResult, ProxyConfig, ProxyHealth, ResourceMetrics, SendMessageRequest,
    SendMessageResponse, SessionInfo, SessionStatus, SpawnSessionRequest, StatusReportRequest,
};
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::net::TcpListener;
use uuid::Uuid;

const MAX_MESSAGE_HISTORY: usize = 500;
const MAX_INBOX_PER_SESSION: usize = 200;

pub struct MessageBroker {
    pty: Arc<PtyManager>,
    messages: Arc<RwLock<Vec<AgentMessage>>>,
    inboxes: Arc<RwLock<HashMap<String, VecDeque<AgentMessage>>>>,
}

impl MessageBroker {
    pub fn new(pty: Arc<PtyManager>) -> Self {
        Self {
            pty,
            messages: Arc::new(RwLock::new(Vec::new())),
            inboxes: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    pub fn remove_session(&self, session_id: &str) {
        self.inboxes.write().remove(session_id);
    }

    pub fn approx_memory_bytes(&self) -> u64 {
        let msg_size = |m: &AgentMessage| -> u64 {
            (m.id.len() + m.from_id.len() + m.from_name.len() + m.to_id.len() + m.to_name.len() + m.content.len() + 96) as u64
        };
        let hist_bytes: u64 = self.messages.read().iter().map(msg_size).sum();
        let inbox_bytes: u64 = self
            .inboxes
            .read()
            .values()
            .flat_map(|q| q.iter())
            .map(msg_size)
            .sum();
        hist_bytes + inbox_bytes
    }

    pub fn list_messages(&self) -> Vec<AgentMessage> {
        self.messages.read().clone()
    }

    pub fn restore_messages(&self, msgs: Vec<AgentMessage>) {
        let mut history = self.messages.write();
        *history = msgs
            .into_iter()
            .rev()
            .take(MAX_MESSAGE_HISTORY)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();
    }

    pub fn recent_messages_for_snapshot(&self, max: usize) -> Vec<AgentMessage> {
        let history = self.messages.read();
        let start = history.len().saturating_sub(max);
        history[start..].to_vec()
    }

    pub fn read_inbox(&self, session_id: &str, mark_read: bool) -> Vec<AgentMessage> {
        let result = if mark_read {
            let mut inboxes = self.inboxes.write();
            if let Some(entry) = inboxes.get_mut(session_id) {
                let cloned: Vec<AgentMessage> = entry.iter().cloned().collect();
                for m in entry.iter_mut() {
                    m.read = true;
                }
                cloned
            } else {
                Vec::new()
            }
        } else {
            let inboxes = self.inboxes.read();
            inboxes
                .get(session_id)
                .map(|entry| entry.iter().cloned().collect())
                .unwrap_or_default()
        };
        if mark_read {
            self.pty.clear_unread(session_id);
        }
        result
    }

    pub async fn send_message(&self, req: SendMessageRequest) -> SendMessageResponse {
        let from_id = req.from_id.clone().unwrap_or_else(|| "human".to_string());
        // Always resolve the live session name from PtyManager first so renamed sessions
        // never send messages under a stale FLEET_SESSION_NAME env var.
        let from_name = if from_id == "human" {
            req.from_name.clone().unwrap_or_else(|| "You".to_string())
        } else {
            self.pty
                .get_session(&from_id)
                .map(|s| s.name)
                .or_else(|| req.from_name.clone())
                .unwrap_or_else(|| from_id.clone())
        };

        let sender_workspace = self.pty.get_session(&from_id).map(|s| s.workspace);

        // Resolve target(s) — supports "*", "group:<name>", or exact session name/id
        let targets: Vec<SessionInfo> = if req.target.trim() == "*" {
            self.pty
                .list_sessions()
                .into_iter()
                .filter(|s| {
                    s.id != from_id
                        && s.status != SessionStatus::Exited
                        && sender_workspace
                            .as_ref()
                            .map(|ws| &s.workspace == ws)
                            .unwrap_or(true)
                })
                .collect()
        } else if let Some(group_name) = req.target.trim().strip_prefix("group:") {
            let group_trimmed = group_name.trim();
            self.pty
                .list_sessions()
                .into_iter()
                .filter(|s| {
                    s.id != from_id
                        && s.status != SessionStatus::Exited
                        && s.workspace == group_trimmed
                })
                .collect()
        } else if let Some(tid) = self.pty.resolve_session_id(&req.target) {
            self.pty.get_session(&tid).into_iter().collect()
        } else {
            return SendMessageResponse {
                ok: false,
                message_ids: vec![],
                delivered_to: vec![],
                error: Some(format!(
                    "Target session '{}' not found. Use `fleet ls` to see active sessions.",
                    req.target
                )),
            };
        };

        if targets.is_empty() {
            return SendMessageResponse {
                ok: false,
                message_ids: vec![],
                delivered_to: vec![],
                error: Some("No matching active target sessions found.".into()),
            };
        }

        let mut message_ids = Vec::new();
        let mut delivered_to = Vec::new();
        let mut errors = Vec::new();

        for target in targets {
            let mut delivered = true;

            if req.mode == DeliveryMode::Pty {
                if req.when_idle {
                    let deadline =
                        Instant::now() + Duration::from_secs(req.timeout_secs.unwrap_or(30));
                    while Instant::now() < deadline {
                        let st = self.pty.get_session(&target.id).map(|s| s.status);
                        if matches!(
                            st,
                            None
                                | Some(SessionStatus::Exited)
                                | Some(SessionStatus::Idle)
                                | Some(SessionStatus::NeedsAttention)
                        ) {
                            break;
                        }
                        tokio::time::sleep(Duration::from_millis(200)).await;
                    }
                }

                let formatted = format!("[Fleet from {}]: {}", from_name, req.content.trim());
                let pty = self.pty.clone();
                let tid = target.id.clone();
                let inject_res = tokio::task::spawn_blocking(move || {
                    pty.inject_pty_message(&tid, &formatted)
                })
                .await;

                match inject_res {
                    Ok(Ok(())) => {}
                    Ok(Err(e)) => {
                        delivered = false;
                        errors.push(format!("{}: {}", target.name, e));
                    }
                    Err(e) => {
                        delivered = false;
                        errors.push(format!("{}: {}", target.name, e));
                    }
                }
            }

            let msg = AgentMessage {
                id: Uuid::new_v4().to_string(),
                from_id: from_id.clone(),
                from_name: from_name.clone(),
                to_id: target.id.clone(),
                to_name: target.name.clone(),
                content: req.content.clone(),
                mode: req.mode.clone(),
                delivered,
                read: false,
                created_at: Utc::now().timestamp_millis(),
            };

            // Always store in global timeline & target inbox (so `fleet inbox` also sees history)
            {
                let mut history = self.messages.write();
                history.push(msg.clone());
                if history.len() > MAX_MESSAGE_HISTORY {
                    let drain_n = history.len() - MAX_MESSAGE_HISTORY;
                    history.drain(0..drain_n);
                }
            }
            {
                let mut inboxes = self.inboxes.write();
                let q = inboxes.entry(target.id.clone()).or_default();
                q.push_back(msg.clone());
                while q.len() > MAX_INBOX_PER_SESSION {
                    q.pop_front();
                }
            }

            self.pty.increment_unread(&target.id);
            self.pty.sink().emit_message(msg.clone());

            if delivered {
                message_ids.push(msg.id);
                delivered_to.push(target.name);
            }
        }

        SendMessageResponse {
            ok: !delivered_to.is_empty(),
            message_ids,
            delivered_to,
            error: if errors.is_empty() {
                None
            } else {
                Some(errors.join("; "))
            },
        }
    }
}

#[derive(Clone)]
struct HttpState {
    pty: Arc<PtyManager>,
    broker: Arc<MessageBroker>,
    config: Arc<RwLock<AppConfig>>,
    proxy_health: Arc<RwLock<ProxyHealth>>,
    proxy_egress: Arc<RwLock<Option<ProxyCheckResult>>>,
}

fn ensure_group_persisted(state: &HttpState, group: &str) {
    let trimmed = group.trim();
    if trimmed.is_empty() {
        return;
    }
    let updated_cfg = {
        let mut cfg = state.config.write();
        if cfg.groups.iter().any(|g| g == trimmed) {
            return;
        }
        cfg.groups.push(trimmed.to_string());
        cfg.clone()
    };
    let _ = config::save_config(&updated_cfg);
    state.pty.sink().emit_config_update(updated_cfg);
}

fn err_resp(status: StatusCode, msg: impl Into<String>) -> (StatusCode, String) {
    (status, msg.into())
}

fn check_auth(headers: &HeaderMap, expected_token: &str) -> Result<(), StatusCode> {
    let auth = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let expected = format!("Bearer {}", expected_token);
    if auth == expected {
        Ok(())
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

async fn api_sessions(
    State(state): State<HttpState>,
    headers: HeaderMap,
) -> Result<Json<Vec<SessionInfo>>, StatusCode> {
    check_auth(&headers, state.pty.ipc_token())?;
    Ok(Json(state.pty.list_sessions()))
}

async fn api_send(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(req): Json<SendMessageRequest>,
) -> Result<Json<SendMessageResponse>, StatusCode> {
    check_auth(&headers, state.pty.ipc_token())?;
    let resp = state.broker.send_message(req).await;
    Ok(Json(resp))
}

#[derive(Deserialize)]
struct PeekQuery {
    target: String,
    lines: Option<usize>,
}

async fn api_peek(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Query(q): Query<PeekQuery>,
) -> Result<Json<PeekResponse>, StatusCode> {
    check_auth(&headers, state.pty.ipc_token())?;
    let (info, lines) = state
        .pty
        .peek_lines(&q.target, q.lines.unwrap_or(40))
        .map_err(|_| StatusCode::NOT_FOUND)?;
    Ok(Json(PeekResponse {
        session_id: info.id,
        session_name: info.name,
        status: info.status,
        lines,
    }))
}

#[derive(Deserialize)]
struct InboxQuery {
    session_id: String,
    mark_read: Option<bool>,
}

async fn api_inbox(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Query(q): Query<InboxQuery>,
) -> Result<Json<Vec<AgentMessage>>, StatusCode> {
    check_auth(&headers, state.pty.ipc_token())?;
    let msgs = state
        .broker
        .read_inbox(&q.session_id, q.mark_read.unwrap_or(true));
    Ok(Json(msgs))
}

async fn api_status(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(req): Json<StatusReportRequest>,
) -> Result<Json<SessionInfo>, StatusCode> {
    check_auth(&headers, state.pty.ipc_token())?;
    let updated = state
        .pty
        .report_explicit_status(&req.session_id, req.status, req.reason)
        .map_err(|_| StatusCode::NOT_FOUND)?;
    Ok(Json(updated))
}

#[derive(Deserialize)]
struct ApiSpawnRequest {
    name: Option<String>,
    workspace: Option<String>,
    kind: Option<AgentKind>,
    command: Option<String>,
    #[serde(default)]
    args: Vec<String>,
    cwd: Option<String>,
    #[serde(default)]
    env: HashMap<String, String>,
    inject_comms: Option<bool>,
    initial_prompt: Option<String>,
    use_proxy: Option<bool>,
    #[serde(default)]
    focus: bool,
}

async fn api_spawn_session(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(req): Json<ApiSpawnRequest>,
) -> Result<Json<SessionInfo>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;

    let kind = req.kind.unwrap_or(AgentKind::Claude);
    let cfg_snap = state.config.read().clone();
    let matched_preset = cfg_snap.presets.iter().find(|p| p.kind == kind).cloned();

    let workspace = req
        .workspace
        .filter(|w| !w.trim().is_empty())
        .unwrap_or_else(|| "Default".to_string());
    let name = req.name.filter(|n| !n.trim().is_empty()).unwrap_or_else(|| {
        matched_preset
            .as_ref()
            .map(|p| p.id.clone())
            .unwrap_or_else(|| format!("{:?}", kind).to_lowercase())
    });
    let command = req
        .command
        .filter(|c| !c.trim().is_empty())
        .or_else(|| matched_preset.as_ref().map(|p| p.command.clone()));
    let args = if !req.args.is_empty() {
        req.args
    } else {
        matched_preset
            .as_ref()
            .map(|p| p.args.clone())
            .unwrap_or_default()
    };
    let cwd = req
        .cwd
        .filter(|c| !c.trim().is_empty())
        .or_else(|| matched_preset.as_ref().and_then(|p| p.default_cwd.clone()))
        .unwrap_or_else(|| cfg_snap.default_cwd.clone());
    let use_proxy = req
        .use_proxy
        .unwrap_or_else(|| matched_preset.as_ref().map(|p| p.use_proxy).unwrap_or(false));
    let inject_comms = req
        .inject_comms
        .unwrap_or_else(|| matched_preset.as_ref().map(|p| p.inject_comms).unwrap_or(true));
    let mut env = matched_preset.map(|p| p.env).unwrap_or_default();
    env.extend(req.env);

    ensure_group_persisted(&state, &workspace);

    let spawn_req = SpawnSessionRequest {
        name,
        workspace,
        role: String::new(),
        kind,
        command,
        args,
        cwd,
        env,
        inject_comms,
        initial_prompt: req.initial_prompt.filter(|p| !p.trim().is_empty()),
        use_proxy: Some(use_proxy),
        cols: None,
        rows: None,
    };

    let pty = state.pty.clone();
    let info = tokio::task::spawn_blocking(move || pty.spawn_session(spawn_req))
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("{:#}", e)))?;

    if req.focus {
        state.pty.sink().emit_focus_session(info.id.clone());
    }
    Ok(Json(info))
}

#[derive(Deserialize)]
struct ApiTargetRequest {
    target: String,
}

async fn api_close_session(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(req): Json<ApiTargetRequest>,
) -> Result<Json<serde_json::Value>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    let sid = state
        .pty
        .resolve_session_id(&req.target)
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, format!("Session '{}' not found", req.target)))?;
    let pty = state.pty.clone();
    let broker = state.broker.clone();
    let sid_clone = sid.clone();
    tokio::task::spawn_blocking(move || {
        broker.remove_session(&sid_clone);
        pty.close_session(&sid_clone)
    })
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("{:#}", e)))?;
    Ok(Json(serde_json::json!({ "ok": true, "session_id": sid })))
}

#[derive(Deserialize)]
struct ApiRelaunchRequest {
    target: String,
    use_proxy: Option<bool>,
}

async fn api_relaunch_session(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(req): Json<ApiRelaunchRequest>,
) -> Result<Json<SessionInfo>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    let sid = state
        .pty
        .resolve_session_id(&req.target)
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, format!("Session '{}' not found", req.target)))?;
    let pty = state.pty.clone();
    let broker = state.broker.clone();
    let info = tokio::task::spawn_blocking(move || {
        broker.remove_session(&sid);
        pty.relaunch_session(&sid, req.use_proxy)
    })
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("{:#}", e)))?;
    Ok(Json(info))
}

#[derive(Deserialize)]
struct ApiRenameRequest {
    target: String,
    name: Option<String>,
    workspace: Option<String>,
}

async fn api_rename_session(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(req): Json<ApiRenameRequest>,
) -> Result<Json<SessionInfo>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    let sid = state
        .pty
        .resolve_session_id(&req.target)
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, format!("Session '{}' not found", req.target)))?;
    if let Some(ref ws) = req.workspace {
        ensure_group_persisted(&state, ws);
    }
    let updated = state
        .pty
        .rename_session(&sid, req.name, None, req.workspace)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("{:#}", e)))?;
    Ok(Json(updated))
}

#[derive(Deserialize)]
struct ApiPromoteRequest {
    target: String,
    kind: AgentKind,
    command: Option<String>,
    #[serde(default)]
    args: Vec<String>,
    inject_comms: Option<bool>,
}

async fn api_promote_session(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(req): Json<ApiPromoteRequest>,
) -> Result<Json<SessionInfo>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    let sid = state
        .pty
        .resolve_session_id(&req.target)
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, format!("Session '{}' not found", req.target)))?;
    let pty = state.pty.clone();
    let updated = tokio::task::spawn_blocking(move || {
        pty.promote_to_agent(
            &sid,
            req.kind,
            req.command,
            req.args,
            None,
            req.inject_comms.unwrap_or(true),
        )
    })
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("{:#}", e)))?;
    Ok(Json(updated))
}

async fn api_focus_session(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(req): Json<ApiTargetRequest>,
) -> Result<Json<SessionInfo>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    let sid = state
        .pty
        .resolve_session_id(&req.target)
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, format!("Session '{}' not found", req.target)))?;
    let info = state
        .pty
        .get_session(&sid)
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, format!("Session '{}' not found", req.target)))?;
    state.pty.sink().emit_focus_session(sid);
    Ok(Json(info))
}

#[derive(Deserialize)]
struct ApiSessionProxyRequest {
    target: String,
    enable: bool,
}

async fn api_session_proxy(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(req): Json<ApiSessionProxyRequest>,
) -> Result<Json<SessionInfo>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    let sid = state
        .pty
        .resolve_session_id(&req.target)
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, format!("Session '{}' not found", req.target)))?;
    let info = state
        .pty
        .get_session(&sid)
        .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, format!("Session '{}' not found", req.target)))?;
    let pty = state.pty.clone();
    let broker = state.broker.clone();
    let updated = tokio::task::spawn_blocking(move || {
        if info.kind == AgentKind::Shell {
            pty.toggle_shell_proxy(&sid, req.enable)
        } else {
            broker.remove_session(&sid);
            pty.relaunch_session(&sid, Some(req.enable))
        }
    })
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("{:#}", e)))?;
    Ok(Json(updated))
}

#[derive(Serialize)]
struct GroupSummary {
    name: String,
    session_count: usize,
}

async fn api_list_groups(
    State(state): State<HttpState>,
    headers: HeaderMap,
) -> Result<Json<Vec<GroupSummary>>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    let configured = state.config.read().groups.clone();
    let sessions = state.pty.list_sessions();
    let mut names: Vec<String> = Vec::new();
    for g in configured {
        if !names.contains(&g) {
            names.push(g);
        }
    }
    for s in &sessions {
        if !names.contains(&s.workspace) {
            names.push(s.workspace.clone());
        }
    }
    let out = names
        .into_iter()
        .map(|name| {
            let count = sessions.iter().filter(|s| s.workspace == name).count();
            GroupSummary {
                name,
                session_count: count,
            }
        })
        .collect();
    Ok(Json(out))
}

#[derive(Deserialize)]
struct ApiGroupCreateRequest {
    name: String,
}

async fn api_create_group(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(req): Json<ApiGroupCreateRequest>,
) -> Result<Json<Vec<String>>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    let trimmed = req.name.trim().to_string();
    if trimmed.is_empty() {
        return Err(err_resp(StatusCode::BAD_REQUEST, "Group name cannot be empty"));
    }
    ensure_group_persisted(&state, &trimmed);
    Ok(Json(state.config.read().groups.clone()))
}

#[derive(Deserialize)]
struct ApiGroupRenameRequest {
    old_name: String,
    new_name: String,
}

async fn api_rename_group(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(req): Json<ApiGroupRenameRequest>,
) -> Result<Json<Vec<String>>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    let target = req.new_name.trim().to_string();
    if target.is_empty() {
        return Err(err_resp(StatusCode::BAD_REQUEST, "New group name cannot be empty"));
    }
    state.pty.reassign_workspace(&req.old_name, &target);
    let updated_cfg = {
        let mut cfg = state.config.write();
        let mut next: Vec<String> = Vec::new();
        for g in &cfg.groups {
            let mapped = if g == &req.old_name { &target } else { g };
            if !next.contains(mapped) {
                next.push(mapped.clone());
            }
        }
        if !next.contains(&target) {
            next.push(target);
        }
        cfg.groups = next;
        cfg.clone()
    };
    let _ = config::save_config(&updated_cfg);
    state.pty.sink().emit_config_update(updated_cfg.clone());
    Ok(Json(updated_cfg.groups))
}

#[derive(Deserialize)]
struct ApiGroupDeleteRequest {
    name: String,
}

async fn api_delete_group(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(req): Json<ApiGroupDeleteRequest>,
) -> Result<Json<Vec<String>>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    if req.name == "Default" {
        return Err(err_resp(StatusCode::BAD_REQUEST, "Cannot delete Default group"));
    }
    state.pty.reassign_workspace(&req.name, "Default");
    let updated_cfg = {
        let mut cfg = state.config.write();
        cfg.groups.retain(|g| g != &req.name);
        if !cfg.groups.iter().any(|g| g == "Default") {
            cfg.groups.insert(0, "Default".into());
        }
        cfg.clone()
    };
    let _ = config::save_config(&updated_cfg);
    state.pty.sink().emit_config_update(updated_cfg.clone());
    Ok(Json(updated_cfg.groups))
}

async fn api_list_fleets(
    State(state): State<HttpState>,
    headers: HeaderMap,
) -> Result<Json<Vec<FleetTemplate>>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    Ok(Json(state.config.read().fleets.clone()))
}

async fn api_list_presets(
    State(state): State<HttpState>,
    headers: HeaderMap,
) -> Result<Json<Vec<AgentPreset>>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    Ok(Json(state.config.read().presets.clone()))
}

#[derive(Deserialize)]
struct ApiLaunchFleetRequest {
    fleet: String,
    cwd: Option<String>,
    use_proxy: Option<bool>,
}

async fn api_launch_fleet(
    State(state): State<HttpState>,
    headers: HeaderMap,
    Json(req): Json<ApiLaunchFleetRequest>,
) -> Result<Json<Vec<SessionInfo>>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    let needle = req.fleet.trim().to_lowercase();
    let (fleet, presets) = {
        let cfg = state.config.read();
        let found = cfg
            .fleets
            .iter()
            .find(|f| f.id.to_lowercase() == needle || f.name.to_lowercase() == needle)
            .cloned()
            .ok_or_else(|| {
                err_resp(
                    StatusCode::NOT_FOUND,
                    format!("Fleet template '{}' not found", req.fleet),
                )
            })?;
        (found, cfg.presets.clone())
    };

    ensure_group_persisted(&state, &fleet.workspace);

    let pty = state.pty.clone();
    let launched = tokio::task::spawn_blocking(move || -> anyhow::Result<Vec<SessionInfo>> {
        let mut out = Vec::new();
        for m in fleet.members {
            let cwd = req
                .cwd
                .clone()
                .filter(|c| !c.trim().is_empty())
                .unwrap_or(m.cwd);
            let member_proxy = req.use_proxy.unwrap_or_else(|| {
                presets
                    .iter()
                    .find(|p| p.kind == m.kind)
                    .map(|p| p.use_proxy)
                    .unwrap_or(false)
            });
            let sreq = SpawnSessionRequest {
                name: m.name,
                workspace: fleet.workspace.clone(),
                role: m.role,
                kind: m.kind,
                command: m.command,
                args: m.args,
                cwd,
                env: m.env,
                inject_comms: m.inject_comms,
                initial_prompt: m.initial_prompt,
                use_proxy: Some(member_proxy),
                cols: None,
                rows: None,
            };
            out.push(pty.spawn_session(sreq)?);
        }
        Ok(out)
    })
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("{:#}", e)))?;

    Ok(Json(launched))
}

#[derive(Serialize)]
struct ProxyStatusPayload {
    config: ProxyConfig,
    health: ProxyHealth,
    egress: Option<ProxyCheckResult>,
}

async fn api_proxy_status(
    State(state): State<HttpState>,
    headers: HeaderMap,
) -> Result<Json<ProxyStatusPayload>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    Ok(Json(ProxyStatusPayload {
        config: state.config.read().proxy.clone(),
        health: state.proxy_health.read().clone(),
        egress: state.proxy_egress.read().clone(),
    }))
}

async fn api_proxy_check(
    State(state): State<HttpState>,
    headers: HeaderMap,
) -> Result<Json<ProxyCheckResult>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    let mut cfg = state.config.read().proxy.clone();
    cfg.enabled = true;
    let cfg_h = cfg.clone();
    let health = tokio::task::spawn_blocking(move || config::probe_proxy_health(&cfg_h))
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    *state.proxy_health.write() = health.clone();
    state.pty.sink().emit_proxy_health(health);

    let res = tokio::task::spawn_blocking(move || config::check_proxy(&cfg))
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    *state.proxy_egress.write() = Some(res.clone());
    state.pty.sink().emit_proxy_egress(res.clone());
    Ok(Json(res))
}

async fn api_metrics(
    State(state): State<HttpState>,
    headers: HeaderMap,
) -> Result<Json<ResourceMetrics>, (StatusCode, String)> {
    check_auth(&headers, state.pty.ipc_token()).map_err(|s| err_resp(s, "Unauthorized"))?;
    let pty = state.pty.clone();
    let broker = state.broker.clone();
    let m = tokio::task::spawn_blocking(move || metrics::collect_resource_metrics(&pty, &broker))
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(m))
}

/// Starts the localhost loopback HTTP IPC server on an ephemeral port (`127.0.0.1:0`).
/// Works identically across macOS and Windows with zero socket/pipe compatibility issues.
pub async fn start_ipc_server(
    pty: Arc<PtyManager>,
    broker: Arc<MessageBroker>,
    config: Arc<RwLock<AppConfig>>,
    proxy_health: Arc<RwLock<ProxyHealth>>,
    proxy_egress: Arc<RwLock<Option<ProxyCheckResult>>>,
) -> anyhow::Result<SocketAddr> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    let url = format!("http://{}", addr);
    pty.set_ipc_url(url);

    let state = HttpState {
        pty,
        broker,
        config,
        proxy_health,
        proxy_egress,
    };
    let app = Router::new()
        .route("/api/sessions", get(api_sessions))
        .route("/api/sessions/spawn", post(api_spawn_session))
        .route("/api/sessions/close", post(api_close_session))
        .route("/api/sessions/relaunch", post(api_relaunch_session))
        .route("/api/sessions/rename", post(api_rename_session))
        .route("/api/sessions/promote", post(api_promote_session))
        .route("/api/sessions/focus", post(api_focus_session))
        .route("/api/sessions/proxy", post(api_session_proxy))
        .route("/api/groups", get(api_list_groups))
        .route("/api/groups/create", post(api_create_group))
        .route("/api/groups/rename", post(api_rename_group))
        .route("/api/groups/delete", post(api_delete_group))
        .route("/api/fleets", get(api_list_fleets))
        .route("/api/fleets/launch", post(api_launch_fleet))
        .route("/api/presets", get(api_list_presets))
        .route("/api/proxy", get(api_proxy_status))
        .route("/api/proxy/check", post(api_proxy_check))
        .route("/api/metrics", get(api_metrics))
        .route("/api/send", post(api_send))
        .route("/api/peek", get(api_peek))
        .route("/api/inbox", get(api_inbox))
        .route("/api/status", post(api_status))
        .with_state(state);

    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });

    Ok(addr)
}
