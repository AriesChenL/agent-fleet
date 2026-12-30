import React, { useState } from 'react';
import {
  Bell,
  Eye,
  GitBranch,
  Globe,
  Plus,
  Rocket,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import {
  AGENT_META,
  type AgentKind,
  type AgentPreset,
  type FleetTemplate,
  type LayoutMode,
  type SessionInfo,
} from '../types';
import { TerminalPane } from './TerminalPane';

interface StageProps {
  sessions: SessionInfo[];
  layout: LayoutMode;
  activeSessionId: string | null;
  slotIds: string[];
  presets: AgentPreset[];
  fleets: FleetTemplate[];
  onFocusSession: (id: string) => void;
  onSetSlotSession: (slotIndex: number, sessionId: string) => void;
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
  onCloseSession: (id: string) => void;
  onRelaunchSession: (id: string) => void;
  onQuickLaunchPreset: (preset: AgentPreset, useProxy: boolean) => void;
  onLaunchFleet: (fleet: FleetTemplate, useProxy: boolean) => void;
  onOpenLauncher: (tab: 'single' | 'fleet' | 'proxy' | 'presets') => void;
  onOpenQuickSend: (targetName: string) => void;
  onPeekSession: (session: SessionInfo) => void;
  onEnterFocus: (id: string) => void;
}

export const Stage: React.FC<StageProps> = ({
  sessions,
  layout,
  activeSessionId,
  slotIds,
  presets,
  fleets,
  onFocusSession,
  onSetSlotSession,
  onPromoteSession,
  onCloseSession,
  onRelaunchSession,
  onQuickLaunchPreset,
  onLaunchFleet,
  onOpenLauncher,
  onOpenQuickSend,
  onPeekSession,
  onEnterFocus,
}) => {
  const [welcomeProxy, setWelcomeProxy] = useState(false);

  // Empty State: Clean Apple HIG Welcome Canvas
  if (sessions.length === 0) {
    return (
      <main className="flex-1 min-w-0 rounded-2xl overflow-y-auto px-8 py-10 flex flex-col justify-center hig-glass">
        <div className="max-w-3xl mx-auto w-full space-y-9">
          {/* Hero Typography (SF Pro Display proportions, generous whitespace) */}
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

              {/* Explicit Launch-Time Proxy Segmented Control */}
              <div
                className="inline-flex items-center rounded-full p-0.5 text-[11.5px]"
                style={{
                  background: 'var(--hig-glass-pill)',
                  border: '1px solid var(--hig-hairline)',
                }}
              >
                <button
                  onClick={() => setWelcomeProxy(false)}
                  className="px-3 py-1 rounded-full font-medium transition-all cursor-pointer"
                  style={{
                    background: !welcomeProxy ? 'var(--hig-surface-elevated)' : 'transparent',
                    color: !welcomeProxy ? 'var(--hig-label-primary)' : 'var(--hig-label-secondary)',
                  }}
                >
                  直连启动
                </button>
                <button
                  onClick={() => setWelcomeProxy(true)}
                  className="px-3 py-1 rounded-full font-medium inline-flex items-center gap-1 transition-all cursor-pointer"
                  style={{
                    background: welcomeProxy ? 'var(--hig-green-soft)' : 'transparent',
                    color: welcomeProxy ? 'var(--hig-green)' : 'var(--hig-label-secondary)',
                  }}
                >
                  <Globe className="w-3 h-3" />
                  携带代理
                </button>
              </div>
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
              每个窗口都是真实的原生 PTY（Claude Code、Codex、Agy、Gemini 或系统 Shell），自动挂载零侵入的{' '}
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
              {fleets.map((fleet) => (
                <div
                  key={fleet.id}
                  className="p-4 rounded-2xl transition-all flex flex-col justify-between gap-4"
                  style={{
                    background: 'var(--hig-surface)',
                    border: '1px solid var(--hig-hairline)',
                  }}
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
                      {fleet.members.map((m, idx) => {
                        const meta = AGENT_META[m.kind];
                        return (
                          <span
                            key={idx}
                            className="px-2 py-0.5 rounded-full text-[11px] sf-mono font-medium"
                            style={{ background: meta.tint, color: meta.hex }}
                          >
                            @{m.name}
                          </span>
                        );
                      })}
                    </div>
                  </div>

                  <button
                    onClick={() => onLaunchFleet(fleet, welcomeProxy)}
                    className="w-full h-8 rounded-full text-white text-[12.5px] font-medium inline-flex items-center justify-center gap-1.5 transition-opacity hover:opacity-90 active:scale-[0.99] cursor-pointer"
                    style={{ background: 'var(--hig-blue)' }}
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
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              {presets.map((preset) => {
                const meta = AGENT_META[preset.kind];
                return (
                  <button
                    key={preset.id}
                    onClick={() => onQuickLaunchPreset(preset, welcomeProxy)}
                    className="p-3.5 rounded-2xl text-left transition-all hover:scale-[1.01] active:scale-[0.99] space-y-1.5 cursor-pointer"
                    style={{
                      background: 'var(--hig-surface)',
                      border: '1px solid var(--hig-hairline)',
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className="px-1.5 py-[1px] rounded-md text-[10px] sf-mono font-semibold"
                        style={{ background: meta.tint, color: meta.hex }}
                      >
                        {meta.short}
                      </span>
                      <Plus
                        className="w-3.5 h-3.5"
                        style={{ color: 'var(--hig-label-tertiary)' }}
                      />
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
    return (
      <main className="flex-1 min-w-0 rounded-2xl overflow-y-auto p-5 hig-glass">
        <div className="flex items-center justify-between mb-4 px-1">
          <div className="text-[12.5px] tabular" style={{ color: 'var(--hig-label-secondary)' }}>
            全局总览 · 共{' '}
            <span className="font-semibold" style={{ color: 'var(--hig-label-primary)' }}>
              {sessions.length}
            </span>{' '}
            个原生会话（点击卡片全屏进入）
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

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-3.5">
          {sessions.map((s) => {
            const meta = AGENT_META[s.kind];
            const isActive = s.id === activeSessionId;
            return (
              <div
                key={s.id}
                onClick={() => onEnterFocus(s.id)}
                className="p-4 rounded-2xl transition-all hover:scale-[1.01] cursor-pointer flex flex-col justify-between gap-3"
                style={{
                  background:
                    s.status === 'needs_attention'
                      ? 'var(--hig-orange-soft)'
                      : 'var(--hig-surface)',
                  border: `1px solid ${
                    s.status === 'needs_attention'
                      ? 'rgba(255, 159, 10, 0.38)'
                      : isActive
                      ? 'var(--hig-blue-border)'
                      : 'var(--hig-hairline)'
                  }`,
                }}
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="px-1.5 py-[1px] rounded-md text-[10px] sf-mono font-semibold shrink-0"
                        style={{ background: meta.tint, color: meta.hex }}
                      >
                        {meta.short}
                      </span>
                      <span
                        className="text-[13.5px] font-semibold truncate sf-mono tracking-[-0.01em]"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        @{s.name}
                      </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {s.unread_count > 0 && (
                        <span
                          className="px-1.5 py-0 rounded-full text-[10px] font-semibold text-white tabular"
                          style={{ background: 'var(--hig-blue)' }}
                        >
                          {s.unread_count}
                        </span>
                      )}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onCloseSession(s.id);
                        }}
                        className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-black/15 cursor-pointer"
                        style={{ color: 'var(--hig-label-tertiary)' }}
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div
                    className="flex items-center gap-1.5 text-[11px]"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  >
                    <span
                      className="px-2 py-0 rounded-full"
                      style={{ background: 'var(--hig-glass-pill)' }}
                    >
                      {s.workspace}
                    </span>
                    {s.role && <span className="truncate">{s.role}</span>}
                    {s.git_branch && (
                      <span
                        className="inline-flex items-center gap-0.5 sf-mono truncate"
                        style={{ color: 'var(--hig-green)' }}
                      >
                        <GitBranch className="w-3 h-3 shrink-0" />
                        {s.git_branch}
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
                  {s.attention_reason ? (
                    <span
                      className="flex items-center gap-1.5 font-medium"
                      style={{ color: 'var(--hig-orange)' }}
                    >
                      <Bell className="w-3.5 h-3.5 shrink-0" />
                      {s.attention_reason}
                    </span>
                  ) : (
                    <span
                      className="line-clamp-2 break-all"
                      style={{ color: 'var(--hig-label-secondary)' }}
                    >
                      {s.last_preview || 'Idle'}
                    </span>
                  )}
                </div>

                {/* Quick Card Actions */}
                <div
                  className="flex items-center justify-between pt-0.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <span
                    className="text-[10.5px] sf-mono uppercase tracking-wider"
                    style={{ color: 'var(--hig-label-tertiary)' }}
                  >
                    {s.status}
                  </span>
                  <div className="flex items-center gap-1.5">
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
      </main>
    );
  }

  // Focus / Split2 / Grid4 Live Terminal Stage
  const sessionById = new Map(sessions.map((s) => [s.id, s]));
  const desiredCount = layout === 'focus' ? 1 : layout === 'split2' ? 2 : 4;

  const visibleSessions: SessionInfo[] = [];
  if (layout === 'focus') {
    const active =
      (activeSessionId ? sessionById.get(activeSessionId) : undefined) ?? sessions[0];
    if (active) visibleSessions.push(active);
  } else {
    for (const id of slotIds) {
      const s = sessionById.get(id);
      if (s && !visibleSessions.some((x) => x.id === s.id)) {
        visibleSessions.push(s);
      }
      if (visibleSessions.length >= desiredCount) break;
    }
    for (const s of sessions) {
      if (visibleSessions.length >= desiredCount) break;
      if (!visibleSessions.some((x) => x.id === s.id)) {
        visibleSessions.push(s);
      }
    }
  }

  const gridClass =
    layout === 'focus'
      ? 'grid-cols-1 grid-rows-1'
      : layout === 'split2'
      ? visibleSessions.length === 1
        ? 'grid-cols-1 grid-rows-1'
        : 'grid-cols-2 grid-rows-1'
      : visibleSessions.length <= 2
      ? 'grid-cols-2 grid-rows-1'
      : 'grid-cols-2 grid-rows-2';

  return (
    <main className="flex-1 min-w-0 min-h-0 overflow-hidden">
      <div className={`grid ${gridClass} gap-2.5 h-full w-full min-h-0 min-w-0`}>
        {visibleSessions.map((session, idx) => (
          <TerminalPane
            key={session.id}
            session={session}
            allSessions={sessions}
            presets={presets}
            focused={session.id === activeSessionId}
            showSlotSwitcher={layout !== 'focus' && sessions.length > 1}
            onFocus={() => onFocusSession(session.id)}
            onSwitchSlotSession={(newId) => onSetSlotSession(idx, newId)}
            onPromoteToAgent={(payload) => onPromoteSession(session.id, payload)}
            onClose={() => onCloseSession(session.id)}
            onRelaunch={() => onRelaunchSession(session.id)}
            onOpenQuickSend={onOpenQuickSend}
          />
        ))}
      </div>
    </main>
  );
};
