use anyhow::{anyhow, Context, Result};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CdpVersionInfo {
    #[serde(rename = "Browser", default)]
    pub browser: String,
    #[serde(rename = "Protocol-Version", default)]
    pub protocol_version: String,
    #[serde(rename = "webSocketDebuggerUrl", default)]
    pub ws_debugger_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CdpTarget {
    pub id: String,
    #[serde(rename = "type", default)]
    pub target_type: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub url: String,
    #[serde(rename = "webSocketDebuggerUrl", default)]
    pub ws_debugger_url: Option<String>,
}

/// Discover installed Chromium-based browsers on macOS / Windows / Linux.
pub fn find_chromium_binary() -> Option<(String, PathBuf)> {
    #[cfg(target_os = "macos")]
    let candidates: &[(&str, &str)] = &[
        (
            "Google Chrome",
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        ),
        (
            "Google Chrome Canary",
            "/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary",
        ),
        (
            "Microsoft Edge",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        ),
        (
            "Brave Browser",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
        ),
        ("Arc", "/Applications/Arc.app/Contents/MacOS/Arc"),
        (
            "Chromium",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ),
    ];

    #[cfg(target_os = "windows")]
    let candidates: &[(&str, &str)] = &[
        (
            "Google Chrome",
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        ),
        (
            "Google Chrome (x86)",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        ),
        (
            "Microsoft Edge",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        ),
        (
            "Microsoft Edge",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        ),
        (
            "Brave Browser",
            r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe",
        ),
    ];

    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let candidates: &[(&str, &str)] = &[
        ("Google Chrome", "/usr/bin/google-chrome"),
        ("Chromium", "/usr/bin/chromium"),
        ("Chromium", "/usr/bin/chromium-browser"),
        ("Microsoft Edge", "/usr/bin/microsoft-edge"),
    ];

    for (name, path) in candidates {
        let p = PathBuf::from(path);
        if p.exists() {
            return Some(((*name).to_string(), p));
        }
    }

    // Windows user-local Chrome install fallback
    #[cfg(target_os = "windows")]
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let user_chrome = PathBuf::from(&local)
            .join("Google")
            .join("Chrome")
            .join("Application")
            .join("chrome.exe");
        if user_chrome.exists() {
            return Some(("Google Chrome".to_string(), user_chrome));
        }
    }

    None
}

/// Pick an unused ephemeral loopback TCP port.
pub fn pick_free_port() -> Result<u16> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .context("failed to bind ephemeral loopback port for Chrome CDP")?;
    Ok(listener.local_addr()?.port())
}

/// Launch a managed Chrome/Chromium process with a persistent user-data-dir and CDP port.
pub fn launch_managed_chrome(
    binary: &Path,
    port: u16,
    user_data_dir: &Path,
    proxy_url: Option<&str>,
    initial_url: &str,
) -> Result<Child> {
    std::fs::create_dir_all(user_data_dir)
        .with_context(|| format!("failed to create browser profile dir {:?}", user_data_dir))?;

    let mut cmd = Command::new(binary);
    cmd.arg(format!("--remote-debugging-port={}", port))
        .arg("--remote-debugging-address=127.0.0.1")
        .arg(format!("--user-data-dir={}", user_data_dir.display()))
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .arg("--disable-background-networking")
        .arg("--disable-sync")
        .arg("--window-size=1280,860");

    if let Some(proxy) = proxy_url {
        let trimmed = proxy.trim();
        if !trimmed.is_empty() {
            cmd.arg(format!("--proxy-server={}", trimmed));
        }
    }

    cmd.arg(initial_url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    cmd.spawn()
        .with_context(|| format!("failed to launch browser binary {:?}", binary))
}

/// Minimal loopback HTTP/1.1 request helper (avoids proxy interference & extra deps).
async fn loopback_http(port: u16, method: &str, path: &str) -> Result<String> {
    let mut stream = tokio::time::timeout(
        Duration::from_secs(3),
        TcpStream::connect(("127.0.0.1", port)),
    )
    .await
    .map_err(|_| anyhow!("Timed out connecting to Chrome CDP on 127.0.0.1:{}", port))?
    .with_context(|| format!("Chrome CDP is not listening on 127.0.0.1:{}", port))?;

    let req = format!(
        "{} {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
        method, path, port
    );
    stream.write_all(req.as_bytes()).await?;
    stream.flush().await?;

    let mut buf = Vec::with_capacity(4096);
    tokio::time::timeout(Duration::from_secs(5), stream.read_to_end(&mut buf))
        .await
        .map_err(|_| anyhow!("Timed out reading CDP HTTP response"))??;

    let raw = String::from_utf8_lossy(&buf);
    let Some((header, body)) = raw.split_once("\r\n\r\n") else {
        return Err(anyhow!("Malformed CDP HTTP response"));
    };
    let status_line = header.lines().next().unwrap_or("");
    if !status_line.contains(" 200 ") {
        return Err(anyhow!(
            "CDP HTTP {} {} returned {}: {}",
            method,
            path,
            status_line,
            body.trim()
        ));
    }

    // Handle chunked transfer encoding if Chrome ever uses it
    if header
        .to_ascii_lowercase()
        .contains("transfer-encoding: chunked")
    {
        Ok(decode_chunked(body))
    } else {
        Ok(body.to_string())
    }
}

fn decode_chunked(input: &str) -> String {
    let mut out = String::new();
    let mut rest = input;
    while let Some((size_line, after)) = rest.split_once("\r\n") {
        let size_hex = size_line.split(';').next().unwrap_or("").trim();
        let Ok(len) = usize::from_str_radix(size_hex, 16) else {
            break;
        };
        if len == 0 || after.len() < len {
            break;
        }
        out.push_str(&after[..len]);
        rest = after[len..].strip_prefix("\r\n").unwrap_or("");
    }
    out
}

pub async fn get_version(port: u16) -> Result<CdpVersionInfo> {
    let body = loopback_http(port, "GET", "/json/version").await?;
    serde_json::from_str(&body).context("failed to parse CDP /json/version")
}

pub async fn list_targets(port: u16) -> Result<Vec<CdpTarget>> {
    let body = loopback_http(port, "GET", "/json/list").await?;
    let all: Vec<CdpTarget> =
        serde_json::from_str(&body).context("failed to parse CDP /json/list")?;
    Ok(all
        .into_iter()
        .filter(|t| t.target_type == "page")
        .collect())
}

pub async fn new_target(port: u16, url: &str) -> Result<CdpTarget> {
    let encoded = percent_encode_query(url);
    let path = format!("/json/new?{}", encoded);
    // Chrome >= 111 requires PUT for /json/new; fall back to GET for older Chromium builds
    let body = match loopback_http(port, "PUT", &path).await {
        Ok(b) => b,
        Err(_) => loopback_http(port, "GET", &path).await?,
    };
    serde_json::from_str(&body).context("failed to parse CDP /json/new target")
}

pub async fn close_target(port: u16, target_id: &str) -> Result<()> {
    let _ = loopback_http(port, "GET", &format!("/json/close/{}", target_id)).await?;
    Ok(())
}

pub async fn activate_target(port: u16, target_id: &str) -> Result<()> {
    let _ = loopback_http(port, "GET", &format!("/json/activate/{}", target_id)).await?;
    Ok(())
}

fn percent_encode_query(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z'
            | b'a'..=b'z'
            | b'0'..=b'9'
            | b'-'
            | b'_'
            | b'.'
            | b'~'
            | b':'
            | b'/'
            | b'?'
            | b'&'
            | b'='
            | b'#'
            | b'%' => out.push(b as char),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

/// Parse `ws://127.0.0.1:9222/devtools/page/ABC` into `(host, port, path)`.
fn parse_ws_url(ws_url: &str) -> Result<(String, u16, String)> {
    let rest = ws_url
        .strip_prefix("ws://")
        .ok_or_else(|| anyhow!("Unsupported CDP WebSocket URL: {}", ws_url))?;
    let (host_port, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    let (host, port_str) = host_port
        .rsplit_once(':')
        .ok_or_else(|| anyhow!("Missing port in CDP WebSocket URL: {}", ws_url))?;
    let port: u16 = port_str.parse().context("invalid port in CDP WS URL")?;
    Ok((host.to_string(), port, path.to_string()))
}

/// Execute a single CDP JSON-RPC method call over RFC 6455 WebSocket on loopback.
pub async fn cdp_call(ws_url: &str, method: &str, params: Value) -> Result<Value> {
    let results = cdp_call_batch(ws_url, vec![(method.to_string(), params)]).await?;
    results
        .into_iter()
        .next()
        .ok_or_else(|| anyhow!("Empty CDP response"))
}

/// Execute a sequence of CDP commands over a single WebSocket connection (fast & clean).
pub async fn cdp_call_batch(
    ws_url: &str,
    commands: Vec<(String, Value)>,
) -> Result<Vec<Value>> {
    let (host, port, path) = parse_ws_url(ws_url)?;
    let mut stream = tokio::time::timeout(
        Duration::from_secs(4),
        TcpStream::connect((host.as_str(), port)),
    )
    .await
    .map_err(|_| anyhow!("Timed out connecting to CDP WebSocket {}", ws_url))??;

    // 1. RFC 6455 HTTP/1.1 Upgrade handshake
    let key_bytes = uuid::Uuid::new_v4().into_bytes();
    let ws_key = BASE64.encode(key_bytes);
    let handshake = format!(
        "GET {} HTTP/1.1\r\n\
         Host: {}:{}\r\n\
         Upgrade: websocket\r\n\
         Connection: Upgrade\r\n\
         Sec-WebSocket-Key: {}\r\n\
         Sec-WebSocket-Version: 13\r\n\r\n",
        path, host, port, ws_key
    );
    stream.write_all(handshake.as_bytes()).await?;
    stream.flush().await?;

    // Read HTTP response headers byte-by-byte until \r\n\r\n so we never over-read WS frames
    let mut hdr_buf = Vec::with_capacity(512);
    let mut byte = [0u8; 1];
    tokio::time::timeout(Duration::from_secs(4), async {
        loop {
            stream.read_exact(&mut byte).await?;
            hdr_buf.push(byte[0]);
            if hdr_buf.ends_with(b"\r\n\r\n") {
                break;
            }
            if hdr_buf.len() > 16384 {
                return Err(anyhow!("CDP WebSocket handshake header too large"));
            }
        }
        Ok::<(), anyhow::Error>(())
    })
    .await
    .map_err(|_| anyhow!("Timed out waiting for CDP WebSocket upgrade"))??;

    let hdr_text = String::from_utf8_lossy(&hdr_buf);
    if !hdr_text.starts_with("HTTP/1.1 101") {
        return Err(anyhow!(
            "CDP WebSocket upgrade failed: {}",
            hdr_text.lines().next().unwrap_or("")
        ));
    }

    // 2. Send each command and await its matching response ID
    let mut outputs = Vec::with_capacity(commands.len());
    for (idx, (method, params)) in commands.into_iter().enumerate() {
        let req_id = (idx as u64) + 1;
        let payload = json!({
            "id": req_id,
            "method": method,
            "params": params,
        })
        .to_string();
        ws_write_frame(&mut stream, 0x1, payload.as_bytes()).await?;

        let response = tokio::time::timeout(Duration::from_secs(15), async {
            loop {
                let (opcode, data) = ws_read_message(&mut stream).await?;
                match opcode {
                    0x1 => {
                        // Text frame
                        let val: Value = match serde_json::from_slice(&data) {
                            Ok(v) => v,
                            Err(_) => continue,
                        };
                        if val.get("id").and_then(|v| v.as_u64()) == Some(req_id) {
                            if let Some(err) = val.get("error") {
                                let msg = err
                                    .get("message")
                                    .and_then(|m| m.as_str())
                                    .unwrap_or("Unknown CDP error");
                                return Err(anyhow!("CDP {} error: {}", method, msg));
                            }
                            return Ok(val.get("result").cloned().unwrap_or(Value::Null));
                        }
                        // Ignore asynchronous CDP events (no matching id)
                    }
                    0x9 => {
                        // Ping -> Pong
                        let _ = ws_write_frame(&mut stream, 0xA, &data).await;
                    }
                    0x8 => {
                        return Err(anyhow!("CDP WebSocket closed before response for {}", method));
                    }
                    _ => {}
                }
            }
        })
        .await
        .map_err(|_| anyhow!("CDP command '{}' timed out after 15s", method))??;

        outputs.push(response);
    }

    // Politely send Close frame
    let _ = ws_write_frame(&mut stream, 0x8, &[]).await;
    Ok(outputs)
}

async fn ws_write_frame(stream: &mut TcpStream, opcode: u8, payload: &[u8]) -> Result<()> {
    let mut header = Vec::with_capacity(14 + payload.len());
    header.push(0x80 | (opcode & 0x0F)); // FIN = 1

    let len = payload.len();
    if len <= 125 {
        header.push(0x80 | (len as u8)); // MASK = 1 (required for clients)
    } else if len <= 65535 {
        header.push(0x80 | 126);
        header.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        header.push(0x80 | 127);
        header.extend_from_slice(&(len as u64).to_be_bytes());
    }

    let mask = uuid::Uuid::new_v4().into_bytes();
    let mask_key = [mask[0], mask[1], mask[2], mask[3]];
    header.extend_from_slice(&mask_key);

    for (i, b) in payload.iter().enumerate() {
        header.push(b ^ mask_key[i & 3]);
    }

    stream.write_all(&header).await?;
    stream.flush().await?;
    Ok(())
}

async fn ws_read_message(stream: &mut TcpStream) -> Result<(u8, Vec<u8>)> {
    let mut message_opcode = 0u8;
    let mut accumulated = Vec::new();

    loop {
        let mut h2 = [0u8; 2];
        stream.read_exact(&mut h2).await?;
        let fin = (h2[0] & 0x80) != 0;
        let opcode = h2[0] & 0x0F;
        let masked = (h2[1] & 0x80) != 0;
        let mut payload_len = (h2[1] & 0x7F) as u64;

        if payload_len == 126 {
            let mut ext = [0u8; 2];
            stream.read_exact(&mut ext).await?;
            payload_len = u16::from_be_bytes(ext) as u64;
        } else if payload_len == 127 {
            let mut ext = [0u8; 8];
            stream.read_exact(&mut ext).await?;
            payload_len = u64::from_be_bytes(ext);
        }

        // Guard against runaway allocations (max 32 MiB frame, plenty for 4K PNG screenshots)
        if payload_len > 32 * 1024 * 1024 {
            return Err(anyhow!("CDP WebSocket frame exceeds 32 MiB limit"));
        }

        let mask_key = if masked {
            let mut m = [0u8; 4];
            stream.read_exact(&mut m).await?;
            Some(m)
        } else {
            None
        };

        let mut payload = vec![0u8; payload_len as usize];
        if payload_len > 0 {
            stream.read_exact(&mut payload).await?;
        }
        if let Some(m) = mask_key {
            for (i, b) in payload.iter_mut().enumerate() {
                *b ^= m[i & 3];
            }
        }

        // Control frames (Ping/Pong/Close) are never fragmented
        if opcode >= 0x8 {
            return Ok((opcode, payload));
        }

        if opcode != 0 {
            message_opcode = opcode;
        }
        accumulated.extend_from_slice(&payload);

        if fin {
            return Ok((message_opcode, accumulated));
        }
    }
}
