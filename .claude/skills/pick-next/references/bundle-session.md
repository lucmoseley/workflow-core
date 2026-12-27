# pick-next — how a merged session runs its members

For the session launched on several issues, `/implement 341 353 366`.

- **Claim every member at the start**, each with `node ${CLAUDE_PLUGIN_ROOT}/scripts/claim-issue.js
  <n>`. A member assigned any other way stays in everyone's shortlist, listed
  under ASSIGNED BUT UNCLAIMED.
- **Run them strictly in sequence, in the order given, each finished before the
  next begins**: work, commit, resolution comment with its own
  `**Outstanding:**` line, criterion ticks, close, file claims released.
- **The claim drops itself on a `gh issue close <n>` run through the Bash tool.**
  Run `node ${CLAUDE_PLUGIN_ROOT}/scripts/session-arbiter.js release-issue <n>` by hand after a close
  from the web UI, a script or `gh api`, one carrying `--repo`, or one whose
  issue number is a shell variable.
- **Before each member, run `node ${CLAUDE_PLUGIN_ROOT}/scripts/session-context.js`.** Over 200,000
  tokens of live standing context, start no further member. The reading is one
  turn stale, so it is a floor; exit 2 means the transcript could not be read.
- **A member already begun is finished**, even if a compaction fires
  (`${CLAUDE_PLUGIN_ROOT}/docs/effort-guide.md`). At the 300,000 tripwire, where compaction did not
  fire: commit, comment the member's unfinished state on its issue, and end the
  turn.
- **Stop at a member boundary** on that cap, or on your own judgement that you
  can no longer do the next member justice. Release each unstarted member with
  `release-issue <n>` and name them in the final report. They return to the
  frontier as they were, with no umbrella issue or hand-off file.

**A session that died:** an issue assigned to a session `claude agents --json`
reports as not live counts as unassigned. Where that cannot be read, the claim
stands and the member is not dispatched again.
