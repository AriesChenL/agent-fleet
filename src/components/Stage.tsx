import React, { useEffect, useMemo, useState } from 'react';
import {
  Columns2,
  Eye,
  GitBranch,
  Globe,
  LayoutGrid,
  PanelLeft,
  Plus,
  Rocket,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  AGENT_META,
  sessionBadgeShort,
  type AgentKind,
  type AgentPreset,
  type FleetTemplate,
  type LayoutMode,
  type ProxyCheckResult,
  type ProxyConfig,
  type ProxyHealth,
  type SessionInfo,
  type SessionStatus,
} from '../types';
import { HigSegmentedControl } from './HigControls';
import { AgentIcon, AgentIconTile } from './AgentIcon';
import { TerminalPane } from './TerminalPane';

interface StageProps {
  sessions: SessionInfo[];
  layout: LayoutMode;
  sidebarOpen: boolean;
  activeSessionId: string | null;
  searchSessionId: string | null;
  visibleSessionIds: string[];
  presets: AgentPreset[];
  fleets: FleetTemplate[];
  proxy: ProxyConfig;
  proxyHealth: ProxyHealth | null;
  proxyCheck: ProxyCheckResult | null;
  checkingProxy: boolean;
  onFocusSession: (id: string) => void;
  onSelectSession: (id: string) => void;
  onChangeLayout: (mode: LayoutMode) => void;
  onToggleSidebar: () => void;
  onCloseSearch: () => void;
  onSetSlotSession: (slotIndex: number, sessionId: string) => void;
  onPinToSplit: (id: string) => void;
  onPromoteSession: (
    sessionId: string,
    payload: {
      kind: AgentKind;
      command?: string | null;
      args: string[];
      role?: string | null;
      injectComms: boolean;
    }
  ) => void;
  onResetSessionToShell: (sessionId: string) => void;
  onToggleSessionProxy: (session: SessionInfo) => void;
  onRunProxyCheck: () => void;
  onDismissAttention: (sessionId: string) => void;
  onHidePane: (id: string) => void;
  onCloseSession: (id: string) => void;
  onResumeSession: (
    id: string,
    extraArgs?: string[],
    useProxy?: boolean,
    continueSession?: boolean
  ) => void;
  onRelaunchSession: (id: string, useProxy?: boolean) => void;
  onQuickLaunchPreset: (preset: AgentPreset, useProxy: boolean) => void;
  onLaunchFleet: (fleet: FleetTemplate, useProxy: boolean) => void;
  onOpenLauncher: (tab: 'single' | 'fleet' | 'proxy' | 'presets') => void;
  onOpenQuickSend: (targetName: string) => void;
  onPeekSession: (session: SessionInfo) => void;
  onEnterFocus: (id: string) => void;
  onNotify: (msg: string) => void;
}

type OverviewFilter = 'all' | 'running' | 'stopped';

function isRunningStatus(status: SessionStatus): boolean {
  return status === 'running' || status === 'starting';
}

function statusMeta(status: SessionStatus) {
  if (isRunningStatus(status)) {
    return { label: '运行中', color: 'var(--hig-green)', dotClass: 'hig-dot-running' };
  }
  return { label: '已停止', color: 'var(--hig-gray)', dotClass: '' };
}

export const Stage: React.FC<StageProps> = ({
  sessions,
  layout,
  sidebarOpen,
  activeSessionId,
  searchSessionId,
  visibleSessionIds,
  presets,
  fleets,
  proxy,
  proxyHealth,
  proxyCheck,
  checkingProxy,
  onFocusSession,
  onSelectSession,
  onChangeLayout,
  onToggleSidebar,
  onCloseSearch,
  onSetSlotSession,
  onPinToSplit,
  onPromoteSession,
  onResetSessionToShell,
  onToggleSessionProxy,
  onRunProxyCheck,
  onDismissAttention,
  onHidePane,
  onCloseSession,
  onResumeSession,
  onRelaunchSession,
  onQuickLaunchPreset,
  onLaunchFleet,
  onOpenLauncher,
  onOpenQuickSend,
  onPeekSession,
  onEnterFocus,
  onNotify,
}) => {
  const [welcomeProxyMode, setWelcomeProxyMode] = useState<'preset' | 'direct' | 'proxy'>('preset');
  const [overviewFilter, setOverviewFilter] = useState<OverviewFilter>('all');
  const [confirmCloseId, setConfirmCloseId] = useState<string | null>(null);

  useEffect(() => {
    if (!confirmCloseId) return;
    const t = window.setTimeout(() => setConfirmCloseId(null), 3000);
    return () => window.clearTimeout(t);
  }, [confirmCloseId]);

  const sortedOverview = useMemo(() => {
    const matches = sessions.filter((s) => {
      if (overviewFilter === 'running') return isRunningStatus(s.status);
      if (overviewFilter === 'stopped') return !isRunningStatus(s.status);
      return true;
    });
    // Float actively running sessions first
    return [...matches].sort((a, b) => {
      const aRun = isRunningStatus(a.status) ? 1 : 0;
      const bRun = isRunningStatus(b.status) ? 1 : 0;
      return bRun - aRun;
    });
  }, [sessions, overviewFilter]);

  const welcomeProxy = welcomeProxyMode === 'proxy';
  const resolveWelcomePresetProxy = (p: AgentPreset) =>
    welcomeProxyMode === 'proxy'
      ? true
      : welcomeProxyMode === 'direct'
      ? false
      : Boolean(p.use_proxy);

  // Empty State: Apple HIG Welcome Canvas
  if (sessions.length === 0) {
    return (
      <main className="flex-1 min-w-0 rounded-2xl overflow-y-auto px-8 py-10 flex flex-col justify-center hig-glass">
        <div className="max-w-3xl mx-auto w-full space-y-9">
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11.5px] font-medium"
                style={{
                  background: 'var(--hig-blue-soft)',
                  color: 'var(--hig-blue)',
                }}
              >
                <Sparkles className="w-3.5 h-3.5" />
                原生 CLI · 完整子代理 Harness · 跨会话消息互通
              </div>

              <HigSegmentedControl<'preset' | 'direct' | 'proxy'>
                size="sm"
                value={welcomeProxyMode}
                onChange={setWelcomeProxyMode}
                options={[
                  { value: 'preset', label: '按预设' },
                  { value: 'direct', label: '全直连' },
                  {
                    value: 'proxy',
                    label: '全代理',
                    icon: <Globe className="w-3 h-3" />,
                    activeTint: 'var(--hig-green-soft)',
                    activeColor: 'var(--hig-green)',
                    title: `将携带代理 ${proxy.http_proxy || ''}`,
                  },
                ]}
              />
            </div>

            <h1
              className="text-[28px] font-semibold tracking-[-0.028em] leading-tight"
              style={{ color: 'var(--hig-label-primary)' }}
            >
              一键拉起你的多 Agent 工作台
            </h1>
            <p
              className="text-[13.5px] leading-relaxed max-w-2xl"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              每个窗口都是真实的原生 PTY（Claude Code、Codex、Antigravity 或普通 Shell），自动挂载零侵入的{' '}
              <code
                className="px-1.5 py-0.5 rounded-md sf-mono text-[12px]"
                style={{ background: 'var(--hig-glass-pill)', color: 'var(--hig-label-primary)' }}
              >
                MCP + fleet CLI
              </code>{' '}
              通信桥——用 Agent 自身原生能力互发消息、窥视进度，不破坏任何原厂工作流。
            </p>
          </div>

          {/* One-Click Fleet Cards */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2
                className="text-[12px] font-semibold tracking-[-0.01em]"
                style={{ color: 'var(--hig-label-secondary)' }}
              >
                一键编队
              </h2>
              <button
                onClick={() => onOpenLauncher('fleet')}
                className="text-[12px] font-medium hover:opacity-80 cursor-pointer"
                style={{ color: 'var(--hig-blue)' }}
              >
                管理编队模板
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {fleets.map((fleet, idx) => (
                <div
                  key={fleet.id}
                  style={{
                    background: 'var(--hig-surface)',
                    border: '1px solid var(--hig-hairline)',
                    animationDelay: `${Math.min(idx, 5) * 45}ms`,
                  }}
                  className="hig-card hig-animate-card p-4 rounded-2xl flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="text-[14px] font-semibold tracking-[-0.015em]"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        {fleet.name}
                      </span>
                      <span
                        className="text-[11px] sf-mono tabular"
                        style={{ color: 'var(--hig-label-tertiary)' }}
                      >
                        {fleet.members.length} Agents
                      </span>
                    </div>
                    <p
                      className="text-[12px] leading-relaxed"
                      style={{ color: 'var(--hig-label-secondary)' }}
                    >
                      {fleet.description}
                    </p>
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {fleet.members.map((m, mIdx) => {
                        const meta = AGENT_META[m.kind];
                        return (
                          <span
                            key={mIdx}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] sf-mono font-medium"
                            style={{ background: meta.tint, color: meta.hex }}
                          >
                            <AgentIcon kind={m.kind} size={11} />
                            @{m.name}
                          </span>
                        );
                      })}
                    </div>
                  </div>

                  <button
                    onClick={() => onLaunchFleet(fleet, welcomeProxy)}
                    className="hig-primary-btn w-full h-8 rounded-full text-white text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Rocket className="w-3.5 h-3.5" />
                    一键拉起此编队（{welcomeProxy ? '带代理' : '直连'}）
                  </button>
                </div>
              ))}
            </div>
          </section>

          {/* Single Native CLI Presets */}
          <section className="space-y-3">
            <h2
              className="text-[12px] font-semibold tracking-[-0.01em]"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              单个原生 CLI
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {presets.map((preset, idx) => {
                const willProxy = resolveWelcomePresetProxy(preset);
                return (
                  <button
                    key={preset.id}
                    onClick={() => onQuickLaunchPreset(preset, willProxy)}
                    style={{
                      background: 'var(--hig-surface)',
                      border: '1px solid var(--hig-hairline)',
                      animationDelay: `${Math.min(idx, 6) * 35}ms`,
                    }}
                    className="hig-card hig-animate-card p-3.5 rounded-2xl text-left space-y-1.5 cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <AgentIconTile
                        kind={preset.kind}
                        tileSize={28}
                        iconSize={17}
                        rounded="rounded-xl"
                      />
                      <span className="inline-flex items-center gap-1">
                        {willProxy && (
                          <span
                            className="inline-flex items-center gap-0.5 px-1.5 py-0 rounded-full text-[9.5px] font-medium"
                            style={{
                              background: 'var(--hig-green-soft)',
                              color: 'var(--hig-green)',
                            }}
                          >
                            <Globe className="w-2.5 h-2.5" />
                            代理
                          </span>
                        )}
                        <Plus
                          className="w-3.5 h-3.5"
                          style={{ color: 'var(--hig-label-tertiary)' }}
                        />
                      </span>
                    </div>
                    <div
                      className="text-[13px] font-medium tracking-[-0.01em]"
                      style={{ color: 'var(--hig-label-primary)' }}
                    >
                      {preset.label}
                    </div>
                    <div
                      className="text-[11px] sf-mono truncate"
                      style={{ color: 'var(--hig-label-tertiary)' }}
                    >
                      {preset.command} {preset.args.join(' ')}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      </main>
    );
  }

  // Overview Mode: macOS Mission Control Grid for 7–20+ sessions
  if (layout === 'overview') {
    const runCount = sessions.filter((s) => isRunningStatus(s.status)).length;
    const stopCount = sessions.length - runCount;

    return (
      <main className="flex-1 min-w-0 rounded-2xl overflow-y-auto p-5 hig-glass">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4 px-0.5">
          <div className="flex flex-wrap items-center gap-3">
            <div className="text-[12.5px] tabular" style={{ color: 'var(--hig-label-secondary)' }}>
              全局总览 · 共{' '}
              <span className="font-semibold" style={{ color: 'var(--hig-label-primary)' }}>
                {sessions.length}
              </span>{' '}
              个会话
            </div>

            <HigSegmentedControl<OverviewFilter>
              size="sm"
              value={overviewFilter}
              onChange={setOverviewFilter}
              options={[
                { value: 'all', label: '全部' },
                {
                  value: 'running',
                  label: runCount > 0 ? `运行中 (${runCount})` : '运行中',
                  activeTint: 'var(--hig-green-soft)',
                  activeColor: 'var(--hig-green)',
                },
                {
                  value: 'stopped',
                  label: stopCount > 0 ? `已停止 (${stopCount})` : '已停止',
                },
              ]}
            />
          </div>

          <button
            onClick={() => onOpenLauncher('single')}
            className="hig-capsule h-7 px-3 text-[12px] font-medium inline-flex items-center gap-1 cursor-pointer"
            style={{ color: 'var(--hig-label-primary)' }}
          >
            <Plus className="w-3.5 h-3.5" />
            新建会话
          </button>
        </div>

        {sortedOverview.length === 0 ? (
          <div
            className="py-16 text-center text-[13px]"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            当前筛选条件下暂无会话
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3.5">
            {sortedOverview.map((s, idx) => {
              const meta = AGENT_META[s.kind];
              const st = statusMeta(s.status);
              const isActive = s.id === activeSessionId;
              const confirming = confirmCloseId === s.id;
              return (
                <div
                  key={s.id}
                  onClick={() => onEnterFocus(s.id)}
                  className="hig-card hig-animate-card p-4 rounded-2xl cursor-pointer flex flex-col justify-between gap-3"
                  style={{
                    background: 'var(--hig-surface)',
                    border: `1px solid ${
                      isActive ? 'var(--hig-blue-border)' : 'var(--hig-hairline)'
                    }`,
                    animationDelay: `${Math.min(idx, 8) * 30}ms`,
                  }}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {s.kind === 'shell' ? (
                          <span
                            className="inline-flex items-center gap-1 px-1.5 py-[2px] rounded-md text-[10px] sf-mono font-semibold shrink-0"
                            style={{ background: meta.tint, color: meta.hex }}
                          >
                            <AgentIcon kind="shell" size={11} />
                            {sessionBadgeShort(s)}
                          </span>
                        ) : (
                          <AgentIconTile
                            kind={s.kind}
                            tileSize={22}
                            iconSize={14}
                            rounded="rounded-lg"
                          />
                        )}
                        <span
                          className="text-[13.5px] font-semibold truncate sf-mono tracking-[-0.01em]"
                          style={{ color: 'var(--hig-label-primary)' }}
                        >
                          @{s.name}
                        </span>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        {s.unread_count > 0 && !confirming && (
                          <span
                            className="px-1.5 py-0 rounded-full text-[10px] font-semibold text-white tabular"
                            style={{ background: 'var(--hig-blue)' }}
                          >
                            {s.unread_count}
                          </span>
                        )}
                        {confirming ? (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmCloseId(null);
                              onCloseSession(s.id);
                            }}
                            className="px-2 py-0.5 rounded-full text-[10px] font-semibold text-white cursor-pointer"
                            style={{ background: 'var(--hig-red)' }}
                          >
                            确认删除
                          </button>
                        ) : (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              if (s.status === 'exited' || e.shiftKey) {
                                onCloseSession(s.id);
                              } else {
                                setConfirmCloseId(s.id);
                              }
                            }}
                            title={
                              s.status === 'exited'
                                ? '删除会话记录'
                                : '彻底终止并删除会话（点击两次确认，Shift+点击直接删除）'
                            }
                            className="hig-icon-btn w-6 h-6 rounded-full flex items-center justify-center cursor-pointer"
                            style={{ color: 'var(--hig-label-tertiary)' }}
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div
                      className="flex items-center gap-1.5 text-[11px] flex-wrap"
                      style={{ color: 'var(--hig-label-secondary)' }}
                    >
                      <span
                        className="px-2 py-0 rounded-full truncate max-w-[110px]"
                        style={{ background: 'var(--hig-glass-pill)' }}
                        title={s.workspace}
                      >
                        {s.workspace}
                      </span>
                      {s.git_branch && (
                        <span
                          className="inline-flex items-center gap-0.5 sf-mono max-w-[130px]"
                          style={{ color: 'var(--hig-green)' }}
                          title={s.git_branch}
                        >
                          <GitBranch className="w-3 h-3 shrink-0" />
                          <span className="truncate">{s.git_branch}</span>
                        </span>
                      )}
                      {s.proxy_enabled && (
                        <span
                          className="inline-flex items-center gap-0.5 sf-mono text-[10px]"
                          style={{ color: 'var(--hig-green)' }}
                        >
                          <Globe className="w-2.5 h-2.5" />
                          Proxy
                        </span>
                      )}
                    </div>

                    <div
                      className="text-[11px] sf-mono truncate"
                      style={{ color: 'var(--hig-label-tertiary)' }}
                      title={s.cwd}
                    >
                      {s.cwd}
                    </div>
                  </div>

                  {/* Live Telemetry Snippet */}
                  <div
                    className="p-2.5 rounded-xl sf-mono text-[11px] min-h-[46px] flex items-center"
                    style={{
                      background: 'var(--hig-terminal-bg)',
                      border: '1px solid var(--hig-hairline)',
                    }}
                  >
                    <span
                      className="line-clamp-2 break-all"
                      style={{ color: 'var(--hig-label-secondary)' }}
                    >
                      {s.last_preview || st.label}
                    </span>
                  </div>

                  {/* Card Footer */}
                  <div
                    className="flex items-center justify-between pt-0.5 gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span
                      className="inline-flex items-center gap-1.5 text-[11px] font-medium"
                      style={{ color: st.color }}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${st.dotClass}`}
                        style={{ background: st.color }}
                      />
                      {st.label}
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => onPinToSplit(s.id)}
                        title="加入分屏并排"
                        className="hig-capsule h-6 px-2 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                        style={{ color: 'var(--hig-label-secondary)' }}
                      >
                        <Columns2 className="w-3 h-3" />
                      </button>
                      <button
                        onClick={() => onPeekSession(s)}
                        className="hig-capsule h-6 px-2.5 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        <Eye className="w-3 h-3" />
                        窥视
                      </button>
                      <button
                        onClick={() => onOpenQuickSend(s.name)}
                        className="h-6 px-2.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                        style={{
                          background: 'var(--hig-blue-soft)',
                          color: 'var(--hig-blue)',
                        }}
                      >
                        <Send className="w-3 h-3" />
                        发消息
                      </button>
                      {s.status === 'exited' && (
                        <button
                          onClick={() => onRelaunchSession(s.id)}
                          title="重启会话"
                          className="h-6 w-6 rounded-full inline-flex items-center justify-center cursor-pointer"
                          style={{
                            background: 'var(--hig-green-soft)',
                            color: 'var(--hig-green)',
                          }}
                        >
                          <RotateCcw className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>
    );
  }

  // Focus / Split2 / Grid4 Live Terminal Stage
  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  const visibleSessions: SessionInfo[] = [];
  for (const id of visibleSessionIds) {
    const s = sessionById.get(id);
    if (s && !visibleSessions.some((x) => x.id === s.id)) {
      visibleSessions.push(s);
    }
  }

  // Empty Stage Canvas when all right-side panes have been hidden while sessions remain in Sidebar
  if (visibleSessions.length === 0) {
    const runningBg = sessions.filter((s) => isRunningStatus(s.status)).length;
    const orderedSessions = [...sessions].sort((a, b) => {
      const aRun = isRunningStatus(a.status) ? 1 : 0;
      const bRun = isRunningStatus(b.status) ? 1 : 0;
      return bRun - aRun;
    });

    return (
      <main className="hig-animate-card flex-1 min-w-0 rounded-2xl overflow-y-auto px-8 py-10 flex flex-col justify-center hig-glass">
        <div className="max-w-xl mx-auto w-full text-center space-y-6">
          <div className="space-y-2.5">
            <div
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11.5px] font-medium tabular"
              style={{
                background: runningBg > 0 ? 'var(--hig-green-soft)' : 'var(--hig-blue-soft)',
                color: runningBg > 0 ? 'var(--hig-green)' : 'var(--hig-blue)',
              }}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${runningBg > 0 ? 'hig-dot-running' : ''}`}
                style={{
                  background: runningBg > 0 ? 'var(--hig-green)' : 'var(--hig-gray)',
                }}
              />
              {sessions.length} 个会话保存在左侧
              {runningBg > 0 ? ` · ${runningBg} 运行中` : ' · 全部已停止'}
            </div>

            <h2
              className="text-[22px] font-semibold tracking-[-0.022em]"
              style={{ color: 'var(--hig-label-primary)' }}
            >
              当前未打开 Agent 窗口
            </h2>
            <p
              className="text-[13px] leading-relaxed"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              收起右侧窗口不会终止或删除会话，你的 Agent 仍在后台保持状态并保留终端历史。点击左侧列表或下方会话即可随时重新打开。
            </p>
          </div>

          {/* Quick-reopen background session chips */}
          <div className="flex flex-wrap items-center justify-center gap-2">
            {orderedSessions.slice(0, 12).map((s) => {
              const meta = AGENT_META[s.kind];
              const st = statusMeta(s.status);
              return (
                <button
                  key={s.id}
                  onClick={() => onSelectSession(s.id)}
                  title={`重新打开 @${s.name}（${s.workspace} · ${st.label}）`}
                  className="hig-capsule h-8 px-3 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer transition-all hover:brightness-110 active:scale-[0.97]"
                  style={{
                    color: 'var(--hig-label-primary)',
                    borderColor: 'var(--hig-hairline)',
                    background: 'var(--hig-surface)',
                  }}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${st.dotClass}`}
                    style={{ background: st.color }}
                  />
                  {s.kind === 'shell' ? (
                    <span
                      className="inline-flex items-center gap-1 px-1.5 py-[1px] rounded text-[9.5px] sf-mono font-semibold shrink-0"
                      style={{ background: meta.tint, color: meta.hex }}
                    >
                      <AgentIcon kind="shell" size={10} />
                      {sessionBadgeShort(s)}
                    </span>
                  ) : (
                    <AgentIcon kind={s.kind} size={13} />
                  )}
                  <span className="sf-mono truncate max-w-[140px]">@{s.name}</span>
                  {s.unread_count > 0 && (
                    <span
                      className="px-1.5 py-0 rounded-full text-[9.5px] font-semibold text-white tabular"
                      style={{ background: 'var(--hig-blue)' }}
                    >
                      {s.unread_count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Utility actions */}
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {!sidebarOpen && (
              <button
                onClick={onToggleSidebar}
                className="hig-capsule h-8 px-3.5 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
                style={{ color: 'var(--hig-blue)', borderColor: 'var(--hig-blue-border)' }}
              >
                <PanelLeft className="w-3.5 h-3.5" />
                展开左侧会话栏
              </button>
            )}
            <button
              onClick={() => onChangeLayout('overview')}
              className="hig-capsule h-8 px-3.5 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
              style={{ color: 'var(--hig-label-primary)' }}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              全局总览
            </button>
            <button
              onClick={() => onOpenLauncher('single')}
              className="hig-primary-btn h-8 px-4 rounded-full text-white text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              新建会话
            </button>
          </div>
        </div>
      </main>
    );
  }

  const gridClass =
    layout === 'focus' || visibleSessions.length <= 1
      ? 'grid-cols-1 grid-rows-1'
      : layout === 'split2' || visibleSessions.length === 2
      ? 'grid-cols-2 grid-rows-1'
      : 'grid-cols-2 grid-rows-2';

  return (
    <main className="flex-1 min-w-0 min-h-0">
      <div className={`grid ${gridClass} gap-2.5 h-full w-full min-h-0 min-w-0`}>
        {visibleSessions.map((session, idx) => (
          <TerminalPane
            key={session.id}
            session={session}
            allSessions={sessions}
            presets={presets}
            proxy={proxy}
            proxyHealth={proxyHealth}
            proxyCheck={proxyCheck}
            checkingProxy={checkingProxy}
            focused={session.id === activeSessionId}
            searchOpen={searchSessionId === session.id}
            showSlotSwitcher={layout !== 'focus' && sessions.length > 1}
            onFocus={() => onFocusSession(session.id)}
            onCloseSearch={onCloseSearch}
            onSwitchSlotSession={(newId) => onSetSlotSession(idx, newId)}
            onPromoteToAgent={(payload) => onPromoteSession(session.id, payload)}
            onResetToShell={() => onResetSessionToShell(session.id)}
            onToggleProxy={() => onToggleSessionProxy(session)}
            onRunProxyCheck={onRunProxyCheck}
            onOpenProxySettings={() => onOpenLauncher('proxy')}
            onDismissAttention={() => onDismissAttention(session.id)}
            onHide={() => onHidePane(session.id)}
            onResume={(extraArgs, useProxy, continueSession) =>
              onResumeSession(session.id, extraArgs, useProxy, continueSession)
            }
            onRelaunch={(useProxy) => onRelaunchSession(session.id, useProxy)}
            onOpenQuickSend={onOpenQuickSend}
            onNotify={onNotify}
          />
        ))}
      </div>
    </main>
  );
};
