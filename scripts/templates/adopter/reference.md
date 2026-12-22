<!-- TEMPLATE for .claude/workflow-core.reference.md, rendered by scripts/lib/adopter-skeleton.js.
     A `node scripts/…` command is spelled at the plugin root; core-owned-files.js
     appends the plugin provenance block. -->
<!-- CORE-OWNED. Written by workflow-core's init and REWRITTEN on every bump.
     Do not edit, and never import it. -->

# Workflow core — reference

## Switching a module on

The modules are `roadmap`, `governance`, `site`, `mutation` and `comments`. To switch one on, add it to `modules` in `.claude/workflow-core.json`, then run `node scripts/init-adopter.js --no-plugin-install`: it keeps the founder, modules and plugin pin already written. Commit what it wrote; the new rules load at the next session. Until a subject's switch is set, `check-gate-switches.js` refuses every commit.

## Repo-health checks on demand

The repo-health checkers — stranded claims, stale queue markers and git locks, stray scratch among them — run on demand with `node scripts/status-report.js`, or `--only <part of a name>` for some. A checker's finding never changes its exit code.

## Page checks under `site`

The core's one page check is `check-website-copy.js`, which refuses a land whose range adds, under `app/`, a banned tell from the brand sheet's §11. Add any other to `.husky/pre-commit.local`.

## This repo's own pre-commit gates

A pre-commit gate of this repo's own goes in `.husky/pre-commit.local`, which the core never writes. A commit does not source it: the core's pre-commit hook sources it in the range run alone, which `session-checkout.js land` makes once per land over the ticket's merged tree before its queue ref is pushed, its index that tree and HEAD the newest `main` commit it holds, so a gate reading staged content judges the ticket's whole range. It runs last, whether or not a core gate refused, in an `sh -e` subshell of the hook, so any failing command or `exit 1` refuses the land and is reported beside the core's own refusals; `gate_refuse "$?"` in place of `exit "$?"` lets the file's later gates run too; the queue lander's every-gate run sources it too, and its merge-only run skips it. A `.js`, `.cjs`, `.mjs`, `.sh` or `.py` script under `scripts/` or `.claude/` that it names and this repo lacks refuses every range run; a path under `$WFC_PLUGIN_ROOT` is not checked.

## This repo's own commit-message refusals

A commit-message refusal of this repo's own goes in `.husky/commit-msg.local`, which the core never writes. The core's commit-msg hook sources it last, on every route, whether or not a core check refused, in an `sh -e` subshell: `$1` is the message file, `$route` names the route so the file can stand down on a replay itself, and any failing command or `exit 1` refuses the commit. A `.js`, `.cjs`, `.mjs`, `.sh` or `.py` script under `scripts/` or `.claude/` that it names and this repo lacks refuses every commit; a path under `$WFC_PLUGIN_ROOT` is not checked.

## What a config key means

What a `.claude/workflow-core.json` key does where it is absent or wrong — which keys are derived, which switches default on, which bad values raise a fault — is in the plugin's `docs/agents/config-keys.md`.
