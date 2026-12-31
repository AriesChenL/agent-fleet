# Contributing to Agent Fleet

Thank you for your interest in contributing to **Agent Fleet**!

## Architecture Overview

- `crates/fleet-core`: Shared cross-platform Rust types (sessions, messages, presets, fleet templates, proxy config).
- `crates/fleet-cli`: Lightweight companion `fleet` binary (inter-session CLI + JSON-RPC 2.0 MCP stdio server), bundled as a Tauri `externalBin` sidecar.
- `src-tauri`: Tauri v2 Rust backend (`portable-pty` session manager, localhost bearer-authenticated Axum IPC broker, zero-intrusion CLI launcher, config & `proxycheck`).
- `src`: React 19 + TypeScript + Tailwind CSS v4 + `xterm.js` WebGL UI following Apple Human Interface Guidelines.

## Local Development

### Prerequisites
- Node.js 22+
- Rust stable toolchain (`rustup`)
- macOS: Xcode Command Line Tools
- Windows: MSVC Build Tools + WebView2 Runtime

### Setup & Run

```bash
npm install
npm run tauri:dev
```

### Verification Before Opening a PR

```bash
# 1. Frontend type-check & production bundle
npm run build

# 2. Prepare sidecar & run all Rust workspace tests
node scripts/prepare-sidecar.mjs
cargo test --workspace
```

## Guidelines
- Preserve **100% native CLI fidelity** — never wrap, replace, or degrade native agent subagent harnesses (`claude`, `codex`, `agy`).
- Keep changes **cross-platform** across macOS and Windows (`portable-pty` / ConPTY, path separators, shell quoting).
- Use CSS theme tokens in `src/index.css` so both Dark and Light modes maintain WCAG AA contrast.
- Follow conventional commits (`feat:`, `fix:`, `chore:`, `docs:`).
