# Herdr Plus (`herdr-plus`)

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE) [![Version](https://img.shields.io/badge/Version-0.4.0-brightgreen.svg)](CHANGELOG.md) [![Target](https://img.shields.io/badge/Herdr-Desktop_Layout_%26_Mods-6366f1.svg)](https://herdr.dev) [![Language](https://img.shields.io/badge/UI-中文_%2F_English-0ea5e9.svg)](#language-switching-中文--english)

[简体中文](README.md) · **English** · [Changelog](CHANGELOG.md)

Herdr Plus extends **Herdr Desktop (`herdr-app`)** with the Herdr 0.1.19+ Sheet layout, Multi-CLI Agent Collaboration, and a unified session browser. Review diffs and commits in integrated Git views, preview GitHub-style Markdown and native Mermaid diagrams, and connect machines through the One-Herd P2P mesh. Switch between Simplified Chinese and English live.

> [!TIP]
> Herdr Plus installs its own `layouts/herdr-plus.json` and `mods/plus-*` alongside Herdr’s built-in files. Use `Ctrl+Shift+L` to cycle back to stock Herdr, `Ctrl+Alt+Shift+Esc` for the stock escape hatch, or the [restore commands](#quick-start) to restore the saved setup.

---

## Visual Preview

### New Tab and Multi-CLI Launcher (`plus-empty`)

Open a terminal or CLI, configure collaboration roles, or resume a recent workspace session from the compass tab.

![New Tab and Multi-CLI Launcher](docs/previews/new-tab.png)

### Sub-agent Collaboration and Reviewer Gate (`plus-subagents` & `plus-peek`)

Manage workers, inspect approvals, and watch live terminal output in a floating Peek.

![Sub-agent Collaboration Hub and Reviewer Gate](docs/previews/multi-agent-collab.png)

### GitHub-style Markdown, Native Mermaid, and Files (`plus-viewer` & `plus-files`)

Browse a searchable file tree with Git indicators and preview Markdown, diagrams, and images alongside it.

![Markdown and Mermaid Viewer with File Explorer](docs/previews/markdown-viewer.png)

### Multi-Agent Conversation Hub (`plus-sessions`)

Find, inspect, and resume conversations from multiple CLIs in one view.

![Multi-Agent Conversation Hub](docs/previews/agent-sessions.png)

### IDE Git Diff Review (`plus-diff` & `plus-changes`)

Switch between docked changes and a fullscreen diff with word-level highlights, hunk controls, and review comments.

![Unified Git Diff View](docs/previews/git-diff.png)

### Multi-Branch Git Graph and Commit Inspector (`plus-diff`)

Search branches and commits, then inspect the selected commit’s files and split diff.

![Git Commit Graph and Inspector](docs/previews/git-graph.png)

### Bilingual Command Palette (`plus-palette`)

Search in either language, see shortcut badges, and jump to recent or third-party commands.

![Bilingual Command Palette](docs/previews/command-palette.png)

### Live Bilingual Settings and Multi-Agent Configuration (`plus-settings`)

Switch languages, tune the Sheet layout and appearance, and configure the CLIs and models for each role.

![Bilingual Settings and Multi-Agent Configuration](docs/previews/settings-bilingual.png)

---

## Key Features

### 1. Herdr 0.1.19+ Sheet Layout and New Tab

- `herdr-plus.json` and `plus-tabs` join the active tab to the rounded Sheet, with an inline `+` launcher. Click **Files**, **Sessions**, **Sub-agents**, or **Git** to toggle the docked panel. `Ctrl+Click` on **Sessions**, **Sub-agents**, or **Git** opens a fullscreen dual-pane tab.
- In **Settings → Look & Language → Layout**, set pane gaps to Off, 4, 8, or 12, choose whether the sidebar folds to a rail or hides, mark workspaces by letter or color, start agent helpers shown or folded, and show or hide the status bar.
- New project, worktree, and remote workspaces open on `plus-empty`. Choose Single mode for a terminal or installed CLI, or Multi-CLI mode for Planner, Executor, and Reviewer. Press Enter to launch with an optional prompt, or resume a recent workspace session. Closing the last tab or pane returns to New Tab. Close the workspace from the sidebar.

### 2. Multi-CLI Sub-agents and Out-of-Band Reviewer

- Open `plus-subagents` in the right dock, a centered dialog (`Ctrl+Shift+A`), or a fullscreen tab. Bind roles, spawn workers, inspect live output and approval history, and send follow-ups. `plus-peek` lets you approve, reject, or steer a worker and move its terminal into a tab or split pane.
- Floating pickers in New Tab, the hub, and **Settings → Multi-Agent** discover installed Claude Code, Codex, Antigravity (`agy`), OpenCode, and Pi CLIs. Choose the CLI, available model, reasoning effort, and supported execution mode for each role.
- `plus-daemon collab` provides a closed-loop orchestration surface (`spawn|wait|read|send|close|checkpoint|brief|status|mcp`) backed by a durable JSON Collaboration Ledger and compact tool-response state anchors, and exposes a local loopback MCP server (`http://127.0.0.1:17502/mcp` / `plus-daemon mcp`) with one-click quick setup for Claude Code, Codex, Antigravity, and OpenCode in **Settings → Multi-Agent** and the Sub-agents hub. `plus-daemon review` handles blocked approval prompts through a deterministic fast path or a warm Reviewer while the Planner continues working, and `plus-daemon models` discovers available CLI models.

```mermaid
flowchart LR
    Planner["Planner"] --> Spawn["plus-daemon<br/>collab spawn"]
    Spawn --> Workers["Executor /<br/>Reviewer"]
    Workers --> Gate["Reviewer gate<br/>(out of band)"]
    Gate --> Fast["Fast path"]
    Gate --> Warm["Warm worker"]
    Fast --> Hub["plus-peek<br/>plus-subagents"]
    Warm --> Hub
```

### 3. GitHub-Fidelity Markdown and Native Vector Mermaid

- `plus-viewer`, `md-github.js`, and `md-engine.js` render GitHub-style light/dark typography, heading anchors, alerts, collapsible sections, tables, tasks, footnotes, math, and themed media. Switch between Preview, Split, and Source. Use `Ctrl+F` to search the preview and `Ctrl+S` to save edits. Cached media supports image retry and lightbox zoom.
- `mermaid-svg.js` renders 11 diagram families offline as native SVG, with light/dark colors, zoom, and a source toggle. Families include flowcharts, XY charts, sequences, states, pies, classes, ER diagrams, mind maps, timelines, Gantt charts, and Git graphs.

### 4. Unified Multi-Agent Conversation Hub

- `plus-sessions` and `plus-daemon sessions` index Claude Code, Codex, Antigravity, Pi, and OpenCode conversations, including OpenCode SQLite and JSON stores. Browse local and remote sessions by project or globally in the dock, centered dialog, or fullscreen tab.
- Star or rename sessions, resume in a tab or split, fork where supported, hand off context to another agent, or export to Markdown. The daemon also supports fresh scans and session deletion.

### 5. Integrated IDE Git Workflow

- `plus-changes` and `plus-diff` combine docked changes, split or inline diffs, word-level highlights, per-hunk staging and discard, review comments, and a searchable commit graph with a file inspector.
- `plus-worktree` opens isolated branch workspaces. `git-cache.js` shares Git status across Changes, Diff, Files, and Spaces so they can reuse repository scans.

### 6. One-Herd Zero-Config Multi-Machine Mesh

- `plus-daemon` runs the userspace EasyTier sidecar (`easytier-core --no-tun --use-smoltcp`) and the `:17501` protocol shim. In **My Herd** (`plus-machine-add`, `Ctrl+Shift+M`), use a QR code or join token to discover and mount peers.
- Automatic reconnection and live `LAN`, `P2P`, and `Relay` latency badges keep peer status visible. The remote machine wizard also supports SSH hosts.

### 7. Project-Centric Workspaces and Background Performance

- `plus-spaces` and `plus-space-new` use the native folder picker and scan common project directories. Recalibrate legacy workspace paths from live terminal working directories.
- `perf-guard.js` budgets shared background work, checks window visibility, and backs off under resource pressure. The session client uses timeouts and retries to recover daemon connectivity.

### 8. Live Bilingual UI Across All 24 Mods

- `i18n.js` applies Simplified Chinese or English immediately and persists the choice in `plus.lang`. Use `plus-settings` or `plus-palette` to switch. Palette search matches both languages regardless of the active UI language.

---

## Architecture & Modules

![Herdr+ Workspace Architecture](docs/architecture.svg)

| Module | Purpose | Entry / Shortcut |
| :--- | :--- | :--- |
| `plus-chrome` | Sidebar header, rail or hide toggle, Settings and remote entry points | Left sidebar |
| `plus-spaces` & `plus-space-new` | Workspace marks, Git status, project scan, and native folder picker | `Ctrl+Shift+N` / Spaces `+` |
| `plus-agents` | Live agent states, pinning, and helper tree | Left sidebar |
| `plus-tabs` & `plus-new-menu` | Connected Sheet tabs, panel toggles, and inline launcher | `Ctrl+Shift+T` / Inline `+` |
| `plus-empty` | Compass New Tab, Single or Multi-CLI launcher, and recent sessions | New workspace / New Tab |
| `plus-pane` | Pane path and status, explorer, split, and zoom actions | Pane header |
| `plus-files` | Fuzzy file search, Git filters, and file actions | **Files** toolbar button |
| `plus-viewer` | GitHub-style Markdown, native Mermaid, image preview, and code editor | Open a file / `Ctrl+Click` a terminal file link |
| `plus-sessions` | Multi-agent conversations, resume, fork, handoff, and export | `Ctrl+Shift+H` / **Sessions** |
| `plus-subagents` & `plus-peek` | Role bindings, worker terminals, approvals, and floating Peek | `Ctrl+Shift+A` / **Sub-agents** |
| `plus-changes` & `plus-diff` | Docked changes, fullscreen diff review, hunk actions, and commit graph | `Ctrl+Shift+G` or `Ctrl+Shift+D` / **Git** |
| `plus-palette` | Bilingual fuzzy command search, recents, and mod discovery | `Ctrl+Shift+P` / Status bar |
| `plus-settings` | Language, appearance, layout, and Multi-Agent settings | `Ctrl+,` / Sidebar Settings |
| `plus-picker` | Jump to workspaces, tabs, and agents | `Ctrl+Shift+K` |
| `plus-help` | Searchable bilingual keyboard shortcut reference | `Ctrl+?` / `Ctrl+Shift+/` |
| `plus-menu` & `plus-confirm` | Context actions and busy-process close confirmation | Context menus / Close actions |
| `plus-machine-add` & `plus-worktree` | One-Herd mesh, remote hosts, and Git worktree creation | `Ctrl+Shift+M` / Workspace menu |
| `plus-status` | Machine and link status, branch, path, agent count, and language actions | Status bar / `herdr-app do plus-status.lang-*` |
| `plus-daemon` | Go companion for One-Herd, the EasyTier sidecar and `:17501` shim, session indexing, model discovery, theme-matched spawning, fast-path and warm review, and collaboration ledger & MCP server | `~/.herdr/bin` |
| `src/shared/*` | `i18n.js`, `md-github.js`, `md-engine.js`, `mermaid-svg.js`, `diff-engine.js`, `git-graph.js`, `git-cache.js`, `cli-collab.js`, `collab-picker.js`, `session-client.js`, `herd-client.js`, `perf-guard.js`, `qrcode.js`, `utils.js` | Bundled into each mod on sync |

---

## Quick Start

### Prerequisites

- Install and launch Herdr Desktop (`herdr-app`) once to initialize `~/.config/herdr-app`. Herdr 0.1.19 or later is recommended for the Sheet layout. [Herdr Desktop](https://herdr.dev)
- Use Windows 10/11 with PowerShell 7 (`pwsh`) recommended, or macOS / Linux with Bash (`scripts/sync.sh`).
- Use `git` to clone the repository and enable Git views. The viewer uses `curl` for fast remote image downloads. Install Go 1.22+ if you want sync to build and install `plus-daemon` automatically.

### Clone

```sh
git clone https://github.com/KHWLGH/herdr-plus.git
cd herdr-plus
```

### Windows

```powershell
pwsh -File scripts/sync.ps1               # Deploy and run static checks
pwsh -File scripts/sync.ps1 -SwitchLayout # Deploy and switch to Herdr Plus
pwsh -File scripts/sync.ps1 -SkipCheck    # Skip the static checks
pwsh -File scripts/sync.ps1 -SkipDaemon   # Skip the daemon build
pwsh -File scripts/sync.ps1 -Restore      # Switch to main and restore backed-up keys
```

### macOS / Linux

```bash
bash scripts/sync.sh
bash scripts/sync.sh --restore
```

After syncing, switch to **Herdr Plus** with `Ctrl+Shift+L` or run `herdr-app do layout.switch --name herdr-plus`.

> [!NOTE]
> On first sync, the scripts save an existing `~/.config/herdr-app/keys.json` to `backups/keys.backup.json`. The Windows script registers the Herdr Plus shortcuts. On macOS and Linux the sync script copies the layout and mods, and shortcuts depend on your existing key configuration.

---

## Language Switching (`中文` / `English`)

The language changes immediately and is saved as `plus.lang` in `shared.json`.

1. Press `Ctrl+,`, open **Look & Language**, and choose **简体中文** or **English**.
2. Press `Ctrl+Shift+P` and use the language switch in the footer, or search for `language`, `english`, or `中文`.
3. Run one of these commands in a terminal.

   ```sh
   herdr-app do plus-status.lang-en      # English
   herdr-app do plus-status.lang-zh      # Simplified Chinese
   herdr-app do plus-status.lang-toggle  # Toggle language
   ```

---

## Keyboard Shortcuts

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+Shift+P` | Open the bilingual Command Palette (`plus-palette`) |
| `Ctrl+Shift+H` | Open the Multi-Agent Conversation Hub (`plus-sessions`) |
| `Ctrl+Shift+A` | Open Sub-agents and Multi-CLI Collaboration (`plus-subagents`) |
| `Ctrl+Shift+M` | Open My Herd and Remote Machines (`plus-machine-add`) |
| `Ctrl+Shift+K` | Quick Jump to a workspace, tab, or agent (`plus-picker`) |
| `Ctrl+Shift+N` | Open or create a project workspace (`plus-space-new`) |
| `Ctrl+Shift+G` / `Ctrl+Shift+D` | Open the fullscreen Git view (`plus-diff`) |
| `Ctrl+,` | Open Settings (`plus-settings`) |
| `Ctrl+?` / `Ctrl+Shift+/` | Open keyboard shortcuts (`plus-help`) |
| `Ctrl+Shift+B` | Toggle the left sidebar (fold to rail or hide) |
| `Ctrl+Shift+T` / `Ctrl+Shift+W` | New tab / Close tab and keep the workspace open |
| `Ctrl+Shift+O` / `Ctrl+Shift+E` | Split right / Split down |
| `Ctrl+Shift+Z` / `Ctrl+Shift+X` | Zoom or unzoom pane / Close pane and keep the workspace open |
| `Ctrl+Shift+L` | Cycle layouts, including Herdr Plus and stock `main` |
| `Ctrl+F` | Search within the Markdown preview (`plus-viewer`) |
| `Ctrl+S` | Save the edited file (`plus-viewer`) |
| `Ctrl+Alt+Shift+Esc` | Stock Herdr escape hatch to reset layout and keys |

---

## FAQ & Troubleshooting

- **A workspace points to the wrong folder?** Right-click a workspace in the sidebar and choose **Sync All Workspace Folders**, or find the command in the palette. It uses the live terminal working directories to recalibrate paths.
- **An image failed to load or a local image changed?** Local image caches refresh when file contents change. For a failed remote image, use **Retry** on the image or reload images from the viewer toolbar.
- **A worker is waiting for approval, or the Planner has lost context?** Check the approval history in Sub-agents. With auto-review enabled, the daemon applies the fast path or asks the warm Reviewer, then reports approval, rejection, or escalation. Use Peek to respond manually. Herdr Plus uses a **Collaboration Ledger + Tool-Response Anchoring + Standard MCP** design: Planners persist milestones with `plus-daemon collab checkpoint` (or MCP `collab_checkpoint`) and recover after compaction via `plus-daemon collab brief` (or one-click **Re-anchor** in Sub-agents).
- **Can Mermaid render offline?** Yes. Open a fenced `mermaid` block for a supported diagram family in Markdown preview. `mermaid-svg.js` creates native SVG locally. Use the source toggle to inspect syntax and the lightbox to zoom.

---

## License & Acknowledgements

Herdr Plus is licensed under the Apache License, Version 2.0. [LICENSE](LICENSE) · [NOTICE](NOTICE)

Thanks to the Herdr Desktop team for its native GPUI mod platform, layouts, and reference mods. [Herdr Desktop](https://herdr.dev)
