import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Activity,
  AppWindow,
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Cpu,
  EyeOff,
  Globe,
  Power,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { fleetApi, isTauriRuntime } from '../api';
import type { AgentKind, AgentQuotaProvider, ThemeMode, TrayTelemetry } from '../types';
import { AgentIconTile } from './AgentIcon';

function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const KB = 1024;
  const MB = KB * 1024;
  const GB = MB * 1024;
  if (bytes >= GB) return `${(bytes / GB).toFixed(2)} GB`;
  if (bytes >= 100 * MB) return `${Math.round(bytes / MB)} MB`;
  if (bytes >= MB) return `${(bytes / MB).toFixed(1)} MB`;
  if (bytes >= KB) return `${Math.round(bytes / KB)} KB`;
  return `${Math.round(bytes)} B`;
}

function formatSpeedCompact(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 B/s';
  const KB = 1024;
  const MB = KB * 1024;
  const GB = MB * 1024;
  if (bps >= GB) return `${(bps / GB).toFixed(2)} GB/s`;
  if (bps >= MB) return `${(bps / MB).toFixed(2)} MB/s`;
  if (bps >= 100 * KB) return `${Math.round(bps / KB)} KB/s`;
  if (bps >= KB) return `${(bps / KB).toFixed(1)} KB/s`;
  return `${Math.round(bps)} B/s`;
}

function formatTokensCompact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function quotaBarColor(pct: number): string {
  if (pct <= 15) return 'var(--hig-red)';
  if (pct <= 35) return 'var(--hig-orange)';
  return 'var(--hig-green)';
}

function shortWindowLabel(label: string): string {
  return label
    .replace('5 小时额度', '5h')
    .replace('周额度 (7 天)', '周')
    .replace('周额度', '周')
    .replace('Gemini Models', 'Gemini')
    .replace('Claude Models', 'Claude')
    .replace(' · ', ' ')
    .trim();
}

const ORDERED_KINDS: Array<{ kind: AgentKind; label: string }> = [
  { kind: 'agy', label: 'Antigravity' },
  { kind: 'codex', label: 'Codex' },
  { kind: 'claude', label: 'Claude Code' },
];

export const TrayPopover: React.FC = () => {
  const [data, setData] = useState<TrayTelemetry | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const lastSentHeightRef = useRef<number>(0);

  // Sync light / dark theme seamlessly with main window
  useEffect(() => {
    const applyTheme = (mode: string | null) => {
      const resolved: ThemeMode = mode === 'light' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', resolved);
    };
    applyTheme(window.localStorage.getItem('agent-fleet-theme'));

    const onStorage = (e: StorageEvent) => {
      if (e.key === 'agent-fleet-theme') applyTheme(e.newValue);
    };
    window.addEventListener('storage', onStorage);

    let unlistenTheme: (() => void) | null = null;
    if (isTauriRuntime()) {
      fleetApi
        .onThemeChanged((next) => applyTheme(next))
        .then((fn) => {
          unlistenTheme = fn;
        })
        .catch(() => {});
    }

    return () => {
      window.removeEventListener('storage', onStorage);
      unlistenTheme?.();
    };
  }, []);

  // Subscribe to live Rust tray telemetry + initial fetch
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    let unlisten: (() => void) | null = null;

    fleetApi
      .trayGetTelemetry()
      .then((snap) => {
        if (active) setData(snap);
      })
      .catch(() => {});

    fleetApi
      .onTrayTelemetry((snap) => {
        if (active) setData(snap);
      })
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => {});

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        void fleetApi.trayAction('hide_popover');
      }
    };
    window.addEventListener('keydown', onKey);

    return () => {
      active = false;
      unlisten?.();
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  // Snugly auto-size native transparent window height to card content (zero dead space or clipping)
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el || !isTauriRuntime()) return;

    const syncHeight = () => {
      const h = Math.ceil(el.getBoundingClientRect().height + 24);
      if (h >= 240 && Math.abs(h - lastSentHeightRef.current) >= 2) {
        lastSentHeightRef.current = h;
        fleetApi.trayResizePopover(h).catch(() => {});
      }
    };

    syncHeight();
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [data]);

  const handleRefresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    fleetApi.trayRefresh().catch(() => {});
    window.setTimeout(() => setRefreshing(false), 700);
  };

  const providersByKind = new Map<AgentKind, AgentQuotaProvider>();
  if (data?.quota?.providers) {
    for (const p of data.quota.providers) {
      providersByKind.set(p.kind, p);
    }
  }

  const totalSess = data?.total_sessions ?? 0;
  const runSess = data?.running_sessions ?? 0;
  const windowShown = data?.window_shown ?? false;
  const totalRss = data?.total_rss_bytes ?? 0;
  const rustRss = data?.rust_rss_bytes ?? 0;
  const webviewRss = data?.webview_rss_bytes ?? 0;
  const agentsRss = data?.agents_rss_bytes ?? 0;

  const proxyDotColor = !data?.proxy_configured
    ? 'var(--hig-gray)'
    : data.proxy_alive
    ? 'var(--hig-green)'
    : 'var(--hig-orange)';

  const proxySubtitle = !data?.proxy_configured
    ? '未配置 · 点击设置'
    : !data.proxy_alive
    ? `离线${data.proxy_addr ? ` (${data.proxy_addr})` : ''}`
    : [data.proxy_country, data.proxy_ip].filter(Boolean).join(' · ') ||
      data.proxy_addr ||
      '代理在线';

  return (
    <div className="w-full p-3 select-none">
      <div
        ref={cardRef}
        className="w-full rounded-2xl overflow-hidden flex flex-col"
        style={{
          background: 'var(--hig-modal-bg)',
          border: '1px solid var(--hig-glass-border)',
          boxShadow: 'var(--hig-shadow-popover)',
        }}
      >
        {/* Header Bar */}
        <div
          className="px-3.5 py-2.5 flex items-center justify-between gap-2"
          style={{
            background: 'var(--hig-surface)',
            borderBottom: '1px solid var(--hig-hairline)',
          }}
        >
          <button
            type="button"
            onClick={() => void fleetApi.trayAction('show_main')}
            className="flex items-center gap-2 min-w-0 cursor-pointer group"
          >
            <img
              src="/app-icon.png"
              alt="Agent Fleet"
              className="w-5 h-5 rounded-md shrink-0"
            />
            <span
              className="text-[13px] font-semibold tracking-[-0.015em] truncate group-hover:text-[var(--hig-blue)] transition-colors"
              style={{ color: 'var(--hig-label-primary)' }}
            >
              Agent Fleet
            </span>
            <span
              className="px-1.5 py-[1px] rounded-full text-[10px] font-medium inline-flex items-center gap-1 shrink-0 tabular"
              style={{
                background: runSess > 0 ? 'var(--hig-green-soft)' : 'var(--hig-glass-pill)',
                color: runSess > 0 ? 'var(--hig-green)' : 'var(--hig-label-secondary)',
              }}
            >
              {runSess > 0 && (
                <span
                  className="w-1.5 h-1.5 rounded-full hig-dot-running"
                  style={{ background: 'var(--hig-green)' }}
                />
              )}
              {runSess > 0 ? `${runSess}/${totalSess} 运行` : `${totalSess} 会话`}
            </span>
          </button>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleRefresh}
              title="刷新实时状态与用量"
              className="hig-icon-btn w-6 h-6 rounded-lg flex items-center justify-center cursor-pointer"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={() => void fleetApi.trayAction('open_settings')}
              title="打开统一设置"
              className="hig-icon-btn w-6 h-6 rounded-lg flex items-center justify-center cursor-pointer"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-3 space-y-2.5">
          {/* 2-Col Bento: Network Speed + Memory */}
          <div className="grid grid-cols-2 gap-2">
            {/* Network Throughput */}
            <div
              className="p-2.5 rounded-xl space-y-1.5"
              style={{
                background: 'var(--hig-surface)',
                border: '1px solid var(--hig-hairline)',
              }}
            >
              <div className="flex items-center justify-between text-[10.5px]">
                <span style={{ color: 'var(--hig-label-secondary)' }}>实时网速</span>
                <Activity
                  className="w-3 h-3"
                  style={{ color: 'var(--hig-label-tertiary)' }}
                />
              </div>
              <div className="space-y-0.5 sf-mono tabular text-[11.5px] font-medium">
                <div className="flex items-center gap-1">
                  <ArrowDown
                    className="w-3 h-3 shrink-0"
                    style={{ color: 'var(--hig-green)' }}
                  />
                  <span
                    className="truncate"
                    style={{ color: 'var(--hig-label-primary)' }}
                  >
                    {formatSpeedCompact(data?.rx_bytes_per_sec ?? 0)}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <ArrowUp
                    className="w-3 h-3 shrink-0"
                    style={{ color: 'var(--hig-blue)' }}
                  />
                  <span
                    className="truncate"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  >
                    {formatSpeedCompact(data?.tx_bytes_per_sec ?? 0)}
                  </span>
                </div>
              </div>
            </div>

            {/* Private Working Set Memory */}
            <button
              type="button"
              onClick={() => void fleetApi.trayAction('show_main')}
              className="p-2.5 rounded-xl text-left space-y-1 transition-colors hover:bg-[var(--hig-row-hover)] cursor-pointer"
              style={{
                background: 'var(--hig-surface)',
                border: '1px solid var(--hig-hairline)',
              }}
            >
              <div className="flex items-center justify-between text-[10.5px]">
                <span style={{ color: 'var(--hig-label-secondary)' }}>专用内存</span>
                <Cpu
                  className="w-3 h-3"
                  style={{ color: 'var(--hig-blue)' }}
                />
              </div>
              <div
                className="text-[15px] font-semibold sf-mono tabular leading-tight tracking-[-0.02em]"
                style={{ color: 'var(--hig-label-primary)' }}
              >
                {totalRss > 0 ? formatBytesCompact(totalRss) : '…'}
              </div>
              <div
                className="text-[10px] sf-mono tabular truncate"
                style={{ color: 'var(--hig-label-tertiary)' }}
              >
                {agentsRss > 0
                  ? `内核 ${formatBytesCompact(rustRss)} · Ag ${formatBytesCompact(agentsRss)}`
                  : `内核 ${formatBytesCompact(rustRss)} · WV ${formatBytesCompact(webviewRss)}`}
              </div>
            </button>
          </div>

          {/* Proxy Status Pill */}
          <button
            type="button"
            onClick={() => void fleetApi.trayAction('open_proxy')}
            className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-left transition-colors hover:bg-[var(--hig-row-hover)] cursor-pointer"
            style={{
              background: 'var(--hig-surface)',
              border: '1px solid var(--hig-hairline)',
            }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ background: proxyDotColor }}
              />
              <Globe
                className="w-3.5 h-3.5 shrink-0"
                style={{ color: 'var(--hig-label-secondary)' }}
              />
              <span
                className="text-[11.5px] font-medium truncate sf-mono"
                style={{ color: 'var(--hig-label-primary)' }}
              >
                {proxySubtitle}
              </span>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {data?.proxy_alive && data.proxy_latency_ms > 0 && (
                <span
                  className="px-1.5 py-[1px] rounded-full text-[10px] sf-mono tabular font-medium"
                  style={{
                    background: 'var(--hig-green-soft)',
                    color: 'var(--hig-green)',
                  }}
                >
                  {data.proxy_latency_ms}ms
                </span>
              )}
              <ChevronRight
                className="w-3.5 h-3.5"
                style={{ color: 'var(--hig-label-tertiary)' }}
              />
            </div>
          </button>

          {/* Agent Usage Cards */}
          <div
            className="rounded-xl overflow-hidden"
            style={{
              background: 'var(--hig-surface)',
              border: '1px solid var(--hig-hairline)',
            }}
          >
            <div
              className="px-3 py-1.5 flex items-center justify-between text-[10.5px] font-semibold"
              style={{
                borderBottom: '1px solid var(--hig-hairline)',
                color: 'var(--hig-label-secondary)',
              }}
            >
              <span>Agent 用量 (Usage)</span>
              <span
                className="text-[10px] font-normal"
                style={{ color: 'var(--hig-label-tertiary)' }}
              >
                {data?.quota ? '实时同步' : '读取中…'}
              </span>
            </div>

            <div className="divide-y" style={{ borderColor: 'var(--hig-hairline)' }}>
              {ORDERED_KINDS.map(({ kind, label }) => {
                const p = providersByKind.get(kind);
                const windows = p?.windows?.filter((w) => w.remaining_percent != null).slice(0, 2) ?? [];
                const u = p?.usage;

                let statusSummary: string | null = null;
                if (!data?.quota) {
                  statusSummary = '读取中…';
                } else if (!p || !p.available) {
                  statusSummary = '未检测到';
                } else if (p.status === 'error') {
                  statusSummary = '查询失败';
                } else if (u && u.today_tokens > 0) {
                  const usd =
                    u.estimated_today_usd && u.estimated_today_usd >= 0.01
                      ? ` · ~$${u.estimated_today_usd.toFixed(2)}`
                      : '';
                  statusSummary = `今日 ${formatTokensCompact(u.today_tokens)}${usd}`;
                } else if (u && u.week_tokens > 0) {
                  statusSummary = `今日 0 · 7d ${formatTokensCompact(u.week_tokens)}`;
                } else if (windows.length === 0) {
                  statusSummary = '今日暂无消耗';
                }

                return (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => void fleetApi.trayAction('show_main')}
                    className="w-full px-3 py-2 text-left space-y-1.5 transition-colors hover:bg-[var(--hig-row-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--hig-hairline)' }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <AgentIconTile
                          kind={kind}
                          tileSize={20}
                          iconSize={13}
                          rounded="rounded-md"
                          title={label}
                        />
                        <span
                          className="text-[12px] font-medium truncate"
                          style={{ color: 'var(--hig-label-primary)' }}
                        >
                          {label}
                        </span>
                        {p?.plan && (
                          <span
                            className="px-1.5 py-0 rounded-full text-[9.5px] font-medium shrink-0"
                            style={{
                              background: 'var(--hig-glass-pill)',
                              color: 'var(--hig-label-secondary)',
                            }}
                          >
                            {p.plan}
                          </span>
                        )}
                      </div>
                      {statusSummary && (
                        <span
                          className="text-[10.5px] sf-mono tabular shrink-0"
                          style={{ color: 'var(--hig-label-tertiary)' }}
                        >
                          {statusSummary}
                        </span>
                      )}
                    </div>

                    {windows.length > 0 && (
                      <div className="grid grid-cols-2 gap-2 pl-7">
                        {windows.map((w, idx) => {
                          const pct = Math.max(0, Math.min(100, Math.round(w.remaining_percent ?? 0)));
                          const col = quotaBarColor(pct);
                          return (
                            <div key={idx} className="space-y-0.5">
                              <div className="flex items-center justify-between text-[10px]">
                                <span
                                  className="truncate"
                                  style={{ color: 'var(--hig-label-tertiary)' }}
                                >
                                  {shortWindowLabel(w.label)}
                                </span>
                                <span
                                  className="sf-mono tabular font-semibold"
                                  style={{ color: col }}
                                >
                                  {pct}%
                                </span>
                              </div>
                              <div
                                className="h-1.5 w-full rounded-full overflow-hidden"
                                style={{ background: 'var(--hig-input-bg)' }}
                              >
                                <div
                                  className="h-full rounded-full transition-all duration-300"
                                  style={{ width: `${pct}%`, background: col }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div
          className="px-3 py-2 flex items-center gap-2"
          style={{
            background: 'var(--hig-surface)',
            borderTop: '1px solid var(--hig-hairline)',
          }}
        >
          <button
            type="button"
            onClick={() => void fleetApi.trayAction('toggle_window')}
            className="hig-capsule flex-1 h-7.5 px-3 text-[11.5px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
            style={{ color: 'var(--hig-label-primary)' }}
          >
            {windowShown ? (
              <>
                <EyeOff className="w-3.5 h-3.5" />
                隐藏主窗口
              </>
            ) : (
              <>
                <AppWindow className="w-3.5 h-3.5" style={{ color: 'var(--hig-blue)' }} />
                显示主窗口
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => void fleetApi.trayAction('quit')}
            title="保存快照并完全退出 Agent Fleet"
            className="h-7.5 px-3 rounded-full text-[11.5px] font-medium inline-flex items-center justify-center gap-1 transition-all active:scale-[0.97] cursor-pointer"
            style={{
              background: 'var(--hig-red-soft)',
              color: 'var(--hig-red)',
              border: '1px solid var(--hig-red-border)',
            }}
          >
            <Power className="w-3.5 h-3.5" />
            退出
          </button>
        </div>
      </div>
    </div>
  );
};
