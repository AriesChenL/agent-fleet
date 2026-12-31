# Changelog

All notable changes to **Agent Fleet** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
