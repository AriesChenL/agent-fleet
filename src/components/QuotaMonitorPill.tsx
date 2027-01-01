import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Clock, Gauge, Loader2, RefreshCw } from 'lucide-react';
import { fleetApi, isTauriRuntime } from '../api';
import { usePresence } from '../hooks/usePresence';
import type { AgentQuotaProvider, AgentQuotaReport } from '../types';
import { AgentIconTile } from './AgentIcon';

function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function formatResetCountdown(resetAtMs?: number | null): string | null {
  if (!resetAtMs) return null;
  const diffMs = resetAtMs - Date.now();
  if (diffMs <= 0) return '即将重置';
  const totalMins = Math.floor(diffMs / 60_000);
  const days = Math.floor(totalMins / 1440);
  const hours = Math.floor((totalMins % 1440) / 60);
  const mins = totalMins % 60;
  if (days > 0) return `${days}天 ${hours}小时后重置`;
  if (hours > 0) return `${hours}小时 ${mins}分后重置`;
  return `${Math.max(1, mins)}分钟后重置`;
}

function barColor(remainingPct: number): string {
  if (remainingPct <= 15) return 'var(--hig-red)';
  if (remainingPct <= 35) return 'var(--hig-orange)';
  return 'var(--hig-green)';
}

function shortModelName(model: string): string {
  return model
    .replace(/^claude-/, '')
    .replace(/-\d{8}$/, '')
    .slice(0, 22);
}

export const QuotaMonitorPill: React.FC = React.memo(() => {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<AgentQuotaReport | null>(null);
  const [loading, setLoading] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const presence = usePresence(open, 170);

  const fetchQuotas = useCallback(async (force = false) => {
    if (!isTauriRuntime()) return;
    setLoading(true);
    try {
      const data = await fleetApi.getAgentQuotas(force);
      setReport(data);
    } catch {
      // ignore transient errors
    } finally {
      setLoading(false);
    }
  }, []);

  // Warm cache gently 1.8s after startup so initial render stays instant
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const t = window.setTimeout(() => {
      void fetchQuotas(false);
    }, 1800);
    return () => window.clearTimeout(t);
  }, [fetchQuotas]);

  // Refresh when opened and every 60s only while popover stays open
  useEffect(() => {
    if (!open || !isTauriRuntime()) return;
    void fetchQuotas(false);
    const timer = window.setInterval(() => {
      if (!document.hidden) void fetchQuotas(true);
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [open, fetchQuotas]);

  // Close on click outside, Escape, or focus moving into embedded WebView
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

  // Lowest official remaining percentage across all providers for quick status badge
  const lowestRemaining = useMemo(() => {
    if (!report) return null;
    let minVal: number | null = null;
    for (const p of report.providers) {
      for (const w of p.windows) {
        if (typeof w.remaining_percent === 'number') {
          minVal = minVal === null ? w.remaining_percent : Math.min(minVal, w.remaining_percent);
        }
      }
    }
    return minVal;
  }, [report]);

  const sortedProviders = useMemo(() => {
    if (!report) return [];
    // Show providers with official remaining % bars first (Antigravity, Codex), then local logs (Claude)
    return [...report.providers].sort((a, b) => {
      const aScore = (a.windows.length > 0 ? 2 : 0) + (a.available ? 1 : 0);
      const bScore = (b.windows.length > 0 ? 2 : 0) + (b.available ? 1 : 0);
      return bScore - aScore;
    });
  }, [report]);

  const dotColor =
    lowestRemaining === null
      ? 'var(--hig-blue)'
      : barColor(lowestRemaining);

  const renderProviderCard = (p: AgentQuotaProvider) => {
    const u = p.usage;
    const cacheRate =
      u && u.today_input_tokens + u.today_cache_read_tokens > 0
        ? Math.round(
            (u.today_cache_read_tokens / (u.today_input_tokens + u.today_cache_read_tokens)) * 100
          )
        : null;

    return (
      <div
        key={p.kind}
        className="p-3 rounded-xl space-y-2.5"
        style={{
          background: 'var(--hig-surface)',
          border: '1px solid var(--hig-hairline)',
        }}
      >
        {/* Card Header */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <AgentIconTile
              kind={p.kind}
              tileSize={24}
              iconSize={15}
              rounded="rounded-lg"
              title={p.name}
            />
            <span
              className="text-[12.5px] font-semibold truncate"
              style={{ color: 'var(--hig-label-primary)' }}
            >
              {p.name}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {p.plan && (
              <span
                className="px-2 py-0.5 rounded-full text-[10px] font-medium"
                style={{
                  background: 'var(--hig-glass-pill)',
                  color: 'var(--hig-label-secondary)',
                }}
              >
                {p.plan}
              </span>
            )}
            {!p.available && (
              <span className="text-[10.5px]" style={{ color: 'var(--hig-label-tertiary)' }}>
                未安装
              </span>
            )}
          </div>
        </div>

        {/* Official Quota Progress Bars */}
        {p.windows.length > 0 && (
          <div className="space-y-2">
            {p.windows.map((w) => {
              const rem = typeof w.remaining_percent === 'number' ? w.remaining_percent : 0;
              const color = barColor(rem);
              const countdown = formatResetCountdown(w.reset_at);
              return (
                <div key={w.id} className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium truncate" style={{ color: 'var(--hig-label-primary)' }}>
                      {w.label}
                    </span>
                    <span className="flex items-center gap-1.5 shrink-0 tabular">
                      {countdown && (
                        <span
                          className="inline-flex items-center gap-0.5 text-[10px]"
                          style={{ color: 'var(--hig-label-tertiary)' }}
                        >
                          <Clock className="w-2.5 h-2.5" />
                          {countdown}
                        </span>
                      )}
                      <span className="font-semibold sf-mono" style={{ color }}>
                        {Math.round(rem)}%
                      </span>
                    </span>
                  </div>
                  <div
                    className="h-1.5 w-full rounded-full overflow-hidden"
                    style={{ background: 'var(--hig-glass-pill-hover)' }}
                  >
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${Math.max(2, Math.min(100, rem))}%`,
                        background: color,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Token Usage Telemetry (5h / Today / 7d) */}
        {u && (u.week_tokens > 0 || u.today_tokens > 0 || u.window_5h_tokens > 0) && (
          <div className="space-y-2">
            <div className="grid grid-cols-3 gap-1.5">
              <div
                className="px-2 py-1.5 rounded-lg"
                style={{ background: 'var(--hig-glass-pill)' }}
              >
                <div className="text-[9.5px]" style={{ color: 'var(--hig-label-tertiary)' }}>
                  近 5 小时
                </div>
                <div className="text-[12px] font-semibold sf-mono tabular">
                  {formatTokens(u.window_5h_tokens)}
                </div>
                <div className="text-[9.5px] tabular" style={{ color: 'var(--hig-label-secondary)' }}>
                  {u.window_5h_messages} 轮对话
                </div>
              </div>

              <div
                className="px-2 py-1.5 rounded-lg"
                style={{ background: 'var(--hig-glass-pill)' }}
              >
                <div className="text-[9.5px]" style={{ color: 'var(--hig-label-tertiary)' }}>
                  今日总量
                </div>
                <div className="text-[12px] font-semibold sf-mono tabular">
                  {formatTokens(u.today_tokens)}
                </div>
                <div className="text-[9.5px] tabular" style={{ color: 'var(--hig-label-secondary)' }}>
                  {u.estimated_today_usd != null
                    ? `≈ $${u.estimated_today_usd.toFixed(2)}`
                    : `${u.today_messages} 轮`}
                </div>
              </div>

              <div
                className="px-2 py-1.5 rounded-lg"
                style={{ background: 'var(--hig-glass-pill)' }}
              >
                <div className="text-[9.5px]" style={{ color: 'var(--hig-label-tertiary)' }}>
                  近 7 天
                </div>
                <div className="text-[12px] font-semibold sf-mono tabular">
                  {formatTokens(u.week_tokens)}
                </div>
                <div className="text-[9.5px] tabular" style={{ color: 'var(--hig-label-secondary)' }}>
                  {cacheRate !== null ? `缓存 ${cacheRate}%` : '本地汇总'}
                </div>
              </div>
            </div>

            {u.top_models.length > 0 && (
              <div className="flex flex-wrap items-center gap-1">
                {u.top_models.map((m) => (
                  <span
                    key={m.model}
                    className="px-1.5 py-0.5 rounded-md text-[10px] sf-mono"
                    style={{
                      background: 'var(--hig-glass-pill)',
                      color: 'var(--hig-label-secondary)',
                    }}
                  >
                    {shortModelName(m.model)} · {formatTokens(m.tokens)}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Error or Helpful Note */}
        {p.error && (
          <div
            className="flex items-start gap-1.5 text-[10.5px] leading-snug"
            style={{ color: 'var(--hig-orange)' }}
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span className="break-words">{p.error}</span>
          </div>
        )}
        {p.note && (
          <div className="text-[10.5px] leading-relaxed" style={{ color: 'var(--hig-label-tertiary)' }}>
            {p.note}
          </div>
        )}
      </div>
    );
  };

  return (
    <div ref={menuRef} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        title={
          lowestRemaining !== null
            ? `Agent 账号额度监控（最低剩余 ${Math.round(lowestRemaining)}%）— 点击查看 Claude / Codex / Antigravity 详情`
            : '查看 Claude / Codex / Antigravity 账号额度与 Token 用量'
        }
        className="hig-capsule h-8 px-2.5 text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer tabular"
        style={{
          background: open ? 'var(--hig-blue-soft)' : undefined,
          borderColor: open ? 'var(--hig-blue-border)' : undefined,
          color: open ? 'var(--hig-blue)' : 'var(--hig-label-primary)',
        }}
      >
        {loading && !report ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" style={{ color: 'var(--hig-blue)' }} />
        ) : (
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ background: dotColor }}
          />
        )}
        <Gauge className="w-3.5 h-3.5 shrink-0 opacity-85" />
        <span className="hidden 2xl:inline sf-mono">
          {lowestRemaining !== null ? `${Math.round(lowestRemaining)}%` : '额度'}
        </span>
      </button>

      {presence.mounted && (
        <div
          data-state={presence.state}
          onMouseDown={(e) => e.stopPropagation()}
          style={{ transformOrigin: 'top left' }}
          className="hig-popover absolute left-0 top-10 z-50 w-[390px] max-h-[78vh] rounded-2xl hig-overlay-surface flex flex-col overflow-hidden"
        >
          {/* Popover Header */}
          <div
            className="px-3.5 py-2.5 flex items-center justify-between gap-2 shrink-0"
            style={{ borderBottom: '1px solid var(--hig-hairline)' }}
          >
            <div>
              <div className="text-[12.5px] font-semibold" style={{ color: 'var(--hig-label-primary)' }}>
                Agent 额度与用量
              </div>
              <div className="text-[10.5px]" style={{ color: 'var(--hig-label-tertiary)' }}>
                {report
                  ? `更新于 ${new Date(report.collected_at).toLocaleTimeString()}`
                  : '正在采集本机 CLI 额度…'}
              </div>
            </div>
            <button
              disabled={loading}
              onClick={() => void fetchQuotas(true)}
              title="立即刷新全部 Agent 额度"
              className="hig-capsule h-7 px-2.5 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
              style={{ color: 'var(--hig-label-primary)' }}
            >
              <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>

          {/* Provider Cards */}
          <div className="p-3 space-y-2.5 overflow-y-auto">
            {sortedProviders.length === 0 ? (
              <div
                className="py-8 flex items-center justify-center gap-2 text-[12px]"
                style={{ color: 'var(--hig-label-secondary)' }}
              >
                <Loader2 className="w-4 h-4 animate-spin" />
                正在读取 Claude / Codex / Antigravity 额度…
              </div>
            ) : (
              sortedProviders.map(renderProviderCard)
            )}
          </div>
        </div>
      )}
    </div>
  );
});
