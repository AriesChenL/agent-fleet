import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Inbox,
  Info,
  Radio,
  Reply,
  Send,
  Terminal,
  User,
  X,
} from 'lucide-react';
import type { AgentMessage, DeliveryMode, SessionInfo } from '../types';
import { usePresence } from '../hooks/usePresence';
import { AgentIcon, AgentIconTile } from './AgentIcon';
import { HigSwitch } from './HigControls';

interface MessageDrawerProps {
  open: boolean;
  sessions: SessionInfo[];
  messages: AgentMessage[];
  defaultTarget: { name: string; seq: number };
  onClose: () => void;
  onJumpSession: (id: string) => void;
  onNotify: (msg: string) => void;
  onSend: (payload: {
    fromId?: string;
    fromName?: string;
    target: string;
    content: string;
    mode: DeliveryMode;
    whenIdle: boolean;
  }) => Promise<void>;
}

function formatTime(ts: number) {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export const MessageDrawer: React.FC<MessageDrawerProps> = React.memo(({
  open,
  sessions,
  messages,
  defaultTarget,
  onClose,
  onJumpSession,
  onNotify,
  onSend,
}) => {
  const { mounted } = usePresence(open, 340);
  const [fromId, setFromId] = useState<string>('human');
  const [target, setTarget] = useState<string>(defaultTarget.name || '*');
  const [content, setContent] = useState('');
  const [mode, setMode] = useState<DeliveryMode>('pty');
  const [whenIdle, setWhenIdle] = useState(false);
  const [sending, setSending] = useState(false);
  const [showTips, setShowTips] = useState(false);
  const [openMenu, setOpenMenu] = useState<'from' | 'target' | 'mode' | null>(null);
  const fromMenuPresence = usePresence(openMenu === 'from', 150);
  const targetMenuPresence = usePresence(openMenu === 'target', 150);
  const modeMenuPresence = usePresence(openMenu === 'mode', 150);
  const composerControlsRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // Sync whenever QuickSend triggers with a new sequence number
  useEffect(() => {
    if (defaultTarget.name) {
      setTarget(defaultTarget.name);
      if (open) {
        requestAnimationFrame(() => inputRef.current?.focus());
      }
    }
  }, [defaultTarget.name, defaultTarget.seq, open]);

  // Prevent stale target or sender if a session closes or is renamed
  useEffect(() => {
    if (target !== '*' && !sessions.some((s) => s.name === target)) {
      setTarget('*');
    }
    if (fromId !== 'human' && !sessions.some((s) => s.id === fromId)) {
      setFromId('human');
    }
  }, [sessions, target, fromId]);

  const lastMessageId = messages[messages.length - 1]?.id;
  useEffect(() => {
    if (open) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [lastMessageId, open]);

  useEffect(() => {
    if (!open) {
      setOpenMenu(null);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (openMenu) {
          e.preventDefault();
          e.stopPropagation();
          setOpenMenu(null);
          return;
        }
        if (document.activeElement === inputRef.current) {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, openMenu, onClose]);

  useEffect(() => {
    if (!openMenu) return;
    const onOutside = (e: MouseEvent) => {
      if (
        composerControlsRef.current &&
        !composerControlsRef.current.contains(e.target as Node)
      ) {
        setOpenMenu(null);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, [openMenu]);

  const liveSessions = sessions.filter((s) => s.status !== 'exited');
  const liveIdSet = new Set(sessions.map((s) => s.id));
  const selectedSender = fromId === 'human' ? null : liveSessions.find((s) => s.id === fromId) ?? null;
  const selectedTargetSession =
    target === '*' ? null : liveSessions.find((s) => s.name === target) ?? null;

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!content.trim() || sending) return;
    setSending(true);
    try {
      const sender = sessions.find((s) => s.id === fromId);
      await onSend({
        fromId: sender ? sender.id : 'human',
        fromName: sender ? sender.name : 'You',
        target: target || '*',
        content: content.trim(),
        mode,
        whenIdle,
      });
      setContent('');
    } finally {
      setSending(false);
    }
  };

  const copyText = (text: string, label: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    onNotify(label);
  };

  const firstPeer = liveSessions[0]?.name || 'review-codex';

  return (
    <aside
      data-state={open ? 'open' : 'closed'}
      aria-hidden={!open}
      className="hig-drawer-shell shrink-0"
    >
      {mounted && (
      <div className="hig-drawer-inner hig-glass rounded-2xl flex flex-col overflow-hidden">
        {/* Inspector Header */}
        <div
          className="h-11 px-3.5 flex items-center justify-between select-none shrink-0"
          style={{ borderBottom: '1px solid var(--hig-hairline)' }}
        >
          <div className="flex items-center gap-2">
            <Radio className="w-3.5 h-3.5" style={{ color: 'var(--hig-blue)' }} />
            <span
              className="text-[12.5px] font-semibold tracking-[-0.01em]"
              style={{ color: 'var(--hig-label-primary)' }}
            >
              跨 Agent 消息总线
            </span>
            <span
              className="text-[11px] tabular"
              style={{ color: 'var(--hig-label-tertiary)' }}
            >
              {messages.length}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setShowTips((v) => !v)}
              title="查看 Agent 原生互发消息命令"
              className="hig-icon-btn w-6 h-6 rounded-full flex items-center justify-center cursor-pointer"
              style={{
                background: showTips ? 'var(--hig-blue-soft)' : 'transparent',
                color: showTips ? 'var(--hig-blue)' : 'var(--hig-label-secondary)',
              }}
            >
              <Info className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={onClose}
              title="收起消息总线"
              className="hig-icon-btn w-6 h-6 rounded-full flex items-center justify-center cursor-pointer"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Smooth Disclosure: Native Bridge Cheat Sheet (uses real live session names!) */}
        <div className="hig-disclosure" data-open={showTips ? 'true' : 'false'}>
          <div
            className="p-3.5 text-[11.5px] space-y-2"
            style={{
              background: 'var(--hig-row-hover)',
              borderBottom: '1px solid var(--hig-hairline)',
              color: 'var(--hig-label-secondary)',
            }}
          >
            <div className="font-semibold" style={{ color: 'var(--hig-blue)' }}>
              原生能力互发消息（零侵入 Harness）
            </div>
            <p className="leading-relaxed">
              每个会话自动注入 <code className="sf-mono">fleet</code> CLI；Claude Code 额外通过临时{' '}
              <code className="sf-mono">--mcp-config</code> 获得原生 MCP 工具：
            </p>
            <div
              className="p-2.5 rounded-xl sf-mono text-[10.5px] space-y-1"
              style={{
                background: 'var(--hig-terminal-bg)',
                border: '1px solid var(--hig-hairline)',
                color: 'var(--hig-label-primary)',
              }}
            >
              <div>fleet ls [--group 后端]</div>
              <div>fleet spawn codex --name review --group 后端 --proxy</div>
              <div>fleet move {firstPeer} 后端 &amp;&amp; fleet group ls</div>
              <div>fleet send {firstPeer} "帮我审查一下这段改动"</div>
              <div>fleet wait {firstPeer} --timeout 120</div>
              <div>fleet peek {firstPeer} --lines 30</div>
            </div>
          </div>
        </div>

        {/* Live Peer Quick-Delegation Strip */}
        {liveSessions.length > 0 && (
          <div
            className="px-3 py-2 space-y-1.5 shrink-0"
            style={{ borderBottom: '1px solid var(--hig-hairline)' }}
          >
            <div
              className="text-[10.5px] flex items-center justify-between"
              style={{ color: 'var(--hig-label-tertiary)' }}
            >
              <span>在线会话（点击定位发送目标 / 右侧复制委托指令）</span>
            </div>
            <div className="flex flex-wrap gap-1">
              {liveSessions.map((s) => {
                const selected = target === s.name;
                return (
                  <div
                    key={s.id}
                    className="inline-flex items-center rounded-full overflow-hidden text-[11px]"
                    style={{
                      background: selected ? 'var(--hig-blue-soft)' : 'var(--hig-glass-pill)',
                      border: `1px solid ${
                        selected ? 'var(--hig-blue-border)' : 'var(--hig-hairline)'
                      }`,
                    }}
                  >
                    <button
                      onClick={() => {
                        setTarget(s.name);
                        inputRef.current?.focus();
                      }}
                      className="px-2 py-0.5 sf-mono inline-flex items-center gap-1 cursor-pointer"
                      style={{
                        color: selected ? 'var(--hig-blue)' : 'var(--hig-label-primary)',
                      }}
                    >
                      <AgentIcon kind={s.kind} size={11} />
                      <span>@{s.name}</span>
                    </button>
                    <button
                      onClick={() =>
                        copyText(
                          `请通过 send_message 或 fleet send ${s.name} 与 @${s.name} 协作处理：`,
                          `已复制 @${s.name} 委托提示词`
                        )
                      }
                      title={`复制委托 @${s.name} 的提示词片段`}
                      className="hig-icon-btn px-1.5 py-0.5 cursor-pointer"
                      style={{ color: 'var(--hig-label-tertiary)' }}
                    >
                      <Copy className="w-2.5 h-2.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Message Stream */}
        <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
          {messages.length === 0 ? (
            <div
              className="py-12 text-center flex flex-col items-center gap-2.5 text-[12px]"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              <div
                className="w-10 h-10 rounded-2xl flex items-center justify-center"
                style={{
                  background: 'var(--hig-blue-soft)',
                  color: 'var(--hig-blue)',
                }}
              >
                <Radio className="w-4 h-4" />
              </div>
              <div className="space-y-1">
                <div>暂无跨会话消息</div>
                <div
                  className="text-[11px] px-4 leading-relaxed"
                  style={{ color: 'var(--hig-label-tertiary)' }}
                >
                  当任意 Agent 通过原生 MCP 或 <code className="sf-mono">fleet send</code> 联系兄弟会话时，记录会实时呈现在这里。
                </div>
              </div>
            </div>
          ) : (
            messages.map((m) => {
              const fromAlive = m.from_id !== 'human' && liveIdSet.has(m.from_id);
              const toAlive = liveIdSet.has(m.to_id);
              return (
                <div
                  key={m.id}
                  className="hig-animate-bubble group p-3 rounded-2xl space-y-1.5"
                  style={{
                    background: 'var(--hig-surface)',
                    border: `1px solid ${
                      m.delivered ? 'var(--hig-hairline)' : 'var(--hig-red-border)'
                    }`,
                  }}
                >
                  <div className="flex items-center justify-between gap-1 text-[11px]">
                    <div className="flex items-center gap-1 min-w-0 sf-mono font-medium">
                      <button
                        disabled={!fromAlive}
                        onClick={() => fromAlive && onJumpSession(m.from_id)}
                        className={`truncate ${fromAlive ? 'hover:underline cursor-pointer' : 'opacity-70 cursor-default'}`}
                        style={{ color: 'var(--hig-orange)' }}
                      >
                        {m.from_name}
                      </button>
                      <ArrowRight
                        className="w-3 h-3 shrink-0"
                        style={{ color: 'var(--hig-label-tertiary)' }}
                      />
                      <button
                        disabled={!toAlive}
                        onClick={() => toAlive && onJumpSession(m.to_id)}
                        className={`truncate ${toAlive ? 'hover:underline cursor-pointer' : 'opacity-60 cursor-default'}`}
                        style={{ color: 'var(--hig-blue)' }}
                      >
                        @{m.to_name}
                      </button>
                    </div>
                    <span
                      className="text-[10px] sf-mono tabular shrink-0"
                      style={{ color: 'var(--hig-label-tertiary)' }}
                    >
                      {formatTime(m.created_at)}
                    </span>
                  </div>

                  <div
                    className="text-[12.5px] whitespace-pre-wrap break-words leading-relaxed"
                    style={{ color: 'var(--hig-label-primary)' }}
                  >
                    {m.content}
                  </div>

                  <div className="flex items-center justify-between text-[10.5px] sf-mono">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="px-2 py-0 rounded-full"
                        style={{
                          background:
                            m.mode === 'pty' ? 'var(--hig-green-soft)' : 'var(--hig-glass-pill)',
                          color: m.mode === 'pty' ? 'var(--hig-green)' : 'var(--hig-label-secondary)',
                        }}
                      >
                        {m.mode === 'pty' ? 'PTY 直投' : 'Inbox'}
                      </span>

                      {m.delivered ? (
                        <span
                          className="inline-flex items-center gap-1"
                          style={{ color: 'var(--hig-green)' }}
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          {m.mode === 'inbox' && !m.read ? '已入箱' : '已送达'}
                        </span>
                      ) : (
                        <span
                          className="inline-flex items-center gap-1"
                          style={{ color: 'var(--hig-red)' }}
                        >
                          <AlertCircle className="w-3 h-3" />
                          投递失败
                        </span>
                      )}
                    </div>

                    <div className="opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
                      {fromAlive && (
                        <button
                          onClick={() => {
                            setTarget(m.from_name);
                            inputRef.current?.focus();
                          }}
                          title={`回复 @${m.from_name}`}
                          className="hig-icon-btn p-1 rounded-md cursor-pointer"
                          style={{ color: 'var(--hig-label-secondary)' }}
                        >
                          <Reply className="w-3 h-3" />
                        </button>
                      )}
                      <button
                        onClick={() => copyText(m.content, '已复制消息内容')}
                        title="复制消息内容"
                        className="hig-icon-btn p-1 rounded-md cursor-pointer"
                        style={{ color: 'var(--hig-label-secondary)' }}
                      >
                        <Copy className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
          <div ref={endRef} />
        </div>

        {/* Composer */}
        <form
          onSubmit={handleSubmit}
          className="p-3 space-y-2 shrink-0"
          style={{
            borderTop: '1px solid var(--hig-hairline)',
            background: 'var(--hig-row-hover)',
          }}
        >
          <div ref={composerControlsRef} className="relative grid grid-cols-12 gap-1.5">
            {/* Custom Dropdown 1: Sender Identity */}
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'from' ? null : 'from'))}
              title="发送身份（You 或代表某个会话转发）"
              className="hig-input col-span-4 h-7 px-2 rounded-lg text-[11px] flex items-center justify-between gap-1 min-w-0 cursor-pointer transition-colors"
              style={{
                borderColor: openMenu === 'from' ? 'var(--hig-blue)' : undefined,
                boxShadow:
                  openMenu === 'from' ? '0 0 0 2.5px var(--hig-blue-soft)' : undefined,
              }}
            >
              <span className="flex items-center gap-1 min-w-0">
                {selectedSender ? (
                  <AgentIcon kind={selectedSender.kind} size={11} />
                ) : (
                  <User
                    className="w-3 h-3 shrink-0"
                    style={{ color: 'var(--hig-label-secondary)' }}
                  />
                )}
                <span className="truncate sf-mono">
                  {selectedSender ? `@${selectedSender.name}` : 'You'}
                </span>
              </span>
              <ChevronDown
                className={`w-3 h-3 shrink-0 transition-transform duration-150 ${
                  openMenu === 'from' ? 'rotate-180' : ''
                }`}
                style={{ color: 'var(--hig-label-tertiary)' }}
              />
            </button>

            {/* Custom Dropdown 2: Broadcast / Target Session */}
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'target' ? null : 'target'))}
              title="选择接收目标会话或广播全部"
              className="hig-input col-span-5 h-7 px-2 rounded-lg text-[11px] flex items-center justify-between gap-1 min-w-0 cursor-pointer transition-colors"
              style={{
                borderColor: openMenu === 'target' ? 'var(--hig-blue)' : undefined,
                boxShadow:
                  openMenu === 'target' ? '0 0 0 2.5px var(--hig-blue-soft)' : undefined,
              }}
            >
              <span className="flex items-center gap-1.5 min-w-0">
                {selectedTargetSession ? (
                  <AgentIcon kind={selectedTargetSession.kind} size={11} />
                ) : (
                  <Radio
                    className="w-3 h-3 shrink-0"
                    style={{ color: 'var(--hig-blue)' }}
                  />
                )}
                <span
                  className="truncate font-medium"
                  style={{
                    color:
                      target === '*'
                        ? 'var(--hig-blue)'
                        : 'var(--hig-label-primary)',
                  }}
                >
                  {selectedTargetSession ? `@${selectedTargetSession.name}` : '广播全部'}
                </span>
              </span>
              <ChevronDown
                className={`w-3 h-3 shrink-0 transition-transform duration-150 ${
                  openMenu === 'target' ? 'rotate-180' : ''
                }`}
                style={{ color: 'var(--hig-label-tertiary)' }}
              />
            </button>

            {/* Custom Dropdown 3: Delivery Mode */}
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'mode' ? null : 'mode'))}
              title="消息投递方式"
              className="hig-input col-span-3 h-7 px-2 rounded-lg text-[11px] flex items-center justify-between gap-1 min-w-0 cursor-pointer transition-colors"
              style={{
                borderColor: openMenu === 'mode' ? 'var(--hig-blue)' : undefined,
                boxShadow:
                  openMenu === 'mode' ? '0 0 0 2.5px var(--hig-blue-soft)' : undefined,
              }}
            >
              <span className="truncate font-medium">
                {mode === 'pty' ? 'PTY' : '收件箱'}
              </span>
              <ChevronDown
                className={`w-3 h-3 shrink-0 transition-transform duration-150 ${
                  openMenu === 'mode' ? 'rotate-180' : ''
                }`}
                style={{ color: 'var(--hig-label-tertiary)' }}
              />
            </button>

            {/* Upward Popover: Sender */}
            {fromMenuPresence.mounted && (
              <div
                data-state={fromMenuPresence.state}
                onMouseDown={(e) => e.stopPropagation()}
                className="hig-popover-up absolute left-0 bottom-full mb-1.5 z-50 w-56 rounded-2xl hig-overlay-surface p-1.5 space-y-0.5"
              >
                <div
                  className="px-2.5 py-1 text-[10px] font-semibold"
                  style={{ color: 'var(--hig-label-tertiary)' }}
                >
                  发送身份
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setFromId('human');
                    setOpenMenu(null);
                  }}
                  className="hig-menu-item w-full px-2 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer"
                  style={{
                    background: fromId === 'human' ? 'var(--hig-blue-soft)' : undefined,
                    color:
                      fromId === 'human'
                        ? 'var(--hig-blue)'
                        : 'var(--hig-label-primary)',
                  }}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-5 h-5 rounded-md flex items-center justify-center shrink-0"
                      style={{
                        background: 'var(--hig-glass-pill)',
                        color:
                          fromId === 'human'
                            ? 'var(--hig-blue)'
                            : 'var(--hig-label-secondary)',
                      }}
                    >
                      <User className="w-3 h-3" />
                    </span>
                    <span className="text-[12px] font-medium truncate">You（人工派发）</span>
                  </span>
                  {fromId === 'human' && <Check className="w-3.5 h-3.5 shrink-0" />}
                </button>

                {liveSessions.length > 0 && (
                  <div
                    className="my-1 mx-1.5 h-px"
                    style={{ background: 'var(--hig-hairline)' }}
                  />
                )}

                <div className="max-h-48 overflow-y-auto space-y-0.5">
                  {liveSessions.map((s) => {
                    const active = fromId === s.id;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          setFromId(s.id);
                          setOpenMenu(null);
                        }}
                        className="hig-menu-item w-full px-2 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer"
                        style={{
                          background: active ? 'var(--hig-blue-soft)' : undefined,
                          color: active ? 'var(--hig-blue)' : 'var(--hig-label-primary)',
                        }}
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <AgentIconTile kind={s.kind} tileSize={20} iconSize={12} />
                          <span className="text-[12px] font-medium sf-mono truncate">
                            @{s.name}
                          </span>
                        </span>
                        {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Upward Popover: Target (* Broadcast All or Specific Session) */}
            {targetMenuPresence.mounted && (
              <div
                data-state={targetMenuPresence.state}
                onMouseDown={(e) => e.stopPropagation()}
                className="hig-popover-up absolute left-0 right-0 bottom-full mb-1.5 z-50 rounded-2xl hig-overlay-surface p-1.5 space-y-0.5"
              >
                <div
                  className="px-2.5 py-1 flex items-center justify-between text-[10px] font-semibold"
                  style={{ color: 'var(--hig-label-tertiary)' }}
                >
                  <span>接收目标</span>
                  <span className="tabular font-normal">{liveSessions.length} 在线</span>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setTarget('*');
                    setOpenMenu(null);
                    requestAnimationFrame(() => inputRef.current?.focus());
                  }}
                  className="hig-menu-item w-full px-2 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer"
                  style={{
                    background: target === '*' ? 'var(--hig-blue-soft)' : undefined,
                    color: target === '*' ? 'var(--hig-blue)' : 'var(--hig-label-primary)',
                  }}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0"
                      style={{
                        background: 'var(--hig-blue-soft)',
                        color: 'var(--hig-blue)',
                      }}
                    >
                      <Radio className="w-3.5 h-3.5" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-[12px] font-semibold leading-tight">
                        广播全部
                      </span>
                      <span
                        className="block text-[10px] leading-snug mt-0.5 truncate"
                        style={{ color: 'var(--hig-label-tertiary)' }}
                      >
                        {liveSessions.length > 0
                          ? `同时派发给全部 ${liveSessions.length} 个在线会话`
                          : '当前暂无在线会话'}
                      </span>
                    </span>
                  </span>
                  {target === '*' && <Check className="w-3.5 h-3.5 shrink-0" />}
                </button>

                {liveSessions.length > 0 && (
                  <>
                    <div
                      className="my-1 mx-1.5 h-px"
                      style={{ background: 'var(--hig-hairline)' }}
                    />
                    <div className="max-h-52 overflow-y-auto space-y-0.5">
                      {liveSessions.map((s) => {
                        const active = target === s.name;
                        const isRun = s.status === 'running' || s.status === 'starting';
                        return (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => {
                              setTarget(s.name);
                              setOpenMenu(null);
                              requestAnimationFrame(() => inputRef.current?.focus());
                            }}
                            className="hig-menu-item w-full px-2 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer"
                            style={{
                              background: active ? 'var(--hig-blue-soft)' : undefined,
                              color: active ? 'var(--hig-blue)' : 'var(--hig-label-primary)',
                            }}
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <AgentIconTile kind={s.kind} tileSize={22} iconSize={13} />
                              <span className="min-w-0">
                                <span className="block text-[12px] font-medium sf-mono truncate leading-tight">
                                  @{s.name}
                                </span>
                                <span
                                  className="block text-[10px] truncate mt-0.5"
                                  style={{ color: 'var(--hig-label-tertiary)' }}
                                >
                                  {s.workspace}
                                </span>
                              </span>
                            </span>
                            <span className="flex items-center gap-1.5 shrink-0">
                              <span
                                className="w-1.5 h-1.5 rounded-full"
                                style={{
                                  background: isRun ? 'var(--hig-green)' : 'var(--hig-gray)',
                                }}
                                title={isRun ? '运行中' : '已停止'}
                              />
                              {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Upward Popover: Delivery Mode */}
            {modeMenuPresence.mounted && (
              <div
                data-state={modeMenuPresence.state}
                onMouseDown={(e) => e.stopPropagation()}
                className="hig-popover-up absolute right-0 bottom-full mb-1.5 z-50 w-56 rounded-2xl hig-overlay-surface p-1.5 space-y-0.5"
              >
                <div
                  className="px-2.5 py-1 text-[10px] font-semibold"
                  style={{ color: 'var(--hig-label-tertiary)' }}
                >
                  投递方式
                </div>
                {(
                  [
                    {
                      id: 'pty' as DeliveryMode,
                      label: 'PTY 直投',
                      desc: '直接键入目标终端并执行',
                      icon: <Terminal className="w-3.5 h-3.5" />,
                    },
                    {
                      id: 'inbox' as DeliveryMode,
                      label: '收件箱',
                      desc: '静默入箱，不打断终端输出',
                      icon: <Inbox className="w-3.5 h-3.5" />,
                    },
                  ]
                ).map((opt) => {
                  const active = mode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setMode(opt.id);
                        setOpenMenu(null);
                      }}
                      className="hig-menu-item w-full px-2 py-1.5 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer"
                      style={{
                        background: active ? 'var(--hig-blue-soft)' : undefined,
                        color: active ? 'var(--hig-blue)' : 'var(--hig-label-primary)',
                      }}
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0"
                          style={{
                            background: active
                              ? 'var(--hig-blue-soft)'
                              : 'var(--hig-glass-pill)',
                            color: active
                              ? 'var(--hig-blue)'
                              : 'var(--hig-label-secondary)',
                          }}
                        >
                          {opt.icon}
                        </span>
                        <span className="min-w-0">
                          <span className="block text-[12px] font-medium leading-tight">
                            {opt.label}
                          </span>
                          <span
                            className="block text-[10px] leading-snug mt-0.5 truncate"
                            style={{ color: 'var(--hig-label-tertiary)' }}
                          >
                            {opt.desc}
                          </span>
                        </span>
                      </span>
                      {active && <Check className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <textarea
            ref={inputRef}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={3}
            placeholder="输入消息派发给目标 Agent… (⌘Enter 发送)"
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            className="hig-input w-full p-2.5 rounded-xl text-[12px] resize-none"
          />

          <div className="flex items-center justify-between">
            <div className="inline-flex items-center gap-2 text-[11.5px] select-none">
              <HigSwitch
                checked={whenIdle}
                onChange={setWhenIdle}
                disabled={mode !== 'pty'}
                ariaLabel="等空闲再投"
              />
              <span style={{ color: 'var(--hig-label-secondary)' }}>等空闲再投</span>
            </div>
            <button
              type="submit"
              disabled={!content.trim() || sending || liveSessions.length === 0}
              className="hig-primary-btn h-7 px-3.5 rounded-full text-white disabled:opacity-40 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Send className="w-3 h-3" />
              发送
            </button>
          </div>
        </form>
      </div>
      )}
    </aside>
  );
});
