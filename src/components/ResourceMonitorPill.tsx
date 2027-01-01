import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Cpu,
  HardDrive,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { fleetApi, isTauriRuntime } from '../api';
import { usePresence } from '../hooks/usePresence';
import { terminalRegistry } from '../terminalRegistry';
import type { ResourceMetrics } from '../types';
import { AgentIconTile } from './AgentIcon';

interface ResourceMonitorPillProps {
  sessionCount: number;
  onSelectSession: (id: string) => void;
  onNotify: (msg: string) => void;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  if (idx === 0) return `${Math.round(val)} B`;
  return val >= 100 ? `${Math.round(val)} ${units[idx]}` : `${val.toFixed(1)} ${units[idx]}`;
}

export const ResourceMonitorPill: React.FC<ResourceMonitorPillProps> = React.memo(
  ({ sessionCount, onSelectSession, onNotify }) => {
    const [open, setOpen] = useState(false);
    const [metrics, setMetrics] = useState<ResourceMetrics | null>(null);
    const [loading, setLoading] = useState(false);
    const [cleaning, setCleaning] = useState(false);
    const menuRef = useRef<HTMLDivElement | null>(null);
    const presence = usePresence(open, 170);

    const fetchMetrics = useCallback(async (showSpinner = false) => {
      if (!isTauriRuntime()) return;
      if (showSpinner) setLoading(true);
      try {
        const data = await fleetApi.getResourceMetrics();
        setMetrics(data);
      } catch {
        // ignore transient sampling errors
      } finally {
        if (showSpinner) setLoading(false);
      }
    }, []);

    // Low-overhead adaptive polling: 5s when inspector is open, 15s when collapsed, paused when hidden
    useEffect(() => {
      if (!isTauriRuntime()) return;
      void fetchMetrics(false);
      const intervalMs = open ? 5000 : 15000;
      const timer = window.setInterval(() => {
        if (!document.hidden) {
          void fetchMetrics(false);
        }
      }, intervalMs);
      return () => window.clearInterval(timer);
    }, [open, sessionCount, fetchMetrics]);

    // Click outside, Escape, or focus moving into embedded WebView closes popover cleanly
    useEffect(() => {
      if (!open) return;
      const onOutside = (e: MouseEvent) => {
        if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
          setOpen(false);
        }
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') setOpen(false);
      };
      const onBlur = () => setOpen(false);
      window.addEventListener('mousedown', onOutside);
      window.addEventListener('keydown', onKey);
      window.addEventListener('blur', onBlur);
      return () => {
        window.removeEventListener('mousedown', onOutside);
        window.removeEventListener('keydown', onKey);
        window.removeEventListener('blur', onBlur);
      };
    }, [open]);

    const handleCleanup = async () => {
      if (cleaning) return;
      setCleaning(true);
      try {
        const clearedTerms = terminalRegistry.clearAllScrollbacks();
        const res = await fleetApi.cleanupStorage();
        await fetchMetrics(false);
        onNotify(
          `已清理 ${clearedTerms} 个终端历史缓冲` +
            (res.removed_files > 0
              ? `，释放 ${res.removed_files} 个残留临时文件 (${formatBytes(res.freed_bytes)})`
              : '')
        );
      } catch (err) {
        onNotify(`清理失败: ${String(err)}`);
      } finally {
        setCleaning(false);
      }
    };

    const totalRss = metrics?.total_rss_bytes ?? 0;
    const appRss = metrics?.app_rss_bytes ?? 0;
    const rustCoreRss = metrics?.rust_rss_bytes ?? 0;
    const webviewRss = metrics?.webview_rss_bytes ?? Math.max(0, appRss - rustCoreRss);
    const agentsRss = metrics?.agents_rss_bytes ?? 0;
    const rustBuf = metrics?.rust_buffers_bytes ?? 0;

    // Semantic memory pressure color: green < 1.5 GB, orange 1.5–3 GB, red > 3 GB
    const GB = 1024 * 1024 * 1024;
    const pressureColor =
      totalRss > 3 * GB
        ? 'var(--hig-red)'
        : totalRss > 1.5 * GB
        ? 'var(--hig-orange)'
        : 'var(--hig-green)';

    const barTotal = Math.max(totalRss, 1);
    const rustPct = Math.min(100, (rustCoreRss / barTotal) * 100);
    const webviewPct = Math.min(100 - rustPct, (webviewRss / barTotal) * 100);
    const agentsPct = Math.min(100 - rustPct - webviewPct, (agentsRss / barTotal) * 100);

    return (
      <div ref={menuRef} className="relative">
        <button
          onClick={() => {
            const next = !open;
            setOpen(next);
            if (next) void fetchMetrics(true);
          }}
          title={
            metrics
              ? `内存总占用 ${formatBytes(totalRss)}（主程序 ${formatBytes(appRss)} + Agent ${formatBytes(agentsRss)}）· 数据存储 ${formatBytes(metrics.total_data_bytes)} — 点击查看详情`
              : '查看内存与存储占用'
          }
          className="hig-capsule h-8 px-2.5 text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer tabular"
          style={{
            color: open ? 'var(--hig-blue)' : 'var(--hig-label-primary)',
            borderColor: open ? 'var(--hig-blue-border)' : 'var(--hig-hairline)',
          }}
        >
          <span
            className="w-1.5 h-1.5 rounded-full shrink-0"
            style={{ background: metrics ? pressureColor : 'var(--hig-gray)' }}
          />
          <Activity className="w-3.5 h-3.5 shrink-0 opacity-80" />
          <span className="hidden xl:inline sf-mono text-[11px] whitespace-nowrap">
            {metrics ? formatBytes(totalRss) : '监控'}
          </span>
        </button>

        {presence.mounted && (
          <div
            data-state={presence.state}
            onMouseDown={(e) => e.stopPropagation()}
            style={{ transformOrigin: 'top left' }}
            className="hig-popover absolute left-0 top-10 z-50 w-80 rounded-2xl hig-overlay-surface p-3.5 space-y-3"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5" style={{ color: 'var(--hig-blue)' }} />
                <span
                  className="text-[12.5px] font-semibold tracking-[-0.01em]"
                  style={{ color: 'var(--hig-label-primary)' }}
                >
                  资源与存储监控
                </span>
              </div>
              <button
                onClick={() => void fetchMetrics(true)}
                disabled={loading}
                title="立即刷新"
                className="hig-icon-btn w-6 h-6 rounded-md flex items-center justify-center cursor-pointer disabled:opacity-45"
                style={{ color: 'var(--hig-label-secondary)' }}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {/* Section 1: Real-time Memory Breakdown */}
            <div
              className="p-2.5 rounded-xl space-y-2"
              style={{
                background: 'var(--hig-row-hover)',
                border: '1px solid var(--hig-hairline)',
              }}
            >
              <div className="flex items-baseline justify-between gap-2">
                <span
                  className="text-[11px] font-medium"
                  style={{ color: 'var(--hig-label-secondary)' }}
                >
                  实际内存（专用工作集）
                </span>
                <div className="flex items-baseline gap-1.5 tabular sf-mono">
                  <span
                    className="text-[13.5px] font-semibold"
                    style={{ color: 'var(--hig-label-primary)' }}
                  >
                    {formatBytes(totalRss)}
                  </span>
                  <span className="text-[10px]" style={{ color: 'var(--hig-label-tertiary)' }}>
                    {metrics?.total_process_count ?? 0} 进程
                  </span>
                </div>
              </div>

              {/* Proportional Bar */}
              <div
                className="h-2 w-full rounded-full overflow-hidden flex"
                style={{ background: 'var(--hig-input-bg)' }}
              >
                <div
                  className="h-full transition-all duration-300"
                  style={{ width: `${rustPct}%`, background: 'var(--hig-cyan)' }}
                  title={`Rust 主进程: ${formatBytes(rustCoreRss)}`}
                />
                <div
                  className="h-full transition-all duration-300"
                  style={{ width: `${webviewPct}%`, background: 'var(--hig-blue)' }}
                  title={`WebView 渲染进程: ${formatBytes(webviewRss)}`}
                />
                <div
                  className="h-full transition-all duration-300"
                  style={{ width: `${agentsPct}%`, background: 'var(--hig-green)' }}
                  title={`运行中 Agent 子进程树: ${formatBytes(agentsRss)}`}
                />
              </div>

              {/* Legend */}
              <div className="grid grid-cols-3 gap-1.5 pt-0.5 text-[10.5px]">
                <div className="space-y-0.5">
                  <div
                    className="flex items-center gap-1"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ background: 'var(--hig-cyan)' }}
                    />
                    Rust 内核
                  </div>
                  <div
                    className="sf-mono font-medium tabular"
                    style={{ color: 'var(--hig-label-primary)' }}
                  >
                    {formatBytes(rustCoreRss)}
                  </div>
                </div>
                <div className="space-y-0.5">
                  <div
                    className="flex items-center gap-1"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ background: 'var(--hig-blue)' }}
                    />
                    WebView
                  </div>
                  <div
                    className="sf-mono font-medium tabular"
                    style={{ color: 'var(--hig-label-primary)' }}
                  >
                    {formatBytes(webviewRss)}
                  </div>
                </div>
                <div className="space-y-0.5">
                  <div
                    className="flex items-center gap-1"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{ background: 'var(--hig-green)' }}
                    />
                    Agent 进程
                  </div>
                  <div
                    className="sf-mono font-medium tabular"
                    style={{ color: 'var(--hig-label-primary)' }}
                  >
                    {formatBytes(agentsRss)}
                  </div>
                </div>
              </div>

              <div
                className="pt-1 flex items-center justify-between text-[10px]"
                style={{
                  borderTop: '1px solid var(--hig-hairline)',
                  color: 'var(--hig-label-tertiary)',
                }}
              >
                <span>Rust 内部终端 / 消息缓冲</span>
                <span className="sf-mono tabular">{formatBytes(rustBuf)}</span>
              </div>
            </div>

            {/* Section 2: Per-Session Memory Ranking */}
            {metrics && metrics.sessions.length > 0 && (
              <div className="space-y-1">
                <div
                  className="text-[10.5px] font-medium flex items-center justify-between px-0.5"
                  style={{ color: 'var(--hig-label-secondary)' }}
                >
                  <span>按会话内存占用</span>
                  <span className="tabular">{metrics.sessions.length} 会话</span>
                </div>
                <div className="max-h-36 overflow-y-auto space-y-1 pr-0.5">
                  {metrics.sessions.map((s) => {
                    return (
                      <button
                        key={s.session_id}
                        onClick={() => {
                          onSelectSession(s.session_id);
                          setOpen(false);
                        }}
                        className="hig-menu-item w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left cursor-pointer"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <AgentIconTile kind={s.kind} tileSize={20} iconSize={12} />
                          <span
                            className="text-[11.5px] font-medium truncate sf-mono"
                            style={{ color: 'var(--hig-label-primary)' }}
                          >
                            @{s.session_name}
                          </span>
                          {s.process_count > 1 && (
                            <span
                              className="text-[9.5px] tabular shrink-0"
                              style={{ color: 'var(--hig-label-tertiary)' }}
                            >
                              ×{s.process_count}
                            </span>
                          )}
                        </div>
                        <div className="text-right shrink-0 tabular sf-mono">
                          <span
                            className="text-[11px] font-semibold"
                            style={{ color: 'var(--hig-label-primary)' }}
                          >
                            {formatBytes(s.rss_bytes)}
                          </span>
                          <span
                            className="ml-1.5 text-[9.5px]"
                            style={{ color: 'var(--hig-label-tertiary)' }}
                            title="Rust 终端回放与文本缓冲"
                          >
                            +{formatBytes(s.buffer_bytes)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Section 3: Disk Storage Footprint */}
            <div
              className="p-2.5 rounded-xl space-y-1.5"
              style={{
                background: 'var(--hig-row-hover)',
                border: '1px solid var(--hig-hairline)',
              }}
            >
              <div className="flex items-center justify-between">
                <span
                  className="text-[11px] font-medium flex items-center gap-1.5"
                  style={{ color: 'var(--hig-label-secondary)' }}
                >
                  <HardDrive className="w-3.5 h-3.5" style={{ color: 'var(--hig-orange)' }} />
                  磁盘存储占用
                </span>
                <span
                  className="text-[11.5px] font-semibold sf-mono tabular"
                  style={{ color: 'var(--hig-label-primary)' }}
                >
                  {formatBytes(
                    (metrics?.app_bundle_bytes ?? 0) + (metrics?.total_data_bytes ?? 0)
                  )}
                </span>
              </div>

              <div className="space-y-1 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: 'var(--hig-label-secondary)' }}>应用本体体积</span>
                  <span
                    className="sf-mono tabular"
                    style={{ color: 'var(--hig-label-primary)' }}
                  >
                    {formatBytes(metrics?.app_bundle_bytes ?? 0)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="truncate"
                    style={{ color: 'var(--hig-label-secondary)' }}
                    title={metrics?.config_dir_path}
                  >
                    配置与数据目录
                  </span>
                  <span
                    className="sf-mono tabular shrink-0"
                    style={{ color: 'var(--hig-label-primary)' }}
                  >
                    {formatBytes(metrics?.config_dir_bytes ?? 0)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: 'var(--hig-label-secondary)' }}>
                    临时 MCP 缓存（{metrics?.temp_files_count ?? 0} 个）
                  </span>
                  <span
                    className="sf-mono tabular shrink-0"
                    style={{ color: 'var(--hig-label-primary)' }}
                  >
                    {formatBytes(metrics?.temp_files_bytes ?? 0)}
                  </span>
                </div>
              </div>

              {metrics?.config_dir_path && (
                <div
                  className="pt-1 text-[9.5px] sf-mono truncate"
                  style={{
                    color: 'var(--hig-label-tertiary)',
                    borderTop: '1px solid var(--hig-hairline)',
                  }}
                  title={metrics.config_dir_path}
                >
                  {metrics.config_dir_path}
                </div>
              )}
            </div>

            {/* Footer Action: One-Click Memory & Temp Cache Cleanup */}
            <button
              onClick={() => void handleCleanup()}
              disabled={cleaning}
              className="hig-capsule w-full h-7.5 px-3 text-[11.5px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45"
              style={{ color: 'var(--hig-blue)' }}
            >
              <Trash2 className="w-3.5 h-3.5" />
              {cleaning ? '正在清理…' : '清理终端历史缓冲与残留缓存'}
            </button>
          </div>
        )}
      </div>
    );
  }
);
