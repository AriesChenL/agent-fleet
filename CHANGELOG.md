# Changelog

All notable changes to **Agent Fleet** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.2] - 2027-01-02

### Added
- **Custom Control-Center System Tray Flyout**: Replaced the legacy native OS tray popup menu with a frameless, transparent, theme-synced Apple HIG / Windows 11 flyout card (`TrayPopover`) lazily initialized on first tray right-click (Windows) or click (macOS), featuring:
  - Live session counter, 1-click refresh, and quick Settings shortcut;
  - 2-column Bento cards for real-time network Rx/Tx throughput and private working-set memory (`Rust 内核` / `WebView` / `Agent`);
  - Interactive proxy egress & latency status bar;
  - Official brand-icon Agent Usage rows (**Antigravity**, **Codex**, **Claude Code**) with color-coded quota progress bars;
  - Smart multi-monitor / high-DPI positioning with auto-fit height and auto-dismiss on blur or `Esc`.

### Fixed
- Prevented stacking duplicate `─── 已恢复上次会话记录 ───` divider lines in terminal replay buffers across repeated app restarts.

## [0.3.1] - 2027-01-01

### Performance & Memory Optimization
- **Eliminated Heavy WebGL2 GPU Context Overhead**: Switched `xterm.js` to its crisp native DOM renderer (with rAF write coalescing + 2,500-line scrollback cap), freeing ~100+ MB of Chromium GPU process RAM/VRAM and improving Windows fractional-DPI text sharpness.
- **Removed Full-Viewport `backdrop-filter: blur(28px)` on Persistent Panels**: Replaced GPU-expensive multi-pass blur render targets on `.hig-glass` desktop panes with clean elevated surfaces, saving ~40–70 MB of WebView2 GPU compositor memory.
- **On-Demand Lazy Font Loading**: Loaded only `JetBrains Mono` upfront and dynamically loaded the other 11 bundled developer font packs on demand (cutting initial CSS bundle by 57%).
- **Lean Windows WebView2 Flags & Tray Working-Set Trim**: Disabled non-essential Edge background services (`msWebOOUI`, `msPdfOOUI`, `msSmartScreenProtection`, `Translate`, component updater) and trimmed cold working-set pages via `K32EmptyWorkingSet` on minimize-to-tray and cleanup.
- **Accurate Windows Task-Manager Memory Reporting & Breakdown**: Upgraded Windows process memory reading from `WorkingSetSize` (which 6x double-counted the shared ~105 MB `msedge.dll` across WebView2 child processes) to `PROCESS_MEMORY_COUNTERS_EX2.PrivateWorkingSetSize` and separated **Rust 内核**, **WebView**, and **Agent 进程** in `ResourceMonitorPill`.

### Fixed
- **Sidebar Sort Popover Left-Edge Clipping**: Anchored the dual-dimension sort popover to the full width of the Sidebar top bar (`left-2.5 right-2.5`) and constrained the per-group `+` menu width (`w-[min(192px,100%)]`) so popovers never clip off the left edge at any Sidebar width.

## [0.3.0] - 2027-01-01

### Added
- **Unified Draggable & 8-Way Resizable Settings Center (`⌘,` / `Ctrl+,`)**: Consolidated general/storage settings, default Windows/macOS shell, developer typography, Agent presets, and proxy configuration into one solid elevated modal with spring-gliding left navigation, free title-bar dragging, 8-direction edge/corner resizing, container-query responsive layout, and persisted geometry.
- **12 Bundled Offline Developer Coding Fonts**: Embedded `JetBrains Mono`, `Maple Mono`, `Geist Mono`, `Fira Code`, `Cascadia Code`, `IBM Plex Mono`, `Source Code Pro`, `Victor Mono`, `Inconsolata`, `Roboto Mono`, `Ubuntu Mono`, and `Space Mono` directly in the app bundle with crisp CJK fallback (`Microsoft YaHei UI` / `PingFang SC`), a visual live-preview comparison gallery, 1-click instant apply, and automatic `xterm.js` WebGL texture-atlas refresh.
- **Official Brand Vector Icons**: Added crisp theme-adaptive official SVG marks for **Claude Code** (Anthropic terracotta starburst), **Codex** (OpenAI monochrome knot), and **Antigravity** (Google Blue arch gradient) across Sidebar, TerminalPane, Stage, LaunchModal, SettingsModal, Quota/Memory pills, CommandPalette, and MessageDrawer.
- **System Tray Resident Mode & Live Telemetry**: Clicking window close (`×`) minimizes to the system tray (Windows) / menu bar & Dock (macOS) while keeping live CLI agents running; tray context menu displays live session count, real-time OS network Rx/Tx throughput, process-tree RSS memory, proxy status, and Agent usage/quota. Upgraded Windows `.ico` to full-bleed 96% fill while preserving macOS `icon.icns`.
- **Single Shared Multi-Tab Embedded Browser & Agent Visual Overlay**: Streamlined the right-side browser panel into a shared multi-tab persistent browser with smooth 300ms slide animations, Orca-style Shadow-DOM visual cursor/click ripple/element highlight/typing bubble telemetry, and configurable browser data directory with automatic safe storage migration.
- **Best-Practice 3-Panel Split Dividers**: Added tactile hover/drag resizers between Sidebar, Stage, and Browser with mutual clamping, live pixel feedback, double-click reset, and `localStorage` persistence.
- **Native Per-CLI Conversation Resume**: Preserves exact proxy status, CWD, env, and communication bridge on resume/relaunch, automatically invoking native continuation flags (`claude --resume/--continue`, `codex resume <id>/--last`, `agy --resume/--continue`) with PowerShell `.cmd` resolution on Windows.
- **Dual-Dimension Sidebar Sorting with Nested FLIP Animations**: Independent 2-mode (`最后活跃` / `创建倒序`) sorting for both outer workspace folders and inner sessions with parent-compensated GPU FLIP transitions.
- **Custom Upward Popover Menus in MessageDrawer**: Replaced native `<select>` dropdowns (`From`, `* 广播全部`, `PTY / 收件箱`) with styled Apple-HIG popovers displaying Agent icons, workspace tags, online counts, and delivery descriptions.
- **Window Hide & Drawer Motion Polish**: Closing a terminal pane hides it cleanly with tuck-left animation without deleting the background session; solid opaque modals over deeply blurred scrims.

### Fixed
- Fixed Windows WebView2 drag-and-drop across workspace groups by replacing HTML5 DnD with pointer-events drag & hit-testing (`document.elementsFromPoint`).
- Fixed Windows default shell selection strictly to PowerShell and CMD and ensured newly created shells honor the saved default shell immediately.
- Fixed TopBar Quota and Memory monitor popovers being clipped by the native right-side browser WebView by anchoring them in the left leading status cluster.
- Simplified session status display strictly to `运行中` / `已停止` to eliminate false-positive input-confirmation badges.
- Fixed `xterm.js` terminal theme synchronization on cold start, light/dark toggle, and Vite HMR (`MutationObserver` + WebGL texture atlas refresh + `.xterm-viewport` background override).
- Fixed Windows fractional-DPI 1px bottom-border clipping on the last selected Sidebar session card.

## [0.2.7] - 2026-12-31

### Added
- Live Agent quota & token usage monitor (`QuotaMonitorPill`) for Antigravity, Codex, and Claude Code.
- 8-way perimeter frameless window resize handles and drag permissions.
- Auto-targeting active/newly-created workspace group for new agents & shells.

## [0.2.6] - 2026-12-31

### Fixed
- Suppressed flashing Windows console windows (`CREATE_NO_WINDOW`), synchronized native titlebar theme, and tuned default window size.

## [0.2.4] - 2026-12-31

### Fixed
- Fixed Windows-only Rust borrow-after-move error in `detect_os_system_proxy` (`src-tauri/src/config.rs`) and added cross-platform unit test `windows_reg_proxy_parser_extracts_ports`.

## [0.2.3] - 2026-12-31

### Added
- **Workspace & Terminal Scrollback Snapshot Restore**: Automatically saves open sessions, workspace groups, split layout, last 128 KiB colored ANSI terminal output per pane, and recent inter-agent messages to `~/.agent-fleet/workspace-state.json` every 25s and on quit; reopens instantly (<200ms) without spawning heavy processes simultaneously.
- **In-Place Seamless Session Resume**: Resume any restored/exited pane directly on its original `session_id` (preserving scrollback, sidebar position, group, `cwd`, and proxy config), with one-click **「续接上次对话 (`--continue`)」** for Claude Code and **「全部恢复」** in the sidebar.
- **macOS Native Close-to-Hide & Dock Reopen**: Clicking the red close button hides the window while keeping all live CLI agents running uninterrupted; clicking the Dock icon brings the window back instantly; `⌘Q` saves snapshots and exits cleanly.

### Fixed
- Fixed `cli_session_drops_into_interactive_shell_after_ctrl_c` test in clean CI environments without pre-set proxy defaults.

## [0.2.2] - 2026-12-31

### Added
- **Light-Mode Apple Liquid Glass App Icon**: Designed a first-party macOS Squircle & Windows `.ico` emblem featuring a sapphire-cyan terminal chevron (`>_`) flanked by emerald and amber-gold translucent wingmen.
- **Real-Time Memory & Storage Resource Monitor**: Added a TopBar monitor pill + Control-Center popover showing real OS RSS memory breakdown (app + per-session agent process trees + internal buffers), disk storage footprint (`Agent Fleet.app`, `~/.agent-fleet`, temp MCP configs), and one-click scrollback & stale cache cleanup.
- **Editable Quick-Launch Presets with Per-Preset Proxy Defaults**: Every preset in Settings now supports 1-click `直连 / 带代理` toggling and full inline editing (CLI kind, label, command, args, default directory, proxy, comms bridge), synced across Sidebar, Group `+` menus, Welcome Stage, Spotlight, and New Session modal.
- **Full `fleet` CLI & MCP Orchestration Suite**: Added `fleet spawn`, `close`, `relaunch`, `promote`, `move`, `rename`, `focus`, `wait`, `group ls|create|rename|delete`, `fleets`, `launch-fleet`, `presets`, `proxy status|check|on|off`, `stats`, and 8 new MCP tools (`spawn_session`, `close_session`, `move_session`, `rename_session`, `focus_session`, `wait_session`, `manage_groups`, `launch_fleet`) with live desktop UI sync.
- **Cross-Platform Local Proxy Auto-Detection & Client Presets**: Replaced hardcoded default proxy ports with OS system proxy detection (`scutil --proxy` on macOS, Windows Internet Settings registry, shell env, and common local client port probing for Clash / Clash Verge / Surge / V2Ray / Shadowsocks / Sing-box) plus 1-click client templates in Proxy Settings.

### Fixed
- Eliminated TopBar brand/search capsule overlap across narrow & medium window widths and guarded header/card truncation across `TerminalPane`, `Stage`, and `Sidebar`.
- Removed redundant default `role` tags across sidebar rows, inline rename, pane headers, overview cards, and launch forms.

## [0.2.1] - 2026-12-31

### Added
- **Real-Time Proxy Health & Egress Awareness**: 4-second local TCP heartbeat probe for HTTP & SOCKS5 proxy ports (zero external traffic), automatic egress IP check on online transition, live manual `proxyon`/`proxyoff` sensing, and an Apple HIG Control-Center-style proxy inspector popover in each terminal pane header.
- **Double-Click Inline Rename**: Double-click any sidebar session or workspace group to rename inline; clicking anywhere outside auto-saves and exits edit mode.

### Performance & Long-Running Stability
- **Rust Backend Leak & Throughput Overhaul**:
  - Added 10 ms / 32 KiB bounded PTY output coalescing (`sync_channel(64)`) to prevent IPC event storms under 10–20+ streaming agents;
  - Fixed Unix process-group termination (`killpg` + async child reaper) and immediate master/writer FD release on close & natural exit, eliminating orphaned sub-agents, `<defunct>` zombies, leaked reader threads, and ghost session resurrection;
  - Capped per-session `MessageBroker.inboxes` (200 msgs) and evicted them on session close;
  - Eliminated idle watchdog scanning churn and moved `.git` branch refreshes & heavy Tauri commands (`write_pty`, `spawn_session`, `get_session_replay`, `close_session`, `save_config`, etc.) off the UI thread.
- **xterm.js WebGL & Long-Context Scrolling Overhaul**:
  - Added explicit `detach()` lifecycle releasing `WebglAddon` + `WEBGL_lose_context` when terminals leave the DOM, capping active WebGL contexts to visible panes (≤ 4) even with 20–50+ open sessions;
  - Added rAF write coalescing for visible terminals and byte-capped background buffering (zero background main-thread VT parsing overhead + zombie resurrection guard);
  - Preserved exact scroll position across tab/layout switches (fixing WKWebView `scrollTop = 0` jump-to-top);
  - Removed `backdrop-filter: blur(40px)` from in-terminal search & "Scroll to Bottom" overlays over live WebGL canvases, deduplicated scroll notifications, deduplicated `SIGWINCH` resizes, and added debounced incremental search (`fastScrollModifier: 'shift'`).
- **React & GPU Compositing**:
  - Batched preview-only `session-update` events (200 ms), gated closed `MessageDrawer` / `CommandPalette` work, stabilized `useShortcuts` & sidebar edit listeners, fixed StrictMode async `listen()` race, and replaced non-composited `box-shadow` dot animations with GPU-composited opacity/transform pulses.

### Fixed
- Eliminated sidebar group header hover layout bounce and rounded-corner shadow square clipping in Light & Dark modes.
- Moved CI `test` job to `ubuntu-latest` and consolidated macOS arm64 + x64 packaging into a single macOS runner job so GitHub Releases reliably build and upload `.dmg`, `.exe`, and `.msi` installers without runner queue timeouts.

## [0.2.0] - 2026-12-31

### Added
- **Apple HIG Visual & Spring Motion System**: Ambient depth backdrop behind Liquid Glass surfaces, smooth enter/exit spring animations (`usePresence`), gliding segmented controls (`HigSegmentedControl`), true GPU toggle switches (`HigSwitch`), smooth collapsible sidebar (`⌘B`) & inspector drawer, breathing status halos, and `prefers-reduced-motion` support.
- **Custom Workspace Groups**: Create, rename, and delete persistent groups in the sidebar; drag-and-drop sessions across groups; launch Claude Code / Codex / Antigravity / Shell directly inside any group.
- **In-Terminal Search & Scroll Navigation**: Wired `@xterm/addon-search` (`⌘F` / `Ctrl+Shift+F`) with floating Liquid Glass search bar and a "Scroll to Bottom" pill.
- **Terminal Font & Typography Settings**: Monospace font presets (`SF Mono`, `JetBrains Mono`, `Maple Mono`, `Fira Code`, `MesloLGS NF`, `Menlo`, `Cascadia Code`), custom `font-family`, font size & line-height sliders, live terminal preview, and `⌘+` / `⌘-` / `⌘0` zoom shortcuts.
- **Power-User Ergonomics**:
  - Container-query (`@container`) responsive pane headers for narrow Split 2x / Grid 2x2 panes;
  - Click-to-copy `@session-name`, clickable in-session `Proxy / Direct` toggle, safe two-step close/relaunch confirmation on running sessions, and "Reset badge to Shell" option;
  - Overview Grid status filter pills, priority sorting for attention sessions, and "Pin to Split" card action;
  - Fleet Template editing, per-member directory picker, and custom Quick-Launch Preset management;
  - Inter-agent MessageDrawer quick-reply, message copy, live `@session` delegation chips, and Send-As identity selector.

### Fixed
- Isolated macOS shortcuts strictly to `⌘` (Command) so native terminal `Ctrl+K / Ctrl+J / Ctrl+N / Ctrl+G / Ctrl+T / Ctrl+\` are never hijacked.
- Resolved `broker.rs` live sender name lookup after session renames and deduplicated session names on rename.
- Fixed `MessageDrawer` stale target state when a session closes or is renamed, and guarded clicks on closed sessions.
- Fixed `relaunchSession` state race, split slot replacement spatial stability, and `CommandPalette` keyboard `scrollIntoView`.
- Streamlined default CLI lineup to **Claude Code**, **Codex**, **Antigravity (`agy`)**, and **Shell**.
- Replaced `tauri-action` pnpm auto-detection failure in GitHub Actions with reliable multi-platform `npx tauri build` + `gh release create`.

## [0.1.0] - 2026-12-30

### Added
- Initial Rust + Tauri v2 + `portable-pty` + `xterm.js` WebGL native multi-CLI workbench for macOS & Windows.
- Companion `fleet` Rust CLI & MCP stdio server (`list_sessions`, `send_message`, `broadcast_message`, `peek_session`, `read_inbox`).
- Interactive shell wrapper so `Ctrl+C` / `/exit` drops cleanly back into a normal terminal, plus in-place Shell → Agent promotion.
- Opt-in per-session proxy injection & built-in `proxycheck` egress IP tester.
