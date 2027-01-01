<p align="center">
  <img src="public/app-icon.png" width="96" height="96" alt="Agent Fleet Icon" />
</p>

<h1 align="center">Agent Fleet</h1>

<p align="center">
  <strong>面向多 CLI Agent 重度开发者的跨平台原生桌面编排控制台</strong><br/>
  Rust · Tauri v2 · portable-pty · xterm.js WebGL · React 19
</p>

<p align="center">
  <a href="https://github.com/AriesChenL/agent-fleet/actions/workflows/release.yml"><img src="https://github.com/AriesChenL/agent-fleet/actions/workflows/release.yml/badge.svg" alt="Build & Release" /></a>
  <a href="https://github.com/AriesChenL/agent-fleet/releases"><img src="https://img.shields.io/github/v/release/AriesChenL/agent-fleet?display_name=tag" alt="Latest Release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <a href="#下载安装"><img src="https://img.shields.io/badge/Platform-macOS%20%7C%20Windows-lightgrey" alt="Platform: macOS | Windows" /></a>
</p>

<p align="center">
  <a href="#核心特性">核心特性</a> ·
  <a href="#下载安装">下载安装</a> ·
  <a href="#常用快捷键">快捷键</a> ·
  <a href="#跨-agent-原生通信命令速查">原生通信 CLI</a> ·
  <a href="#项目架构">项目架构</a> ·
  <a href="#本地开发与构建">本地开发</a>
</p>

---

**Agent Fleet** 专为同时驾驭多个 CLI AI Agent（**Claude Code**、**Codex**、**Antigravity**）的开发者打造。它不替换、不降级原厂 CLI，而是通过真实原生 PTY + 零侵入通信桥 + 内置共享浏览器 + 系统托盘监控，把所有并行 Agent 统一收拢在一个遵循 **Apple Human Interface Guidelines** 的高性能桌面工作台里。

## 核心特性

### 1. 100% 保留原生 CLI、子代理与 Harness 工程
- 专注 **Claude Code**、**Codex**、**Antigravity (`agy`)** 与本机 **Shell**，内置三家官方矢量图标，所有会话均运行在真实原生 PTY 中，不改写 `~/.claude` 或任何原厂配置。
- **Windows / macOS 原生终端适配**：Windows 下专注精选本机 **PowerShell / CMD**，在统一设置中切换默认终端立即生效；macOS 支持 `zsh / bash`。
- **普通终端 ↔ Agent 原地切换**：任意 Shell 可在当前目录原地升级为 Claude Code / Codex / Antigravity；按 `Ctrl+C` 或 `/exit` 退出后自动落回交互式 Shell，保留工作目录、环境变量与通信桥。

### 2. 无损收起窗口 + 各 CLI 原生对话续接
- **收起窗口不误删会话**：点击终端右上角关闭按钮仅收起窗口（平滑退场动画），Agent 继续在后台运行并保留完整终端输出；随时点击左侧列表重新唤出。
- **原生对话续接与代理环境保持**：停止或重启应用恢复快照后，点击「续接上次对话」会自动按各平台调用原生恢复命令（Claude Code `--resume/--continue`、Codex `resume <id>/--last`、Antigravity `--resume/--continue`），并严格保持先前的代理开关、目录与环境变量。

### 3. 内置共享多标签浏览器 + Agent 可视化操控
- **单浏览器多标签共享状态**：应用内嵌共享多标签原生浏览器（支持平滑抽屉动画与拖拽调宽），所有标签页与所有 Agent 共享持久化的登录态与 Cookie，一次登录永久复用。
- **Agent 操作可视化反馈**：Agent 操作内置浏览器时实时呈现光标轨迹、点击波纹、目标元素高亮与输入气泡（密码字段自动脱敏）。
- **数据目录可控与自动迁移**：在 **设置 → 通用与存储** 中可随时查看内置浏览器存储体积、打开目录或更改存放路径，切换路径时自动安全迁移登录态与 Cookie 数据。

### 4. 三栏可拖拽布局、双维度排序与统一设置中心
- **三栏自由调宽**：左侧会话栏、中间终端舞台、右侧内置浏览器之间提供细腻的拖拽分割线（悬停/拖拽抓手反馈、实时像素提示、双击恢复默认宽度、自动记住布局）。
- **双维度分组整理 + FLIP 平滑排序动画**：支持自由新建/重命名/删除分组、跨组拖拽整理；排序拆分为 **文件夹排序（外层分组）** 与 **会话排序（文件夹内）** 两个维度，均支持「最后活跃 / 创建倒序」并附带 GPU FLIP 位移动画。
- **统一设置中心（可拖动 + 8 向缩放）**：通过 `⌘,` / `Ctrl+,` 一键唤出，支持自由拖动位置与四边四角缩放大小（双击标题栏居中还原），集中管理外观主题、默认启动目录、浏览器数据位置、默认终端、Agent 预设与网络代理。
- **12 款离线内置开发者编程字体**：内置 `JetBrains Mono`、`Maple Mono`、`Geist Mono`、`Fira Code`、`Cascadia Code`、`IBM Plex Mono`、`Source Code Pro`、`Victor Mono`、`Inconsolata`、`Roboto Mono`、`Ubuntu Mono`、`Space Mono`（离线即用、中英混排自动回退清晰中文字体、可视化对比画廊点击即刻刷新 WebGL 终端）。

### 5. 跨 Agent 零侵入消息总线 & 系统托盘实时监控
- **原生能力互发消息**：自动注入轻量 Rust CLI（`fleet`）与环境变量，启动 Claude Code 时额外通过临时 `--mcp-config` 注入原生 MCP 工具；右侧消息总线支持自定义弹出菜单，一键 **广播全部**、定向 `@会话`、切换 **PTY 直投 / 收件箱静默留言** 与等空闲再投。
- **系统托盘驻留与实时遥测**：点击窗口关闭按钮最小化至系统托盘（Windows）/ 菜单栏与 Dock（macOS），托盘右键实时显示 **会话数、实时上下行网速、进程树内存占用、代理在线状态与 Claude Code / Codex / Antigravity 用量额度**；顶栏同样提供实时额度与内存/磁盘分析浮层。
- **按需代理与出口检测**：默认直连，支持自动识别系统/本地代理客户端（Clash / Clash Verge / Surge / V2Ray / Sing-box 等），自动保护回环地址 `NO_PROXY`，内置 `proxycheck` 公网出口 IP、地区与延迟检测。

---

## 下载安装

前往 [GitHub Releases](https://github.com/AriesChenL/agent-fleet/releases) 下载对应平台最新安装包：

| 平台 | 安装包 |
| --- | --- |
| **macOS (Apple Silicon / M1–M4)** | `Agent Fleet_*_aarch64.dmg` |
| **macOS (Intel)** | `Agent Fleet_*_x64.dmg` |
| **Windows (x64)** | `Agent Fleet_*_x64-setup.exe` 或 `Agent Fleet_*_x64_en-US.msi` |

> **macOS 首次打开提示**：由于目前发行包未进行 Apple 公证签名，若系统提示无法打开，请执行：
> ```bash
> xattr -cr "/Applications/Agent Fleet.app"
> ```

---

## 常用快捷键

| 功能 | macOS | Windows |
| --- | --- | --- |
| Spotlight 模糊秒切 / 命令面板 | `⌘K` | `Ctrl+K` |
| 打开统一设置中心 | `⌘,` | `Ctrl+,` |
| 新建 Agent / 编队弹窗 | `⌘N` | 顶栏「新建」 |
| 新建默认终端（直连） | `⌘T` | `Ctrl+Shift+T` |
| 在当前终端历史中查找 | `⌘F` | `Ctrl+Shift+F` |
| 展开 / 收起左侧会话栏 | `⌘B` | 顶栏左侧图标 |
| 打开 / 收起跨 Agent 消息总线 | `⌘⇧M` | `Ctrl+Shift+M` |
| 全局总览网格视图 | `⌘G` | `Ctrl+Shift+G` |
| 切换双屏并排 / 单屏聚焦 | `⌘\` | `Ctrl+\` |
| 直达第 1–9 个会话 | `⌘1`–`⌘9` | `Ctrl+1`–`Ctrl+9` |
| 放大 / 缩小 / 重置终端字号 | `⌘+` / `⌘-` / `⌘0` | `Ctrl+` / `Ctrl-` / `Ctrl+0` |

> macOS 上所有应用快捷键严格绑定 `⌘`（Command），**绝不拦截**终端原生 `Ctrl+C / Ctrl+K / Ctrl+J / Ctrl+N / Ctrl+T`。

---

## 跨 Agent 原生通信命令速查

```bash
fleet ls [--group 后端]                             # 列出活跃会话、状态、分支与目录
fleet spawn codex --name review --group 后端 --proxy # 拉起新 Agent 并指定分组与代理
fleet send review-codex "帮我审查鉴权改动"             # PTY 直投给 @review-codex
fleet send review-codex "空了看下" --when-idle       # 等对方空闲再投递
fleet send backend-claude "补充单测" --mode inbox    # 静默投递到对方收件箱
fleet peek backend-claude --lines 40                # 窥视对方最近 40 行纯文本输出
fleet wait review-codex --timeout 120               # 等待对方会话完成当前轮次
fleet inbox                                         # 读取本会话收件箱
fleet broadcast "主干已更新，请注意拉取"               # 广播给全部在线会话
```

---

## 项目架构

```text
agent-fleet/
├── crates/
│   ├── fleet-core/       # 跨平台共享数据结构（会话、消息、预设、配置、额度与资源指标）
│   └── fleet-cli/        # 轻量伴生 `fleet` CLI 与 JSON-RPC 2.0 MCP stdio 服务端（Tauri sidecar）
├── src-tauri/            # Tauri v2 Rust 后端（PTY 管理、Axum IPC 总线、内置浏览器、系统托盘、代理与遥测）
├── src/                  # React 19 + TypeScript + Tailwind v4 + xterm.js WebGL 桌面界面
└── .github/workflows/    # GitHub Actions 跨平台自动测试与 macOS / Windows 发行包构建
```

---

## 本地开发与构建

### 环境要求
- **Node.js 22+**（支持 `npm` / `pnpm`）
- **Rust stable**（`rustup`）
- **macOS**：Xcode Command Line Tools
- **Windows**：Visual Studio C++ Build Tools + WebView2 Runtime

### 运行与构建

```bash
# 1. 安装依赖
pnpm install   # 或 npm install

# 2. 启动本地开发模式（自动编译 companion `fleet` sidecar）
pnpm run tauri:dev

# 3. 类型检查、前端构建与 Rust 工作区测试
pnpm run build
node scripts/prepare-sidecar.mjs
cargo test --workspace

# 4. 构建本地发行版安装包
pnpm run tauri:build
```

---

## 参与贡献与安全

- 欢迎阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 提交 Issue 或 Pull Request
- 安全相关问题请参阅 [SECURITY.md](SECURITY.md)
- 完整版本变更记录见 [CHANGELOG.md](CHANGELOG.md)

## License

本项目基于 [MIT License](LICENSE) 开源。
