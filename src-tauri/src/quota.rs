use chrono::{DateTime, Duration as ChronoDuration, Local, TimeZone, Utc};
use fleet_core::{
    AgentKind, AgentQuotaProvider, AgentQuotaReport, ModelTokenStat, ProxyConfig, QuotaWindow,
    TokenUsageSummary,
};
use serde_json::Value;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime};

/// Collects real account quota & local token usage across Claude Code, Codex, and Antigravity.
/// Runs strictly via sanctioned official CLI (`agy usage --json`) and local session logs
/// (`~/.codex/sessions`, `~/.claude/projects`), never reading credentials or keychains.
pub fn collect_agent_quotas(proxy_cfg: &ProxyConfig) -> AgentQuotaReport {
    let now = Utc::now().timestamp_millis();
    let claude = collect_claude_quota();
    let codex = collect_codex_quota();
    let agy = collect_agy_quota(proxy_cfg);

    AgentQuotaReport {
        providers: vec![claude, codex, agy],
        collected_at: now,
    }
}

// ---------------------------------------------------------------------------
// 1. Antigravity (`agy usage --json`)
// ---------------------------------------------------------------------------

fn resolve_agy_binary() -> Option<PathBuf> {
    if let Ok(path_var) = std::env::var("PATH") {
        let sep = if cfg!(target_os = "windows") { ';' } else { ':' };
        for dir in path_var.split(sep) {
            if dir.is_empty() {
                continue;
            }
            let cand = Path::new(dir).join(if cfg!(target_os = "windows") {
                "agy.exe"
            } else {
                "agy"
            });
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        for p in [
            "/opt/homebrew/bin/agy",
            "/usr/local/bin/agy",
            "/usr/bin/agy",
        ] {
            let pb = PathBuf::from(p);
            if pb.is_file() {
                return Some(pb);
            }
        }
        if let Some(home) = dirs::home_dir() {
            for rel in [".local/bin/agy", ".antigravity/bin/agy", "bin/agy"] {
                let pb = home.join(rel);
                if pb.is_file() {
                    return Some(pb);
                }
            }
        }
    }
    None
}

fn collect_agy_quota(proxy_cfg: &ProxyConfig) -> AgentQuotaProvider {
    let now = Utc::now().timestamp_millis();
    let Some(agy_bin) = resolve_agy_binary() else {
        return AgentQuotaProvider {
            kind: AgentKind::Agy,
            name: "Antigravity".into(),
            available: false,
            status: "unavailable".into(),
            plan: None,
            source: "agy usage --json".into(),
            windows: vec![],
            usage: None,
            note: Some("未检测到本机安装 agy CLI".into()),
            error: None,
            updated_at: now,
        };
    };

    let mut cmd = Command::new(&agy_bin);
    cmd.args(["usage", "--json"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    // If user configured a local proxy and it's alive, pass it cleanly so agy reaches Google APIs
    let health = crate::config::probe_proxy_health(proxy_cfg);
    if health.http_alive || health.socks_alive {
        if !proxy_cfg.http_proxy.trim().is_empty() {
            cmd.env("http_proxy", proxy_cfg.http_proxy.trim());
            cmd.env("HTTP_PROXY", proxy_cfg.http_proxy.trim());
        }
        if !proxy_cfg.https_proxy.trim().is_empty() {
            cmd.env("https_proxy", proxy_cfg.https_proxy.trim());
            cmd.env("HTTPS_PROXY", proxy_cfg.https_proxy.trim());
        }
        if !proxy_cfg.all_proxy.trim().is_empty() {
            cmd.env("all_proxy", proxy_cfg.all_proxy.trim());
            cmd.env("ALL_PROXY", proxy_cfg.all_proxy.trim());
        }
    }

    let output = match run_command_with_timeout(cmd, Duration::from_secs(10)) {
        Ok(out) => out,
        Err(err) => {
            return AgentQuotaProvider {
                kind: AgentKind::Agy,
                name: "Antigravity".into(),
                available: true,
                status: "error".into(),
                plan: None,
                source: "agy usage --json".into(),
                windows: vec![],
                usage: None,
                note: None,
                error: Some(err),
                updated_at: now,
            };
        }
    };

    let stdout = String::from_utf8_lossy(&output.stdout);
    match parse_agy_usage_json(&stdout) {
        Ok(windows) => AgentQuotaProvider {
            kind: AgentKind::Agy,
            name: "Antigravity".into(),
            available: true,
            status: "ok".into(),
            plan: Some("Official API".into()),
            source: "agy usage --json".into(),
            windows,
            usage: None,
            note: Some("官方实时账号额度（每 5 小时与每周双窗口）".into()),
            error: None,
            updated_at: now,
        },
        Err(err) => {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let msg = if !stderr.trim().is_empty() {
                stderr.lines().last().unwrap_or(&err).to_string()
            } else {
                err
            };
            AgentQuotaProvider {
                kind: AgentKind::Agy,
                name: "Antigravity".into(),
                available: true,
                status: "error".into(),
                plan: None,
                source: "agy usage --json".into(),
                windows: vec![],
                usage: None,
                note: Some("请确认已在终端执行 `agy login` 并可访问网络".into()),
                error: Some(msg),
                updated_at: now,
            }
        }
    }
}

pub(crate) fn parse_agy_usage_json(raw: &str) -> Result<Vec<QuotaWindow>, String> {
    // agy may emit diagnostic lines before/after JSON; extract the JSON object cleanly
    let trimmed = raw.trim();
    let json_slice = if let Some(start) = trimmed.find('{') {
        &trimmed[start..]
    } else {
        return Err("agy usage 未返回有效 JSON".into());
    };
    let val: Value = serde_json::from_str(json_slice)
        .map_err(|e| format!("解析 agy usage JSON 失败: {}", e))?;

    let groups = val
        .pointer("/command/data/groups")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "agy usage JSON 中缺少 quota groups".to_string())?;

    let mut windows = Vec::new();
    for grp in groups {
        let grp_name = grp.get("name").and_then(|v| v.as_str()).unwrap_or("Models");
        let short_grp = if grp_name.to_ascii_lowercase().contains("gemini") {
            "Gemini"
        } else if grp_name.to_ascii_lowercase().contains("claude") {
            "Claude / GPT"
        } else {
            grp_name
        };

        if let Some(buckets) = grp.get("buckets").and_then(|v| v.as_array()) {
            for b in buckets {
                let id = b
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("bucket")
                    .to_string();
                let win_tag = b.get("window").and_then(|v| v.as_str()).unwrap_or("");
                let win_label = match win_tag {
                    "5h" => "5 小时额度",
                    "weekly" => "周额度",
                    other if !other.is_empty() => other,
                    _ => b.get("name").and_then(|v| v.as_str()).unwrap_or("额度"),
                };
                let rem_frac = b.get("remaining_fraction").and_then(|v| v.as_f64());
                let remaining_percent = rem_frac.map(|f| (f * 100.0).clamp(0.0, 100.0));
                let used_percent = remaining_percent.map(|r| (100.0 - r).clamp(0.0, 100.0));
                let reset_at = b
                    .get("reset_time")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                    .map(|dt| dt.timestamp_millis());
                let detail = b
                    .get("description")
                    .and_then(|v| v.as_str())
                    .map(String::from);

                windows.push(QuotaWindow {
                    id,
                    label: format!("{} · {}", short_grp, win_label),
                    remaining_percent,
                    used_percent,
                    reset_at,
                    detail,
                });
            }
        }
    }

    if windows.is_empty() {
        return Err("agy usage 返回空额度列表".into());
    }
    Ok(windows)
}

fn run_command_with_timeout(
    mut cmd: Command,
    timeout: Duration,
) -> Result<std::process::Output, String> {
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动命令: {}", e))?;
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                return child
                    .wait_with_output()
                    .map_err(|e| format!("读取命令输出失败: {}", e));
            }
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!("查询超时（>{}s）", timeout.as_secs()));
                }
                std::thread::sleep(Duration::from_millis(60));
            }
            Err(e) => return Err(format!("等待子进程失败: {}", e)),
        }
    }
}

// ---------------------------------------------------------------------------
// 2. Codex (`~/.codex/sessions/YYYY/MM/DD/*.jsonl`)
// ---------------------------------------------------------------------------

fn collect_codex_quota() -> AgentQuotaProvider {
    let now = Utc::now().timestamp_millis();
    let Some(home) = dirs::home_dir() else {
        return unavailable_provider(AgentKind::Codex, "Codex", "~/.codex/sessions", "无法定位主目录");
    };
    let sessions_dir = home.join(".codex").join("sessions");
    if !sessions_dir.is_dir() {
        return unavailable_provider(
            AgentKind::Codex,
            "Codex",
            "~/.codex/sessions",
            "未检测到本地 Codex 会话记录（运行一次 codex 后自动显示）",
        );
    }

    let cutoff_7d = SystemTime::now()
        .checked_sub(Duration::from_secs(7 * 86400))
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let mut files = collect_recent_jsonl(&sessions_dir, 4, cutoff_7d);
    if files.is_empty() {
        // Fall back to newest 5 files of any age so rate_limits still display
        files = collect_recent_jsonl(&sessions_dir, 4, SystemTime::UNIX_EPOCH);
    }
    files.sort_by(|a, b| b.1.cmp(&a.1));
    files.truncate(60);

    if files.is_empty() {
        return unavailable_provider(
            AgentKind::Codex,
            "Codex",
            "~/.codex/sessions",
            "尚未产生 Codex 使用记录",
        );
    }

    let now_utc = Utc::now();
    let cutoff_5h = now_utc - ChronoDuration::hours(5);
    let today_local = Local::now().date_naive();

    let mut latest_rl_ts: i64 = -1;
    let mut latest_plan: Option<String> = None;
    let mut latest_windows: Vec<QuotaWindow> = Vec::new();
    let mut credits_note: Option<String> = None;

    let mut usage = TokenUsageSummary::default();

    for (path, _) in &files {
        let Ok(file) = File::open(path) else { continue };
        let reader = BufReader::new(file);

        let mut session_max_total: u64 = 0;
        let mut session_max_in: u64 = 0;
        let mut session_max_out: u64 = 0;
        let mut session_max_cache: u64 = 0;
        let mut session_ts: Option<DateTime<Utc>> = None;

        for line in reader.lines().map_while(Result::ok) {
            if !line.contains("token_count") && !line.contains("rate_limits") {
                continue;
            }
            let Ok(val) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let ts = val
                .get("timestamp")
                .and_then(|v| v.as_str())
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.with_timezone(&Utc));
            if let Some(t) = ts {
                session_ts = Some(t);
            }

            let payload = val.get("payload").unwrap_or(&val);

            // Track latest official rate_limits snapshot
            if let Some(rl) = payload.get("rate_limits").filter(|v| v.is_object()) {
                let ts_ms = ts.map(|t| t.timestamp_millis()).unwrap_or(0);
                if ts_ms >= latest_rl_ts {
                    latest_rl_ts = ts_ms;
                    if let Some((plan, wins, cnote)) = parse_codex_rate_limits(rl) {
                        latest_plan = plan;
                        latest_windows = wins;
                        credits_note = cnote;
                    }
                }
            }

            // Track per-turn token usage deltas accurately
            if let Some(last_u) = payload.pointer("/info/last_token_usage") {
                let in_t = last_u.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                let cache_t = last_u
                    .get("cached_input_tokens")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                let out_t = last_u.get("output_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                let tot = last_u
                    .get("total_tokens")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(in_t + out_t);

                if let Some(t) = ts {
                    usage.week_tokens = usage.week_tokens.saturating_add(tot);
                    if t >= cutoff_5h {
                        usage.window_5h_tokens = usage.window_5h_tokens.saturating_add(tot);
                        usage.window_5h_messages = usage.window_5h_messages.saturating_add(1);
                    }
                    if t.with_timezone(&Local).date_naive() == today_local {
                        usage.today_tokens = usage.today_tokens.saturating_add(tot);
                        usage.today_input_tokens = usage.today_input_tokens.saturating_add(in_t);
                        usage.today_output_tokens = usage.today_output_tokens.saturating_add(out_t);
                        usage.today_cache_read_tokens =
                            usage.today_cache_read_tokens.saturating_add(cache_t);
                        usage.today_messages = usage.today_messages.saturating_add(1);
                    }
                }
            } else if let Some(tot_u) = payload.pointer("/info/total_token_usage") {
                let tot = tot_u.get("total_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                if tot > session_max_total {
                    session_max_total = tot;
                    session_max_in = tot_u.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                    session_max_out = tot_u.get("output_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
                    session_max_cache = tot_u
                        .get("cached_input_tokens")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0);
                }
            }
        }

        // Fallback if session only logged total_token_usage without last_token_usage
        if usage.week_tokens == 0 && session_max_total > 0 {
            usage.week_tokens = usage.week_tokens.saturating_add(session_max_total);
            if let Some(t) = session_ts {
                if t.with_timezone(&Local).date_naive() == today_local {
                    usage.today_tokens = usage.today_tokens.saturating_add(session_max_total);
                    usage.today_input_tokens =
                        usage.today_input_tokens.saturating_add(session_max_in);
                    usage.today_output_tokens =
                        usage.today_output_tokens.saturating_add(session_max_out);
                    usage.today_cache_read_tokens =
                        usage.today_cache_read_tokens.saturating_add(session_max_cache);
                }
            }
        }
    }

    let note = credits_note.or_else(|| {
        if latest_windows.is_empty() {
            Some("暂未采集到 Codex 限额事件，仅展示本地 Token 统计".into())
        } else {
            Some("来自最近一次 Codex 会话上报的官方窗口限额".into())
        }
    });

    AgentQuotaProvider {
        kind: AgentKind::Codex,
        name: "Codex".into(),
        available: true,
        status: "ok".into(),
        plan: latest_plan,
        source: "~/.codex/sessions".into(),
        windows: latest_windows,
        usage: Some(usage),
        note,
        error: None,
        updated_at: now,
    }
}

pub(crate) fn parse_codex_rate_limits(
    rl: &Value,
) -> Option<(Option<String>, Vec<QuotaWindow>, Option<String>)> {
    let plan = rl
        .get("plan_type")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| {
            let mut chars = s.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                None => s.to_string(),
            }
        });

    let mut windows = Vec::new();
    for (slot, default_label) in [("primary", "主窗口额度"), ("secondary", "周窗口额度")] {
        if let Some(w) = rl.get(slot).filter(|v| v.is_object()) {
            let used = w.get("used_percent").and_then(|v| v.as_f64());
            let rem = used.map(|u| (100.0 - u).clamp(0.0, 100.0));
            let win_mins = w.get("window_minutes").and_then(|v| v.as_u64());
            let label = match win_mins {
                Some(m) if m == 300 => "5 小时额度".to_string(),
                Some(m) if m == 10080 => "周额度 (7 天)".to_string(),
                Some(m) if m >= 40000 => format!("月度额度 ({} 天)", m / 1440),
                Some(m) if m >= 1440 => format!("{} 天窗口", m / 1440),
                Some(m) if m >= 60 => format!("{} 小时窗口", m / 60),
                _ => default_label.to_string(),
            };
            let reset_at = w
                .get("resets_at")
                .and_then(|v| v.as_i64())
                .map(|secs| if secs > 10_000_000_000 { secs } else { secs * 1000 });
            windows.push(QuotaWindow {
                id: format!("codex-{}", slot),
                label,
                remaining_percent: rem,
                used_percent: used.map(|u| u.clamp(0.0, 100.0)),
                reset_at,
                detail: None,
            });
        }
    }

    let credits_note = rl.get("credits").and_then(|c| {
        if c.get("unlimited").and_then(|v| v.as_bool()) == Some(true) {
            Some("Credits: Unlimited".to_string())
        } else if c.get("has_credits").and_then(|v| v.as_bool()) == Some(true) {
            c.get("balance")
                .and_then(|b| b.as_str().map(String::from).or_else(|| b.as_f64().map(|n| format!("${:.2}", n))))
                .map(|bal| format!("额外 Credits 余额: {}", bal))
        } else {
            None
        }
    });

    Some((plan, windows, credits_note))
}

// ---------------------------------------------------------------------------
// 3. Claude Code (`~/.claude/projects/*/*.jsonl` + `stats-cache.json`)
// ---------------------------------------------------------------------------

fn collect_claude_quota() -> AgentQuotaProvider {
    let now = Utc::now().timestamp_millis();
    let Some(home) = dirs::home_dir() else {
        return unavailable_provider(
            AgentKind::Claude,
            "Claude Code",
            "~/.claude/projects",
            "无法定位主目录",
        );
    };
    let claude_dir = home.join(".claude");
    let projects_dir = claude_dir.join("projects");
    if !claude_dir.is_dir() {
        return unavailable_provider(
            AgentKind::Claude,
            "Claude Code",
            "~/.claude/projects",
            "未检测到本地 Claude Code 数据目录",
        );
    }

    let cutoff_7d = SystemTime::now()
        .checked_sub(Duration::from_secs(7 * 86400))
        .unwrap_or(SystemTime::UNIX_EPOCH);
    let mut files = if projects_dir.is_dir() {
        collect_recent_jsonl(&projects_dir, 3, cutoff_7d)
    } else {
        vec![]
    };
    files.sort_by(|a, b| b.1.cmp(&a.1));
    files.truncate(80);

    let now_utc = Utc::now();
    let cutoff_5h = now_utc - ChronoDuration::hours(5);
    let cutoff_7d_utc = now_utc - ChronoDuration::days(7);
    let today_local = Local::now().date_naive();

    let mut usage = TokenUsageSummary::default();
    let mut model_totals: HashMap<String, u64> = HashMap::new();
    let mut today_cost_usd: f64 = 0.0;

    // Deduplicate streaming chunks by message.id so we never double-count turns
    let mut seen_msg_ids: HashMap<String, (u64, u64, u64, u64, String, DateTime<Utc>)> =
        HashMap::new();

    for (path, _) in &files {
        let Ok(file) = File::open(path) else { continue };
        let reader = BufReader::new(file);
        for line in reader.lines().map_while(Result::ok) {
            if !line.contains("\"usage\"") || !line.contains("input_tokens") {
                continue;
            }
            let Ok(val) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let Some(msg) = val.get("message") else {
                continue;
            };
            let Some(u) = msg.get("usage") else {
                continue;
            };
            let Some(ts) = val
                .get("timestamp")
                .and_then(|v| v.as_str())
                .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                .map(|dt| dt.with_timezone(&Utc))
            else {
                continue;
            };
            if ts < cutoff_7d_utc {
                continue;
            }

            let in_t = u.get("input_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
            let cache_create = u
                .get("cache_creation_input_tokens")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let cache_read = u
                .get("cache_read_input_tokens")
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            let out_t = u.get("output_tokens").and_then(|v| v.as_u64()).unwrap_or(0);
            let model = msg
                .get("model")
                .and_then(|v| v.as_str())
                .unwrap_or("claude")
                .to_string();

            let msg_key = msg
                .get("id")
                .and_then(|v| v.as_str())
                .map(String::from)
                .unwrap_or_else(|| format!("{}:{}", ts.timestamp_nanos_opt().unwrap_or(0), out_t));

            // Keep the final/largest output_tokens record for each message id
            seen_msg_ids
                .entry(msg_key)
                .and_modify(|entry| {
                    if out_t >= entry.3 {
                        *entry = (in_t, cache_create, cache_read, out_t, model.clone(), ts);
                    }
                })
                .or_insert((in_t, cache_create, cache_read, out_t, model, ts));
        }
    }

    for (in_t, cache_create, cache_read, out_t, model, ts) in seen_msg_ids.into_values() {
        let tot = in_t + cache_create + cache_read + out_t;
        usage.week_tokens = usage.week_tokens.saturating_add(tot);
        *model_totals.entry(model.clone()).or_insert(0) += tot;

        if ts >= cutoff_5h {
            usage.window_5h_tokens = usage.window_5h_tokens.saturating_add(tot);
            usage.window_5h_messages = usage.window_5h_messages.saturating_add(1);
        }
        if ts.with_timezone(&Local).date_naive() == today_local {
            usage.today_tokens = usage.today_tokens.saturating_add(tot);
            usage.today_input_tokens = usage
                .today_input_tokens
                .saturating_add(in_t + cache_create);
            usage.today_output_tokens = usage.today_output_tokens.saturating_add(out_t);
            usage.today_cache_read_tokens = usage.today_cache_read_tokens.saturating_add(cache_read);
            usage.today_messages = usage.today_messages.saturating_add(1);
            today_cost_usd += estimate_claude_cost(&model, in_t, cache_create, cache_read, out_t);
        }
    }

    let mut top_models: Vec<ModelTokenStat> = model_totals
        .into_iter()
        .map(|(model, tokens)| ModelTokenStat { model, tokens })
        .collect();
    top_models.sort_by(|a, b| b.tokens.cmp(&a.tokens));
    top_models.truncate(3);
    usage.top_models = top_models;
    if usage.today_tokens > 0 {
        usage.estimated_today_usd = Some((today_cost_usd * 100.0).round() / 100.0);
    }

    // Check if ~/.claude/settings.json uses a custom API base URL vs Anthropic subscription
    let plan = detect_claude_mode(&claude_dir);

    AgentQuotaProvider {
        kind: AgentKind::Claude,
        name: "Claude Code".into(),
        available: true,
        status: "ok".into(),
        plan: Some(plan),
        source: "~/.claude/projects".into(),
        windows: vec![],
        usage: Some(usage),
        note: Some("本地实时统计（5h 滚动窗口 / 今日 / 近 7 天）；订阅官方剩余 % 可在 Claude 终端运行 /usage 查看".into()),
        error: None,
        updated_at: now,
    }
}

fn detect_claude_mode(claude_dir: &Path) -> String {
    let settings = claude_dir.join("settings.json");
    if let Ok(raw) = fs::read_to_string(settings) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            if let Some(base) = v
                .pointer("/env/ANTHROPIC_BASE_URL")
                .and_then(|x| x.as_str())
                .filter(|s| !s.trim().is_empty() && !s.contains("anthropic.com"))
            {
                let host = base
                    .trim_start_matches("https://")
                    .trim_start_matches("http://")
                    .split('/')
                    .next()
                    .unwrap_or("Custom API");
                return format!("API ({})", host);
            }
        }
    }
    "Local Logs".into()
}

/// Rough API-equivalent USD estimate for Claude Code local usage visibility.
fn estimate_claude_cost(
    model: &str,
    input: u64,
    cache_create: u64,
    cache_read: u64,
    output: u64,
) -> f64 {
    let m = model.to_ascii_lowercase();
    let (in_rate, out_rate) = if m.contains("opus") {
        (15.0, 75.0)
    } else if m.contains("haiku") {
        (0.8, 4.0)
    } else {
        // Sonnet default
        (3.0, 15.0)
    };
    let in_cost = (input as f64 / 1_000_000.0) * in_rate;
    let cc_cost = (cache_create as f64 / 1_000_000.0) * (in_rate * 1.25);
    let cr_cost = (cache_read as f64 / 1_000_000.0) * (in_rate * 0.10);
    let out_cost = (output as f64 / 1_000_000.0) * out_rate;
    in_cost + cc_cost + cr_cost + out_cost
}

fn collect_recent_jsonl(root: &Path, max_depth: usize, cutoff: SystemTime) -> Vec<(PathBuf, SystemTime)> {
    let mut out = Vec::new();
    walk_jsonl(root, max_depth, cutoff, &mut out);
    out
}

fn walk_jsonl(dir: &Path, depth: usize, cutoff: SystemTime, out: &mut Vec<(PathBuf, SystemTime)>) {
    if depth == 0 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let p = entry.path();
        if let Ok(meta) = entry.metadata() {
            if meta.is_dir() {
                walk_jsonl(&p, depth - 1, cutoff, out);
            } else if meta.is_file()
                && p.extension().and_then(|e| e.to_str()) == Some("jsonl")
            {
                let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                if modified >= cutoff {
                    out.push((p, modified));
                }
            }
        }
    }
}

fn unavailable_provider(
    kind: AgentKind,
    name: &str,
    source: &str,
    note: &str,
) -> AgentQuotaProvider {
    let _ = Utc.timestamp_opt(0, 0);
    AgentQuotaProvider {
        kind,
        name: name.into(),
        available: false,
        status: "unavailable".into(),
        plan: None,
        source: source.into(),
        windows: vec![],
        usage: None,
        note: Some(note.into()),
        error: None,
        updated_at: Utc::now().timestamp_millis(),
    }
}
