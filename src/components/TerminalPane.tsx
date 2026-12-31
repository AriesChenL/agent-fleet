import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  Bell,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  GitBranch,
  Globe,
  History,
  Radio,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  Terminal,
  X,
} from 'lucide-react';
import { usePresence } from '../hooks/usePresence';
import { terminalRegistry } from '../terminalRegistry';
import {
  AGENT_META,
  type AgentKind,
  type AgentPreset,
  type ProxyConfig,
  type SessionInfo,
} from '../types';

interface TerminalPaneProps {
  session: SessionInfo;
  allSessions: SessionInfo[];
  presets: AgentPreset[];
  proxy: ProxyConfig;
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
  onDismissAttention: () => void;
  onClose: () => void;
  onRelaunch: (useProxy?: boolean) => void;
  onOpenQuickSend: (targetName: string) => void;
  onNotify: (msg: string) => void;
}

export const TerminalPane: React.FC<TerminalPaneProps> = ({
  session,
  allSessions,
  presets,
  proxy,
  focused,
  searchOpen,
  showSlotSwitcher,
  onFocus,
  onCloseSearch,
  onSwitchSlotSession,
  onPromoteToAgent,
  onResetToShell,
  onToggleProxy,
  onDismissAttention,
  onClose,
  onRelaunch,
  onOpenQuickSend,
  onNotify,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [promoteOpen, setPromoteOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmAction, setConfirmAction] = useState<'close' | 'relaunch' | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMiss, setSearchMiss] = useState(false);
  const [scrolledUp, setScrolledUp] = useState(false);

  const promotePresence = usePresence(promoteOpen, 170);
  const searchPresence = usePresence(searchOpen, 170);

  const meta = AGENT_META[session.kind];
  const agentPresets = presets.filter((p) => p.kind !== 'shell');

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
      }, 60);
    });
    observer.observe(el);

    return () => {
      if (resizeTimer) window.clearTimeout(resizeTimer);
      observer.disconnect();
      unsubScroll();
    };
  }, [session.id]);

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
    window.setTimeout(() => setCopied(false), 1400);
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

  const handleCloseClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (session.status === 'exited' || e.shiftKey || confirmAction === 'close') {
      setConfirmAction(null);
      onClose();
    } else {
      setConfirmAction('close');
    }
  };

  const handleRelaunchClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (session.status === 'exited' || e.shiftKey || confirmAction === 'relaunch') {
      setConfirmAction(null);
      onRelaunch();
    } else {
      setConfirmAction('relaunch');
    }
  };

  return (
    <div
      onMouseDown={onFocus}
      className="@container relative flex flex-col h-full w-full min-h-0 min-w-0 rounded-2xl overflow-hidden transition-[border-color,box-shadow] duration-200"
      style={{
        background: 'var(--hig-terminal-bg)',
        border: `1px solid ${focused ? 'var(--hig-blue-border)' : 'var(--hig-glass-border)'}`,
        boxShadow: focused
          ? '0 0 0 2px var(--hig-blue-soft), 0 8px 24px rgba(0, 0, 0, 0.20)'
          : '0 4px 16px rgba(0, 0, 0, 0.12)',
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
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className="px-1.5 py-[1px] rounded-md text-[10px] sf-mono font-semibold shrink-0"
            style={{ background: meta.tint, color: meta.hex }}
          >
            {meta.short}
          </span>

          {showSlotSwitcher && onSwitchSlotSession ? (
            <select
              value={session.id}
              onChange={(e) => {
                onSwitchSlotSession(e.target.value);
                requestAnimationFrame(() => terminalRegistry.focus(e.target.value));
              }}
              onMouseDown={(e) => e.stopPropagation()}
              className="hig-input hig-select rounded-lg px-2 py-0.5 text-[12px] font-medium max-w-[155px]"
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

          {session.role && (
            <span
              className="text-[11.5px] truncate hidden @[540px]:inline"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              {session.role}
            </span>
          )}

          <span
            className="text-[11px] sf-mono truncate hidden @[680px]:inline"
            style={{ color: 'var(--hig-label-tertiary)' }}
            title={session.cwd}
          >
            {session.cwd}
          </span>

          {session.git_branch && (
            <span
              className="hidden @[460px]:inline-flex items-center gap-1 text-[10.5px] sf-mono px-2 py-0.5 rounded-full shrink-0"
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

        {/* Trailing controls (progressively collapses labels on narrow panes!) */}
        <div className="flex items-center gap-1 shrink-0">
          {session.status === 'needs_attention' && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onDismissAttention();
              }}
              title="点击忽略此待确认提醒"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium cursor-pointer"
              style={{
                background: 'var(--hig-orange-soft)',
                color: 'var(--hig-orange)',
                border: '1px solid var(--hig-orange-border)',
              }}
            >
              <Bell className="w-2.5 h-2.5 shrink-0" />
              <span className="hidden @[430px]:inline">{session.attention_reason || '待确认'}</span>
            </button>
          )}

          {/* Clickable Proxy / Direct Toggle Pill */}
          {session.status !== 'exited' && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onToggleProxy();
              }}
              title={
                session.kind === 'shell'
                  ? session.proxy_enabled
                    ? `代理已开启 (${proxy.http_proxy}) — 点击立即在此终端关闭代理 (unset)`
                    : `当前直连 — 点击立即在此终端开启代理 (${proxy.http_proxy})`
                  : session.proxy_enabled
                  ? `当前使用代理 (${proxy.http_proxy}) — 点击改为直连重启`
                  : `当前直连 — 点击改为携带代理 (${proxy.http_proxy}) 重启`
              }
              className="hidden @[340px]:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] sf-mono transition-all active:scale-[0.96] cursor-pointer"
              style={{
                background: session.proxy_enabled ? 'var(--hig-green-soft)' : 'var(--hig-glass-pill)',
                color: session.proxy_enabled ? 'var(--hig-green)' : 'var(--hig-label-tertiary)',
              }}
            >
              <Globe className="w-2.5 h-2.5 shrink-0" />
              <span className="hidden @[500px]:inline">
                {session.proxy_enabled ? 'Proxy' : '直连'}
              </span>
            </button>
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
                        className="hig-menu-item w-full px-2.5 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer"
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

                  <div className="my-1" style={{ borderTop: '1px solid var(--hig-hairline)' }} />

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

          {/* Safe Two-Step Close */}
          {confirmAction === 'close' ? (
            <button
              onClick={handleCloseClick}
              className="px-2 h-6 rounded-full text-[10.5px] font-medium text-white cursor-pointer"
              style={{ background: 'var(--hig-red)' }}
            >
              确认关闭
            </button>
          ) : (
            <button
              onClick={handleCloseClick}
              title={
                session.status === 'exited'
                  ? '关闭会话'
                  : '关闭会话（点击两次确认，Shift+点击立即关闭）'
              }
              className="hig-icon-btn w-6 h-6 rounded-full flex items-center justify-center cursor-pointer"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Floating Apple Liquid Glass Terminal Search Bar (⌘F) */}
      {searchPresence.mounted && (
        <div
          data-state={searchPresence.state}
          onMouseDown={(e) => e.stopPropagation()}
          className="hig-popover absolute right-3 top-11 z-30 flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl hig-sheet"
        >
          <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hig-label-tertiary)' }} />
          <input
            ref={searchInputRef}
            value={searchQuery}
            onChange={(e) => {
              const v = e.target.value;
              setSearchQuery(v);
              if (v) {
                const ok = terminalRegistry.findNext(session.id, v);
                setSearchMiss(!ok);
              } else {
                terminalRegistry.clearSearch(session.id);
                setSearchMiss(false);
              }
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

      {/* Floating Scroll-to-Bottom Pill when scrolled up */}
      {scrolledUp && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            terminalRegistry.scrollToBottom(session.id);
          }}
          className="hig-sheet hig-animate-bubble absolute right-3.5 bottom-3 z-20 h-7 px-3 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1 cursor-pointer"
          style={{ color: 'var(--hig-label-primary)' }}
        >
          <ArrowDown className="w-3 h-3" style={{ color: 'var(--hig-blue)' }} />
          回到底部
        </button>
      )}
    </div>
  );
};
