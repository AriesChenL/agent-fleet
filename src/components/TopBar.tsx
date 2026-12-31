import React, { useEffect, useRef, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  Bell,
  ChevronDown,
  Columns2,
  Compass,
  Globe,
  Grid2x2,
  LayoutGrid,
  Loader2,
  Maximize2,
  MessageSquare,
  Moon,
  PanelLeft,
  Plus,
  Rocket,
  Search,
  Sun,
  Terminal,
} from 'lucide-react';
import { isTauriRuntime } from '../api';
import { usePresence } from '../hooks/usePresence';
import type {
  LayoutMode,
  ProxyCheckResult,
  ProxyConfig,
  ProxyHealth,
  SessionInfo,
  ThemeMode,
} from '../types';
import { HigSegmentedControl } from './HigControls';
import { QuotaMonitorPill } from './QuotaMonitorPill';
import { ResourceMonitorPill } from './ResourceMonitorPill';

interface TopBarProps {
  sessions: SessionInfo[];
  attentionSessions: SessionInfo[];
  unreadMessages: number;
  layout: LayoutMode;
  sidebarOpen: boolean;
  browserOpen: boolean;
  browserTabCount: number;
  commsOpen: boolean;
  theme: ThemeMode;
  proxy: ProxyConfig;
  proxyHealth: ProxyHealth | null;
  proxyCheck: ProxyCheckResult | null;
  checkingProxy: boolean;
  isMac: boolean;
  onChangeLayout: (mode: LayoutMode) => void;
  onJumpAttention: () => void;
  onOpenPalette: () => void;
  onOpenLauncher: (tab: 'single' | 'fleet' | 'proxy' | 'presets') => void;
  onQuickNewShell: (useProxy: boolean) => void;
  onToggleSidebar: () => void;
  onToggleBrowser: () => void;
  onToggleComms: () => void;
  onToggleTheme: () => void;
  onSelectSession: (id: string) => void;
  onNotify: (msg: string) => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  sessions,
  attentionSessions,
  unreadMessages,
  layout,
  sidebarOpen,
  browserOpen,
  browserTabCount,
  commsOpen,
  theme,
  proxy,
  proxyHealth,
  proxyCheck,
  checkingProxy,
  isMac,
  onChangeLayout,
  onJumpAttention,
  onOpenPalette,
  onOpenLauncher,
  onQuickNewShell,
  onToggleSidebar,
  onToggleBrowser,
  onToggleComms,
  onToggleTheme,
  onSelectSession,
  onNotify,
}) => {
  const mod = isMac ? '⌘' : 'Ctrl+';
  const runningCount = sessions.filter((s) => s.status === 'running').length;
  const [shellMenuOpen, setShellMenuOpen] = useState(false);
  const shellMenuRef = useRef<HTMLDivElement | null>(null);
  const shellPresence = usePresence(shellMenuOpen, 170);

  useEffect(() => {
    if (!shellMenuOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (shellMenuRef.current && !shellMenuRef.current.contains(e.target as Node)) {
        setShellMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShellMenuOpen(false);
    };
    window.addEventListener('mousedown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [shellMenuOpen]);

  const handleHeaderMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (!isTauriRuntime() || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        'button, input, textarea, select, a, [role="button"], [role="menuitem"], [data-no-drag]'
      )
    ) {
      return;
    }
    if (e.detail === 2) {
      getCurrentWindow()
        .toggleMaximize()
        .catch(() => {});
      return;
    }
    getCurrentWindow()
      .startDragging()
      .catch(() => {});
  };

  return (
    <header
      onMouseDown={handleHeaderMouseDown}
      className={`h-[52px] shrink-0 flex items-center justify-between gap-2.5 pr-3.5 select-none cursor-grab active:cursor-grabbing ${
        isMac ? 'pl-[84px]' : 'pl-3.5'
      }`}
    >
      {/* Leading: Sidebar Toggle + Brand + Telemetry + Attention Pill */}
      <div className="flex items-center gap-2 min-w-0 shrink-0 overflow-hidden">
        <button
          onClick={onToggleSidebar}
          title={`${sidebarOpen ? '收起' : '展开'}会话侧边栏 (${isMac ? '⌘B' : 'Sidebar'})`}
          className="hig-capsule w-8 h-8 flex items-center justify-center shrink-0 cursor-pointer"
          style={{
            background: sidebarOpen ? 'var(--hig-glass-pill)' : 'var(--hig-blue-soft)',
            color: sidebarOpen ? 'var(--hig-label-secondary)' : 'var(--hig-blue)',
            borderColor: sidebarOpen ? 'var(--hig-hairline)' : 'var(--hig-blue-border)',
          }}
        >
          <PanelLeft className="w-3.5 h-3.5" />
        </button>

        <div className="flex items-center gap-2 min-w-0 shrink-0">
          <img
            src="/app-icon.png"
            alt="Agent Fleet"
            draggable={false}
            className="w-6 h-6 shrink-0 select-none"
          />
          <span
            className="text-[13.5px] font-semibold tracking-[-0.015em] whitespace-nowrap shrink-0"
            style={{ color: 'var(--hig-label-primary)' }}
          >
            Agent Fleet
          </span>
          <span
            className="text-[11.5px] tabular hidden xl:inline whitespace-nowrap shrink-0"
            style={{ color: 'var(--hig-label-secondary)' }}
          >
            {sessions.length} 会话
            {runningCount > 0 ? ` · ${runningCount} 运行中` : ''}
          </span>
        </div>

        {attentionSessions.length > 0 && (
          <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
            <button
              onClick={onJumpAttention}
              title={`跳到下一个待处理窗口 (${isMac ? '⌘J' : 'Ctrl+Shift+J'})`}
              className="h-7 px-2.5 rounded-full text-[11.5px] font-medium inline-flex items-center gap-1.5 transition-all hover:brightness-110 active:scale-[0.97] cursor-pointer shrink-0 tabular"
              style={{
                background: 'var(--hig-orange-soft)',
                color: 'var(--hig-orange)',
                border: '1px solid var(--hig-orange-border)',
              }}
            >
              <span
                className="w-1.5 h-1.5 rounded-full hig-dot-attention shrink-0"
                style={{ background: 'var(--hig-orange)' }}
              />
              <Bell className="w-3 h-3 shrink-0" />
              <span>{attentionSessions.length} 待处理</span>
              <span className="hidden 2xl:inline opacity-70 sf-mono text-[10px]">
                {isMac ? '⌘J' : '⌃⇧J'}
              </span>
            </button>
            {attentionSessions.slice(0, 2).map((s) => (
              <button
                key={s.id}
                onClick={() => onSelectSession(s.id)}
                className="hidden 2xl:inline-flex items-center hig-capsule h-7 px-2.5 text-[11.5px] truncate max-w-[110px] cursor-pointer"
                style={{ color: 'var(--hig-label-primary)' }}
              >
                {s.name}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Center: Fluid Spotlight Search Capsule (yields space cleanly, zero overlap at any width) */}
      <div className="flex-1 min-w-0 flex items-center justify-center px-1">
        <button
          onClick={onOpenPalette}
          title={`搜索会话、分组、分支或操作 (${mod}K)`}
          className="hidden lg:flex items-center justify-between gap-2 w-full max-w-[280px] min-w-[130px] h-8 px-3 hig-capsule text-[12px] cursor-pointer"
          style={{ color: 'var(--hig-label-secondary)' }}
        >
          <span className="flex items-center gap-2 min-w-0 truncate">
            <Search className="w-3.5 h-3.5 shrink-0 opacity-65" />
            <span className="truncate">搜索会话、分组、分支或操作…</span>
          </span>
          <span className="kbd shrink-0">{mod}K</span>
        </button>
        <button
          onClick={onOpenPalette}
          title={`搜索会话、分组、分支或操作 (${mod}K)`}
          className="flex lg:hidden hig-capsule w-8 h-8 items-center justify-center shrink-0 cursor-pointer"
          style={{ color: 'var(--hig-label-secondary)' }}
        >
          <Search className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Trailing: Gliding Layout Segmented Control + Proxy + Terminal + Fleet + New + Comms + Theme */}
      <div className="flex items-center gap-1.5 shrink-0">
        <HigSegmentedControl<LayoutMode>
          value={layout}
          onChange={onChangeLayout}
          options={[
            {
              value: 'focus',
              icon: <Maximize2 className="w-3.5 h-3.5" />,
              title: '单屏聚焦',
            },
            {
              value: 'split2',
              icon: <Columns2 className="w-3.5 h-3.5" />,
              title: `双屏并排 (${mod}\\)`,
            },
            {
              value: 'grid4',
              icon: <Grid2x2 className="w-3.5 h-3.5" />,
              title: '四屏网格',
            },
            {
              value: 'overview',
              icon: <LayoutGrid className="w-3.5 h-3.5" />,
              title: `全局总览 (${isMac ? '⌘G' : 'Ctrl+Shift+G'})`,
            },
          ]}
        />

        {/* Real-Time Proxy Status & Diagnostics Capsule */}
        {(() => {
          const proxyConfigured = Boolean(
            proxy.http_proxy?.trim() || proxy.https_proxy?.trim() || proxy.all_proxy?.trim()
          );
          const anyPortAlive = Boolean(proxyHealth?.http_alive || proxyHealth?.socks_alive);
          const egressOk = anyPortAlive && proxyCheck?.ok;
          const statusDotColor = checkingProxy
            ? 'var(--hig-blue)'
            : !proxyConfigured
            ? 'var(--hig-gray)'
            : egressOk
            ? 'var(--hig-green)'
            : anyPortAlive
            ? 'var(--hig-blue)'
            : 'var(--hig-orange)';
          const pillText = checkingProxy
            ? '检测出口…'
            : !proxyConfigured
            ? '未配置代理'
            : egressOk
            ? [proxyCheck?.country, proxyCheck?.ip].filter(Boolean).join(' · ') || '代理在线'
            : anyPortAlive
            ? '代理在线'
            : '代理离线';

          return (
            <button
              onClick={() => onOpenLauncher('proxy')}
              title={
                !proxyConfigured
                  ? '尚未配置本地代理 — 点击自动探测或手动填写端口'
                  : egressOk
                  ? `本机代理在线 · 出口 ${proxyCheck?.ip ?? ''} (${[proxyCheck?.city, proxyCheck?.country].filter(Boolean).join(', ')}) · ${proxyCheck?.latency_ms}ms — 点击查看详情`
                  : anyPortAlive
                  ? `本机代理端口监听中 (${proxy.http_proxy || proxy.https_proxy || proxy.all_proxy}) — 点击检测出口 IP`
                  : `本机代理端口未监听 (${proxy.http_proxy || proxy.https_proxy || proxy.all_proxy}) — 点击配置代理`
              }
              className="hig-capsule h-8 px-2.5 text-[11.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer tabular"
              style={{
                color: !proxyConfigured
                  ? 'var(--hig-label-secondary)'
                  : egressOk
                  ? 'var(--hig-green)'
                  : anyPortAlive
                  ? 'var(--hig-label-primary)'
                  : 'var(--hig-orange)',
              }}
            >
              {checkingProxy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" style={{ color: 'var(--hig-blue)' }} />
              ) : (
                <span className="relative flex items-center justify-center shrink-0">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      proxyConfigured && !anyPortAlive ? 'hig-dot-attention' : ''
                    }`}
                    style={{ background: statusDotColor }}
                  />
                </span>
              )}
              <Globe className="w-3.5 h-3.5 shrink-0 opacity-85" />
              <span className="hidden 2xl:inline max-w-[130px] truncate">{pillText}</span>
            </button>
          );
        })()}

        {/* Real-Time Agent Quota & Usage Capsule */}
        <QuotaMonitorPill />

        {/* Real-Time Memory & Storage Monitor Capsule */}
        <ResourceMonitorPill
          sessionCount={sessions.length}
          onSelectSession={onSelectSession}
          onNotify={onNotify}
        />

        {/* Plain Terminal Capsule with Spring Popover */}
        <div ref={shellMenuRef} className="relative">
          <button
            onClick={() => setShellMenuOpen((v) => !v)}
            title={`打开普通终端，选择直连或携带代理 (${isMac ? '⌘T 直连 / ⌘⇧T 代理' : 'Ctrl+Shift+T'})`}
            className="hig-capsule h-8 px-2.5 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
            style={{ color: 'var(--hig-label-primary)' }}
          >
            <Terminal className="w-3.5 h-3.5 opacity-75" />
            <span className="hidden md:inline">终端</span>
            <ChevronDown
              className={`w-3 h-3 opacity-60 transition-transform duration-200 ${
                shellMenuOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {shellPresence.mounted && (
            <div
              data-state={shellPresence.state}
              className="hig-popover absolute right-0 top-10 z-50 w-60 rounded-2xl hig-sheet p-1.5 space-y-0.5"
            >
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
                className="hig-menu-item w-full px-2.5 py-2 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer"
                style={{ color: 'var(--hig-label-primary)' }}
              >
                <span className="flex items-center gap-2 text-[12px] font-medium">
                  <Terminal className="w-3.5 h-3.5 opacity-75" />
                  普通终端（直连）
                </span>
                <span className="kbd">{isMac ? '⌘T' : '⌃⇧T'}</span>
              </button>
              <button
                onClick={() => {
                  setShellMenuOpen(false);
                  onQuickNewShell(true);
                }}
                className="hig-menu-item w-full px-2.5 py-2 rounded-xl text-left flex items-center justify-between gap-2 cursor-pointer"
                style={{ color: 'var(--hig-label-primary)' }}
              >
                <span className="flex flex-col gap-0.5 min-w-0">
                  <span className="flex items-center gap-2 text-[12px] font-medium">
                    <Globe className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hig-green)' }} />
                    普通终端（携带代理）
                  </span>
                  <span
                    className="pl-5 text-[10px] sf-mono truncate"
                    style={{ color: 'var(--hig-label-tertiary)' }}
                  >
                    {proxy.http_proxy || '未配置 HTTP'}
                  </span>
                </span>
                {isMac && <span className="kbd shrink-0">⌘⇧T</span>}
              </button>
            </div>
          )}
        </div>

        {/* One-Click Fleet Capsule */}
        <button
          onClick={() => onOpenLauncher('fleet')}
          title="一键拉起整组 Agent 编队"
          className="hig-capsule h-8 px-2.5 text-[12px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
          style={{ color: 'var(--hig-label-primary)' }}
        >
          <Rocket className="w-3.5 h-3.5" style={{ color: 'var(--hig-blue)' }} />
          <span className="hidden md:inline">编队</span>
        </button>

        {/* Primary Action Capsule */}
        <button
          onClick={() => onOpenLauncher('single')}
          title={`新建 Agent 会话 (${isMac ? '⌘N' : '新建'})`}
          className="hig-primary-btn h-8 px-3 rounded-full text-[12px] font-medium text-white inline-flex items-center gap-1 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span className="hidden md:inline">新建</span>
        </button>

        {/* Embedded Browser Toggle */}
        <button
          onClick={onToggleBrowser}
          title={`内置浏览器 (${mod}⇧B)`}
          className="h-8 px-2.5 rounded-full text-[12px] inline-flex items-center gap-1.5 transition-all active:scale-[0.97] cursor-pointer tabular"
          style={{
            background: browserOpen ? 'var(--hig-blue-soft)' : 'var(--hig-glass-pill)',
            border: `1px solid ${browserOpen ? 'var(--hig-blue-border)' : 'var(--hig-hairline)'}`,
            color: browserOpen ? 'var(--hig-blue)' : 'var(--hig-label-secondary)',
          }}
        >
          <Compass className="w-3.5 h-3.5" />
          <span className="hidden xl:inline font-medium">浏览器</span>
          {browserTabCount > 0 && (
            <span
              className="px-1.5 rounded-full text-[10px] font-semibold"
              style={{
                background: browserOpen ? 'var(--hig-blue)' : 'var(--hig-surface-elevated)',
                color: browserOpen ? '#fff' : 'var(--hig-label-secondary)',
              }}
            >
              {browserTabCount}
            </span>
          )}
        </button>

        {/* Comms Inspector Toggle */}
        <button
          onClick={onToggleComms}
          title={`跨 Agent 消息检查器 (${mod}⇧M)`}
          className="h-8 px-2.5 rounded-full text-[12px] inline-flex items-center gap-1.5 transition-all active:scale-[0.97] cursor-pointer tabular"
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

        {/* Appearance Toggle */}
        <button
          onClick={onToggleTheme}
          title={theme === 'dark' ? '切换浅色外观' : '切换深色外观'}
          className="hig-capsule w-8 h-8 flex items-center justify-center cursor-pointer"
          style={{ color: 'var(--hig-label-secondary)' }}
        >
          {theme === 'dark' ? (
            <Sun className="w-3.5 h-3.5 transition-transform duration-300" />
          ) : (
            <Moon className="w-3.5 h-3.5 transition-transform duration-300" />
          )}
        </button>
      </div>
    </header>
  );
};
