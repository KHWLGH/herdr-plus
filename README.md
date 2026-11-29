# Herdr Plus (`herdr-plus`)

面向 **Herdr Desktop (`herdr-app`)** 的非侵入式 IDE 级交互增强套件，参考 Codex App 与 Antigravity 的工作流，解决 Windows 下工作区绑定、浏览器式标签页、GitHub 图文混排阅读与 IDE 级 Diff 代码审查等核心痛点。

> [!TIP]
> 所有模块均部署在独立布局 `layouts/herdr-plus.json` 与 `mods/plus-*` 下，完全不覆盖官方内置文件。随时可按 `Ctrl+Shift+L` 切回原版，或按 `Ctrl+Alt+Shift+Esc` 重置。

## 核心特性与架构总览

![Herdr+ Workspace Architecture](docs/architecture.svg)

| 模块 | 主要改进内容 | 快捷键 / 入口 |
| :--- | :--- | :--- |
| `plus-tabs` & `plus-new-menu` | 浏览器式紧跟 `+` 按钮（就在标签正后方弹出精简菜单）、支持标签 Pin 固定、关闭运行中标签防误触确认 | 点击标签后 `+` / 右键标签 |
| `plus-spaces` & `plus-space-new` | 点击 `+` 弹出项目面板：调起原生文件夹选择器 + 自动扫描常用代码目录 + 一步启动 Agent，支持校准历史错位目录 | `Ctrl+Shift+N` / 工作区 `+` |
| `plus-files` & `plus-viewer` | 文件树模糊搜索 + 主区 Tab/Split 打开、GitHub 风格 Markdown 图文混排、图片缩放灯箱、代码可编辑与 `Ctrl+S` 保存 | 右侧「文件」/ 终端 `Ctrl+点击` |
| `plus-changes` & `plus-diff` | 统一 **Git** 体验（顶栏合并为 `文件 · Git`）：支持右侧停靠面板与全屏双栏视图一键互切，集成工作区变更（暂存/提交/Hunk 局部暂存与丢弃）、多分支提交树（Git Graph）及 AI 审查批注 | `Ctrl+Shift+G` / 右上角 `Git` |
| `plus-settings` | 全中文设置中心（布局预览、浅/深色主题、缩放与字体/连字、远程主机管理、提示音与更新、匿名统计预览） | `Ctrl+,` / 左下角「设置」 |

## 常用同步与恢复命令

```powershell
# 同步代码到 ~/.config/herdr-app 并执行全部 mod 静态校验
powershell -ExecutionPolicy Bypass -File scripts/sync.ps1

# 同步并自动切换窗口到 herdr-plus 布局
powershell -ExecutionPolicy Bypass -File scripts/sync.ps1 -SwitchLayout

# 一键恢复官方默认 main 布局与原始 keys.json
powershell -ExecutionPolicy Bypass -File scripts/sync.ps1 -Restore
```

> [!NOTE]
> 在工作区任意项目右键菜单中点击 **「一键校准全部工作区目录」**，可以立刻将旧工作区错位的绑定目录同步为各自终端当前的实际工作路径。
