import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Info, Radio, Send, X } from 'lucide-react';
import type { AgentMessage, DeliveryMode, SessionInfo } from '../types';

interface MessageDrawerProps {
  open: boolean;
  sessions: SessionInfo[];
  messages: AgentMessage[];
  defaultTarget: string;
  onClose: () => void;
  onJumpSession: (id: string) => void;
  onSend: (payload: {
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

export const MessageDrawer: React.FC<MessageDrawerProps> = ({
  open,
  sessions,
  messages,
  defaultTarget,
  onClose,
  onJumpSession,
  onSend,
}) => {
  const [target, setTarget] = useState(defaultTarget || '*');
  const [content, setContent] = useState('');
  const [mode, setMode] = useState<DeliveryMode>('pty');
  const [whenIdle, setWhenIdle] = useState(false);
  const [sending, setSending] = useState(false);
  const [showTips, setShowTips] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (defaultTarget) {
      setTarget(defaultTarget);
    }
  }, [defaultTarget]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, open]);

  if (!open) return null;

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!content.trim() || sending) return;
    setSending(true);
    try {
      await onSend({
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

  return (
    <aside className="w-[336px] shrink-0 hig-glass rounded-2xl flex flex-col overflow-hidden">
      {/* Inspector Header */}
      <div
        className="h-11 px-3.5 flex items-center justify-between select-none"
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
            className="w-6 h-6 rounded-full flex items-center justify-center transition-colors cursor-pointer"
            style={{
              background: showTips ? 'var(--hig-blue-soft)' : 'transparent',
              color: showTips ? 'var(--hig-blue)' : 'var(--hig-label-secondary)',
            }}
          >
            <Info className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={onClose}
            className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-black/15 cursor-pointer"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Native Agent Bridge Usage Card */}
      {showTips && (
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
            <div>fleet ls</div>
            <div>fleet send review-codex "帮我审查鉴权改动"</div>
            <div>fleet peek backend-claude --lines 30</div>
            <div>fleet inbox</div>
          </div>
        </div>
      )}

      {/* Message Stream */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {messages.length === 0 ? (
          <div
            className="py-12 text-center space-y-2 text-[12px]"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <div>暂无跨会话消息</div>
            <div
              className="text-[11px] px-4 leading-relaxed"
              style={{ color: 'var(--hig-label-tertiary)' }}
            >
              当任意 Agent 通过原生 MCP 或 <code className="sf-mono">fleet send</code> 联系兄弟会话时，记录会实时呈现在这里。
            </div>
          </div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className="p-3 rounded-2xl space-y-1.5"
              style={{
                background: 'var(--hig-surface)',
                border: '1px solid var(--hig-hairline)',
              }}
            >
              <div className="flex items-center justify-between gap-1 text-[11px]">
                <div className="flex items-center gap-1 min-w-0 sf-mono font-medium">
                  <button
                    onClick={() => m.from_id !== 'human' && onJumpSession(m.from_id)}
                    className="hover:underline truncate cursor-pointer"
                    style={{ color: 'var(--hig-orange)' }}
                  >
                    {m.from_name}
                  </button>
                  <ArrowRight
                    className="w-3 h-3 shrink-0"
                    style={{ color: 'var(--hig-label-tertiary)' }}
                  />
                  <button
                    onClick={() => onJumpSession(m.to_id)}
                    className="hover:underline truncate cursor-pointer"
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
                {m.delivered && (
                  <span
                    className="inline-flex items-center gap-1"
                    style={{ color: 'var(--hig-green)' }}
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    已送达
                  </span>
                )}
              </div>
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>

      {/* Composer */}
      <form
        onSubmit={handleSubmit}
        className="p-3 space-y-2"
        style={{
          borderTop: '1px solid var(--hig-hairline)',
          background: 'var(--hig-row-hover)',
        }}
      >
        <div className="flex items-center gap-1.5">
          <select
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            className="hig-input flex-1 h-7 px-2 rounded-lg text-[12px]"
          >
            <option value="*">* 广播给全部活跃会话</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.name}>
                @{s.name} ({s.workspace})
              </option>
            ))}
          </select>

          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as DeliveryMode)}
            className="hig-input h-7 px-2 rounded-lg text-[11.5px]"
          >
            <option value="pty">PTY 直投</option>
            <option value="inbox">收件箱</option>
          </select>
        </div>

        <textarea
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
          <label
            className="inline-flex items-center gap-1.5 text-[11.5px] cursor-pointer select-none"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            <input
              type="checkbox"
              checked={whenIdle}
              onChange={(e) => setWhenIdle(e.target.checked)}
              disabled={mode !== 'pty'}
            />
            <span>等空闲再投</span>
          </label>
          <button
            type="submit"
            disabled={!content.trim() || sending || sessions.length === 0}
            className="h-7 px-3.5 rounded-full text-white disabled:opacity-40 text-[12px] font-medium inline-flex items-center gap-1.5 transition-opacity hover:opacity-90 cursor-pointer"
            style={{ background: 'var(--hig-blue)' }}
          >
            <Send className="w-3 h-3" />
            发送
          </button>
        </div>
      </form>
    </aside>
  );
};
