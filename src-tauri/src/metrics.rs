use crate::broker::MessageBroker;
use crate::config;
use crate::pty_manager::PtyManager;
use chrono::Utc;
use fleet_core::{ResourceMetrics, SessionResourceUsage, StorageCleanupResult};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::process::Command;
use std::time::Instant;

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
    use std::mem::{size_of, zeroed};
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::ProcessStatus::{
        K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
        PROCESS_MEMORY_COUNTERS_EX2,
    };
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

    let mut table = HashMap::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == INVALID_HANDLE_VALUE || snap.is_null() {
            return table;
        }

        let mut entry: PROCESSENTRY32W = zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;

        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let pid = entry.th32ProcessID;
                let ppid = entry.th32ParentProcessID;
                let mut rss_bytes = 0u64;

                if pid != 0 {
                    let hproc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                    if !hproc.is_null() {
                        // Prefer PrivateWorkingSetSize (EX2) — matches Windows Task Manager's exact
                        // "Memory (Private Working Set)" metric and avoids counting shared DLLs
                        // (like the ~105 MB msedge.dll) 6x across every WebView2 child process.
                        let mut pmc2: PROCESS_MEMORY_COUNTERS_EX2 = zeroed();
                        pmc2.cb = size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32;
                        if K32GetProcessMemoryInfo(
                            hproc,
                            &mut pmc2 as *mut PROCESS_MEMORY_COUNTERS_EX2 as *mut PROCESS_MEMORY_COUNTERS,
                            size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32,
                        ) != 0
                            && pmc2.PrivateWorkingSetSize > 0
                        {
                            rss_bytes = pmc2.PrivateWorkingSetSize as u64;
                        } else {
                            let mut pmc_ex: PROCESS_MEMORY_COUNTERS_EX = zeroed();
                            pmc_ex.cb = size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
                            if K32GetProcessMemoryInfo(
                                hproc,
                                &mut pmc_ex as *mut PROCESS_MEMORY_COUNTERS_EX as *mut PROCESS_MEMORY_COUNTERS,
                                size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
                            ) != 0
                            {
                                rss_bytes = if pmc_ex.PrivateUsage > 0 {
                                    pmc_ex.PrivateUsage as u64
                                } else {
                                    pmc_ex.WorkingSetSize as u64
                                };
                            }
                        }
                        CloseHandle(hproc);
                    }
                }

                table.insert(
                    pid,
                    ProcEntry {
                        pid,
                        ppid,
                        pgid: 0,
                        rss_bytes,
                    },
                );

                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
    }
    table
}

/// Gently trims cold working-set pages for the current host process (e.g. on minimize-to-tray or cleanup).
pub fn trim_process_working_set() {
    #[cfg(target_os = "windows")]
    unsafe {
        use windows_sys::Win32::System::ProcessStatus::K32EmptyWorkingSet;
        use windows_sys::Win32::System::Threading::GetCurrentProcess;
        let _ = K32EmptyWorkingSet(GetCurrentProcess());
    }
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
    let rust_rss_bytes: u64 = proc_table.get(&app_pid).map(|e| e.rss_bytes).unwrap_or(0);
    let webview_rss_bytes: u64 = app_rss_bytes.saturating_sub(rust_rss_bytes);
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
        rust_rss_bytes,
        webview_rss_bytes,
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

    trim_process_working_set();

    StorageCleanupResult {
        removed_files,
        freed_bytes,
    }
}

/// Fast in-memory summary `(total_rss, rust_rss, webview_rss, agents_rss, process_count)`
/// without disk scanning, ideal for periodic system tray telemetry updates.
pub fn collect_quick_memory_summary(pty: &PtyManager) -> (u64, u64, u64, u64, u32) {
    let proc_table = snapshot_process_table();
    let app_pid = std::process::id();

    let mut children_by_ppid: HashMap<u32, Vec<u32>> = HashMap::new();
    for entry in proc_table.values() {
        children_by_ppid
            .entry(entry.ppid)
            .or_default()
            .push(entry.pid);
    }

    let (session_snaps, _) = pty.resource_snapshots();
    let mut claimed_agent_pids: HashSet<u32> = HashSet::new();

    for (_sid, _sname, _kind, child_pid, pgid, _buf_bytes) in session_snaps {
        let mut queue: VecDeque<u32> = VecDeque::new();
        if let Some(cpid) = child_pid {
            if proc_table.contains_key(&cpid) && claimed_agent_pids.insert(cpid) {
                queue.push_back(cpid);
            }
        }
        if let Some(pg) = pgid.filter(|&g| g > 1) {
            for entry in proc_table.values() {
                if entry.pgid == pg && entry.pid != app_pid && claimed_agent_pids.insert(entry.pid)
                {
                    queue.push_back(entry.pid);
                }
            }
        }
        while let Some(pid) = queue.pop_front() {
            if let Some(kids) = children_by_ppid.get(&pid) {
                for &k in kids {
                    if k != app_pid && claimed_agent_pids.insert(k) {
                        queue.push_back(k);
                    }
                }
            }
        }
    }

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

    let app_rss: u64 = app_pids
        .iter()
        .filter_map(|pid| proc_table.get(pid))
        .map(|e| e.rss_bytes)
        .sum();
    let rust_rss: u64 = proc_table.get(&app_pid).map(|e| e.rss_bytes).unwrap_or(0);
    let webview_rss: u64 = app_rss.saturating_sub(rust_rss);
    let agents_rss: u64 = claimed_agent_pids
        .iter()
        .filter_map(|pid| proc_table.get(pid))
        .map(|e| e.rss_bytes)
        .sum();
    let total_rss = app_rss.saturating_add(agents_rss);
    let count = (app_pids.len() + claimed_agent_pids.len()) as u32;
    (total_rss, rust_rss, webview_rss, agents_rss, count)
}

// ---------------------------------------------------------------------------
// Real-time Cross-Platform Network Throughput Sampler (Windows / macOS / Linux)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Default)]
pub struct NetworkSpeed {
    pub rx_bytes_per_sec: u64,
    pub tx_bytes_per_sec: u64,
}

#[derive(Default)]
pub struct NetworkSpeedSampler {
    last: Option<(Instant, u64, u64)>,
}

impl NetworkSpeedSampler {
    pub fn new() -> Self {
        Self { last: None }
    }

    pub fn sample(&mut self) -> NetworkSpeed {
        let Some((rx_total, tx_total)) = sample_network_byte_totals() else {
            return NetworkSpeed::default();
        };
        let now = Instant::now();
        let speed = if let Some((prev_t, prev_rx, prev_tx)) = self.last {
            let secs = now.duration_since(prev_t).as_secs_f64();
            if secs >= 0.25 {
                let d_rx = counter_delta(prev_rx, rx_total);
                let d_tx = counter_delta(prev_tx, tx_total);
                NetworkSpeed {
                    rx_bytes_per_sec: (d_rx as f64 / secs).round() as u64,
                    tx_bytes_per_sec: (d_tx as f64 / secs).round() as u64,
                }
            } else {
                NetworkSpeed::default()
            }
        } else {
            NetworkSpeed::default()
        };
        self.last = Some((now, rx_total, tx_total));
        speed
    }
}

fn counter_delta(prev: u64, cur: u64) -> u64 {
    if cur >= prev {
        cur - prev
    } else if prev <= u32::MAX as u64 {
        // Handle 32-bit OS counter wraparound cleanly (e.g. macOS if_data.ifi_ibytes)
        (u32::MAX as u64 - prev).saturating_add(cur).saturating_add(1)
    } else {
        0
    }
}

#[cfg(target_os = "windows")]
fn sample_network_byte_totals() -> Option<(u64, u64)> {
    use std::ffi::c_void;
    use std::ptr::null_mut;
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        FreeMibTable, GetIfTable2, MIB_IF_TABLE2,
    };
    use windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp;

    const IF_TYPE_SOFTWARE_LOOPBACK: u32 = 24;
    const IF_TYPE_TUNNEL: u32 = 131;

    unsafe {
        let mut table_ptr: *mut MIB_IF_TABLE2 = null_mut();
        if GetIfTable2(&mut table_ptr) != 0 || table_ptr.is_null() {
            return None;
        }

        let num = (*table_ptr).NumEntries as usize;
        let rows = std::slice::from_raw_parts((*table_ptr).Table.as_ptr(), num);

        let mut hw_rx = 0u64;
        let mut hw_tx = 0u64;
        let mut any_rx = 0u64;
        let mut any_tx = 0u64;

        for row in rows {
            if row.OperStatus != IfOperStatusUp {
                continue;
            }
            if row.Type == IF_TYPE_SOFTWARE_LOOPBACK || row.Type == IF_TYPE_TUNNEL {
                continue;
            }
            // HardwareInterface is bit 0 of InterfaceAndOperStatusFlags
            let is_hw = (row.InterfaceAndOperStatusFlags._bitfield & 0x01) != 0;
            // FilterInterface is bit 1 — always skip virtual NDIS filter layers to avoid double-counting
            let is_filter = (row.InterfaceAndOperStatusFlags._bitfield & 0x02) != 0;
            if is_filter {
                continue;
            }
            if is_hw {
                hw_rx = hw_rx.saturating_add(row.InOctets);
                hw_tx = hw_tx.saturating_add(row.OutOctets);
            }
            any_rx = any_rx.saturating_add(row.InOctets);
            any_tx = any_tx.saturating_add(row.OutOctets);
        }

        FreeMibTable(table_ptr as *const c_void);

        if hw_rx > 0 || hw_tx > 0 {
            Some((hw_rx, hw_tx))
        } else {
            Some((any_rx, any_tx))
        }
    }
}

#[cfg(target_os = "macos")]
fn sample_network_byte_totals() -> Option<(u64, u64)> {
    use std::ffi::CStr;
    use std::ptr::null_mut;

    unsafe {
        let mut ifap: *mut libc::ifaddrs = null_mut();
        if libc::getifaddrs(&mut ifap) != 0 || ifap.is_null() {
            return None;
        }

        let mut en_rx = 0u64;
        let mut en_tx = 0u64;
        let mut any_rx = 0u64;
        let mut any_tx = 0u64;

        let mut cur = ifap;
        while !cur.is_null() {
            let ifa = &*cur;
            if !ifa.ifa_addr.is_null()
                && !ifa.ifa_data.is_null()
                && (*ifa.ifa_addr).sa_family as i32 == libc::AF_LINK
            {
                let flags = ifa.ifa_flags as i32;
                let is_up = (flags & libc::IFF_UP) != 0;
                let is_lo = (flags & libc::IFF_LOOPBACK) != 0;
                if is_up && !is_lo {
                    let name = if ifa.ifa_name.is_null() {
                        ""
                    } else {
                        CStr::from_ptr(ifa.ifa_name).to_str().unwrap_or("")
                    };
                    let data = &*(ifa.ifa_data as *const libc::if_data);
                    let rx = data.ifi_ibytes as u64;
                    let tx = data.ifi_obytes as u64;
                    if name.starts_with("en") {
                        en_rx = en_rx.saturating_add(rx);
                        en_tx = en_tx.saturating_add(tx);
                    }
                    if !name.starts_with("awdl")
                        && !name.starts_with("llw")
                        && !name.starts_with("bridge")
                        && !name.starts_with("utun")
                    {
                        any_rx = any_rx.saturating_add(rx);
                        any_tx = any_tx.saturating_add(tx);
                    }
                }
            }
            cur = ifa.ifa_next;
        }

        libc::freeifaddrs(ifap);
        if en_rx > 0 || en_tx > 0 {
            Some((en_rx, en_tx))
        } else {
            Some((any_rx, any_tx))
        }
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn sample_network_byte_totals() -> Option<(u64, u64)> {
    let raw = fs::read_to_string("/proc/net/dev").ok()?;
    let mut rx_sum = 0u64;
    let mut tx_sum = 0u64;
    for line in raw.lines().skip(2) {
        let Some((iface, rest)) = line.split_once(':') else {
            continue;
        };
        let iface = iface.trim();
        if iface == "lo" || iface.starts_with("docker") || iface.starts_with("veth") {
            continue;
        }
        let cols: Vec<&str> = rest.split_whitespace().collect();
        if cols.len() >= 9 {
            let rx = cols[0].parse::<u64>().unwrap_or(0);
            let tx = cols[8].parse::<u64>().unwrap_or(0);
            rx_sum = rx_sum.saturating_add(rx);
            tx_sum = tx_sum.saturating_add(tx);
        }
    }
    Some((rx_sum, tx_sum))
}

pub fn format_bytes_compact(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = KB * 1024.0;
    const GB: f64 = MB * 1024.0;
    let b = bytes as f64;
    if b >= GB {
        format!("{:.2} GB", b / GB)
    } else if b >= MB {
        if b >= 100.0 * MB {
            format!("{:.0} MB", b / MB)
        } else {
            format!("{:.1} MB", b / MB)
        }
    } else if b >= KB {
        format!("{:.0} KB", b / KB)
    } else {
        format!("{} B", bytes)
    }
}

pub fn format_speed_compact(bytes_per_sec: u64) -> String {
    const KB: f64 = 1024.0;
    const MB: f64 = KB * 1024.0;
    const GB: f64 = MB * 1024.0;
    let b = bytes_per_sec as f64;
    if b >= GB {
        format!("{:.2} GB/s", b / GB)
    } else if b >= MB {
        format!("{:.2} MB/s", b / MB)
    } else if b >= KB {
        if b >= 100.0 * KB {
            format!("{:.0} KB/s", b / KB)
        } else {
            format!("{:.1} KB/s", b / KB)
        }
    } else {
        format!("{} B/s", bytes_per_sec)
    }
}
