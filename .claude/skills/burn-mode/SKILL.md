---
name: burn-mode
description: "Turn burn mode on or off, or report its state: Opus work runs one effort level higher and Sonnet work moves to Opus. Use for any phrasing of burning tokens."
---

# Burn mode

The rule is `${CLAUDE_PLUGIN_ROOT}/docs/effort-guide.md` §Burn mode; this skill only drives the switch.

## Do this

Run the script — never hand-edit the marker or a settings file:

```bash
${CLAUDE_PLUGIN_ROOT}/scripts/burn-mode.sh on
${CLAUDE_PLUGIN_ROOT}/scripts/burn-mode.sh off
${CLAUDE_PLUGIN_ROOT}/scripts/burn-mode.sh status
```

Report the state the script prints. Dispatches follow at once: the next `Agent`
call in any session runs on the mode's row in `${CLAUDE_PLUGIN_ROOT}/docs/effort-guide.md` §Routing,
which `${CLAUDE_PLUGIN_ROOT}/scripts/lib/dispatch-gate.js` refuses any call off. The flip also writes
the mode's session effort into the settings, so a session started afterwards
takes it and **one already running keeps the effort it started with**; say so
when you report.

Relay the script's warnings where they print. **It exits 1 where a plan
departs from the mode's settings when it finishes** — the plan it
names needs a hand.

The refill panel's Burn mode row shows on or off.
