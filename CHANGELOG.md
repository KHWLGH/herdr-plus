# Changelog

All notable changes to **Herdr Plus (`herdr-plus`)** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0/).

---

## [0.4.0] - 2026-12-04

### Added

- **Herdr 0.1.19+ Sheet layout.** A rounded floating Sheet joins the active tab to the pane with `program_background` and `foot-left.svg` / `foot-right.svg`. The Files, Sessions, Sub-agents, and Git toolbar buttons toggle bare docked panels on click. `Ctrl+Click` on Sessions, Sub-agents, or Git opens a fullscreen dual-pane tab. Under **Look & Language**, configure pane gaps (`off` / `4` / `8` / `12`), sidebar behavior (`rail` / `hide`), workspace marks (`letter` / `color`), agent helpers (`show` / `folded`), and the status bar (`show` / `hide`).
- **New Tab launcher (`plus-empty`).** New project, worktree, and remote workspaces start on the compass tab. Launch the default terminal or an installed CLI in Single mode, or configure Planner, Executor, and Reviewer roles in Multi-CLI mode. Press Enter to launch with an optional prompt, or resume a recent session from the current workspace.
- **Sub-agent collaboration hub (`plus-subagents`, `Ctrl+Shift+A`).** Use the docked panel, centered dialog, or fullscreen tab to bind roles, spawn workers, read live output (`hc read`), send follow-ups (`hc send`), and inspect approval history. Floating pickers in New Tab, the hub, and Multi-Agent settings let users choose available CLIs, models, reasoning effort, and supported execution modes. Live discovery (`plus-daemon models` / `climodels`) covers Claude Code, Codex, Antigravity (`agy`), OpenCode, and Pi.
- **Out-of-band Reviewer, collaboration ledger, and MCP quick setup.** `plus-daemon review` (`hcreview`) checks blocked worker approvals through a deterministic fast path or a warm persistent Reviewer, independently of a busy Planner. Silent dispatch (`--no-notify`) keeps the Planner terminal clear while approval, rejection, and escalation toasts show the result. `plus-daemon collab <spawn|wait|read|send|close|checkpoint|brief|status|reset|mcp>` (`hccollab`) persists Planner state in a durable JSON Collaboration Ledger, attaches compact tool-response state anchors, serves a loopback MCP endpoint (`http://127.0.0.1:17502/mcp` and `plus-daemon mcp`) with one-click setup for Claude Code, Codex, Antigravity, and OpenCode, and supports manual Planner re-anchoring in the context menu and Sub-agents hub.
- **Floating Sub-agent Peek (`plus-peek`).** Read live terminal output on an automatically contrasted backdrop with role and status badges, approve or reject prompts, steer the worker, or promote the terminal into a tab or split pane (`terminal.keep`).
- **Offline native Mermaid (`mermaid-svg.js`).** The pure-JS renderer produces SVG 1.1 primitives for GPUI/resvg, with light/dark palettes, a zoom lightbox, a source toggle, and YAML frontmatter. Its 11 diagram families are `flowchart` / `graph` (including subgraphs, bidirectional and invisible edges, and `&` bundles), `xychart-beta`, `sequenceDiagram` (including nested `alt` / `else`), `stateDiagram`, `pie`, `classDiagram`, `erDiagram`, `mindmap`, `timeline`, `gantt`, and `gitGraph`.

### Improved

- **GitHub-style Markdown preview (`plus-viewer`, `md-github.js`, `md-engine.js`).** The pure-JS renderer adds Primer light/dark typography, heading slugs and anchors, HTML alignment, themed `<picture>` and `#gh-light-mode-only` / `#gh-dark-mode-only` media, all five GitHub alerts with Primer icons, and interactive `<details>` sections. It handles aligned, horizontally scrollable GFM and HTML tables, task and definition lists, nested blockquotes, YAML/TOML frontmatter tables, footnotes with backlinks, red/green diff highlighting, inline and display LaTeX, `<kbd>`, color chips, and emoji shortcodes. Use `Ctrl+F` to search the preview and `Ctrl+S` to save edits.
- **Background work and Git status.** `perf-guard.js` shares a background task budget across mods and applies visibility checks and adaptive backoff under resource pressure. `git-cache.js` shares Git status across Changes, Diff, Files, and Spaces.
- **Session scanning and recovery.** Added `plus-daemon sessions delete`, fresh-scan controls, and scanner tests. `session-client.js` uses HTTP timeouts and backs off before retrying and recovering the daemon connection.
- **Sub-agent launches and live language switching.** `plus-daemon spawn` (`hcspawn`) matches the live Herdr foreground and background palette via display RPC. Windows dispatch and helpers prefer PowerShell 7 (`pwsh`) with a fallback when it is unavailable. Live bilingual switching covers all 24 `plus-*` mods, with 14 shared engines bundled on sync.

### Fixed

- Closing the last tab (`Ctrl+Shift+W`) or pane (`Ctrl+Shift+X`) returns to New Tab and preserves the workspace. Close the workspace itself from the sidebar.
- Rebuild input placeholders asynchronously when switching languages and remove duplicate Sessions and Sub-agents entries.
- Parse multiline HTML `<a>`, `<picture>`, and `<img>` elements and decode their entities correctly for linked badges and Star History. Normalize SVG view boxes and root backgrounds, handle `feDisplacementMap` compatibility, and fall back from embedded WOFF fonts for GPUI/resvg.

---

## [0.3.0] - 2026-12-02

### Added
- **Multi-Agent Conversation Manager (`plus-sessions` & `plus-daemon sessions`)**
  - Unified conversation browser, transcript viewer, and launcher supporting **Claude Code**, **Codex**, **Antigravity (`agy`)**, **Pi (`pi-coding-agent`)**, and **OpenCode** (SQLite `opencode.db` + JSON storage).
  - Supports docked right sidebar (`Sessions`), centered dialog (`Ctrl+Shift+H`), and fullscreen dual-pane tab modes, plus remote Herdr machine session inspection (`on`), starring, custom titles, Resume in Tab / Split Right, Fork Session (`--fork-session` / `fork`), **Cross-Agent Context Handoff**, and Markdown export to `plus-viewer`.
- **One-Herd Multi-Machine Mesh & `plus-daemon` (`plus-daemon/*`, `plus-machine-add`, `plus-status`, `plus-spaces`)**
  - Implemented zero-dependency Go companion daemon (`plus-daemon`) with RFC 5869 HKDF-SHA256 & RFC 7693 BLAKE2b-256 deterministic `10.144.x.y` VIP derivation, Ed25519 `HerdRootKey` / `NodeCert` / `EnrollGrant` offline QR pairing, and signed `RevokeCert` CRL gossip (`4401`).
  - Added non-privileged `easytier-core --no-tun --use-smoltcp` sidecar watchdog (`127.0.0.1:25888`), `PeerCenter` 3-table topology merger (`peer` + `route` + `peer-center`), 6-state anti-flap hysteresis reconciler (`hc machine add --via`), `< 2s` edge-triggered wake boost (`hc machine login`), and `:17501` zero-shell whitelisted protocol shim (`hp-dial/v1` + WebSocket `/hc`).
  - Upgraded `plus-machine-add` (`Ctrl+Shift+M`) with a pure-JS offline vector QR code generator (`src/shared/qrcode.js`), live Herd member topology cards, one-click EasyTier userspace binary installer, and SSH host compatibility, plus live `LAN`/`P2P`/`Relay` RTT badges in `plus-status` and `plus-spaces`.

---

## [0.2.0] - 2026-11-30

### Added
- **Bilingual UI & Live Language Switching (`中文` / `English`)**
  - Added shared reactive i18n module (`src/shared/i18n.js`) backed by Herdr's persisted `shared("plus.lang")` state; switching languages updates every docked panel, tab bar, status bar, context menu, dialog, and overlay immediately without restarting.
  - Added a **Display Language (`简体中文` / `English`)** switcher at the top of `plus-settings` (*Appearance & Language*).
  - Added quick language toggle actions directly inside the Command Palette (`plus-palette`).
- **Localized Command Palette (`plus-palette`)**
  - Added full Chinese & English Command Palette mod bound to `Ctrl+Shift+P` (and clickable from the bottom status bar), replacing the English-only built-in palette while keeping `Ctrl+Shift+L` / restore isolation.
  - Supports bilingual fuzzy search (search in Chinese or English regardless of current UI language), recent commands history, grouped browsing, keyboard shortcut badges, layout/theme switching, third-party `mod.json` palette discovery, and direct links to all `plus-*` dialogs.
- **Open-Source Readiness & Documentation**
  - Added Apache License 2.0 (`LICENSE`) and `NOTICE` attribution file aligned with upstream Herdr Desktop.
  - Added `CHANGELOG.md`.
  - Expanded bilingual documentation (`README.md` + `README_EN.md`) with real UI preview screenshots, keyboard shortcut reference, installation/troubleshooting guides, and architecture breakdown.

### Fixed
- **Markdown & Standalone Document Image Loading (`plus-viewer` & `md-engine`)**
  - Fixed critical bug where local images failed to render because Herdr's `fs.writeFile(path, Uint8Array)` silently wrote 0-byte cache files. SVG files now write directly as UTF-8 text (zero subprocess overhead), while binary raster images use safe binary copy with verified non-zero output and content-hash cache invalidation.
  - Dramatically accelerated remote HTTP/HTTPS image loading: replaced slow per-image Windows PowerShell `Invoke-WebRequest` calls with native `fetch()` for SVGs/badges and `curl.exe` with timeouts/compression for binary images, plus a two-tier memory + persistent disk cache (`.meta` sidecars) and concurrency throttling (max 6 concurrent fetches).
  - Added magic-byte format detection (`PNG`, `JPEG`, `GIF`, `WebP`, `BMP`, `ICO`, `SVG`) so extensionless URLs (e.g. `shields.io` badges, GitHub attachment URLs) cache with the true format and HTML error responses are rejected cleanly.
  - Added support for linked images (`[![alt](img)](link)`), horizontal badge rows, reference-style images (`![alt][ref]`), angle-bracket paths, URL-encoded local/Unicode paths, inline `data:image/*` URIs, multi-line HTML `<img>` tags with `width`/`height` hints, per-image **Retry** / **Open URL** buttons, toolbar **Reload Images**, and debounced preview re-staging while editing.
  - Fixed large SSH remote image staging on Windows by switching from inline PowerShell command-line base64 decoding to temp-file `certutil` decoding.

---

## [0.1.3] - 2026-11-29

### Added
- Unified **Git** experience across `plus-changes` (right docked sidebar) and `plus-diff` (fullscreen dual-pane Git view), with one-click toggle between docked and fullscreen modes.
- Integrated Git metadata across `plus-files` and `plus-viewer`: folder change badges, `.gitignore` indicators, file path commit history filtering, right-click Git actions, and a Git status & last-commit pill bar inside `plus-viewer`.
- Added middle-click and hover tab closing in `plus-tabs`.

### Improved
- Significantly sped up `plus-files` directory listing, caching, and visibility handling while eliminating PowerShell startup overhead.
- Deduplicated repeated workspace and Git buttons and refined font sizes and visual spacing.

---

## [0.1.2] - 2026-11-29

### Added
- Added localized Chinese Settings Center (`plus-settings`, bound to `Ctrl+,`) covering layout visual previews, light/dark themes, global zoom, terminal/UI fonts and ligatures, remote SSH machine management, notification sounds, app/core updates, and anonymous telemetry inspection.

---

## [0.1.1] - 2026-11-29

### Added
- Localized all Herdr Plus UI components to Chinese and added localized overlays: `plus-help` (keyboard shortcuts), `plus-picker` (quick jump), `plus-machine-add` (SSH machine setup), and `plus-worktree` (Git worktree management).

### Removed
- Removed legacy VS Code quick-open actions in favor of native Explorer, external terminal, and Antigravity integration.

---

## [0.1.0] - 2026-11-29

### Added
- Initial release of `herdr-plus` non-invasive layout (`src/layouts/herdr-plus.json`) and `plus-*` mod suite with PowerShell deployment and validation script (`scripts/sync.ps1`).
- Browser-style tab bar (`plus-tabs` & `plus-new-menu`) with inline `+` menu, pinned tabs, and busy-tab close protection (`plus-confirm`).
- Project-centric workspace management (`plus-spaces` & `plus-space-new`) with native folder picker, auto-scanned code directories, Windows path normalization, and terminal CWD calibration.
- IDE right panel (`plus-files` & `plus-changes`), GitHub-style Markdown & code/image viewer (`plus-viewer`), and unified side-by-side Diff + Git Graph commit tree (`plus-diff`).
