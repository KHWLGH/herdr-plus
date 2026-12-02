# Changelog

All notable changes to **Herdr Plus (`herdr-plus`)** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0/).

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
