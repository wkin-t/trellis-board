# Trellis Board

[中文文档](./README.zh-CN.md)

A **read-only** sidecar UI plugin for **Google Antigravity** desktop that brings a native Swarm-style live panel to **[Trellis](https://www.npmjs.com/package/@mindfoldhq/trellis)** workflows.

Built to solve two everyday pain points:
1. **Track live progress cleanly**: See active parent/child task hierarchies, exact execution stage order from `implement.md`, the highlighted next step, and working-tree file edits—all pinned under an Excel-style frozen summary bar.
2. **Never forget or lose track of tasks**: A built-in **Stale Task Radar** detects idle tasks, Git commit drift, modified `relatedFiles`, missing branches/worktrees, and completed-but-unarchived tasks without cluttering your active work.

---

## Features

### 1. Tasks, Ordered Execution Outline & Stale Radar (`Tasks` tab)
- **Frozen Total Progress Dock**: Pins the focused task's title, overall completion bar, active stage, and execution order directly beneath the tab bar while you scroll through detailed steps (toggleable with one click).
- **Single-Row Active Task Switcher**: Custom Antigravity-style popover menu grouped by *Active Session* and *Other In-Progress*, sorted by session activity → priority (`P0`–`P3`) → recency.
- **Ordered Execution Stages (`implement.md`)**: Parses stage headings (`##`), sub-groups (`###` / bold labels), checklist items (`- [x]` / `- [ ]`), commit hashes, and execution-order notes. Completed stages auto-collapse; the current stage auto-expands with sticky stage/subgroup headers and 2-line progressive disclosure (click any step to expand full notes).
- **Ordered Parent → Children Pipeline**: Preserves the exact `children` / `subtasks` order across active and archived tasks, rolls child activity up to parent freshness, and lets you jump seamlessly between parent and child tasks.
- **Stale / Forgotten Task Radar**: Adjustable `3d / 7d / 14d` thresholds combining directory mtime with read-only Git drift checks (only flags commit drift after `agingDays` so high-velocity repos never get false positives). One-click copy for review prompts, `task.py start`, and `task.py archive`.
- **Live Working-Tree Strip**: Collapsible single-row readout of uncommitted `git status` files; click any file or task doc (`implement.md`, `prd.md`, `design.md`, `task.json`) to open it directly in Antigravity's editor pane.

### 2. Multi-Agent Trellis Channels (`Board` / `Workers` / `Graph` tabs)
- Auto-discovers channels in `~/.trellis/channels/` (or `TRELLIS_CHANNEL_ROOT`) and prioritizes channels matching the active workspace bucket.
- **Board**: Live message/event feed with search, event kind filters (`Messages` / `All` / `Alerts`), participant filtering, and `Follow` auto-scroll.
- **Workers**: Displays lifecycle (`mid-turn` / `idle` / `done` / `error` / `killed`), unread pending count, and live in-turn activity parsed from Claude & Codex `progress` events (tool calls, MCP calls, streaming commentary, and recent step trail).
- **Graph & Forum Threads**: Zero-dependency interactive SVG communication graph (click a node to filter the Board) plus structured thread timelines for `forum` channels.

### 3. Project Docs (`Docs` tab)
- Quick access to `.trellis/workflow.md`, `.trellis/spec/**`, and `.trellis/workspace/**` developer journals—click to open directly in the host editor.

### 4. Native Look & Ultra-Low Footprint
- **Native Antigravity Aesthetic**: Airy borderless monochrome UI synced automatically to Antigravity's light/dark CSS theme variables (`preload.js`). Zero external fonts or CDN requests.
- **Minimal CPU Overhead**: Per-task `mtime/size` disk cache, Git `HEAD`-keyed drift cache, TTL archive/docs cache, ETag short-circuiting, and adaptive polling (`5s` normal / `2s` when a channel worker is mid-turn / `60s` when hidden). Benchmarked at **~14 ms** average warm poll on a repo with 50 active tasks and 327 archived tasks.

---

## Requirements

- **Antigravity Desktop** (with Sidecar & Plugin support)
- **Node.js `>= 20.0.0`** (zero npm runtime dependencies)
- **Git** (optional, for read-only working-tree and commit-drift indicators)
- Projects using **Trellis** (`.trellis/` and/or `~/.trellis/channels/`)

---

## Quick Install

```bash
git clone https://github.com/wkin-t/trellis-board.git
cd trellis-board
npm run install:plugin
```

That's it:
1. `npm run install:plugin` builds a self-contained bundle and copies it into `~/.gemini/config/plugins/trellis-board` (without modifying `~/.gemini/config/config.json`).
2. Antigravity discovers the plugin automatically. Open **Trellis** from the conversation header `+` menu, or toggle it in **Customizations → Plugins → Trellis Board**.
3. On subsequent updates, simply re-run `npm run install:plugin`—the sidecar detects the updated `build-meta.json` and restarts cleanly via `restart_policy: "always"`.

> **Note for Windows users**: Antigravity's plugin scanner skips Windows Directory Junctions (`ReparsePoint`), and a running sidecar holds its working directory handle. `install:plugin` intentionally installs as a real directory and updates files in-place so upgrades succeed without manual process kills.

---

## Monorepo Layout

```text
trellis-board/
├── packages/
│   ├── core/      # @trellis-board/core — pure read-only scanners, parsers, reducers & path guards
│   ├── sidecar/   # @trellis-board/sidecar — Antigravity SidecarApp HTTP API & standalone preview server
│   ├── ui/        # @trellis-board/ui — zero-CDN vanilla HTML/CSS/JS frontend
│   └── plugin/    # Installable Antigravity plugin manifest, sidecar.json, Skill & SVG logo
└── scripts/
    ├── build-plugin.mjs    # Bundles self-contained dist/ into packages/plugin
    └── install-plugin.mjs  # Builds & installs/updates ~/.gemini/config/plugins/trellis-board
```

---

## Development & Testing

```bash
# Run all unit tests (Node built-in test runner, zero deps)
npm test

# Preview locally in any browser (pass any local Trellis project path via ?workspace=)
npm run dev
# Then open: http://127.0.0.1:4791/?workspace=/path/to/your/project

# Build standalone plugin bundle only
npm run build:plugin

# Build & update installed Antigravity plugin
npm run install:plugin
```

---

## Security, Privacy & Compliance

- **100% Read-Only**: Declares `allows_user_interactions: false`, registers `GET` routes only, and never mutates `.trellis/`, Git state, or `~/.gemini/config/config.json`.
- **Official Extension Surface Only**: Uses Antigravity's documented plugin manifest (`plugin.json`), sidecar manifest (`sidecar.json`), `sidecar_sdk`, and `SKILL.md` conventions.
- **Strictly Local & Zero Telemetry**: Binds to `127.0.0.1` only; reads only the active workspace (or an explicitly entered local directory) and `~/.trellis/channels/`. Strict Content Security Policy (`default-src 'self'`) with zero outbound network calls.
- **Path-Traversal Guard**: Every file URI passed to the editor is verified via `realpath` containment against the resolved project root.

---

## License

[MIT](./LICENSE)
