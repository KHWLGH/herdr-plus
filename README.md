# Herdr Plus (`herdr-plus`)

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE) [![Version](https://img.shields.io/badge/Version-0.3.0-brightgreen.svg)](CHANGELOG.md) [![Target](https://img.shields.io/badge/Herdr-Desktop_Layout_%26_Mods-6366f1.svg)](https://herdr.dev) [![Language](https://img.shields.io/badge/UI-中文_%2F_English-0ea5e9.svg)](#界面语言切换中文--english)

**简体中文** · [English](README_EN.md) · [更新日志 (Changelog)](CHANGELOG.md)

面向 **Herdr Desktop (`herdr-app`)** 的非侵入式 IDE 级交互增强套件。参考 Codex App、Antigravity 与现代 IDE 的工作流，围绕多 Agent 协作、Windows 工作区路径绑定、浏览器式标签页、GitHub 风格图文阅读器、IDE 级 Git 差异/提交树审查、双语命令面板与即时中英切换打造一体化的终端开发体验。

> [!TIP]
> **完全非侵入设计**：所有模块均部署在独立布局 `layouts/herdr-plus.json` 与 `mods/plus-*` 下，绝不覆盖 Herdr 官方内置布局或模块。随时可按 `Ctrl+Shift+L` 切回原版，按 `Ctrl+Alt+Shift+Esc` 安全重置，或运行 `sync.ps1 -Restore` 一键还原。

---

## 界面预览

### GitHub 风格 Markdown / 图片预览与文件树 (`plus-viewer` & `plus-files`)

内置文件树模糊搜索、Git 变更角标、`.gitignore` 识别与主区阅读器：支持 GFM 表格、GitHub Alerts、语法高亮代码块、文档大纲、代码直接编辑保存 (`Ctrl+S`)，以及本地/远程图片缓存加速、SVG 矢量渲染、徽章行排版与原图灯箱查看。

![Markdown Viewer & File Explorer](docs/previews/markdown-viewer.png)

### 统一 IDE 级 Git 差异审查 (`plus-diff` & `plus-changes`)

支持右侧停靠面板与全屏双栏/内联视图一键互切，提供词级行内高亮、单块（Hunk）局部暂存与丢弃、暂存区/工作区分离提交、行内审查批注与一键发送给当前 Agent。

![Unified Git Diff View](docs/previews/git-diff.png)

### 多分支 Git 提交树与提交详情检查 (`plus-diff` Graph)

内置可视化提交图（Git Graph）、全部分支/当前分支切换、按提交信息/作者/分支/SHA 模糊筛选，以及底部联动的提交文件清单与双栏 Diff 检查器。

![Git Commit Graph & Inspector](docs/previews/git-graph.png)

### 中英双语命令面板 (`plus-palette`)

按 `Ctrl+Shift+P` 或点击底部状态栏呼出，支持**中英文混合模糊搜索**（中文界面下输入英文命令同样可命中）、最近使用排序、快捷键徽章提示、第三方 Mod `palette` 自动发现，以及底部一键切换中英文界面。

![Bilingual Command Palette](docs/previews/command-palette.png)

### 实时中英双语设置中心 (`plus-settings`)

按 `Ctrl+,` 或点击左下角「设置」打开：支持**免重启实时切换简体中文 / English**，涵盖布局预览切换、浅/深色独立主题、全局缩放、终端字体与连字、远程 SSH 主机管理、通知提示音、更新检查与匿名统计明细查看。

![Bilingual Settings Center](docs/previews/settings-bilingual.png)

---

## 核心特性

- **项目级工作区管理 (`plus-spaces` & `plus-space-new`)**
  - 点击 `+` 或按 `Ctrl+Shift+N` 打开项目选择器，支持调起系统原生文件夹选择器、自动扫描常用代码目录，并可选择默认终端或 Claude Code / Codex / Antigravity 一步启动。
  - 修复 Windows 下 `~` 与工作区绑定目录错位问题，支持右键「一键校准全部工作区目录」。
- **浏览器式标签栏与防误触保护 (`plus-tabs`, `plus-new-menu`, `plus-confirm`)**
  - `+` 按钮紧跟在标签正后方，点击就近弹出精简新建菜单，支持按数字键 `1-9` 秒启 Agent。
  - 支持标签 Pin 固定、中键/悬停关闭、以及关闭运行中 Agent 标签/分屏时的二次防误触确认。
- **高性能 Markdown 与图文阅读器 (`plus-viewer` & `md-engine`)**
  - 解决本地图片写入缓存失效及远程图片加载缓慢问题：采用内存 + 磁盘双层缓存、SVG 原生直写、`fetch`/`curl` 并发下载与魔数格式识别（兼容无后缀链接与 `shields.io` 徽章）。
  - 支持链接图、横向徽章行、多行 HTML `<img>`、Data URI、失败重试按钮、点击灯箱放大、源码/分栏/预览三模式切换，以及终端 `Ctrl+点击` 文件路径直达。
- **一体化 Git 工作流 (`plus-changes`, `plus-diff`, `plus-worktree`)**
  - 顶栏精简为 `文件 · Git` 双入口，右侧停靠 Git 栏与全屏 Git 视图无缝切换。
  - 与文件树、文档预览器深度打通：文件树展示目录变更角标，右键文件可直接查看历史/对比/暂存/丢弃，文档顶栏展示当前文件 Git 状态与最近一次提交。
  - 内置 Git Worktree 对话框，方便为多分支并行创建独立工作区。
- **多智能体统一对话管理中心 (`plus-sessions` & `plus-daemon sessions`)**
  - 原生适配 **Claude Code**、**Codex**、**Antigravity (`agy`)**、**Pi (`pi-coding-agent`)** 与 **OpenCode**（含 SQLite `opencode.db` 与 JSON 存储双引擎；即便本机暂未安装 Pi / OpenCode CLI 仍可浏览、搜索、导出与接力）。
  - 支持在右侧停靠栏、居中大弹窗 (`Ctrl+Shift+H`) 与全屏双栏标签页三种形态间一键切换；提供按当前目录/全部项目筛选、跨远端主机读取、收藏置顶、修改备注、一键恢复对话、右侧分屏恢复、无损分支派生 (`--fork-session` / `fork`)、**跨智能体上下文接力 (Handoff)** 以及导出为 Markdown 阅读。
- **One-Herd 多机无感互联与自愈重连 (`plus-daemon` & `plus-machine-add`)**
  - **零外部 VPS · 零虚拟网卡驱动 · 零 OpenSSH 繁琐配置**：内置 Go 守护进程 `plus-daemon` 非特权托管用户态 `easytier-core --no-tun --use-smoltcp`，基于 Ed25519 群根证书与 BLAKE2b 确定性 `10.144.x.y` 虚拟 IP，本地纯矢量生成入群二维码/离线口令，一码入群即可自动发现群内全部主机。
  - 联合巡检 `PeerCenter` 三表拓扑与 `:17501` 零 Shell 白名单协议垫片，跨 Windows / macOS / Linux 自动执行幂等 `hc machine add --via`，内置六态防抖状态机、断线绝不误删保护与 `< 2s` 唤醒助推重连，并在状态栏与工作区栏实时展示 `LAN` / `P2P` / `Relay` 链路及 RTT 毫秒延迟。
- **全界面中英双语与即时切换 (`i18n.js` & `plus-palette`)**
  - 覆盖全部 21 个 `plus-*` 模块与共享引擎，状态持久化保存在 Herdr `shared.json` 中，切换即时生效。

---

## 架构与模块总览

![Herdr+ Workspace Architecture](docs/architecture.svg)

| 模块 | 职责说明 | 主要入口 / 快捷键 |
| :--- | :--- | :--- |
| `plus-chrome` | 左侧栏品牌头、快速跳转按钮、侧栏折叠与底部设置/远程主机入口 | 左侧栏顶部与底部 |
| `plus-spaces` & `plus-space-new` | 工作区列表、Git 状态、原生文件夹选择与项目目录扫描启动面板 | `Ctrl+Shift+N` / 工作区 `+` |
| `plus-agents` | 智能体实时运行状态监控、排序、置顶与子智能体树展示 | 左侧栏下半区 |
| `plus-tabs` & `plus-new-menu` | 浏览器式标签栏、标签 Pin 固定、快捷新建菜单与窗口控制按钮 | `Ctrl+Shift+T` / 标签后 `+` |
| `plus-pane` | 分屏卡片顶栏：路径显示、Agent 状态、资源管理器打开与分屏/放大控制 | 每个分屏顶部 |
| `plus-files` | 高速文件树、路径模糊搜索、Git 变更过滤与右键操作菜单 | 右上角「文件」 |
| `plus-viewer` | GitHub 风格 Markdown 预览、图片缓存灯箱、代码编辑保存与终端链接处理 | 点击文件 / 终端 `Ctrl+点击` |
| `plus-sessions` | 多智能体统一对话管理（Claude / Codex / Antigravity / Pi / OpenCode 搜索、预览、恢复、分支与接力） | `Ctrl+Shift+H` / 右上角「对话」 |
| `plus-changes` & `plus-diff` | 右侧停靠 Git 面板 + 全屏双栏 Diff、Hunk 局部暂存、Git Graph 与 AI 审查 | `Ctrl+Shift+G` / 右上角 `Git` |
| `plus-palette` | 中英双语模糊搜索命令面板（内置中英文切换与第三方 Mod 命令发现） | `Ctrl+Shift+P` / 状态栏右侧 |
| `plus-settings` | 双语设置中心（语言、布局、主题、字体、多机互联、提示音、更新与隐私） | `Ctrl+,` / 左下角「设置」 |
| `plus-picker` | 工作区、标签页与智能体快速跳转面板 | `Ctrl+Shift+K` |
| `plus-help` | 可搜索的中英双语快捷键速查表 | `Ctrl+?` / `Ctrl+Shift+/` |
| `plus-menu` & `plus-confirm` | 终端/标签/工作区/文件统一右键菜单与忙碌进程关闭防误触弹窗 | 右键菜单 |
| `plus-machine-add` & `plus-worktree` | One-Herd 设备群二维码/拓扑面板、SSH 主机引导与 Git Worktree 对话框 | `Ctrl+Shift+M` / 侧栏底部 |
| `plus-status` | 底部状态栏（主机、One-Herd 实时链路延迟徽章、分支、智能体计数、对话与命令面板入口） | 窗口底部 |
| `plus-daemon` | 跨平台单文件守护进程（EasyTier 用户态边车托管、`:17501` 白名单协议垫片、六态重连协调与高速会话索引） | 自动部署至 `~/.herdr/bin` |
| `src/shared/*` | 共享引擎：`i18n.js`、`md-engine.js`、`diff-engine.js`、`git-graph.js`、`utils.js` | 自动同步至各模块 |

---

## 快速开始

### 环境要求

- 已安装 [Herdr Desktop (`herdr-app`)](https://herdr.dev) 且至少启动过一次（已生成 `~/.config/herdr-app`）
- Windows 10/11（推荐使用 PowerShell 同步脚本；macOS / Linux 也可手动复制 `src/layouts` 与 `src/mods`）
- 可选：`git`（用于 Git 面板与提交树）、`curl`（Windows 10/11 内置，用于快速下载远程文档图片）

### 安装与同步（Windows）

```powershell
# 1. 克隆仓库
git clone https://github.com/KHWLGH/herdr-plus.git
cd herdr-plus

# 2. 同步布局、全部 plus-* 模块和快捷键到 ~/.config/herdr-app，并执行全量静态校验
powershell -ExecutionPolicy Bypass -File scripts/sync.ps1

# 3. 同步并自动切换当前 Herdr 窗口到 herdr-plus 布局
powershell -ExecutionPolicy Bypass -File scripts/sync.ps1 -SwitchLayout
```

### 常用维护与恢复命令

```powershell
# 仅同步文件（跳过 herdr-app check，适合快速调试）
powershell -ExecutionPolicy Bypass -File scripts/sync.ps1 -SkipCheck

# 一键恢复官方默认 main 布局并还原备份的原始 keys.json
powershell -ExecutionPolicy Bypass -File scripts/sync.ps1 -Restore
```

> [!NOTE]
> 首次运行 `sync.ps1` 时，脚本会自动将你原有的 `~/.config/herdr-app/keys.json` 备份到 `backups/keys.backup.json`（已被 `.gitignore` 忽略），之后仅增量写入 `herdr-plus` 的快捷键绑定，保留你原有的自定义快捷键。

---

## 界面语言切换（中文 / English）

Herdr Plus 支持 **简体中文** 与 **English** 实时热切换，无需重启应用，配置自动持久保存在 `shared.json`（`plus.lang`）：

1. **设置中心切换**：按 `Ctrl+,` 打开设置 → 顶部 **界面语言 / Language** → 点击 `简体中文` 或 `English`。
2. **命令面板切换**：按 `Ctrl+Shift+P` 打开命令面板 → 点击右下角 `切换为 English` / `Switch to 简体中文`，或直接搜索 `language` / `语言` / `english`。
3. **命令行 / 脚本切换**：
   ```powershell
   herdr-app do plus-status.lang-en      # 切换为英文
   herdr-app do plus-status.lang-zh      # 切换为简体中文
   herdr-app do plus-status.lang-toggle  # 中英文互切
   ```

---

## 快捷键速查

| 快捷键 | 功能说明 |
| :--- | :--- |
| `Ctrl+Shift+P` | 打开双语命令面板 (`plus-palette`) |
| `Ctrl+Shift+H` | 打开多智能体对话管理中心 (`plus-sessions`) |
| `Ctrl+Shift+M` | 打开我的设备群 (One-Herd) 与远程主机面板 (`plus-machine-add`) |
| `Ctrl+Shift+K` | 快速跳转工作区 / 标签页 / 智能体 (`plus-picker`) |
| `Ctrl+Shift+N` | 打开 / 新建项目工作区 (`plus-space-new`) |
| `Ctrl+Shift+G` / `Ctrl+Shift+D` | 打开全屏 Git 视图（工作区变更与提交树） |
| `Ctrl+,` | 打开设置中心 (`plus-settings`) |
| `Ctrl+?` / `Ctrl+Shift+/` | 打开快捷键列表 (`plus-help`) |
| `Ctrl+Shift+B` | 折叠 / 展开左侧边栏 |
| `Ctrl+Shift+T` / `Ctrl+Shift+W` | 新建标签页 / 关闭当前标签页 |
| `Ctrl+Shift+O` / `Ctrl+Shift+E` | 向右分屏 / 向下分屏 |
| `Ctrl+Shift+Z` / `Ctrl+Shift+X` | 放大还原当前分屏 / 关闭当前分屏 |
| `Ctrl+Shift+L` | 在已安装布局之间切换（随时可切回官方 `main` 布局） |
| `Ctrl+S` | 在文档阅读器中保存已编辑的代码或 Markdown 文件 |
| `Ctrl+Alt+Shift+Esc` | Herdr 官方安全逃生键：立即恢复默认界面与按键配置 |

---

## 常见问题

- **旧工作区绑定的目录显示错位怎么办？**
  在左侧工作区任意项目上右键，点击 **「一键校准全部工作区目录」**（或在命令面板搜索 `校准` / `sync`），即可自动将各工作区目录同步为终端当前的实际工作路径。
- **文档中的远程图片网络超时或变更了本地图片怎么刷新？**
  本地图片会自动按文件内容指纹更新缓存；如果网络图片首次加载失败，可直接点击图片错误卡片上的 **「重试」** 按钮，或点击文档顶栏的刷新图标重新加载全部图片。

---

## 开源协议与致谢

本项目基于 **[Apache License 2.0](LICENSE)** 开源，详见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。

特别致谢 [Herdr Desktop (`herdr-app`)](https://herdr.dev) 提供的原生 GPUI 扩展架构、基础组件与官方示例模块。
