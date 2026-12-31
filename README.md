<p align="center">
  <img src="public/app-icon.png" width="96" height="96" alt="Agent Fleet Icon" />
</p>

# Agent Fleet

[![Build & Release](https://github.com/AriesChenL/agent-fleet/actions/workflows/release.yml/badge.svg)](https://github.com/AriesChenL/agent-fleet/actions/workflows/release.yml)
[![Latest Release](https://img.shields.io/github/v/release/AriesChenL/agent-fleet?display_name=tag)](https://github.com/AriesChenL/agent-fleet/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-lightgrey)](#下载安装)

面向多 CLI Agent 重度开发者的原生桌面编排控制台（**Rust + Tauri v2 + portable-pty + xterm.js WebGL**），遵循 **Apple Human Interface Guidelines**，支持 **macOS（Apple Silicon / Intel）与 Windows（x64）**。

---

## 核心特性

- **100% 保留原生 CLI、子代理与 Harness 工程**：每个窗口都运行真实原生 PTY（`Claude Code`、`Codex`、`Antigravity` 或 `普通 Shell`），不做降级封装，不改动 `~/.claude` 或任何原厂配置。
- **用 Agent 自身原生能力互发消息（零侵入桥接）**：
  - 自动在每个会话注入轻量 Rust CLI（`fleet ls` / `fleet send` / `fleet peek` / `fleet inbox` / `fleet broadcast` / `fleet status`）与 `FLEET_*` 环境变量；
  - 启动 Claude Code 时通过临时 `--mcp-config` 增量注入原生 MCP 工具（`list_sessions`、`send_message`、`broadcast_message`、`peek_session`、`read_inbox`）；
  - 支持 **PTY 直投**（Bracketed Paste + Enter，可选 `--when-idle` 等对方空闲再发）与 **收件箱（Inbox）静默留言**。
- **自定义分组 + 7–20+ 窗口秒级定位**：
  - 侧边栏支持自由**新建 / 重命名 / 删除分组**，支持**拖拽会话跨组整理**、分组内直接拉起 Agent / Shell、紧凑模式与 `⌘B` 折叠；
  - 自动识别权限审批提示并置顶待处理条：`⌘J` 秒跳下一个待处理会话，`⌘K` Spotlight 模糊搜索，`⌘G` 全局总览筛选视图，`⌘\` 双屏/四屏切换，`⌘1..9` 数字直达，`⌘F` 终端历史查找。
- **普通终端 ↔ Agent 无缝切换**：
  - `⌘T` / 顶栏「终端 ▾」一键开普通终端，终端标题栏右侧点击 **「转为 Agent ▾」** 在当前 `cd` 目录原地升级为 Claude Code / Codex / Antigravity；
  - 按 `Ctrl+C` 或 `/exit` 退出 Agent 后直接落回交互式 Shell，窗口不关闭。
- **按需代理配置与内置出口检测（`proxyon` + `proxycheck`）**：
  - 默认直连，每次打开终端、一键拉起预设或编队时可自由选择「直连」或「携带代理」，也可在已打开终端标题栏一键切换；
  - 自动保护回环地址 `NO_PROXY`，内置 `proxycheck` 公网出口 IP / 地区 / ISP / 延迟检测。
- **一键拉起编队 & 字体自定义**：支持多 Agent 编队模板（可新建/编辑/独立指定成员目录）、自定义预设、等宽字体/字号/行高实时预览及深/浅外观一键切换。

---

## 下载安装

前往 [GitHub Releases](https://github.com/AriesChenL/agent-fleet/releases) 下载对应平台安装包：

- **macOS (Apple Silicon / M1–M4)**：`Agent Fleet_*_aarch64.dmg`
- **macOS (Intel)**：`Agent Fleet_*_x64.dmg`
- **Windows (x64)**：`Agent Fleet_*_x64-setup.exe` 或 `Agent Fleet_*_x64_en-US.msi`

> macOS 首次打开若遇到未签名提示，执行：
> ```bash
> xattr -cr "/Applications/Agent Fleet.app"
> ```

---

## 常用快捷键

| 功能 | macOS | Windows |
| --- | --- | --- |
| Spotlight 模糊秒切 / 命令面板 | `⌘K` | `Ctrl+K` |
| 跳到下一个待处理会话 | `⌘J` | `Ctrl+Shift+J` |
| 新建普通终端（直连） | `⌘T` | `Ctrl+Shift+T` |
| 新建普通终端（携带代理） | `⌘⇧T` | 顶栏「终端 ▾」 |
| 新建 Agent 弹窗 | `⌘N` | 顶栏「新建」 |
| 在当前终端历史中查找 | `⌘F` | `Ctrl+Shift+F` |
| 展开 / 收起左侧分组栏 | `⌘B` | 顶栏左侧图标 |
| 打开 / 收起跨 Agent 消息总线 | `⌘⇧M` | `Ctrl+Shift+M` |
| 全局总览网格视图 | `⌘G` | `Ctrl+Shift+G` |
| 切换双屏并排 / 单屏聚焦 | `⌘\` | `Ctrl+\` |
| 直达第 1–9 个会话 | `⌘1`–`⌘9` | `Ctrl+1`–`Ctrl+9` |
| 放大 / 缩小 / 重置终端字号 | `⌘+` / `⌘-` / `⌘0` | `Ctrl+` / `Ctrl-` / `Ctrl+0` |

> macOS 上所有应用快捷键均严格绑定 `⌘`（Command），**绝不拦截**终端原生 `Ctrl+C / Ctrl+K / Ctrl+J / Ctrl+N / Ctrl+T`。

---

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

---

## 本地开发与构建

```bash
# 1. 安装前端依赖
npm install

# 2. 启动开发模式（自动编译 companion `fleet` sidecar）
npm run tauri:dev

# 3. 运行测试
npm run build
node scripts/prepare-sidecar.mjs
cargo test --workspace

# 4. 本地打包发行版
npm run tauri:build
```

## License

[MIT](LICENSE)
