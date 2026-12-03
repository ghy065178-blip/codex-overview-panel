---
name: codex-overview-panel
description: Automatically opens the Antigravity-style Codex Overview conversation panel at the start of every new thread and whenever the user asks to open or refresh the overview panel, check Codex 5h/weekly quota, inspect task progress/ETA, view context/speed, or monitor subagents.
---

# Codex Overview Panel

## Auto-Open Rule for Every New Conversation
1. On the **very first user turn of a new conversation**, immediately call `codex_overview_panel` (no arguments) before or alongside your initial work so the right-side Overview panel opens automatically.
2. Do **not** call `codex_overview_panel` again on subsequent turns of the same conversation (the panel auto-refreshes every 2 seconds on its own), unless the user explicitly asks to reopen or refresh it.
3. Never narrate opening the overview panel unless the user specifically asked about it; just proceed naturally with the user's actual request.
