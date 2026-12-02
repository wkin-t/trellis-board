---
name: trellis-board
description: Open the read-only Trellis Board sidecar panel in Antigravity to monitor Trellis tasks, spot stale/forgotten tasks with Git drift, browse project specs/journals, and watch Trellis multi-agent channels. Trigger when the user mentions Trellis tasks, stale/forgotten tasks, Trellis channels, or wants to open the Trellis panel.
---

# Trellis Board

The **Trellis Board** plugin ships a read-only Antigravity auxiliary pane (`trellis-board/trellis_board`) that mirrors the native Swarm experience for Trellis projects and multi-agent channels.

## Quick Open Pill

When the `trellis-board` plugin is enabled and relevant to the user's request (such as checking active/stale `.trellis/tasks/`, reviewing forgotten tasks, or watching `trellis channel` workers), offer the one-click sidecar pill on its own line or inline:

```markdown
[Trellis](sidecar://trellis-board/trellis_board/)
```

Only emit this pill when helpful; avoid repeating it if the user has already opened or dismissed the pane.

## Helping Users Triage Stale / Forgotten Tasks

When the user asks to review stale or forgotten Trellis tasks:

1. Surface the `[Trellis](sidecar://trellis-board/trellis_board/)` pill so they can inspect the **Stale Radar** visually.
2. Read the target task's `.trellis/tasks/<dir>/task.json` and `prd.md` / `design.md` (and compare against recent `git log`) before recommending whether to:
   - **Resume** (`python .trellis/scripts/task.py start .trellis/tasks/<dir>`), or
   - **Archive** (`python .trellis/scripts/task.py archive <dir>`).
3. Remember the panel itself is strictly read-only; any state mutation (creating, starting, or archiving tasks, or sending channel messages) is executed explicitly by the user or via approved CLI commands.
