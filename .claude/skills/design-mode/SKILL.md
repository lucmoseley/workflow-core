---
name: design-mode
description: "Turn design mode on or off, or report its state: the `impeccable` frontend-design plugin, off by default. Use for any phrasing of switching design mode, the design plugin or skills on or off, a design session starting or ending, starting a design ticket's session, or why the design skills are unavailable."
---

# Design mode

`impeccable@impeccable` is off by default. Its hooks are cheap (a native binary, under 0.1 s a call), but after a session edits a UI file its `Stop` hook injects a findings list to triage, pulling a non-design session into design work, and it writes `.impeccable/hook.cache.json` in the work tree (health-and-fitness#939).

impeccable loads only at session start: a running session cannot turn it on, and a subagent can neither load it nor dispatch critics. So a design pass runs in a session started with it on.

## A design ticket

Label the ticket `design-pass`, then dispatch it as any other (`${CLAUDE_PLUGIN_ROOT}/scripts/dispatch-sessions.js <model> "/implement <n>"`, or let the refill loop take it). The dispatcher reads the label and starts that session with impeccable on (workflow-core#8183).

**That one session runs every critique pass, re-check and final itself**, dispatching the critics as its own subagents. It never starts a child `claude --bg` for a pass and waits on it.

## One session by hand

```bash
claude --bg -n "<name>" --settings '{"enabledPlugins":{"impeccable@impeccable":true}}' "<prompt>"
```

The same `--settings` works on `claude` and `claude -p`. Always pass `-n`: unnamed, the harness names the session from its prompt, and the founder cannot tell it from the session it sits beside.

## The repo-wide switch

Run the script; never hand-edit `enabledPlugins`:

```bash
${CLAUDE_PLUGIN_ROOT}/scripts/design-mode.sh on
${CLAUDE_PLUGIN_ROOT}/scripts/design-mode.sh off
${CLAUDE_PLUGIN_ROOT}/scripts/design-mode.sh status
```

It writes the work tree's tracked `.claude/settings.json`, so the change is either committed (on for every session) or left as a dirty file. Prefer the two routes above.

Report the state the script prints. On `on` and `off`, **say plainly that the session must be restarted before the skills load**: the status line reads `.claude/settings.json` live, so it flips to `design: ON` at once, while the plugin is read only at startup. The status-line segment lives in `~/.claude/statusline.sh`, user-level, and latches each session's boot state to show `(restart)`.
