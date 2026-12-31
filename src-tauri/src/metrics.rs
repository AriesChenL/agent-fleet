use crate::broker::MessageBroker;
use crate::config;
use crate::pty_manager::PtyManager;
use chrono::Utc;
use fleet_core::{ResourceMetrics, SessionResourceUsage, StorageCleanupResult};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Debug, Clone)]
struct ProcEntry {
    pid: u32,
    ppid: u32,
    pgid: i32,
    rss_bytes: u64,
}

#[cfg(unix)]
fn snapshot_process_table() -> HashMap<u32, ProcEntry> {
    let mut table = HashMap::new();
    let Ok(output) = Command::new("ps")
        .args(["-eo", "pid=,ppid=,pgid=,rss="])
        .output()
    else {
        return table;
    };
    if !output.status.success() {
        return table;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    for line in stdout.lines() {
        let mut parts = line.split_whitespace();
        let Some(pid) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
            continue;
        };
        let Some(ppid) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
            continue;
        };
        let Some(pgid) = parts.next().and_then(|s| s.parse::<i32>().ok()) else {
            continue;
        };
        // `ps` reports RSS in KiB on both macOS and Linux
        let Some(rss_kib) = parts.next().and_then(|s| s.parse::<u64>().ok()) else {
            continue;
        };
        table.insert(
            pid,
            ProcEntry {
                pid,
                ppid,
                pgid,
                rss_bytes: rss_kib.saturating_mul(1024),
            },
        );
    }
    table
}

#[cfg(target_os = "windows")]
fn snapshot_process_table() -> HashMap<u32, ProcEntry> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let mut table = HashMap::new();
    // Best-effort process RSS query for current app PID via tasklist CSV
    // CREATE_NO_WINDOW prevents a visible console window from flashing on every poll.
    let pid = std::process::id();
    let filter = format!("PID eq {}", pid);
    if let Ok(output) = Command::new("tasklist")
        .args(["/FI", &filter, "/FO", "CSV", "/NH"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
    {
        if output.status.success() {
            let text = String::from_utf8_lossy(&output.stdout);
            if let Some(line) = text.lines().next() {
                // CSV columns: "Image Name","PID","Session Name","Session#","Mem Usage"
                let cols: Vec<&str> = line.split("\",\"").collect();
                if let Some(mem_col) = cols.last() {
                    let digits: String = mem_col.chars().filter(|c| c.is_ascii_digit()).collect();
                    if let Ok(kib) = digits.parse::<u64>() {
                        table.insert(
                            pid,
                            ProcEntry {
                                pid,
                                ppid: 0,
                                pgid: 0,
                                rss_bytes: kib.saturating_mul(1024),
                            },
                        );
                    }
                }
            }
        }
    }
    table
}

fn dir_size_bytes(path: &Path, max_depth: usize) -> u64 {
    if max_depth == 0 {
        return 0;
    }
    let Ok(meta) = fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.is_file() {
        return meta.len();
    }
    if !meta.is_dir() {
        return 0;
    }
    let Ok(entries) = fs::read_dir(path) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let p = entry.path();
        if let Ok(m) = entry.metadata() {
            if m.is_file() {
                total = total.saturating_add(m.len());
            } else if m.is_dir() {
                total = total.saturating_add(dir_size_bytes(&p, max_depth - 1));
            }
        }
    }
    total
}

fn detect_app_bundle_size() -> u64 {
    let Ok(exe) = std::env::current_exe() else {
        return 0;
    };
    // On macOS, walk up to `*.app` bundle root so we measure the true installed app bundle size
    #[cfg(target_os = "macos")]
    {
        let mut cur: Option<&Path> = Some(exe.as_path());
        while let Some(p) = cur {
            if p.extension().and_then(|e| e.to_str()) == Some("app") {
                return dir_size_bytes(p, 8);
            }
            cur = p.parent();
        }
    }
    // Fallback (dev binary / Windows / Linux): measure executable size
    fs::metadata(&exe).map(|m| m.len()).unwrap_or(0)
}

fn scan_mcp_temp_files() -> Vec<(PathBuf, u64)> {
    let tmp = std::env::temp_dir();
    let Ok(entries) = fs::read_dir(&tmp) else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        if name_str.starts_with("agent-fleet-mcp-") && name_str.ends_with(".json") {
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            found.push((entry.path(), size));
        }
    }
    found
}

/// Collects real OS process-tree memory usage + disk storage metrics for Agent Fleet and all active sessions.
pub fn collect_resource_metrics(pty: &PtyManager, broker: &MessageBroker) -> ResourceMetrics {
    let proc_table = snapshot_process_table();
    let app_pid = std::process::id();

    // Build parent -> children adjacency list for fast descendant traversal
    let mut children_by_ppid: HashMap<u32, Vec<u32>> = HashMap::new();
    for entry in proc_table.values() {
        children_by_ppid
            .entry(entry.ppid)
            .or_default()
            .push(entry.pid);
    }

    let (session_snaps, _active_temps) = pty.resource_snapshots();
    let mut claimed_agent_pids: HashSet<u32> = HashSet::new();
    let mut session_usages: Vec<SessionResourceUsage> = Vec::with_capacity(session_snaps.len());
    let mut rust_buffers_bytes: u64 = broker.approx_memory_bytes();

    // 1. Measure each running session's full process tree (shell + agent CLI + subagents + MCP servers)
    for (sid, sname, kind, child_pid, pgid, buf_bytes) in session_snaps {
        rust_buffers_bytes = rust_buffers_bytes.saturating_add(buf_bytes);
        let mut tree_pids: HashSet<u32> = HashSet::new();
        let mut queue: VecDeque<u32> = VecDeque::new();

        if let Some(cpid) = child_pid {
            if proc_table.contains_key(&cpid) {
                tree_pids.insert(cpid);
                queue.push_back(cpid);
            }
        }
        // Also capture any process sharing the PTY's process group (in case wrapper shell exec'd/exited)
        if let Some(pg) = pgid.filter(|&g| g > 1) {
            for entry in proc_table.values() {
                if entry.pgid == pg && entry.pid != app_pid && tree_pids.insert(entry.pid) {
                    queue.push_back(entry.pid);
                }
            }
        }

        while let Some(pid) = queue.pop_front() {
            if let Some(kids) = children_by_ppid.get(&pid) {
                for &k in kids {
                    if k != app_pid && tree_pids.insert(k) {
                        queue.push_back(k);
                    }
                }
            }
        }

        let mut rss = 0u64;
        for &pid in &tree_pids {
            claimed_agent_pids.insert(pid);
            if let Some(e) = proc_table.get(&pid) {
                rss = rss.saturating_add(e.rss_bytes);
            }
        }

        session_usages.push(SessionResourceUsage {
            session_id: sid,
            session_name: sname,
            kind,
            rss_bytes: rss,
            process_count: tree_pids.len() as u32,
            buffer_bytes: buf_bytes,
        });
    }

    session_usages.sort_by(|a, b| b.rss_bytes.cmp(&a.rss_bytes));

    // 2. Measure Agent Fleet main process + WKWebView/WebContent helper children (excluding agent subtrees)
    let mut app_pids: HashSet<u32> = HashSet::new();
    let mut app_queue: VecDeque<u32> = VecDeque::new();
    if proc_table.contains_key(&app_pid) {
        app_pids.insert(app_pid);
        app_queue.push_back(app_pid);
    }
    while let Some(pid) = app_queue.pop_front() {
        if let Some(kids) = children_by_ppid.get(&pid) {
            for &k in kids {
                if !claimed_agent_pids.contains(&k) && app_pids.insert(k) {
                    app_queue.push_back(k);
                }
            }
        }
    }

    let app_rss_bytes: u64 = app_pids
        .iter()
        .filter_map(|pid| proc_table.get(pid))
        .map(|e| e.rss_bytes)
        .sum();
    let agents_rss_bytes: u64 = claimed_agent_pids
        .iter()
        .filter_map(|pid| proc_table.get(pid))
        .map(|e| e.rss_bytes)
        .sum();
    let total_rss_bytes = app_rss_bytes.saturating_add(agents_rss_bytes);
    let total_process_count = (app_pids.len() + claimed_agent_pids.len()) as u32;

    // 3. Measure disk storage footprint
    let cfg_dir = config::config_dir();
    let config_dir_bytes = dir_size_bytes(&cfg_dir, 4);
    let temp_files = scan_mcp_temp_files();
    let temp_files_count = temp_files.len() as u32;
    let temp_files_bytes: u64 = temp_files.iter().map(|(_, sz)| *sz).sum();
    let app_bundle_bytes = detect_app_bundle_size();
    let total_data_bytes = config_dir_bytes.saturating_add(temp_files_bytes);

    ResourceMetrics {
        app_rss_bytes,
        agents_rss_bytes,
        total_rss_bytes,
        rust_buffers_bytes,
        total_process_count,
        sessions: session_usages,
        config_dir_path: cfg_dir.to_string_lossy().to_string(),
        config_dir_bytes,
        temp_files_count,
        temp_files_bytes,
        app_bundle_bytes,
        total_data_bytes,
        collected_at: Utc::now().timestamp_millis(),
    }
}

/// Removes orphaned `/tmp/agent-fleet-mcp-*.json` files that are no longer referenced by any live session.
pub fn cleanup_stale_temp_files(pty: &PtyManager) -> StorageCleanupResult {
    let (_, active_temps) = pty.resource_snapshots();
    let all_temps = scan_mcp_temp_files();
    let mut removed_files = 0u32;
    let mut freed_bytes = 0u64;

    for (path, size) in all_temps {
        if !active_temps.contains(&path) {
            if fs::remove_file(&path).is_ok() {
                removed_files += 1;
                freed_bytes = freed_bytes.saturating_add(size);
            }
        }
    }

    StorageCleanupResult {
        removed_files,
        freed_bytes,
    }
}
