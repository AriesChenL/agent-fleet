import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  GitBranch,
  Globe,
  LayoutGrid,
  MessageSquare,
  Moon,
  PanelLeft,
  Plus,
  Rocket,
  Search,
  Settings,
  Sparkles,
  Terminal,
  Trash2,
} from 'lucide-react';
import { usePresence } from '../hooks/usePresence';
import {
  AGENT_META,
  type AgentKind,
  type AgentPreset,
  type FleetTemplate,
  type LayoutMode,
  type SessionInfo,
  type ShellProfile,
} from '../types';
import { AgentIcon } from './AgentIcon';

interface CommandPaletteProps {
  open: boolean;
  isMac: boolean;
  sessions: SessionInfo[];
  activeSessionId: string | null;
  presets: AgentPreset[];
  fleets: FleetTemplate[];
  availableShells: ShellProfile[];
  onClose: () => void;
  onSelectSession: (id: string) => void;
  onJumpAttention: () => void;
  onQuickLaunchPreset: (preset: AgentPreset, useProxy: boolean) => void;
  onQuickNewShell: (useProxy: boolean, shell?: ShellProfile) => void;
  onPromoteActiveToPreset: (preset: AgentPreset) => void;
  onLaunchFleet: (fleet: FleetTemplate) => void;
  onChangeLayout: (mode: LayoutMode) => void;
  onToggleSidebar: () => void;
  onToggleComms: () => void;
  onToggleSearch: () => void;
  onOpenSettings: (section?: 'general' | 'terminal' | 'presets' | 'proxy') => void;
  onOpenProxySettings: () => void;
  onToggleTheme: () => void;
  onCloseExited: () => void;
}

interface PaletteItem {
  id: string;
  group: string;
  title: string;
  subtitle: string;
  badge?: string;
  agentKind?: AgentKind;
  attention?: boolean;
  run: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = React.memo(({
  open,
  isMac,
  sessions,
  activeSessionId,
  presets,
  fleets,
  availableShells,
  onClose,
  onSelectSession,
  onJumpAttention,
  onQuickLaunchPreset,
  onQuickNewShell,
  onPromoteActiveToPreset,
  onLaunchFleet,
  onChangeLayout,
  onToggleSidebar,
  onToggleComms,
  onToggleSearch,
  onOpenSettings,
  onOpenProxySettings,
  onToggleTheme,
  onCloseExited,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const keyboardNavRef = useRef(false);

  const { mounted, state } = usePresence(open, 200);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIdx(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    if (!mounted) return [];
    const list: PaletteItem[] = [];

    // Float actively running sessions first
    const sortedSessions = [...sessions].sort((a, b) => {
      const aRun = a.status === 'running' || a.status === 'starting' ? 1 : 0;
      const bRun = b.status === 'running' || b.status === 'starting' ? 1 : 0;
      return bRun - aRun;
    });

    for (const s of sortedSessions) {
      const isRun = s.status === 'running' || s.status === 'starting';
      list.push({
        id: `session:${s.id}`,
        group: '会话列表',
        title: `@${s.name}`,
        subtitle: `${s.workspace} · ${s.git_branch ? `${s.git_branch} · ` : ''}${s.cwd}`,
        badge: isRun ? '运行中' : '已停止',
        agentKind: s.kind,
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
            subtitle: `在当前终端目录直接启动 ${p.command}（保留当前环境与通信桥）`,
            badge: AGENT_META[p.kind].short,
            agentKind: p.kind,
            run: () => onPromoteActiveToPreset(p),
          });
        }
      }
    }

    list.push(
      {
        id: 'shell:direct',
        group: '快速新建',
        title: '打开默认终端（直连）',
        subtitle: '使用你设置的默认 Shell，内置 fleet CLI，随时可原地转为任意 Agent',
        badge: isMac ? '⌘T' : '⌃⇧T',
        run: () => onQuickNewShell(false),
      },
      {
        id: 'shell:proxy',
        group: '快速新建',
        title: '打开默认终端（携带代理）',
        subtitle: '自动注入已配置的 HTTP / SOCKS5 代理环境变量',
        badge: isMac ? '⌘⇧T' : 'PROXY',
        run: () => onQuickNewShell(true),
      }
    );

    for (const sh of availableShells) {
      list.push({
        id: `shell-profile:${sh.id}`,
        group: '选择终端类型',
        title: `打开 ${sh.label}`,
        subtitle: sh.program,
        badge: sh.short,
        run: () => onQuickNewShell(false, sh),
      });
    }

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
      const willProxy = Boolean(p.use_proxy);
      list.push({
        id: `preset:${p.id}`,
        group: '快速新建',
        title: `新建 ${p.label}（${willProxy ? '带代理' : '直连'}）`,
        subtitle: `${p.command} ${p.args.join(' ')}`.trim(),
        badge: AGENT_META[p.kind].short,
        agentKind: p.kind,
        run: () => onQuickLaunchPreset(p, willProxy),
      });
    }

    list.push(
      {
        id: 'action:search',
        group: '快捷操作',
        title: '在当前终端历史中查找',
        subtitle: '搜索当前终端的 10,000 行输出缓冲',
        badge: isMac ? '⌘F' : '⌃⇧F',
        run: () => onToggleSearch(),
      },
      {
        id: 'action:sidebar',
        group: '快捷操作',
        title: '展开 / 收起左侧会话栏',
        subtitle: '在分屏或四屏模式下释放更多终端宽度',
        badge: isMac ? '⌘B' : 'UI',
        run: () => onToggleSidebar(),
      },
      {
        id: 'action:comms',
        group: '快捷操作',
        title: '打开 / 收起跨 Agent 消息总线',
        subtitle: '查看消息记录或直接向任意会话派发指令',
        badge: isMac ? '⌘⇧M' : '⌃⇧M',
        run: () => onToggleComms(),
      },
      {
        id: 'action:settings',
        group: '快捷操作',
        title: '打开统一设置中心',
        subtitle: '管理默认启动目录、内置浏览器存储位置、默认终端、预设与代理',
        badge: isMac ? '⌘,' : '⌃,',
        run: () => onOpenSettings('general'),
      },
      {
        id: 'action:proxy',
        group: '快捷操作',
        title: '打开网络代理配置与出口检测 (proxycheck)',
        subtitle: '编辑代理端口并检测公网出口 IP 与延迟',
        badge: 'PROXY',
        run: () => onOpenProxySettings(),
      },
      {
        id: 'action:theme',
        group: '快捷操作',
        title: '切换深色 / 浅色外观',
        subtitle: '同步切换界面与终端主题',
        badge: 'THEME',
        run: () => onToggleTheme(),
      },
      {
        id: 'layout:overview',
        group: '视图',
        title: '全局总览网格 (Overview)',
        subtitle: '一眼查看所有 7+ 会话状态与动态',
        badge: isMac ? '⌘G' : '⌃⇧G',
        run: () => onChangeLayout('overview'),
      },
      {
        id: 'layout:split2',
        group: '视图',
        title: '双屏并排 (Split 2x)',
        subtitle: '并排对比两个 Agent 终端',
        badge: isMac ? '⌘\\' : '⌃\\',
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

    if (sessions.some((s) => s.status === 'exited')) {
      list.push({
        id: 'action:clean-exited',
        group: '快捷操作',
        title: '清理全部已退出会话',
        subtitle: '一键移除状态为已退出的终端窗口',
        badge: 'CLEAN',
        run: () => onCloseExited(),
      });
    }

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
    availableShells,
    query,
    isMac,
    onSelectSession,
    onJumpAttention,
    onLaunchFleet,
    onQuickLaunchPreset,
    onQuickNewShell,
    onPromoteActiveToPreset,
    onChangeLayout,
    onToggleSidebar,
    onToggleComms,
    onToggleSearch,
    onOpenProxySettings,
    onToggleTheme,
    onCloseExited,
  ]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  // Smoothly scroll highlighted item into view during keyboard navigation
  useEffect(() => {
    const el = itemRefs.current[selectedIdx];
    if (el && keyboardNavRef.current) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIdx]);

  if (!mounted) return null;

  const execute = (item?: PaletteItem) => {
    if (!item) return;
    onClose();
    item.run();
  };

  return (
    <div
      data-state={state}
      onClick={onClose}
      onMouseMove={() => {
        keyboardNavRef.current = false;
      }}
      className="hig-scrim fixed inset-0 z-50 flex items-start justify-center pt-[13vh] px-4"
    >
      <div
        data-state={state}
        onClick={(e) => e.stopPropagation()}
        className="hig-spotlight w-full max-w-[600px] rounded-2xl hig-sheet overflow-hidden"
      >
        <div
          className="h-14 px-4 flex items-center gap-3"
          style={{ borderBottom: '1px solid var(--hig-hairline)' }}
        >
          <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--hig-blue)' }} />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                keyboardNavRef.current = true;
                setSelectedIdx((i) => Math.min(i + 1, Math.max(0, items.length - 1)));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                keyboardNavRef.current = true;
                setSelectedIdx((i) => Math.max(i - 1, 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                execute(items[selectedIdx]);
              }
            }}
            placeholder="Spotlight 搜索会话、分组、分支、编队或操作…"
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
                  ref={(node) => {
                    itemRefs.current[idx] = node;
                  }}
                  onMouseEnter={() => {
                    if (!keyboardNavRef.current) setSelectedIdx(idx);
                  }}
                  onClick={() => execute(item)}
                  className="w-full px-3 py-2 rounded-xl text-left flex items-center justify-between gap-3 transition-colors duration-100 cursor-pointer"
                  style={{
                    background: active ? 'var(--hig-blue)' : 'transparent',
                    color: active ? '#ffffff' : 'var(--hig-label-primary)',
                  }}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {item.agentKind ? (
                      <AgentIcon kind={item.agentKind} size={14} monochrome={active} />
                    ) : item.id.startsWith('promote:') ? (
                      <Sparkles
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: active ? '#ffffff' : 'var(--hig-blue)' }}
                      />
                    ) : item.id === 'action:settings' ? (
                      <Settings
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: active ? '#ffffff' : 'var(--hig-blue)' }}
                      />
                    ) : item.id === 'shell:proxy' || item.id === 'action:proxy' ? (
                      <Globe
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: active ? '#ffffff' : 'var(--hig-green)' }}
                      />
                    ) : item.id.startsWith('fleet:') ? (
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
                    ) : item.id === 'action:sidebar' ? (
                      <PanelLeft
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: active ? '#ffffff' : 'var(--hig-label-secondary)' }}
                      />
                    ) : item.id === 'action:comms' ? (
                      <MessageSquare
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: active ? '#ffffff' : 'var(--hig-blue)' }}
                      />
                    ) : item.id === 'action:theme' ? (
                      <Moon
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: active ? '#ffffff' : 'var(--hig-label-secondary)' }}
                      />
                    ) : item.id === 'action:clean-exited' ? (
                      <Trash2
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: active ? '#ffffff' : 'var(--hig-red)' }}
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
                          background: active
                            ? 'rgba(255,255,255,0.22)'
                            : item.attention
                            ? 'var(--hig-orange-soft)'
                            : 'var(--hig-glass-pill)',
                          color: active
                            ? '#ffffff'
                            : item.attention
                            ? 'var(--hig-orange)'
                            : 'var(--hig-label-secondary)',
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
});
