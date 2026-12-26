# pick-next — the band read and its two waves

Read at §4 of `${CLAUDE_PLUGIN_ROOT}/.claude/skills/pick-next/SKILL.md`, when the run says a band read
is required. Subagents read and size the bodies below; while they read, you launch
every issue whose dispatch no size can change.

## What gets read

**Every body below, for its write-set, size and gist**, except a warm entry's,
which has all three:

- **every issue in a tie band**, as you order each band whole;
- **every issue in `conflictGraph.nominated`** — no size yet, and sharing a
  non-stamp path with another candidate;
- **every issue in `writeSetCache.cold`** — no write-set, size or gist.

Take the lists from `--json`, as the text output caps them. Nomination changes
what is read, never what may be dispatched.

## Dispatching it

Split the issues across parallel `Agent` calls in a single message, each naming
`model: "sonnet"` (`${CLAUDE_PLUGIN_ROOT}/docs/effort-guide.md`). Each prompt carries, with every path
expanded to absolute — a prompt is text, so a variable in it stays unexpanded:

- its issue numbers, and the dump directory the run's `BODIES DUMPED` line
  names, holding one `<n>.md` each;
- a line of its own, `Artefact: <dump dir>/band-<k>.md`, the scratch file it
  appends each issue's findings to as it reads, never only at the end;
- what to return per issue: write-set, size (`small`, `medium` or `large`), a
  one-line gist, the section it edits, and any sentence holding it
  until a date or condition — no other body text. The section feeds §5's merge
  test and that sentence its disqualifier 2; both are for this run only;
- this command, to run the moment it finishes each issue, before the next, as a
  body not stored is read again next run:

  ```bash
  node ${CLAUDE_PLUGIN_ROOT}/scripts/pick-next-cache.js put <n> \
    --body-file "<dump dir>/<n>.md" \
    --write-set "a.js,b.ts" --size <s> --gist "<one line>"
  ```

  Hand it the dump file itself: a reformatted body stores a key nothing matches,
  and `put` still reports success. The fallback is `--body-hash <hex>`, from that
  issue's `writeSetCache.cold[].bodyHash`.

The subagent stores its own results; a parent that batches them loses them. Do
not grep the bodies for paths: `${CLAUDE_PLUGIN_ROOT}/scripts/lib/write-set-predict.js` already has.

## Watching it

`docs/agents/guard-registry.md` §Subagent dispatch governs the wait. Watch each
scratch file with one backgrounded command, `<output_file>` being the launch
result's:

```bash
node ${CLAUDE_PLUGIN_ROOT}/scripts/watch-artefact.js <file> 120 --log <output_file>
```

No `ListAgents` poll, foreground `sleep` or keep-alive. `STALLED` or `MISSING`
means the band is dead: abandon it, never waiting out the 600 s stream watchdog.
Its issues keep the provisional write-sets already stored and lose only sizes
and gists. When a band's completion notification arrives, `TaskStop` its watcher
first.

## Wave 1 — while they read

A candidate goes in wave 1 when all four hold:

- it is in neither `conflictGraph.nominated` nor `writeSetCache.cold`;
- it shares no non-stamp path with a candidate that is, as dispatching it would
  foreclose a merge the read may make possible;
- it is sure of a slot: fewer issues could still rank above it than there are
  slots in the `admission.js` read you take for this wave. Count every other
  issue in its tie band, as the read may reorder them; leave out `no command`
  rows and any issue §5 has already removed; <!-- ruling:R8505-2 -->
- §5 clears it: no substrate shared with a running session, and no self-gate.

A pair in `conflictGraph.mergeable` that passes §5's merge test goes in wave 1 as
one merged line: both sizes are already known.

Run §5 for that subset, its `admission.js` read included, write §6's lines and
launch them through §7, all before you wait on the read. The sum names what is
still pending:

> `Wave 1 of 2 — frontier 60: 3 dispatched + 37 disqualified + 4 no command + 16 pending band read.`

Wave 1 carries none of §6's three blocks. Then wait: outside a background job,
end the turn and the read wakes you; inside one, hold the turn on the band's
watchers (`rule:job-holds-turn`). **While the wave is open, every turn owes an
accounting line**; still waiting, re-state wave 1's.

## Wave 2 — the closing wave

When the read returns, run §5 for everything that was pending, re-reading
`admission.js`, as wave 1's sessions now run. Print the new sessions' lines
only, then the full sum and §6's three blocks:

> `Wave 2 of 2 — frontier 60: 5 dispatched + 51 disqualified + 4 no command.`

- `dispatched` counts both waves; the frontier and `no command` counts are the
  same in both sums. A pending count of 0, or a closing wave still carrying
  pending, is refused.
- **Where the read freed nothing new**, state the sum with no dispatch lines and
  make no second launch call: the launcher exits 4 on a set already dispatched.
- **A dead band still owes this wave**: nothing wakes the session for it, so
  write it off what the store already holds.
- In a background job this wave carries the mark any dispatch does.
