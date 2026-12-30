import React, { useEffect, useMemo, useState } from 'react';
import { GitBranch, LayoutGrid, Plus, Rocket, Search, Terminal } from 'lucide-react';
import {
  AGENT_META,
  type AgentPreset,
  type FleetTemplate,
  type LayoutMode,
  type SessionInfo,
} from '../types';

interface CommandPaletteProps {
  open: boolean;
  sessions: SessionInfo[];
  activeSessionId: string | null;
  presets: AgentPreset[];
  fleets: FleetTemplate[];
  onClose: () => void;
  onSelectSession: (id: string) => void;
  onQuickLaunchPreset: (preset: AgentPreset) => void;
  onQuickNewShell: () => void;
  onPromoteActiveToPreset: (preset: AgentPreset) => void;
  onLaunchFleet: (fleet: FleetTemplate) => void;
  onChangeLayout: (mode: LayoutMode) => void;
}

interface PaletteItem {
  id: string;
  group: string;
  title: string;
  subtitle: string;
  badge?: string;
  run: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  open,
  sessions,
  activeSessionId,
  presets,
  fleets,
  onClose,
  onSelectSession,
  onQuickLaunchPreset,
  onQuickNewShell,
  onPromoteActiveToPreset,
  onLaunchFleet,
  onChangeLayout,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIdx(0);
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = [];

    for (const s of sessions) {
      const meta = AGENT_META[s.kind];
      list.push({
        id: `session:${s.id}`,
        group: '活跃会话',
        title: `@${s.name}${s.role ? ` · ${s.role}` : ''}`,
        subtitle: `${s.workspace} · ${s.git_branch ? `${s.git_branch} · ` : ''}${s.cwd}`,
        badge: meta.short,
        run: () => onSelectSession(s.id),
      });
    }

    if (activeSessionId) {
      const active = sessions.find((s) => s.id === activeSessionId);
      if (active && active.status !== 'exited') {
        for (const p of presets.filter((x) => x.kind !== 'shell')) {
          list.push({
            id: `promote:${p.id}`,
            group: '原地升级当前终端',
            title: `将 @${active.name} 转为 ${p.label}`,
            subtitle: `在当前终端目录直接启动 ${p.command}（保留代理与通信桥）`,
            badge: AGENT_META[p.kind].short,
            run: () => onPromoteActiveToPreset(p),
          });
        }
      }
    }

    list.push({
      id: 'preset:quick-shell',
      group: '快速新建',
      title: '打开普通终端 (Shell)',
      subtitle: '自带代理与 fleet CLI，之后可随时一键转为任意 Agent',
      badge: '⌘T',
      run: () => onQuickNewShell(),
    });

    for (const f of fleets) {
      list.push({
        id: `fleet:${f.id}`,
        group: '一键编队',
        title: f.name,
        subtitle: `${f.members.length} 个原生 CLI (${f.members.map((m) => m.name).join(', ')})`,
        badge: 'FLEET',
        run: () => onLaunchFleet(f),
      });
    }

    for (const p of presets) {
      list.push({
        id: `preset:${p.id}`,
        group: '快速新建',
        title: `新建 ${p.label}`,
        subtitle: `${p.command} ${p.args.join(' ')}`.trim(),
        badge: AGENT_META[p.kind].short,
        run: () => onQuickLaunchPreset(p),
      });
    }

    list.push(
      {
        id: 'layout:overview',
        group: '视图',
        title: '全局总览网格 (Overview)',
        subtitle: '一眼查看所有 7+ 会话状态与动态',
        badge: 'VIEW',
        run: () => onChangeLayout('overview'),
      },
      {
        id: 'layout:split2',
        group: '视图',
        title: '双屏并排 (Split 2x)',
        subtitle: '并排对比两个 Agent 终端',
        badge: 'VIEW',
        run: () => onChangeLayout('split2'),
      },
      {
        id: 'layout:grid4',
        group: '视图',
        title: '四屏网格 (Grid 2x2)',
        subtitle: '同时监视 4 个原生终端',
        badge: 'VIEW',
        run: () => onChangeLayout('grid4'),
      },
      {
        id: 'layout:focus',
        group: '视图',
        title: '单屏聚焦 (Focus 1x)',
        subtitle: '最大化当前终端',
        badge: 'VIEW',
        run: () => onChangeLayout('focus'),
      }
    );

    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q) ||
        (item.badge ?? '').toLowerCase().includes(q)
    );
  }, [
    sessions,
    activeSessionId,
    fleets,
    presets,
    query,
    onSelectSession,
    onLaunchFleet,
    onQuickLaunchPreset,
    onQuickNewShell,
    onPromoteActiveToPreset,
    onChangeLayout,
  ]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  if (!open) return null;

  const execute = (item?: PaletteItem) => {
    if (!item) return;
    onClose();
    item.run();
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-sm flex items-start justify-center pt-[13vh] px-4"
    >
      {/* macOS Spotlight-style Floating Liquid Glass Sheet */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[600px] rounded-2xl hig-sheet overflow-hidden"
      >
        <div
          className="h-14 px-4 flex items-center gap-3"
          style={{ borderBottom: '1px solid var(--hig-hairline)' }}
        >
          <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--hig-blue)' }} />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx((i) => Math.min(i + 1, Math.max(0, items.length - 1)));
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(i - 1, 0));
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                execute(items[selectedIdx]);
              }
            }}
            placeholder="Spotlight 搜索会话名、Git 分支、角色、编队或操作…"
            className="flex-1 bg-transparent text-[15px] outline-none tracking-[-0.01em]"
            style={{ color: 'var(--hig-label-primary)' }}
          />
          <span className="kbd">ESC</span>
        </div>

        <div className="max-h-[54vh] overflow-y-auto p-2 space-y-0.5">
          {items.length === 0 ? (
            <div
              className="py-10 text-center text-[12.5px]"
              style={{ color: 'var(--hig-label-secondary)' }}
            >
              无匹配结果
            </div>
          ) : (
            items.map((item, idx) => {
              const active = idx === selectedIdx;
              return (
                <button
                  key={item.id}
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onClick={() => execute(item)}
                  className="w-full px-3 py-2 rounded-xl text-left flex items-center justify-between gap-3 transition-colors cursor-pointer"
                  style={{
                    background: active ? 'var(--hig-blue)' : 'transparent',
                    color: active ? '#ffffff' : 'var(--hig-label-primary)',
                  }}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {item.id.startsWith('fleet:') ? (
                      <Rocket
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: active ? '#ffffff' : 'var(--hig-orange)' }}
                      />
                    ) : item.id.startsWith('preset:') ? (
                      <Plus
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: active ? '#ffffff' : 'var(--hig-green)' }}
                      />
                    ) : item.id.startsWith('layout:') ? (
                      <LayoutGrid
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: active ? '#ffffff' : 'var(--hig-blue)' }}
                      />
                    ) : (
                      <Terminal
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: active ? '#ffffff' : 'var(--hig-label-secondary)' }}
                      />
                    )}
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium truncate">{item.title}</div>
                      <div
                        className="text-[11px] sf-mono truncate flex items-center gap-1"
                        style={{
                          color: active ? 'rgba(255,255,255,0.82)' : 'var(--hig-label-tertiary)',
                        }}
                      >
                        {item.id.startsWith('session:') && (
                          <GitBranch className="w-2.5 h-2.5 shrink-0 inline" />
                        )}
                        {item.subtitle}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className="text-[10.5px]"
                      style={{
                        color: active ? 'rgba(255,255,255,0.78)' : 'var(--hig-label-tertiary)',
                      }}
                    >
                      {item.group}
                    </span>
                    {item.badge && (
                      <span
                        className="px-1.5 py-0.5 rounded-md sf-mono text-[10px]"
                        style={{
                          background: active ? 'rgba(255,255,255,0.2)' : 'var(--hig-glass-pill)',
                          color: active ? '#ffffff' : 'var(--hig-label-secondary)',
                        }}
                      >
                        {item.badge}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
