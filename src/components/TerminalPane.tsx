import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  GitBranch,
  Globe,
  History,
  Loader2,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import { usePresence } from '../hooks/usePresence';
import { terminalRegistry } from '../terminalRegistry';
import {
  AGENT_META,
  sessionBadgeShort,
  type AgentKind,
  type AgentPreset,
  type ProxyCheckResult,
  type ProxyConfig,
  type ProxyHealth,
  type SessionInfo,
} from '../types';
import { HigSwitch } from './HigControls';
import { AgentIcon, AgentIconTile } from './AgentIcon';

interface TerminalPaneProps {
  session: SessionInfo;
  allSessions: SessionInfo[];
  presets: AgentPreset[];
  proxy: ProxyConfig;
  proxyHealth: ProxyHealth | null;
  proxyCheck: ProxyCheckResult | null;
  checkingProxy: boolean;
  focused: boolean;
  searchOpen: boolean;
  showSlotSwitcher?: boolean;
  onFocus: () => void;
  onCloseSearch: () => void;
  onSwitchSlotSession?: (newSessionId: string) => void;
  onPromoteToAgent: (payload: {
    kind: AgentKind;
    command?: string | null;
    args: string[];
    role?: string | null;
    injectComms: boolean;
  }) => void;
  onResetToShell: () => void;
  onToggleProxy: () => void;
  onRunProxyCheck: () => void;
  onOpenProxySettings: () => void;
  onDismissAttention: () => void;
  onHide: () => void;
  onResume: (
    extraArgs?: string[],
    useProxy?: boolean,
    continueSession?: boolean
  ) => void;
  onRelaunch: (useProxy?: boolean) => void;
  onOpenQuickSend: (targetName: string) => void;
  onNotify: (msg: string) => void;
}

export const TerminalPane: React.FC<TerminalPaneProps> = React.memo(({
  session,
  allSessions,
  presets,
  proxy,
  proxyHealth,
  proxyCheck,
  checkingProxy,
  focused,
  searchOpen,
  showSlotSwitcher,
  onFocus,
  onCloseSearch,
  onSwitchSlotSession,
  onPromoteToAgent,
  onResetToShell,
  onToggleProxy,
  onRunProxyCheck,
  onOpenProxySettings,
  onHide,
  onResume,
  onRelaunch,
  onOpenQuickSend,
  onNotify,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const proxyMenuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchTimerRef = useRef<number | null>(null);
  const copiedTimerRef = useRef<number | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const [promoteOpen, setPromoteOpen] = useState(false);
  const [proxyPopoverOpen, setProxyPopoverOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'relaunch' | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMiss, setSearchMiss] = useState(false);
  const [scrolledUp, setScrolledUp] = useState(false);
  const [closing, setClosing] = useState(false);

  const promotePresence = usePresence(promoteOpen, 170);
  const proxyPresence = usePresence(proxyPopoverOpen, 170);
  const searchPresence = usePresence(searchOpen, 170);

  const meta = AGENT_META[session.kind];
  const agentPresets = presets.filter((p) => p.kind !== 'shell');
  const proxyConfigured = Boolean(
    proxy.http_proxy?.trim() || proxy.https_proxy?.trim() || proxy.all_proxy?.trim()
  );
  const anyPortAlive = Boolean(proxyHealth?.http_alive || proxyHealth?.socks_alive);
  const proxyBroken = session.proxy_enabled && !anyPortAlive;
  const proxyHealthy = session.proxy_enabled && anyPortAlive;

  useEffect(() => {
    if (!proxyPopoverOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (proxyMenuRef.current && !proxyMenuRef.current.contains(e.target as Node)) {
        setProxyPopoverOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setProxyPopoverOpen(false);
        terminalRegistry.focus(session.id);
      }
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [proxyPopoverOpen, session.id]);

  useEffect(() => {
    if (!confirmAction) return;
    const t = window.setTimeout(() => setConfirmAction(null), 3000);
    return () => window.clearTimeout(t);
  }, [confirmAction]);

  useEffect(() => {
    if (!promoteOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setPromoteOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPromoteOpen(false);
        terminalRegistry.focus(session.id);
      }
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [promoteOpen, session.id]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const entry = terminalRegistry.attach(session.id, el);
    if (focused) {
      entry.term.focus();
    }

    const unsubScroll = terminalRegistry.subscribeScroll(session.id, setScrolledUp);

    let resizeTimer: number | null = null;
    const observer = new ResizeObserver(() => {
      if (resizeTimer) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        terminalRegistry.fitAndSync(entry);
      }, 110);
    });
    observer.observe(el);

    return () => {
      if (resizeTimer) window.clearTimeout(resizeTimer);
      observer.disconnect();
      unsubScroll();
      terminalRegistry.detach(session.id);
    };
  }, [session.id]);

  useEffect(() => {
    setClosing(false);
    if (closeTimerRef.current) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, [session.id]);

  useEffect(() => {
    return () => {
      if (searchTimerRef.current) window.clearTimeout(searchTimerRef.current);
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
      if (closeTimerRef.current) window.clearTimeout(closeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (focused && !searchOpen) {
      terminalRegistry.focus(session.id);
    }
  }, [focused, searchOpen, session.id]);

  useEffect(() => {
    if (searchOpen) {
      requestAnimationFrame(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      });
    } else {
      terminalRegistry.clearSearch(session.id);
      setSearchMiss(false);
    }
  }, [searchOpen, session.id]);

  const copyName = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard?.writeText(`@${session.name}`).catch(() => {});
    setCopied(true);
    onNotify(`已复制 @${session.name}`);
    if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current);
    copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1400);
  };

  const runSearch = (direction: 'next' | 'prev') => {
    if (!searchQuery) {
      terminalRegistry.clearSearch(session.id);
      setSearchMiss(false);
      return;
    }
    const found =
      direction === 'next'
        ? terminalRegistry.findNext(session.id, searchQuery)
        : terminalRegistry.findPrevious(session.id, searchQuery);
    setSearchMiss(!found);
  };

  const handleHideClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (closing) return;
    setConfirmAction(null);
    setClosing(true);
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      onHide();
    }, 220);
  };

  const [resumeProxyDraft, setResumeProxyDraft] = useState(session.proxy_enabled);
  useEffect(() => {
    setResumeProxyDraft(session.proxy_enabled);
  }, [session.id, session.proxy_enabled]);

  const handleRelaunchClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (session.status === 'exited') {
      setConfirmAction(null);
      onResume([], resumeProxyDraft, true);
    } else if (e.shiftKey || confirmAction === 'relaunch') {
      setConfirmAction(null);
      onRelaunch();
    } else {
      setConfirmAction('relaunch');
    }
  };

  return (
    <div
      onMouseDown={onFocus}
      className={`@container relative flex flex-col h-full w-full min-h-0 min-w-0 rounded-2xl overflow-hidden transition-[border-color,box-shadow] duration-200 ${
        closing ? 'hig-pane-closing' : 'hig-pane-enter'
      }`}
      style={{
        background: 'var(--hig-terminal-bg)',
        backgroundClip: 'padding-box',
        isolation: 'isolate',
        border: `1px solid ${focused ? 'var(--hig-blue-border)' : 'var(--hig-glass-border)'}`,
        boxShadow: focused
          ? 'var(--hig-shadow-pane-focused)'
          : 'var(--hig-shadow-pane)',
      }}
    >
      {/* Container-Query Responsive Apple HIG Pane Header */}
      <div
        className="h-9 shrink-0 px-2.5 flex items-center justify-between gap-2 select-none"
        style={{
          background: 'var(--hig-surface)',
          borderBottom: '1px solid var(--hig-hairline)',
        }}
      >
        {/* Leading identity */}
        <div className="flex-1 flex items-center gap-1.5 min-w-0 overflow-hidden">
          {session.kind === 'shell' ? (
            <span
              className="inline-flex items-center gap-1 px-1.5 py-[2px] rounded-md text-[10px] sf-mono font-semibold shrink-0"
              style={{ background: meta.tint, color: meta.hex }}
              title={meta.label}
            >
              <AgentIcon kind="shell" size={11} />
              {sessionBadgeShort(session)}
            </span>
          ) : (
            <span
              className="inline-flex items-center gap-1 px-1.5 py-[2px] rounded-md text-[10px] sf-mono font-semibold shrink-0"
              style={{ background: meta.tint, color: meta.hex }}
              title={meta.label}
            >
              <AgentIcon kind={session.kind} size={12} />
              {meta.short}
            </span>
          )}

          {showSlotSwitcher && onSwitchSlotSession ? (
            <select
              value={session.id}
              onChange={(e) => {
                onSwitchSlotSession(e.target.value);
                requestAnimationFrame(() => terminalRegistry.focus(e.target.value));
              }}
              onMouseDown={(e) => e.stopPropagation()}
              className="hig-input hig-select rounded-lg px-2 py-0.5 text-[12px] font-medium min-w-0 max-w-[155px]"
            >
              {allSessions.map((s) => (
                <option key={s.id} value={s.id}>
                  @{s.name} ({s.workspace})
                </option>
              ))}
            </select>
          ) : (
            <button
              onClick={copyName}
              title={`点击复制 @${session.name}（用于跨 Agent 通信）`}
              className="hig-icon-btn px-1.5 py-0.5 rounded-md inline-flex items-center gap-1 min-w-0 cursor-pointer"
              style={{ color: 'var(--hig-label-primary)' }}
            >
              <span className="text-[12.5px] font-semibold truncate sf-mono tracking-[-0.01em]">
                @{session.name}
              </span>
              {copied ? (
                <Check className="w-3 h-3 shrink-0" style={{ color: 'var(--hig-green)' }} />
              ) : (
                <Copy className="w-2.5 h-2.5 shrink-0 opacity-0 group-hover:opacity-60" />
              )}
            </button>
          )}

          <span
            className="text-[11px] sf-mono truncate hidden @[600px]:inline"
            style={{ color: 'var(--hig-label-tertiary)' }}
            title={session.cwd}
          >
            {session.cwd}
          </span>

          {session.git_branch && (
            <span
              className="hidden @[460px]:inline-flex items-center gap-1 text-[10.5px] sf-mono px-2 py-0.5 rounded-full max-w-[115px] shrink-0"
              style={{
                background: 'var(--hig-green-soft)',
                color: 'var(--hig-green)',
              }}
              title={session.git_branch}
            >
              <GitBranch className="w-2.5 h-2.5 shrink-0" />
              <span className="truncate">{session.git_branch}</span>
            </span>
          )}
        </div>

        {/* Trailing controls (progressively collapses labels on narrow panes!) */}
        <div className="flex items-center gap-1 shrink-0">
          {/* Real-Time State-Aware Proxy / Direct Status Pill + Live Popover */}
          {session.status !== 'exited' && (
            <div ref={proxyMenuRef} className="relative">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setProxyPopoverOpen((v) => !v);
                }}
                title={
                  proxyBroken
                    ? `此终端已开启代理，但本地代理端口未监听 (${proxy.http_proxy}) — 点击查看状态或切回直连`
                    : proxyHealthy
                    ? `代理生效中 · ${proxyCheck?.ok ? `${proxyCheck.country ?? ''} ${proxyCheck.ip ?? ''} (${proxyCheck.latency_ms}ms)` : proxy.http_proxy} — 点击查看详情`
                    : anyPortAlive
                    ? `当前终端直连 · 本机代理在线 (${proxyCheck?.ok ? `${proxyCheck.country ?? ''} ${proxyCheck.ip ?? ''}` : proxy.http_proxy}) — 点击查看或切换`
                    : '当前终端直连 · 本机代理未运行 — 点击查看状态'
                }
                className="h-6 px-2 rounded-full text-[10.5px] sf-mono font-medium inline-flex items-center gap-1.5 transition-all active:scale-[0.96] cursor-pointer"
                style={{
                  background: proxyBroken
                    ? 'var(--hig-red-soft)'
                    : proxyHealthy
                    ? 'var(--hig-green-soft)'
                    : 'var(--hig-glass-pill)',
                  color: proxyBroken
                    ? 'var(--hig-red)'
                    : proxyHealthy
                    ? 'var(--hig-green)'
                    : 'var(--hig-label-secondary)',
                  border: `1px solid ${
                    proxyBroken
                      ? 'var(--hig-red-border)'
                      : proxyHealthy
                      ? 'var(--hig-green-border)'
                      : 'var(--hig-hairline)'
                  }`,
                }}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    proxyBroken ? 'hig-dot-attention' : proxyHealthy ? 'hig-dot-running' : ''
                  }`}
                  style={{
                    background: proxyBroken
                      ? 'var(--hig-red)'
                      : proxyHealthy
                      ? 'var(--hig-green)'
                      : anyPortAlive
                      ? 'transparent'
                      : 'var(--hig-gray)',
                    boxShadow:
                      !session.proxy_enabled && anyPortAlive
                        ? 'inset 0 0 0 1.5px var(--hig-green)'
                        : undefined,
                  }}
                />
                <span className="hidden @[340px]:inline truncate max-w-[145px]">
                  {proxyBroken ? (
                    '代理断开'
                  ) : proxyHealthy ? (
                    <>
                      {proxyCheck?.ok && proxyCheck.country
                        ? `代理 · ${proxyCheck.country}`
                        : '代理在线'}
                      {proxyCheck?.ok && proxyCheck.latency_ms > 0 && (
                        <span className="hidden @[540px]:inline opacity-75">
                          {' '}
                          {proxyCheck.latency_ms}ms
                        </span>
                      )}
                    </>
                  ) : (
                    <>
                      直连
                      <span
                        className="hidden @[520px]:inline"
                        style={{
                          color: anyPortAlive
                            ? 'var(--hig-green)'
                            : 'var(--hig-label-tertiary)',
                        }}
                      >
                        {anyPortAlive
                          ? ' · 代理就绪'
                          : proxyConfigured
                          ? ' · 代理离线'
                          : ''}
                      </span>
                    </>
                  )}
                </span>
                <ChevronDown
                  className={`w-2.5 h-2.5 opacity-65 transition-transform duration-200 hidden @[460px]:inline ${
                    proxyPopoverOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {proxyPresence.mounted && (
                <div
                  data-state={proxyPresence.state}
                  onMouseDown={(e) => e.stopPropagation()}
                  className="hig-popover absolute right-0 top-8 z-40 w-72 rounded-2xl hig-sheet p-3 space-y-2.5"
                >
                  {/* Row 1: Current Session Proxy Switch */}
                  <div
                    className="p-2.5 rounded-xl flex items-center justify-between gap-2"
                    style={{
                      background: 'var(--hig-row-hover)',
                      border: '1px solid var(--hig-hairline)',
                    }}
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div
                        className="text-[12px] font-semibold flex items-center gap-1.5"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        <Globe
                          className="w-3.5 h-3.5 shrink-0"
                          style={{
                            color: proxyBroken
                              ? 'var(--hig-red)'
                              : session.proxy_enabled
                              ? 'var(--hig-green)'
                              : 'var(--hig-label-secondary)',
                          }}
                        />
                        <span>{session.proxy_enabled ? '当前终端：代理通道' : '当前终端：直连模式'}</span>
                      </div>
                      <div className="text-[10.5px]" style={{ color: 'var(--hig-label-tertiary)' }}>
                        {session.kind === 'shell'
                          ? '切换后将在当前 Shell 原地生效'
                          : '切换后将自动重启当前 Agent'}
                      </div>
                    </div>
                    <HigSwitch
                      checked={session.proxy_enabled}
                      onChange={() => onToggleProxy()}
                      ariaLabel="切换当前终端代理"
                    />
                  </div>

                  {/* Row 2: Live Local Proxy Port Health (4s heartbeat) */}
                  <div className="space-y-1.5">
                    <div
                      className="text-[10.5px] font-medium flex items-center justify-between"
                      style={{ color: 'var(--hig-label-secondary)' }}
                    >
                      <span>本机代理端口实时探测</span>
                      <span
                        className="sf-mono text-[10px]"
                        style={{
                          color: anyPortAlive ? 'var(--hig-green)' : 'var(--hig-orange)',
                        }}
                      >
                        {anyPortAlive ? '服务在线' : '未监听'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 text-[10.5px] sf-mono">
                      <div
                        className="px-2 py-1.5 rounded-lg flex items-center justify-between gap-1"
                        style={{
                          background: 'var(--hig-row-hover)',
                          border: '1px solid var(--hig-hairline)',
                        }}
                      >
                        <span className="truncate" style={{ color: 'var(--hig-label-secondary)' }}>
                          HTTP {proxyHealth?.http_addr?.split(':')[1] ?? '-'}
                        </span>
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{
                            background: proxyHealth?.http_alive
                              ? 'var(--hig-green)'
                              : 'var(--hig-red)',
                          }}
                          title={proxyHealth?.http_alive ? '监听中' : '未监听'}
                        />
                      </div>
                      <div
                        className="px-2 py-1.5 rounded-lg flex items-center justify-between gap-1"
                        style={{
                          background: 'var(--hig-row-hover)',
                          border: '1px solid var(--hig-hairline)',
                        }}
                      >
                        <span className="truncate" style={{ color: 'var(--hig-label-secondary)' }}>
                          SOCKS {proxyHealth?.socks_addr?.split(':')[1] ?? '-'}
                        </span>
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={{
                            background: proxyHealth?.socks_alive
                              ? 'var(--hig-green)'
                              : 'var(--hig-red)',
                          }}
                          title={proxyHealth?.socks_alive ? '监听中' : '未监听'}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Row 3: Public Egress Telemetry */}
                  <div
                    className="p-2.5 rounded-xl space-y-1 text-[11px]"
                    style={{
                      background: 'var(--hig-terminal-bg)',
                      border: '1px solid var(--hig-hairline)',
                    }}
                  >
                    {checkingProxy ? (
                      <div
                        className="flex items-center gap-1.5"
                        style={{ color: 'var(--hig-blue)' }}
                      >
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>正在检测代理公网出口…</span>
                      </div>
                    ) : anyPortAlive && proxyCheck?.ok ? (
                      <>
                        <div className="flex items-center justify-between gap-2 sf-mono">
                          <span style={{ color: 'var(--hig-label-primary)' }}>
                            {proxyCheck.ip || '-'}
                          </span>
                          <span style={{ color: 'var(--hig-green)' }}>
                            {proxyCheck.latency_ms} ms
                          </span>
                        </div>
                        <div
                          className="text-[10.5px] truncate"
                          style={{ color: 'var(--hig-label-secondary)' }}
                        >
                          {[proxyCheck.city, proxyCheck.region, proxyCheck.country]
                            .filter(Boolean)
                            .join(', ') || '未知地区'}
                        </div>
                        {proxyCheck.org && (
                          <div
                            className="text-[10px] truncate"
                            style={{ color: 'var(--hig-label-tertiary)' }}
                          >
                            {proxyCheck.org}
                          </div>
                        )}
                      </>
                    ) : (
                      <div
                        style={{
                          color: proxyConfigured
                            ? 'var(--hig-orange)'
                            : 'var(--hig-label-secondary)',
                        }}
                        className="text-[11px]"
                      >
                        {!proxyConfigured
                          ? '尚未配置本机代理，点击下方「代理设置」可一键自动探测'
                          : anyPortAlive
                          ? proxyCheck?.error || '尚未检测出口 IP，点击下方刷新'
                          : '本地代理端口未监听，请确认代理客户端已启动'}
                      </div>
                    )}
                  </div>

                  {/* Row 4: Quick Actions */}
                  <div className="flex items-center justify-between gap-1.5 pt-0.5">
                    <button
                      disabled={checkingProxy}
                      onClick={() => onRunProxyCheck()}
                      className="hig-capsule flex-1 h-7 px-2.5 text-[11px] font-medium inline-flex items-center justify-center gap-1 disabled:opacity-45 cursor-pointer"
                      style={{ color: 'var(--hig-blue)' }}
                    >
                      <RefreshCw className={`w-3 h-3 ${checkingProxy ? 'animate-spin' : ''}`} />
                      刷新出口
                    </button>
                    <button
                      onClick={() => {
                        setProxyPopoverOpen(false);
                        onOpenProxySettings();
                      }}
                      className="hig-capsule flex-1 h-7 px-2.5 text-[11px] font-medium inline-flex items-center justify-center gap-1 cursor-pointer"
                      style={{ color: 'var(--hig-label-primary)' }}
                    >
                      <SlidersHorizontal className="w-3 h-3" />
                      代理设置
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {session.inject_comms && (
            <span
              title="已注入原生跨会话通信桥（MCP + fleet CLI），保留原厂子代理与 Harness"
              className="hidden @[420px]:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] sf-mono"
              style={{
                background: 'var(--hig-blue-soft)',
                color: 'var(--hig-blue)',
              }}
            >
              <Radio className="w-2.5 h-2.5 shrink-0" />
              <span className="hidden @[560px]:inline">Bridge</span>
            </span>
          )}

          {/* In-Place Promote Shell -> Agent Popover */}
          {session.status !== 'exited' && (
            <div ref={menuRef} className="relative">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setPromoteOpen((v) => !v);
                }}
                title="在当前终端和当前目录直接拉起原生 Agent（Ctrl+C 可随时退回 Shell）"
                className="h-6 px-2 rounded-full text-[11px] font-medium inline-flex items-center gap-1 transition-all active:scale-[0.96] cursor-pointer"
                style={{
                  background:
                    session.kind === 'shell' ? 'var(--hig-blue-soft)' : 'var(--hig-glass-pill)',
                  color:
                    session.kind === 'shell' ? 'var(--hig-blue)' : 'var(--hig-label-primary)',
                  border: `1px solid ${
                    session.kind === 'shell' ? 'var(--hig-blue-border)' : 'var(--hig-hairline)'
                  }`,
                }}
              >
                <Sparkles className="w-3 h-3 shrink-0" />
                <span className="hidden @[380px]:inline">
                  {session.kind === 'shell' ? '转为 Agent' : 'Agent'}
                </span>
                <ChevronDown
                  className={`w-3 h-3 opacity-70 transition-transform duration-200 ${
                    promoteOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {promotePresence.mounted && (
                <div
                  data-state={promotePresence.state}
                  onMouseDown={(e) => e.stopPropagation()}
                  className="hig-popover absolute right-0 top-8 z-40 w-64 rounded-2xl hig-sheet p-1.5 space-y-0.5"
                >
                  <div
                    className="px-2.5 py-1.5 text-[10.5px] font-medium"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  >
                    {session.kind === 'shell'
                      ? '在当前终端原地启动 Agent'
                      : '切回 Shell 后再点下方即可切换 Agent'}
                  </div>

                  {agentPresets.map((p) => {
                    return (
                      <button
                        key={p.id}
                        onClick={() => {
                          setPromoteOpen(false);
                          onPromoteToAgent({
                            kind: p.kind,
                            command: p.command,
                            args: p.args,
                            role: '',
                            injectComms: p.inject_comms,
                          });
                        }}
                        className="hig-menu-item w-full px-2.5 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <AgentIconTile kind={p.kind} tileSize={20} iconSize={13} />
                          <span className="text-[12px] truncate">{p.label}</span>
                        </span>
                        <span
                          className="text-[10px] sf-mono shrink-0"
                          style={{ color: 'var(--hig-label-tertiary)' }}
                        >
                          {p.command}
                        </span>
                      </button>
                    );
                  })}

                  <div className="my-1" style={{ borderTop: '1px solid var(--hig-hairline)' }} />

                  <button
                    onClick={() => {
                      setPromoteOpen(false);
                      onPromoteToAgent({
                        kind: 'claude',
                        command: 'claude',
                        args: ['--continue'],
                        role: '',
                        injectComms: true,
                      });
                    }}
                    className="hig-menu-item w-full px-2.5 py-1.5 rounded-xl text-left flex items-center gap-2 cursor-pointer"
                    style={{ color: 'var(--hig-label-primary)' }}
                  >
                    <History className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hig-orange)' }} />
                    <span className="text-[12px]">继续上次 Claude (--continue)</span>
                  </button>

                  {session.kind !== 'shell' && (
                    <button
                      onClick={() => {
                        setPromoteOpen(false);
                        onResetToShell();
                      }}
                      className="hig-menu-item w-full px-2.5 py-1.5 rounded-xl text-left flex items-center gap-2 cursor-pointer"
                      style={{ color: 'var(--hig-label-secondary)' }}
                    >
                      <Terminal className="w-3.5 h-3.5 shrink-0" />
                      <span className="text-[12px]">已退回 Shell（重置标签为 SH）</span>
                    </button>
                  )}

                  <div
                    className="px-2.5 pt-1.5 pb-1 text-[10px] leading-snug"
                    style={{ color: 'var(--hig-label-tertiary)' }}
                  >
                    保留当前 cd 目录、代理与跨会话通信桥，Ctrl+C 退出即回到普通终端。
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Quick Send Message */}
          <button
            onClick={(e) => {
              e.stopPropagation();
              onOpenQuickSend(session.name);
            }}
            title={`向 @${session.name} 投递消息`}
            className="hig-icon-btn w-6 h-6 rounded-full flex items-center justify-center cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <Send className="w-3 h-3" />
          </button>

          {/* Safe Two-Step Relaunch */}
          {confirmAction === 'relaunch' ? (
            <button
              onClick={handleRelaunchClick}
              className="px-2 h-6 rounded-full text-[10.5px] font-medium text-white cursor-pointer"
              style={{ background: 'var(--hig-orange)' }}
            >
              确认重启
            </button>
          ) : (
            <button
              onClick={handleRelaunchClick}
              title={
                session.status === 'exited'
                  ? '重启此原生 CLI 会话'
                  : '重启会话（点击两次确认，Shift+点击立即重启）'
              }
              className="hig-icon-btn w-6 h-6 rounded-full flex items-center justify-center cursor-pointer"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          )}

          {/* Hide Pane Only (keeps Agent alive in background & left Sidebar) */}
          <button
            onClick={handleHideClick}
            title="收起窗口（Agent 保留在左侧并继续后台运行，点击左侧随时重新打开）"
            aria-label="收起窗口"
            className="hig-icon-btn w-6 h-6 rounded-full flex items-center justify-center cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Floating Terminal Search Bar (⌘F) — zero backdrop-filter over live WebGL canvas */}
      {searchPresence.mounted && (
        <div
          data-state={searchPresence.state}
          onMouseDown={(e) => e.stopPropagation()}
          className="hig-popover absolute right-3 top-11 z-30 flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl hig-overlay-surface"
        >
          <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hig-label-tertiary)' }} />
          <input
            ref={searchInputRef}
            value={searchQuery}
            onChange={(e) => {
              const v = e.target.value;
              setSearchQuery(v);
              if (searchTimerRef.current) window.clearTimeout(searchTimerRef.current);
              if (!v) {
                terminalRegistry.clearSearch(session.id);
                setSearchMiss(false);
                return;
              }
              searchTimerRef.current = window.setTimeout(() => {
                const ok = terminalRegistry.findNext(session.id, v, true);
                setSearchMiss(!ok);
              }, 90);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onCloseSearch();
                terminalRegistry.focus(session.id);
              } else if (e.key === 'Enter') {
                e.preventDefault();
                runSearch(e.shiftKey ? 'prev' : 'next');
              }
            }}
            placeholder="在终端历史中查找…"
            className="w-44 bg-transparent text-[12px] outline-none"
            style={{
              color: searchMiss ? 'var(--hig-red)' : 'var(--hig-label-primary)',
            }}
          />
          <button
            onClick={() => runSearch('prev')}
            title="上一个匹配 (Shift+Enter)"
            className="hig-icon-btn w-5 h-5 rounded-md flex items-center justify-center cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => runSearch('next')}
            title="下一个匹配 (Enter)"
            className="hig-icon-btn w-5 h-5 rounded-md flex items-center justify-center cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => {
              onCloseSearch();
              terminalRegistry.focus(session.id);
            }}
            title="关闭查找 (ESC)"
            className="hig-icon-btn w-5 h-5 rounded-md flex items-center justify-center cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Persistent Native Terminal Canvas */}
      <div
        ref={containerRef}
        className="flex-1 min-h-0 w-full overflow-hidden"
        style={{ background: 'var(--hig-terminal-bg)' }}
      />

      {/* Floating In-Place Resume Bar for Restored / Exited Sessions */}
      {session.status === 'exited' && (
        <div
          onMouseDown={(e) => e.stopPropagation()}
          className="hig-overlay-surface hig-animate-bubble absolute left-1/2 -translate-x-1/2 bottom-3 z-20 px-3 py-1.5 rounded-full flex items-center gap-2 max-w-[94%]"
        >
          <span
            className="text-[11px] truncate hidden @[440px]:inline"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            会话已退出（已保留历史）
          </span>
          <button
            type="button"
            onClick={() => setResumeProxyDraft((v) => !v)}
            title="点击切换本次恢复时的网络代理状态（默认沿用退出前的代理设置）"
            className="h-6 px-2 rounded-full text-[10.5px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer transition-colors"
            style={{
              background: resumeProxyDraft ? 'var(--hig-green-soft)' : 'var(--hig-glass-pill)',
              color: resumeProxyDraft ? 'var(--hig-green)' : 'var(--hig-label-secondary)',
              border: `1px solid ${
                resumeProxyDraft ? 'var(--hig-green-border)' : 'var(--hig-hairline)'
              }`,
            }}
          >
            <Globe className="w-2.5 h-2.5 shrink-0" />
            <span>{resumeProxyDraft ? '带代理' : '直连'}</span>
          </button>
          {session.kind === 'claude' ||
          session.kind === 'codex' ||
          session.kind === 'agy' ? (
            <>
              <button
                onClick={() => onResume([], resumeProxyDraft, true)}
                title="调用原生 CLI resume / --continue 续接上次对话，保留当前目录与代理环境"
                className="hig-primary-btn h-6 px-3 rounded-full text-white text-[11px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <History className="w-3 h-3" />
                续接上次对话
              </button>
              <button
                onClick={() => onResume([], resumeProxyDraft, false)}
                title="在当前目录重新开始一个新对话（保留代理与通信桥）"
                className="hig-capsule h-6 px-2.5 text-[11px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
                style={{ color: 'var(--hig-label-primary)' }}
              >
                <RotateCcw className="w-3 h-3" />
                新开对话
              </button>
            </>
          ) : (
            <button
              onClick={() => onResume([], resumeProxyDraft, false)}
              className="hig-primary-btn h-6 px-3 rounded-full text-white text-[11px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              原地恢复终端
            </button>
          )}
        </div>
      )}

      {/* Floating Scroll-to-Bottom Pill when scrolled up — zero backdrop-filter over WebGL canvas */}
      {scrolledUp && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            terminalRegistry.scrollToBottom(session.id);
          }}
          className="hig-overlay-surface hig-animate-bubble absolute right-3.5 bottom-3 z-20 h-7 px-3 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
          style={{ color: 'var(--hig-label-primary)' }}
        >
          <ArrowDown className="w-3 h-3" style={{ color: 'var(--hig-blue)' }} />
          回到底部
        </button>
      )}
    </div>
  );
});
