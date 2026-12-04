# Herdr Plus (`herdr-plus`)

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE) [![Version](https://img.shields.io/badge/Version-0.4.0-brightgreen.svg)](CHANGELOG.md) [![Target](https://img.shields.io/badge/Herdr-Desktop_Layout_%26_Mods-6366f1.svg)](https://herdr.dev) [![Language](https://img.shields.io/badge/UI-中文_%2F_English-0ea5e9.svg)](#界面语言切换中文--english)

**简体中文** · [English](README_EN.md) · [更新日志 (Changelog)](CHANGELOG.md)

Herdr Plus 为 **Herdr Desktop (`herdr-app`)** 带来适配 Herdr 0.1.19+ 的 Sheet 布局、多 CLI 智能体协作和统一会话浏览。在集成 Git 视图中审查差异和提交，预览 GitHub 风格的 Markdown 与原生 Mermaid 图表，并通过 One-Herd P2P 组网连接多台主机。界面支持简体中文与英语实时切换。

> [!TIP]
> Herdr Plus 将独立布局 `layouts/herdr-plus.json` 和 `mods/plus-*` 与 Herdr 官方文件并列安装。按 `Ctrl+Shift+L` 可切回官方布局，按 `Ctrl+Alt+Shift+Esc` 可触发 Herdr 官方安全重置，也可使用[恢复命令](#快速开始)还原已备份的配置。

---

## 界面预览

### 新标签页与多 CLI 启动器（`plus-empty`）

从罗盘标签页打开终端或 CLI、配置协作角色，或恢复当前工作区的最近会话。

![新标签页与多 CLI 启动器](docs/previews/new-tab.png)

### 子智能体协作与自动审核（`plus-subagents`、`plus-peek`）

管理子智能体、查看审批记录，并用浮动 Peek 窗口实时查看终端输出。

![子智能体协作中心与自动审核](docs/previews/multi-agent-collab.png)

### GitHub 风格 Markdown、原生 Mermaid 与文件浏览（`plus-viewer`、`plus-files`）

在带 Git 状态的可搜索文件树旁预览 Markdown、图表与图片。

![Markdown 与 Mermaid 阅读器及文件浏览器](docs/previews/markdown-viewer.png)

### 多智能体统一对话中心（`plus-sessions`）

在同一视图查找、查看和恢复多个 CLI 的会话。

![多智能体统一对话中心](docs/previews/agent-sessions.png)

### IDE 级 Git 差异审查（`plus-diff`、`plus-changes`）

在停靠变更面板与全屏 Diff 间切换，查看词级高亮、逐块操作和审查批注。

![统一 Git 差异视图](docs/previews/git-diff.png)

### Git 多分支提交图与提交检查器（`plus-diff`）

搜索分支和提交，查看选中提交的文件清单与双栏差异。

![Git 提交图与提交检查器](docs/previews/git-graph.png)

### 中英双语命令面板（`plus-palette`）

使用中英文搜索命令，查看快捷键徽章，快速打开最近或第三方命令。

![中英双语命令面板](docs/previews/command-palette.png)

### 实时双语设置与多智能体配置（`plus-settings`）

切换语言、调整 Sheet 布局和外观，并为各角色配置 CLI 和模型。

![实时双语设置与多智能体配置](docs/previews/settings-bilingual.png)

---

## 核心特性

### 1. Herdr 0.1.19+ Sheet 布局与新标签页

- `herdr-plus.json` 与 `plus-tabs` 让当前标签页和圆角 Sheet 连成一体，标签后保留 `+` 启动入口。点击**文件**、**对话**、**协同**或 **Git** 切换右侧停靠面板。按住 Ctrl 点击**对话**、**协同**或 **Git** 可打开全屏双栏标签页。
- 在**设置 → 外观与语言 → 布局**中，将分屏间距设为关闭、4、8 或 12，设置侧栏折成窄栏或隐藏，选择字母或颜色工作区标记，设置子助手默认展开或折叠，并显示或隐藏状态栏。
- 新建项目、工作树或远程工作区时，默认进入 `plus-empty`。单智能体模式可启动终端或已安装的 CLI，多 CLI 模式可配置规划者、执行者与审核者。按 Enter 可携带可选的初始提示启动，也可直接恢复工作区内的最近会话。关闭最后一个标签页或分屏后会回到新标签页。工作区从侧栏关闭。

### 2. 多 CLI 子智能体协作与独立审核

- `plus-subagents` 支持右侧停靠面板、居中对话框（`Ctrl+Shift+A`）和全屏标签页，可绑定角色、启动子智能体、查看实时输出和审批历史，以及发送后续指令。通过 `plus-peek` 可以批准、拒绝或引导子智能体，也可将终端移入标签页或分屏。
- 新标签页、协作中心和**设置 → 多 Agent 协作**中的浮动选择器会发现本机安装的 Claude Code、Codex、Antigravity（`agy`）、OpenCode 和 Pi。可按角色选择 CLI、可用模型、推理强度及支持的运行模式。
- `plus-daemon collab` 按当前角色配置提供完整的子智能体协同闭环（`spawn|wait|read|send|close|checkpoint|brief|status|mcp`），将规划者目标、约束、决策与子体状态持久化到结构化协同账本，并在工具输出末尾附带轻量状态锚点；内置本机回环标准 MCP 服务端（`http://127.0.0.1:17502/mcp` / `plus-daemon mcp`），支持在**设置 → 多 Agent 协作**与协作中心一键快速配置到 Claude Code、Codex、Antigravity 与 OpenCode。遇到阻塞的审批请求时，`plus-daemon review` 可通过确定性快速路径或常驻审核者独立处理，让规划者继续工作；`plus-daemon models` 负责模型发现。

```mermaid
flowchart LR
    Planner["规划者"] --> Spawn["plus-daemon<br/>collab spawn"]
    Spawn --> Workers["执行者 /<br/>审核者"]
    Workers --> Gate["独立审核"]
    Gate --> Fast["快速路径"]
    Gate --> Warm["常驻审核者"]
    Fast --> Hub["plus-peek<br/>plus-subagents"]
    Warm --> Hub
```

### 3. GitHub 风格 Markdown 与原生矢量 Mermaid

- `plus-viewer`、`md-github.js` 和 `md-engine.js` 支持 GitHub 浅色与深色排版、标题锚点、提示块、折叠区、表格、任务列表、脚注、数学公式及主题媒体。按 `Ctrl+F` 在预览中搜索，按 `Ctrl+S` 保存编辑，可在预览、分栏和源码模式间切换。媒体缓存支持图片重试和灯箱缩放。
- `mermaid-svg.js` 在离线状态下将 11 类图表渲染为原生 SVG，支持浅色与深色主题、缩放及源码切换，涵盖流程图、XY 图、时序图、状态图、饼图、类图、ER 图、思维导图、时间线、甘特图和 Git 图。

### 4. 多智能体统一对话中心

- `plus-sessions` 与 `plus-daemon sessions` 索引 Claude Code、Codex、Antigravity、Pi 和 OpenCode 会话，支持 OpenCode 的 SQLite 和 JSON 存储。在停靠面板、居中弹窗或全屏标签中，按项目或全局浏览本地与远程会话。
- 收藏或重命名会话，在标签页或分屏恢复会话，在支持的 CLI 中派生分支，将上下文交给其他智能体，或导出为 Markdown。守护进程也支持强制刷新索引和删除会话。

### 5. 一体化 IDE Git 工作流

- `plus-changes` 与 `plus-diff` 提供停靠式变更列表、双栏或内联 Diff、词级高亮、逐块暂存与丢弃、审查批注，以及带文件检查器的可搜索提交图。
- `plus-worktree` 可创建独立分支工作区。`git-cache.js` 在变更、差异、文件和工作区模块之间共享 Git 状态，复用仓库扫描结果。

### 6. One-Herd 零配置多机组网

- `plus-daemon` 托管用户态 EasyTier 边车（`easytier-core --no-tun --use-smoltcp`）和 `:17501` 协议转接层。在**我的设备群**（`plus-machine-add`，`Ctrl+Shift+M`）中，可用二维码或入群口令自动发现并挂载同群主机。
- 自动重连与实时 `LAN`、`P2P`、`Relay` 延迟徽章用于查看主机连接状态。远程主机向导也支持 SSH。

### 7. 项目工作区与后台性能控制

- `plus-spaces` 与 `plus-space-new` 调用系统原生文件夹选择器，并自动扫描常用项目目录。旧工作区可根据终端的实际工作目录校准路径。
- `perf-guard.js` 统一分配后台任务配额，检查窗口可见性，并在资源紧张时延长重试间隔。会话客户端通过超时与重试机制恢复守护进程连接。

### 8. 覆盖全部 24 个模块的实时双语界面

- `i18n.js` 即时应用简体中文或英语，并将选择保存到 `plus.lang`。通过 `plus-settings` 或 `plus-palette` 切换语言。无论当前界面使用何种语言，命令面板均可用中英文搜索。

---

## 架构与模块总览

![Herdr+ Workspace Architecture](docs/architecture.svg)

| 模块 | 职责 | 主要入口 / 快捷键 |
| :--- | :--- | :--- |
| `plus-chrome` | 左侧栏标题、窄栏或隐藏切换、设置和远程入口 | 左侧栏 |
| `plus-spaces`、`plus-space-new` | 工作区标记、Git 状态、项目扫描及原生文件夹选择器 | `Ctrl+Shift+N` / 工作区 `+` |
| `plus-agents` | 智能体实时状态、置顶和子助手树 | 左侧栏 |
| `plus-tabs`、`plus-new-menu` | 与 Sheet 连体的标签栏、面板切换及行内启动器 | `Ctrl+Shift+T` / 标签后 `+` |
| `plus-empty` | 罗盘新标签页、单智能体或多 CLI 启动器及最近会话 | 新建工作区 / 新标签页 |
| `plus-pane` | 分屏路径与状态、文件浏览、分屏和缩放操作 | 分屏顶栏 |
| `plus-files` | 文件模糊搜索、Git 筛选及文件操作 | 顶栏**文件**按钮 |
| `plus-viewer` | GitHub 风格 Markdown、原生 Mermaid、图片预览与代码编辑 | 打开文件 / 在终端中 `Ctrl+点击` 文件链接 |
| `plus-sessions` | 多智能体会话、恢复、分支、接力及导出 | `Ctrl+Shift+H` / **对话** |
| `plus-subagents`、`plus-peek` | 角色绑定、子智能体终端、审批及浮动 Peek | `Ctrl+Shift+A` / **协同** |
| `plus-changes`、`plus-diff` | 停靠变更列表、全屏差异审查、逐块操作和提交图 | `Ctrl+Shift+G` 或 `Ctrl+Shift+D` / **Git** |
| `plus-palette` | 双语命令模糊搜索、最近记录与模块命令发现 | `Ctrl+Shift+P` / 状态栏 |
| `plus-settings` | 语言、外观、布局与多智能体设置 | `Ctrl+,` / 侧栏设置 |
| `plus-picker` | 快速跳转工作区、标签页与智能体 | `Ctrl+Shift+K` |
| `plus-help` | 可搜索的双语快捷键速查表 | `Ctrl+?` / `Ctrl+Shift+/` |
| `plus-menu`、`plus-confirm` | 上下文操作和忙碌进程关闭确认 | 右键菜单 / 关闭操作 |
| `plus-machine-add`、`plus-worktree` | One-Herd 组网、远程主机与 Git 工作树创建 | `Ctrl+Shift+M` / 工作区菜单 |
| `plus-status` | 主机与链路状态、分支、路径、智能体计数及语言操作 | 状态栏 / `herdr-app do plus-status.lang-*` |
| `plus-daemon` | Go 守护进程，提供 One-Herd、EasyTier 边车与 `:17501` 转接、会话索引、模型发现、配色同步启动、快速路径与常驻审核、协同账本与 MCP 服务端 | `~/.herdr/bin` |
| `src/shared/*` | `i18n.js`、`md-github.js`、`md-engine.js`、`mermaid-svg.js`、`diff-engine.js`、`git-graph.js`、`git-cache.js`、`cli-collab.js`、`collab-picker.js`、`session-client.js`、`herd-client.js`、`perf-guard.js`、`qrcode.js`、`utils.js` | 同步时复制到各模块 |

---

## 快速开始

### 环境要求

- 安装 Herdr Desktop（`herdr-app`）并至少启动一次，初始化 `~/.config/herdr-app`。Sheet 布局建议使用 Herdr 0.1.19 或更新版本。[Herdr Desktop](https://herdr.dev)
- Windows 10/11 推荐使用 PowerShell 7（`pwsh`），macOS / Linux 使用 Bash（`scripts/sync.sh`）。
- 使用 `git` 克隆仓库并启用 Git 视图。阅读器使用 `curl` 下载远程图片。可选安装 Go 1.22+，同步时将自动构建并安装 `plus-daemon`。

### 克隆仓库

```sh
git clone https://github.com/KHWLGH/herdr-plus.git
cd herdr-plus
```

### Windows

```powershell
pwsh -File scripts/sync.ps1               # 部署并执行静态检查
pwsh -File scripts/sync.ps1 -SwitchLayout # 部署并切换到 Herdr Plus 布局
pwsh -File scripts/sync.ps1 -SkipCheck    # 跳过静态检查
pwsh -File scripts/sync.ps1 -SkipDaemon   # 跳过守护进程构建
pwsh -File scripts/sync.ps1 -Restore      # 切回 main 并恢复已备份的按键配置
```

### macOS / Linux

```bash
bash scripts/sync.sh
bash scripts/sync.sh --restore
```

同步后按 `Ctrl+Shift+L` 切换到 **Herdr Plus**，或运行 `herdr-app do layout.switch --name herdr-plus`。

> [!NOTE]
> 首次同步时，脚本将已有的 `~/.config/herdr-app/keys.json` 备份到 `backups/keys.backup.json`。Windows 脚本会注册 Herdr Plus 快捷键。macOS 和 Linux 脚本会复制布局和模块，快捷键取决于现有的按键配置。

---

## 界面语言切换（中文 / English）

语言切换即时生效，并以 `plus.lang` 保存到 `shared.json`。

1. 按 `Ctrl+,`，进入**外观与语言**，选择**简体中文**或 **English**。
2. 按 `Ctrl+Shift+P` 并点击面板底部的语言切换按钮，或搜索 `language`、`english` 或 `中文`。
3. 在终端中运行以下任一命令。

   ```sh
   herdr-app do plus-status.lang-en      # 英语
   herdr-app do plus-status.lang-zh      # 简体中文
   herdr-app do plus-status.lang-toggle  # 切换语言
   ```

---

## 快捷键速查

| 快捷键 | 操作 |
| :--- | :--- |
| `Ctrl+Shift+P` | 打开双语命令面板（`plus-palette`） |
| `Ctrl+Shift+H` | 打开多智能体对话中心（`plus-sessions`） |
| `Ctrl+Shift+A` | 打开子智能体与多 CLI 协作中心（`plus-subagents`） |
| `Ctrl+Shift+M` | 打开我的设备群与远程主机（`plus-machine-add`） |
| `Ctrl+Shift+K` | 快速跳转到工作区、标签页或智能体（`plus-picker`） |
| `Ctrl+Shift+N` | 打开或新建项目工作区（`plus-space-new`） |
| `Ctrl+Shift+G` / `Ctrl+Shift+D` | 打开全屏 Git 视图（`plus-diff`） |
| `Ctrl+,` | 打开设置（`plus-settings`） |
| `Ctrl+?` / `Ctrl+Shift+/` | 打开快捷键速查（`plus-help`） |
| `Ctrl+Shift+B` | 切换左侧栏（折成窄栏或隐藏） |
| `Ctrl+Shift+T` / `Ctrl+Shift+W` | 新建标签页 / 关闭标签页并保留工作区 |
| `Ctrl+Shift+O` / `Ctrl+Shift+E` | 向右分屏 / 向下分屏 |
| `Ctrl+Shift+Z` / `Ctrl+Shift+X` | 放大或还原分屏 / 关闭分屏并保留工作区 |
| `Ctrl+Shift+L` | 循环切换布局，包括 Herdr Plus 和官方 `main` |
| `Ctrl+F` | 在 Markdown 预览中搜索（`plus-viewer`） |
| `Ctrl+S` | 保存编辑后的文件（`plus-viewer`） |
| `Ctrl+Alt+Shift+Esc` | Herdr 官方安全重置，恢复布局与按键 |

---

## 常见问题

- **工作区绑定的目录不对？** 在侧栏右键工作区，选择**一键校准全部工作区目录**，也可在命令面板中搜索该命令。它使用终端的实际工作目录校准路径。
- **图片加载失败或本地图片被修改？** 本地文件内容发生变化时会自动刷新缓存。远程图片加载失败时可点击图片上的**重试**，或通过阅读器工具栏重新加载图片。
- **子智能体一直等待审批，或规划者丢失了上下文？** 在协作面板中查看审批历史。启用自动审核后，守护进程走快速路径或请常驻审核者处理，再报告批准、拒绝或升级人工处理。可通过 Peek 手动响应。Herdr Plus 使用**协同账本 + 工具响应锚定 + 标准 MCP**保持长会话状态：规划者在阶段节点执行 `plus-daemon collab checkpoint`（或 MCP `collab_checkpoint`）持久化目标与决策，上下文压缩后执行一条 `plus-daemon collab brief`（或点击协作面板中的**重锚**）即可完整恢复。
- **Mermaid 能离线渲染吗？** 可以。在 Markdown 预览中打开含有受支持图表类型的 `mermaid` 围栏代码块，`mermaid-svg.js` 会在本地生成原生 SVG。可切换到源码查看语法，或使用灯箱放大。

---

## 开源协议与致谢

Herdr Plus 采用 Apache License 2.0 开源。[LICENSE](LICENSE) · [NOTICE](NOTICE)

感谢 Herdr Desktop 团队提供原生 GPUI 扩展平台、布局及官方参考模块。[Herdr Desktop](https://herdr.dev)
