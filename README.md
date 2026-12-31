# Agent Fleet

面向多 CLI Agent 重度开发者的原生桌面编排控制台（**Rust + Tauri v2 + portable-pty + xterm.js WebGL**），遵循 **Apple Human Interface Guidelines**，支持 **macOS（Apple Silicon / Intel）与 Windows（x64）**。

## 为什么做 Agent Fleet

- **100% 保留原生 CLI、子代理与 Harness 工程**：每个窗口都运行真实原生 PTY（`claude`、`codex`、`agy` Antigravity 或普通 Shell），不做降级封装，不改动 `~/.claude` 或原厂子代理系统。
- **用 Agent 自身原生能力互发消息（零侵入桥接）**：
  - 自动在每个会话注入轻量 Rust CLI（`fleet ls` / `fleet send` / `fleet peek` / `fleet inbox` / `fleet broadcast` / `fleet status`）与 `FLEET_*` 环境变量；
  - 启动 Claude Code 时通过临时 `--mcp-config` 增量注入原生 MCP 工具（`list_sessions`、`send_message`、`broadcast_message`、`peek_session`、`read_inbox`）；
  - 支持 **PTY 直投**（Bracketed Paste + Enter，可选 `--when-idle` 等空闲再发）与 **收件箱（Inbox）静默留言**。
- **7+ 窗口秒级定位**：
  - 按工作区分组的 Liquid Glass 悬浮侧边栏，一眼看清状态灯、CLI 色标、`@会话名`、角色、Git 分支与 1 行实时动态；
  - 自动识别权限审批提示并置顶待处理条：`⌘J` 秒跳下一个待处理会话，`⌘K` Spotlight 模糊搜索，`⌘G` 全局总览卡片视图，`⌘\` 双屏/四屏切换，`⌘1..9` 数字直达。
- **普通终端 ↔ Agent 无缝切换**：
  - `⌘T` / 顶栏「终端 ▾」一键开普通终端，终端标题栏右侧点击 **「转为 Agent ▾」** 在当前 `cd` 目录原地升级为 Claude / Codex / Agy / Gemini；
  - 按 `Ctrl+C` 或 `/exit` 退出 Agent 后直接落回交互式 Shell，窗口不关闭。
- **按需代理配置与内置出口检测（`proxyon` + `proxycheck`）**：
  - 默认直连，每次打开终端、一键拉起预设或编队时可自由选择「直连」或「携带代理」（同时注入大小写环境变量并自动保护回环地址 `NO_PROXY`）；
  - 内置 `proxycheck` 连通性与出口 IP / 地区 / ISP / 延迟检测。
- **一键拉起预设与多 Agent 编队**：支持自定义多 Agent 编队模板，一键同时拉起多个目录与不同 CLI。

## 下载与自动打包

GitHub Actions（[.github/workflows/release.yml](.github/workflows/release.yml)）已配置自动测试与跨平台打包：
- 推送到 `main`：自动跑前端 + Rust 测试，并打包 macOS (`aarch64` / `x86_64`) 与 Windows (`x86_64`) 产物上传至 Actions Artifacts；
- 推送 `v*` 标签（如 `v0.1.0`）：自动打包并发布 GitHub Release（含 macOS `.dmg` 与 Windows `.msi` / `.exe` 安装包）。

## 本地开发与构建

```bash
# 1. 安装前端依赖
npm install

# 2. 启动开发模式（自动编译 companion `fleet` sidecar）
npm run tauri:dev

# 3. 本地打包发行版
npm run tauri:build
```

## 跨 Agent 原生通信命令速查

```bash
fleet ls                                            # 列出所有活跃会话、状态、分支与目录
fleet send review-codex "帮我审查鉴权改动"             # PTY 直投给 @review-codex
fleet send review-codex "空了看下" --when-idle       # 等对方空闲再投递
fleet send backend-claude "补充单测" --mode inbox    # 静默投递到对方收件箱
fleet peek backend-claude --lines 40                # 窥视对方最近 40 行纯文本输出
fleet inbox                                         # 读取本会话收件箱
fleet broadcast "主干已更新，请注意拉取"               # 广播给当前工作区全部兄弟会话
```
