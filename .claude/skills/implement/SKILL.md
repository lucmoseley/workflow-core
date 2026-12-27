---
name: implement
description: "Implement a piece of work based on a spec or set of tickets."
disable-model-invocation: true
---

Implement the work described by the user in the spec or tickets.

If the user passes a ticket reference, fetch it from the issue tracker and state its title before starting. If the reference is ambiguous, ask.

Right after claiming a ticket, run `node ${CLAUDE_PLUGIN_ROOT}/scripts/read-hand-off.js <n>`. Where a parked session left a `**Hand-off:**` block on it, the script checks that its Base is an ancestor of HEAD, that each Done sha is on the pushed ref (the session's own queue ref where it stands) and that its diff passes `git apply --3way --check`. On `Usable`, apply the diff and continue from its Left line; on `Reference only`, say so on the ticket and start from HEAD (workflow-core#2391).

Run the typecheck or a test only when its verdict chooses your next edit — test-first red, the debug loop after a red or drop, a measurement, probe or mutation check — never to confirm finished work: commit and land, and the lander's full run is the gate (`rule:push-cadence`). The repo's test command is `commands.test` in `.claude/workflow-core.json`, which `node ${CLAUDE_PLUGIN_ROOT}/scripts/lib/workflow-core-config.js command test` prints (in an adopter, `scripts/` is the plugin root's). Where that is workflow-core's own `npm run test`, it narrows to your own unpushed commits and uncommitted files (workflow-core#1216); `test:changed` reads only the uncommitted ones, and `--changed <ref>` takes on every neighbour commit in its range (workflow-core#2182). There it selects the tests that read a changed document or fixture as well as those that import a changed module (mantahostels#2095).

A subagent you dispatch runs tests on the same terms, never to confirm its finished work; where it runs several files' tests, it runs them in one call of that command, every file as an argument (`<commands.test> <file> <file>…`), never one call per file — and its brief names the command and those terms. Per-file runs from parallel agents queue against each other and exhaust memory (workflow-core#1517).

Once done, use /code-review to review the work — through the Skill tool, `workflow-core:code-review` in a project with no `${CLAUDE_PLUGIN_ROOT}/.claude/skills/code-review/` of its own, where a bare `code-review` is the harness's built-in reviewer (workflow-core#1165). Its order: pin the tree your first commit will carry, dispatch the review axes on it in the background, then commit and land in the same turn, then dispose of every finding and record the review.

Commit your work to the current branch.
