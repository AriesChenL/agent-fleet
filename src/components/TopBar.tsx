import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  ChevronDown,
  Columns2,
  Globe,
  Grid2x2,
  LayoutGrid,
  Loader2,
  Maximize2,
  MessageSquare,
  Moon,
  Plus,
  Rocket,
  Search,
  Sun,
  Terminal,
} from 'lucide-react';
import type {
  LayoutMode,
  ProxyCheckResult,
  ProxyConfig,
  SessionInfo,
  ThemeMode,
} from '../types';

interface TopBarProps {
  sessions: SessionInfo[];
  attentionSessions: SessionInfo[];
  unreadMessages: number;
  layout: LayoutMode;
  commsOpen: boolean;
  theme: ThemeMode;
  proxy: ProxyConfig;
  proxyCheck: ProxyCheckResult | null;
  checkingProxy: boolean;
  isMac: boolean;
  onChangeLayout: (mode: LayoutMode) => void;
  onJumpAttention: () => void;
  onOpenPalette: () => void;
  onOpenLauncher: (tab: 'single' | 'fleet' | 'proxy' | 'presets') => void;
  onQuickNewShell: (useProxy: boolean) => void;
  onToggleComms: () => void;
  onToggleTheme: () => void;
  onSelectSession: (id: string) => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  sessions,
  attentionSessions,
  unreadMessages,
  layout,
  commsOpen,
  theme,
  proxy,
  proxyCheck,
  checkingProxy,
  isMac,
  onChangeLayout,
  onJumpAttention,
  onOpenPalette,
  onOpenLauncher,
  onQuickNewShell,
  onToggleComms,
  onToggleTheme,
  onSelectSession,
}) => {
  const mod = isMac ? '⌘' : 'Ctrl+';
  const runningCount = sessions.filter((s) => s.status === 'running').length;
  const [shellMenuOpen, setShellMenuOpen] = useState(false);
  const shellMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!shellMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (shellMenuRef.current && !shellMenuRef.current.contains(e.target as Node)) {
        setShellMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onOutside);
    return () => window.removeEventListener('mousedown', onOutside);
  }, [shellMenuOpen]);

  return (
    <header
      data-tauri-drag-region
      className={`h-[52px] shrink-0 flex items-center justify-between gap-3 pr-3.5 select-none ${
        isMac ? 'pl-[84px]' : 'pl-4'
      }`}
    >
      {/* Leading: Window Title + Subtle Status + Attention Capsule */}
      <div data-tauri-drag-region className="flex items-center gap-3 min-w-0">
        <div data-tauri-drag-region className="flex items-baseline gap-2.5 min-w-0">
          <span
            data-tauri-drag-region
            className="text-[13.5px] font-semibold tracking-[-0.015em]"
            style={{ color: 'var(--hig-label-primary)' }}
          >
            Agent Fleet
          </span>
          <span
            data-tauri-drag-region
            className="text-[11.5px] tabular"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            {sessions.length} 会话
            {runningCount > 0 ? ` · ${runningCount} 运行中` : ''}
          </span>
        </div>

        {/* Liquid Glass Attention Pill */}
        {attentionSessions.length > 0 && (
          <div className="flex items-center gap-1.5 overflow-x-auto max-w-[340px]">
            <button
              onClick={onJumpAttention}
              title={`跳到下一个待处理窗口 (${mod}J)`}
              className="h-7 px-2.5 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-all cursor-pointer shrink-0 tabular"
              style={{
                background: 'var(--hig-orange-soft)',
                color: 'var(--hig-orange)',
                border: '1px solid rgba(255, 159, 10, 0.34)',
              }}
            >
              <Bell className="w-3 h-3" />
              <span>{attentionSessions.length} 待处理</span>
              <span className="opacity-70 sf-mono text-[10px]">{mod}J</span>
            </button>
            {attentionSessions.slice(0, 2).map((s) => (
              <button
                key={s.id}
                onClick={() => onSelectSession(s.id)}
                className="hig-capsule h-7 px-2.5 text-[11.5px] truncate max-w-[130px] cursor-pointer"
                style={{ color: 'var(--hig-label-primary)' }}
              >
                {s.name}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Center: Spotlight-style Search Field Capsule */}
      <button
        onClick={onOpenPalette}
        className="hidden md:flex items-center justify-between gap-3 w-64 lg:w-80 h-8 px-3 hig-capsule text-[12px] cursor-pointer"
        style={{ color: 'var(--hig-label-secondary)' }}
      >
        <span className="flex items-center gap-2 truncate">
          <Search className="w-3.5 h-3.5 shrink-0 opacity-65" />
          <span className="truncate">搜索会话、分支、角色或编队…</span>
        </span>
        <span className="kbd shrink-0">{mod}K</span>
      </button>

      {/* Trailing: Liquid Glass Segmented Layout Control + Actions */}
      <div className="flex items-center gap-2 shrink-0">
        {/* Capsule Segmented Control (Apple HIG Toolbar style) */}
        <div
          className="flex items-center rounded-full p-0.5"
          style={{
            background: 'var(--hig-glass-pill)',
            border: '1px solid var(--hig-hairline)',
          }}
        >
          {(
            [
              { id: 'focus', icon: Maximize2, title: '单屏聚焦' },
              { id: 'split2', icon: Columns2, title: `双屏并排 (${mod}\\)` },
              { id: 'grid4', icon: Grid2x2, title: '四屏网格' },
              { id: 'overview', icon: LayoutGrid, title: `全局总览 (${mod}G)` },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = layout === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onChangeLayout(item.id)}
                title={item.title}
                className="w-7 h-7 rounded-full flex items-center justify-center transition-all cursor-pointer"
                style={{
                  background: active ? 'var(--hig-surface-elevated)' : 'transparent',
                  color: active ? 'var(--hig-label-primary)' : 'var(--hig-label-secondary)',
                  boxShadow: active ? '0 1px 4px rgba(0,0,0,0.22)' : 'none',
                }}
              >
                <Icon className="w-3.5 h-3.5" />
              </button>
            );
          })}
        </div>

        {/* Proxy Config & Diagnostics Capsule */}
        <button
          onClick={() => onOpenLauncher('proxy')}
          title={
            proxyCheck?.ok
              ? `上次代理检测通过 · ${proxyCheck.ip ?? ''} (${proxyCheck.country ?? ''}) · ${proxyCheck.latency_ms}ms — 点击配置代理地址或重新检测`
              : proxyCheck && !proxyCheck.ok
              ? `代理检测异常: ${proxyCheck.error} — 点击配置`
              : `代理配置 (${proxy.http_proxy || '未配置'}) — 启动终端时可按需选择是否携带代理`
          }
          className="hig-capsule h-8 px-2.5 text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer tabular"
          style={{
            color: proxyCheck?.ok
              ? 'var(--hig-green)'
              : proxyCheck && !proxyCheck.ok
              ? 'var(--hig-orange)'
              : 'var(--hig-label-secondary)',
          }}
        >
          {checkingProxy ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--hig-blue)' }} />
          ) : (
            <Globe className="w-3.5 h-3.5 shrink-0" />
          )}
          <span className="hidden xl:inline max-w-[130px] truncate">
            {checkingProxy
              ? '检测代理…'
              : proxyCheck?.ok
              ? [proxyCheck.country, proxyCheck.ip].filter(Boolean).join(' · ') || '代理就绪'
              : proxyCheck && !proxyCheck.ok
              ? '代理异常'
              : '代理配置'}
          </span>
        </button>

        {/* Quick Plain Terminal Capsule with Explicit Direct / Proxy Choice */}
        <div ref={shellMenuRef} className="relative">
          <button
            onClick={() => setShellMenuOpen((v) => !v)}
            title={`打开普通终端，选择直连或携带代理 (${mod}T 默认直连)`}
            className="hig-capsule h-8 px-3 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
            style={{ color: 'var(--hig-label-primary)' }}
          >
            <Terminal className="w-3.5 h-3.5 opacity-75" />
            <span className="hidden sm:inline">终端</span>
            <ChevronDown className="w-3 h-3 opacity-60" />
          </button>

          {shellMenuOpen && (
            <div className="absolute right-0 top-10 z-50 w-56 rounded-2xl hig-sheet p-1.5 space-y-0.5">
              <div
                className="px-2.5 py-1 text-[10.5px] font-medium"
                style={{ color: 'var(--hig-label-secondary)' }}
              >
                选择启动方式
              </div>
              <button
                onClick={() => {
                  setShellMenuOpen(false);
                  onQuickNewShell(false);
                }}
                className="w-full px-2.5 py-2 rounded-xl text-left flex items-center justify-between gap-2 hover:bg-white/10 transition-colors cursor-pointer"
                style={{ color: 'var(--hig-label-primary)' }}
              >
                <span className="flex items-center gap-2 text-[12px] font-medium">
                  <Terminal className="w-3.5 h-3.5 opacity-75" />
                  普通终端（直连）
                </span>
                <span className="kbd">{mod}T</span>
              </button>
              <button
                onClick={() => {
                  setShellMenuOpen(false);
                  onQuickNewShell(true);
                }}
                className="w-full px-2.5 py-2 rounded-xl text-left flex flex-col gap-0.5 hover:bg-white/10 transition-colors cursor-pointer"
                style={{ color: 'var(--hig-label-primary)' }}
              >
                <span className="flex items-center gap-2 text-[12px] font-medium">
                  <Globe className="w-3.5 h-3.5" style={{ color: 'var(--hig-green)' }} />
                  普通终端（携带代理）
                </span>
                <span
                  className="pl-5 text-[10px] sf-mono truncate"
                  style={{ color: 'var(--hig-label-tertiary)' }}
                >
                  {proxy.http_proxy || '未配置 HTTP'}
                </span>
              </button>
            </div>
          )}
        </div>

        {/* One-Click Fleet Capsule */}
        <button
          onClick={() => onOpenLauncher('fleet')}
          title="一键拉起整组 Agent 编队"
          className="hig-capsule h-8 px-3 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
          style={{ color: 'var(--hig-label-primary)' }}
        >
          <Rocket className="w-3.5 h-3.5" style={{ color: 'var(--hig-blue)' }} />
          <span className="hidden sm:inline">编队</span>
        </button>

        {/* Primary Action Capsule (Apple System Blue) */}
        <button
          onClick={() => onOpenLauncher('single')}
          title={`新建 Agent 会话 (${mod}N)`}
          className="h-8 px-3 rounded-full text-[12px] font-medium text-white inline-flex items-center gap-1 transition-opacity hover:opacity-90 active:scale-[0.98] cursor-pointer"
          style={{
            background: 'var(--hig-blue)',
            boxShadow: '0 2px 10px rgba(10, 132, 255, 0.32)',
          }}
        >
          <Plus className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">新建</span>
        </button>

        {/* Comms Inspector Toggle */}
        <button
          onClick={onToggleComms}
          title={`跨 Agent 消息检查器 (${mod}⇧M)`}
          className="h-8 px-2.5 rounded-full text-[12px] inline-flex items-center gap-1.5 transition-all cursor-pointer tabular"
          style={{
            background: commsOpen ? 'var(--hig-blue-soft)' : 'var(--hig-glass-pill)',
            border: `1px solid ${commsOpen ? 'var(--hig-blue-border)' : 'var(--hig-hairline)'}`,
            color: commsOpen ? 'var(--hig-blue)' : 'var(--hig-label-secondary)',
          }}
        >
          <MessageSquare className="w-3.5 h-3.5" />
          {unreadMessages > 0 && (
            <span
              className="px-1.5 rounded-full text-[10px] font-semibold text-white"
              style={{ background: 'var(--hig-blue)' }}
            >
              {unreadMessages}
            </span>
          )}
        </button>

        {/* Appearance Toggle (Apple Dark / Light Mode) */}
        <button
          onClick={onToggleTheme}
          title={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
          className="hig-capsule w-8 h-8 flex items-center justify-center cursor-pointer"
          style={{ color: 'var(--hig-label-secondary)' }}
        >
          {theme === 'dark' ? (
            <Sun className="w-3.5 h-3.5" />
          ) : (
            <Moon className="w-3.5 h-3.5" />
          )}
        </button>
      </div>
    </header>
  );
};
