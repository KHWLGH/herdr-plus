# Herdr Plus (`herdr-plus`)

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE) [![Version](https://img.shields.io/badge/Version-0.3.0-brightgreen.svg)](CHANGELOG.md) [![Target](https://img.shields.io/badge/Herdr-Desktop_Layout_%26_Mods-6366f1.svg)](https://herdr.dev) [![Language](https://img.shields.io/badge/UI-中文_%2F_English-0ea5e9.svg)](#language-switching-中文--english)

[简体中文](README.md) · **English** · [Changelog](CHANGELOG.md)

A non-invasive, IDE-grade enhancement suite for **Herdr Desktop (`herdr-app`)**. Inspired by Codex App, Antigravity, and modern IDE workflows, Herdr Plus brings project-centric workspaces, browser-style tabs, a GitHub-style Markdown & image viewer, unified side-by-side Git diff & commit graph inspection, a bilingual Command Palette, and instant Chinese/English language switching.

> [!TIP]
> **100% Non-Invasive**: Every layout and mod lives under `layouts/herdr-plus.json` and `mods/plus-*` without touching any built-in Herdr files. Press `Ctrl+Shift+L` anytime to switch back to stock Herdr, press `Ctrl+Alt+Shift+Esc` to reset safely, or run `sync.ps1 -Restore` to restore your original setup.

---

## Visual Preview

### GitHub-Style Markdown & Image Viewer + File Explorer (`plus-viewer` & `plus-files`)

Fast fuzzy-search file tree with Git change badges and `.gitignore` dimming paired with a built-in document viewer supporting GFM tables, GitHub Alerts, syntax-highlighted code blocks, outline navigation, live code editing (`Ctrl+S`), cached local/remote image rendering, SVG diagrams, badge rows, and full-size lightbox zoom.

![Markdown Viewer & File Explorer](docs/previews/markdown-viewer.png)

### Unified IDE-Grade Git Diff Review (`plus-diff` & `plus-changes`)

Seamlessly switch between a docked right-side Git panel and a fullscreen split/inline diff view featuring intra-line word diffs, per-hunk Stage/Unstage/Discard, Staged vs. Unstaged commit workflow, inline review comments, and one-click send to active coding agents.

![Unified Git Diff View](docs/previews/git-diff.png)

### Multi-Branch Git Commit Graph & Commit Inspector (`plus-diff` Graph)

Interactive multi-lane Git commit graph with all-branches toggle, fuzzy search by message/author/branch/SHA, and a synchronized commit file list & split diff inspector below.

![Git Commit Graph & Inspector](docs/previews/git-graph.png)

### Bilingual Command Palette (`plus-palette`)

Triggered with `Ctrl+Shift+P` or via the bottom status bar. Supports **bilingual fuzzy search** (match commands in either Chinese or English regardless of the active UI language), recent command ranking, live shortcut key badges, automatic discovery of third-party `mod.json` palette entries, and a one-click language switch button.

![Bilingual Command Palette](docs/previews/command-palette.png)

### Live Bilingual Settings Center (`plus-settings`)

Opened with `Ctrl+,` or the sidebar Settings button. Features **instant zero-restart switching between `简体中文` and `English`**, layout thumbnail previews, independent light/dark theme selection, global zoom, terminal/UI font & ligature controls, remote SSH machine management, alert sounds, update checks, and anonymous telemetry payload inspection.

![Bilingual Settings Center](docs/previews/settings-bilingual.png)

---

## Key Features

- **Project-Centric Workspaces (`plus-spaces` & `plus-space-new`)**
  - Press `Ctrl+Shift+N` or click `+` to browse folders with the native OS picker, auto-scan common code directories, and launch a shell or coding agent (Claude Code, Codex, Antigravity, etc.) in one step.
  - Fixes Windows `~` and workspace folder drift, with one-click folder calibration from live terminal CWDs.
- **Browser-Style Tab Bar & Safety Guards (`plus-tabs`, `plus-new-menu`, `plus-confirm`)**
  - Inline `+` button sits directly after open tabs and spawns a compact launcher menu right next to it (press `1-9` to launch installed agents instantly).
  - Supports pinned tabs, middle-click & hover tab closing, and confirmation dialogs before closing busy agent tabs or panes.
- **Fast Markdown, Code & Image Viewer (`plus-viewer` & `md-engine`)**
  - Two-tier memory + disk media cache with content-fingerprinted local caching, zero-subprocess SVG staging, native `fetch()` for SVG/badge URLs, `curl` with timeouts/compression for binary remote images, and magic-byte format detection (handles extensionless URLs and `shields.io` badges cleanly).
  - Supports linked images, horizontal badge rows, reference-style images, multi-line HTML `<img>` tags with `width`/`height` hints, inline `data:image/*` URIs, per-image **Retry** / **Open URL**, toolbar **Reload Images**, Preview/Split/Source modes, and `Ctrl+Click` file links from terminals.
- **Integrated Git Workflow (`plus-changes`, `plus-diff`, `plus-worktree`)**
  - Clean `Files · Git` toggle in the top bar; switch effortlessly between docked sidebar Git controls and fullscreen dual-pane Git review.
  - Deep Git integration across the file tree (folder change counts, `.gitignore` dimming, right-click diff/history/stage/discard) and the document viewer (live file Git status & last commit pill).
  - Built-in Git Worktree dialog for spinning up isolated branch workspaces.
- **Unified Multi-Agent Conversation Hub (`plus-sessions` & `plus-daemon sessions`)**
  - First-class adapters for **Claude Code**, **Codex**, **Antigravity (`agy`)**, **Pi (`pi-coding-agent`)**, and **OpenCode** (supporting both SQLite `opencode.db` and JSON session trees—even if Pi or OpenCode CLI is not installed locally).
  - Switch freely between a docked right sidebar, centered dialog (`Ctrl+Shift+H`), and fullscreen dual-pane tab. Supports project/global filtering, remote machine session browsing, starring, custom titles, one-click Resume, Split-Right Resume, non-destructive Fork (`--fork-session` / `fork`), **Cross-Agent Context Handoff**, and Markdown export.
- **One-Herd Zero-Config Multi-Machine Mesh (`plus-daemon` & `plus-machine-add`)**
  - **Zero Public VPS · Zero TUN/VPN Driver · Zero OpenSSH Hassle**: Single-binary Go daemon (`plus-daemon`) supervises userspace `easytier-core --no-tun --use-smoltcp`, derives Ed25519 Herd certificates and deterministic `10.144.x.y` virtual IPs, and generates offline vector QR codes / join tokens so new peers auto-discover and mount in $O(1)$.
  - Fuses EasyTier `PeerCenter` 3-table topology with a zero-shell `:17501` protocol shim (`hp-dial/v1` + WebSocket `/hc`), runs a 6-state anti-flap hysteresis reconciler (`hc machine add --via`), wakes backoff sessions within `< 2s`, and renders live `LAN` / `P2P` / `Relay` RTT pills in the status bar and sidebar.
- **Live Bilingual UI (`i18n.js` & `plus-palette`)**
  - All 21 `plus-*` mods and shared utilities react immediately to `shared("plus.lang")` (`zh` / `en`), persisted automatically across restarts.

---

## Architecture & Modules

![Herdr+ Workspace Architecture](docs/architecture.svg)

| Module | Purpose | Entry / Shortcut |
| :--- | :--- | :--- |
| `plus-chrome` | Sidebar brand header, quick jump button, sidebar collapse toggle, settings & remote host footer | Left sidebar top & bottom |
| `plus-spaces` & `plus-space-new` | Workspace list, Git indicators, native folder picker & auto-scanned project launcher | `Ctrl+Shift+N` / Spaces `+` |
| `plus-agents` | Live agent status monitor, sorting, pinning & sub-agent tree | Lower left sidebar |
| `plus-tabs` & `plus-new-menu` | Browser-style tab strip, pinned tabs, inline `+` launcher menu & window controls | `Ctrl+Shift+T` / Inline `+` |
| `plus-pane` | Card pane header with live path, agent status pill, Explorer launch & split/zoom actions | Top of each pane |
| `plus-files` | Fast directory explorer, fuzzy path search, Git filter & file context actions | Top-right `Files` button |
| `plus-viewer` | GitHub-style Markdown preview, cached image lightbox, editable code view & terminal link handler | Click file / `Ctrl+Click` in terminal |
| `plus-changes` & `plus-diff` | Docked Git sidebar + fullscreen dual-pane Diff, Hunk staging, Git Graph & AI review | `Ctrl+Shift+G` / Top-right `Git` |
| `plus-palette` | Bilingual fuzzy-search Command Palette with built-in language toggle & mod command discovery | `Ctrl+Shift+P` / Status bar right |
| `plus-settings` | Bilingual Settings Center (language, layouts, themes, fonts, SSH machines, alerts, updates, privacy) | `Ctrl+,` / Bottom-left `Settings` |
| `plus-picker` | Quick jump overlay for workspaces, tabs, and running agents | `Ctrl+Shift+K` |
| `plus-help` | Searchable bilingual keyboard shortcut reference | `Ctrl+?` / `Ctrl+Shift+/` |
| `plus-menu` & `plus-confirm` | Unified right-click context menu & busy process confirmation modal | Context menus |
| `plus-machine-add` & `plus-worktree` | Remote SSH machine wizard & Git Worktree management dialog | Sidebar footer / Space menu |
| `plus-status` | Bottom status bar (machine, branch, path, agent count, palette trigger & CLI language commands) | Bottom of window |
| `src/shared/*` | Shared engines: `i18n.js`, `md-engine.js`, `diff-engine.js`, `git-graph.js`, `utils.js` | Bundled into each mod on sync |

---

## Quick Start

### Prerequisites

- [Herdr Desktop (`herdr-app`)](https://herdr.dev) installed and launched at least once (`~/.config/herdr-app` initialized)
- Windows 10/11 for the automated PowerShell sync script (macOS / Linux users can also copy `src/layouts/*` and `src/mods/*` into `~/.config/herdr-app/`)
- Optional: `git` (for Git sidebar/diff/graph) and `curl` (built into Windows 10/11, macOS, and Linux for fast remote image caching)

### Install & Sync (Windows)

```powershell
# 1. Clone the repository
git clone https://github.com/KHWLGH/herdr-plus.git
cd herdr-plus

# 2. Deploy layout, all plus-* mods, and shortcuts to ~/.config/herdr-app and run static checks
powershell -ExecutionPolicy Bypass -File scripts/sync.ps1

# 3. Deploy and automatically switch the running Herdr window to the herdr-plus layout
powershell -ExecutionPolicy Bypass -File scripts/sync.ps1 -SwitchLayout
```

### Maintenance & Restore

```powershell
# Sync files only (skip herdr-app check for quick iteration)
powershell -ExecutionPolicy Bypass -File scripts/sync.ps1 -SkipCheck

# Restore stock Herdr main layout and your original keys.json backup
powershell -ExecutionPolicy Bypass -File scripts/sync.ps1 -Restore
```

> [!NOTE]
> On first run, `sync.ps1` automatically backs up your original `~/.config/herdr-app/keys.json` to `backups/keys.backup.json` (git-ignored) and merges only `herdr-plus` shortcuts without overwriting your other custom bindings.

---

## Language Switching (`中文` / `English`)

Herdr Plus supports instant, live switching between **Simplified Chinese (`简体中文`)** and **English** with no restart required (persisted in `shared.json` under `plus.lang`):

1. **Via Settings**: Press `Ctrl+,` → **Look & Language** → click `简体中文` or `English`.
2. **Via Command Palette**: Press `Ctrl+Shift+P` → click `Switch to 简体中文` / `切换为 English` in the footer, or search `language` / `english` / `中文`.
3. **Via CLI / Automation**:
   ```powershell
   herdr-app do plus-status.lang-en      # Switch to English
   herdr-app do plus-status.lang-zh      # Switch to Simplified Chinese
   herdr-app do plus-status.lang-toggle  # Toggle between Chinese and English
   ```

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+Shift+P` | Open Bilingual Command Palette (`plus-palette`) |
| `Ctrl+Shift+H` | Open Multi-Agent Conversations Hub (`plus-sessions`) |
| `Ctrl+Shift+M` | Open My Herd (P2P Mesh) & Remote Machines (`plus-machine-add`) |
| `Ctrl+Shift+K` | Quick Jump to Workspace / Tab / Agent (`plus-picker`) |
| `Ctrl+Shift+N` | Open / Create Project Workspace (`plus-space-new`) |
| `Ctrl+Shift+G` / `Ctrl+Shift+D` | Open Fullscreen Git View (Changes & Commit Graph) |
| `Ctrl+,` | Open Settings Center (`plus-settings`) |
| `Ctrl+?` / `Ctrl+Shift+/` | Open Keyboard Shortcuts (`plus-help`) |
| `Ctrl+Shift+B` | Toggle Left Sidebar |
| `Ctrl+Shift+T` / `Ctrl+Shift+W` | New Tab / Close Tab |
| `Ctrl+Shift+O` / `Ctrl+Shift+E` | Split Right / Split Down |
| `Ctrl+Shift+Z` / `Ctrl+Shift+X` | Zoom/Unzoom Pane / Close Pane |
| `Ctrl+Shift+L` | Cycle Layouts (switch back to stock `main` anytime) |
| `Ctrl+S` | Save edited code or Markdown file in `plus-viewer` |
| `Ctrl+Alt+Shift+Esc` | Stock Herdr Escape Hatch: reset layout & keys safely |

---

## FAQ & Troubleshooting

- **Legacy workspaces point to the wrong directory?**
  Right-click any workspace in the sidebar and choose **Sync All Workspace Folders** (or run it from the Command Palette) to calibrate every workspace folder from its active terminal CWD.
- **Need to refresh a modified local image or retry a failed remote image?**
  Local images automatically bust cache whenever file bytes change. For remote network hiccups, click **Retry** right on the image error card, or click the reload icon in the viewer toolbar to refresh all images in the document.

---

## License & Acknowledgements

Licensed under the **[Apache License, Version 2.0](LICENSE)**. See [LICENSE](LICENSE) and [NOTICE](NOTICE) for full details.

Built on top of [Herdr Desktop (`herdr-app`)](https://herdr.dev) — special thanks to the Herdr team for the native GPUI mod platform, layouts, and official reference mods.
