use crate::pty_manager::PtyManager;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use fleet_core::{
    AgentMessage, DeliveryMode, PeekResponse, SendMessageRequest, SendMessageResponse,
    SessionInfo, SessionStatus, StatusReportRequest,
};
use parking_lot::RwLock;
use serde::Deserialize;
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

        // Resolve target(s)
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

/// Starts the localhost loopback HTTP IPC server on an ephemeral port (`127.0.0.1:0`).
/// Works identically across macOS and Windows with zero socket/pipe compatibility issues.
pub async fn start_ipc_server(
    pty: Arc<PtyManager>,
    broker: Arc<MessageBroker>,
) -> anyhow::Result<SocketAddr> {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let addr = listener.local_addr()?;
    let url = format!("http://{}", addr);
    pty.set_ipc_url(url);

    let state = HttpState { pty, broker };
    let app = Router::new()
        .route("/api/sessions", get(api_sessions))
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
