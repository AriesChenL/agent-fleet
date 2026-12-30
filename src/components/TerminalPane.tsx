import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  ChevronDown,
  GitBranch,
  Globe,
  History,
  Radio,
  RotateCcw,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { terminalRegistry } from '../terminalRegistry';
import {
  AGENT_META,
  type AgentKind,
  type AgentPreset,
  type SessionInfo,
} from '../types';

interface TerminalPaneProps {
  session: SessionInfo;
  allSessions: SessionInfo[];
  presets: AgentPreset[];
  focused: boolean;
  showSlotSwitcher?: boolean;
  onFocus: () => void;
  onSwitchSlotSession?: (newSessionId: string) => void;
  onPromoteToAgent: (payload: {
    kind: AgentKind;
    command?: string | null;
    args: string[];
    role?: string | null;
    injectComms: boolean;
  }) => void;
  onClose: () => void;
  onRelaunch: () => void;
  onOpenQuickSend: (targetName: string) => void;
}

export const TerminalPane: React.FC<TerminalPaneProps> = ({
  session,
  allSessions,
  presets,
  focused,
  showSlotSwitcher,
  onFocus,
  onSwitchSlotSession,
  onPromoteToAgent,
  onClose,
  onRelaunch,
  onOpenQuickSend,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [promoteOpen, setPromoteOpen] = useState(false);
  const meta = AGENT_META[session.kind];
  const agentPresets = presets.filter((p) => p.kind !== 'shell');

  useEffect(() => {
    if (!promoteOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setPromoteOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, [promoteOpen]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const entry = terminalRegistry.attach(session.id, el);
    if (focused) {
      entry.term.focus();
    }

    const observer = new ResizeObserver(() => {
      terminalRegistry.fitAndSync(entry);
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
    };
  }, [session.id]);

  useEffect(() => {
    if (focused) {
      terminalRegistry.focus(session.id);
    }
  }, [focused, session.id]);

  return (
    <div
      onMouseDown={onFocus}
      className="flex flex-col h-full w-full min-h-0 min-w-0 rounded-2xl overflow-hidden transition-all"
      style={{
        background: 'var(--hig-terminal-bg)',
        border: `1px solid ${focused ? 'var(--hig-blue-border)' : 'var(--hig-glass-border)'}`,
        boxShadow: focused
          ? '0 0 0 2px var(--hig-blue-soft), 0 8px 24px rgba(0, 0, 0, 0.22)'
          : '0 4px 16px rgba(0, 0, 0, 0.14)',
      }}
    >
      {/* Deferential Apple HIG Pane Header */}
      <div
        className="h-9 shrink-0 px-3 flex items-center justify-between gap-2 select-none"
        style={{
          background: 'var(--hig-surface)',
          borderBottom: '1px solid var(--hig-hairline)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="px-1.5 py-[1px] rounded-md text-[10px] sf-mono font-semibold shrink-0"
            style={{ background: meta.tint, color: meta.hex }}
          >
            {meta.short}
          </span>

          {showSlotSwitcher && onSwitchSlotSession ? (
            <select
              value={session.id}
              onChange={(e) => onSwitchSlotSession(e.target.value)}
              onMouseDown={(e) => e.stopPropagation()}
              className="hig-input rounded-lg px-2 py-0.5 text-[12px] font-medium max-w-[170px]"
            >
              {allSessions.map((s) => (
                <option key={s.id} value={s.id}>
                  @{s.name} ({s.workspace})
                </option>
              ))}
            </select>
          ) : (
            <span
              className="text-[12.5px] font-semibold truncate sf-mono tracking-[-0.01em]"
              style={{ color: 'var(--hig-label-primary)' }}
            >
              @{session.name}
            </span>
          )}

          {session.role && (
            <span
              className="text-[11.5px] truncate hidden sm:inline"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              {session.role}
            </span>
          )}

          <span
            className="text-[11px] sf-mono truncate hidden md:inline"
            style={{ color: 'var(--hig-label-tertiary)' }}
            title={session.cwd}
          >
            {session.cwd}
          </span>

          {session.git_branch && (
            <span
              className="hidden lg:inline-flex items-center gap-1 text-[10.5px] sf-mono px-2 py-0.5 rounded-full shrink-0"
              style={{
                background: 'var(--hig-green-soft)',
                color: 'var(--hig-green)',
              }}
            >
              <GitBranch className="w-2.5 h-2.5" />
              {session.git_branch}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {session.status === 'needs_attention' && (
            <span
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium"
              style={{
                background: 'var(--hig-orange-soft)',
                color: 'var(--hig-orange)',
              }}
            >
              <Bell className="w-2.5 h-2.5" />
              {session.attention_reason || '待确认'}
            </span>
          )}

          {session.proxy_enabled && (
            <span
              title="此会话已注入代理环境变量"
              className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] sf-mono"
              style={{
                background: 'var(--hig-green-soft)',
                color: 'var(--hig-green)',
              }}
            >
              <Globe className="w-2.5 h-2.5" />
              Proxy
            </span>
          )}

          {session.inject_comms && (
            <span
              title="已注入原生跨会话通信桥（MCP + fleet CLI），保留原厂子代理与 Harness"
              className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] sf-mono"
              style={{
                background: 'var(--hig-blue-soft)',
                color: 'var(--hig-blue)',
              }}
            >
              <Radio className="w-2.5 h-2.5" />
              Bridge
            </span>
          )}

          {/* In-Place Promote Shell -> Agent Dropdown */}
          {session.status !== 'exited' && (
            <div ref={menuRef} className="relative">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setPromoteOpen((v) => !v);
                }}
                title="在当前终端和当前目录直接拉起原生 Agent（Ctrl+C 可随时退回 Shell）"
                className="h-6 px-2.5 rounded-full text-[11px] font-medium inline-flex items-center gap-1 transition-all cursor-pointer"
                style={{
                  background:
                    session.kind === 'shell'
                      ? 'var(--hig-blue-soft)'
                      : 'var(--hig-glass-pill)',
                  color:
                    session.kind === 'shell'
                      ? 'var(--hig-blue)'
                      : 'var(--hig-label-primary)',
                  border: `1px solid ${
                    session.kind === 'shell'
                      ? 'var(--hig-blue-border)'
                      : 'var(--hig-hairline)'
                  }`,
                }}
              >
                <Sparkles className="w-3 h-3" />
                <span>{session.kind === 'shell' ? '转为 Agent' : '启动 Agent'}</span>
                <ChevronDown className="w-3 h-3 opacity-70" />
              </button>

              {promoteOpen && (
                <div
                  onMouseDown={(e) => e.stopPropagation()}
                  className="absolute right-0 top-8 z-40 w-60 rounded-2xl hig-sheet p-1.5 space-y-0.5"
                >
                  <div
                    className="px-2.5 py-1.5 text-[10.5px] font-medium"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  >
                    在当前终端原地启动 Agent
                  </div>
                  {agentPresets.map((p) => {
                    const pm = AGENT_META[p.kind];
                    return (
                      <button
                        key={p.id}
                        onClick={() => {
                          setPromoteOpen(false);
                          onPromoteToAgent({
                            kind: p.kind,
                            command: p.command,
                            args: p.args,
                            role: p.role,
                            injectComms: p.inject_comms,
                          });
                        }}
                        className="w-full px-2.5 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 transition-colors hover:bg-white/10 cursor-pointer"
                        style={{ color: 'var(--hig-label-primary)' }}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <span
                            className="px-1.5 py-[1px] rounded-md text-[9.5px] sf-mono font-semibold shrink-0"
                            style={{ background: pm.tint, color: pm.hex }}
                          >
                            {pm.short}
                          </span>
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

                  <div
                    className="my-1"
                    style={{ borderTop: '1px solid var(--hig-hairline)' }}
                  />

                  <button
                    onClick={() => {
                      setPromoteOpen(false);
                      onPromoteToAgent({
                        kind: 'claude',
                        command: 'claude',
                        args: ['--continue'],
                        role: '主开发',
                        injectComms: true,
                      });
                    }}
                    className="w-full px-2.5 py-1.5 rounded-xl text-left flex items-center gap-2 transition-colors hover:bg-white/10 cursor-pointer"
                    style={{ color: 'var(--hig-label-primary)' }}
                  >
                    <History className="w-3.5 h-3.5 shrink-0" style={{ color: '#FF9F0A' }} />
                    <span className="text-[12px]">继续上次 Claude (--continue)</span>
                  </button>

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

          <button
            onClick={(e) => {
              e.stopPropagation();
              onOpenQuickSend(session.name);
            }}
            title={`向 @${session.name} 投递消息`}
            className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-black/15 transition-colors cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <Send className="w-3 h-3" />
          </button>

          <button
            onClick={(e) => {
              e.stopPropagation();
              onRelaunch();
            }}
            title="重启此原生 CLI 会话"
            className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-black/15 transition-colors cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <RotateCcw className="w-3 h-3" />
          </button>

          <button
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            title="关闭会话"
            className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-black/15 transition-colors cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Persistent Native Terminal Canvas */}
      <div
        ref={containerRef}
        className="flex-1 min-h-0 w-full overflow-hidden"
        style={{ background: 'var(--hig-terminal-bg)' }}
      />
    </div>
  );
};
