---
name: pick-next
---

# pick-next

`${CLAUDE_PLUGIN_ROOT}/scripts/pick-next.js` produces the shortlist; **this skill carries the
judgement**: rank the ties, dispatch every issue that can start now, launch
them, and update the refill loop.

**The tracker is read-only here**: show which issues are urgent and who marked
them, and leave every label as it is. **One write is yours: discharging a met
condition gate** (§3's GATED).

## The loop

### 1. Resolve the goal, if there is one

With no goal, skip this step and run the script bare. Otherwise **print the set
before anything is ranked**. `--goal` takes issue numbers, `drain <ref>` or
`unblock <ref>`:

- **"drain #X" and "unblock #X"** — pass the text as `--goal`, unchanged. The
  script prints the set as `GOAL SET` (`goalSet` in the JSON). A `<repo>#N` ref
  resolves for a drain; an unblock in another repo is refused, as only that
  repo's run walks it.
- **Bare issue numbers** (`#116 #117`) — that set as written, never widened.
- **Any other text** — turn it into a set of issue numbers, off one call read in
  memory:

  ```bash
  gh api "repos/{owner}/{repo}/issues?state=open&per_page=100" --paginate \
    --jq '.[] | select(.pull_request == null) | {n: .number, parent: .parent_issue_url, title, labels: [.labels[].name]}'
  ```

  It prints one JSON object per line, not an array. Keep the founder's text
  verbatim: §8 hands the loop the text with this set.
- **A roadmap phase ("clear Phase 0")** resolves thin, as only a handful of open
  issues carry a `<card-id> — ` title prefix. Name the ones that matched and say
  the rest of the phase has no open issue.

A word naming a sibling checkout (a home-directory folder carrying
`.claude/workflow-core.json`) is no goal text: set it aside for §8's `--repo`.

### 2. Run the script

In one message, hold the refill loop's launches and run the script:

```bash
node ${CLAUDE_PLUGIN_ROOT}/scripts/refill-loop.js set --hold-launches 20
```

```bash
node ${CLAUDE_PLUGIN_ROOT}/scripts/pick-next.js [--goal <§1's set or form>] [--limit 15] \
  --dump-bodies "$PWD/.claude/tmp/pick-next-bodies/${CLAUDE_CODE_SESSION_ID:-$$}"
```

The hold keeps a running loop out of this run's slots and gates for 20 minutes;
run it again just before §7's first launch call. A refusal (`the loop was never
started`) means there is no loop to hold: carry on.

**Always pass `--dump-bodies`**: it writes one `<n>.md` per open issue, which §4
reads. `--no-log` is only for a run made to exercise the tooling, and
`--no-prewarm` only for one diagnosing why a ticket keeps going cold.

**Wait for the harness's exit notification, never a `sleep`.** A run takes about
0.2–0.25 s per open issue; look at it when nothing has printed after about three
times that. Say once that the run is going, and how long a band read will take
where the run needs one.

**Read the report, not the text output, and never re-run for `--json`**: every
run writes it all to `.claude/tmp/markers/.pick-next/last-run.json`, the file
the output's last line names. Only `FULL JSON NOT WRITTEN` calls for a `--json`
re-run. **Check `generatedAt` and `repo` before trusting the file** — it holds
whatever ran last, a `--repo` or `--no-log` run included, and a run that died
leaves the previous report. `--json` below means a field of this file. In it:

- **`summary`** is what §6's message is written from, in one read: the frontier,
  `no command` and owed-work counts, the rotted containers, the warm /
  provisional / to-derive split, the proposed set with each member's `takes:`
  value, write-set and launch prompt, and any readiness-unknown count or bad
  `takes:` labels. Its `admit`, `freeSlots` and `reclaimable` go stale: §5
  re-reads them.
- **`frontier`** is the whole frontier; `--limit` cuts only the printed table.

**The sort levels, in order:** open `bug` → `urgent` → goal-set membership → a
`waiting:external` stall past 7 days → ticket type (`wayfinder:grilling`,
`wayfinder:prototype` and untyped `takes:wayfinder` first) → chain depth plus
CLOSES plus AGE → transitive downstream reach → collision estimate → issue
number. The first three pass to an issue from anything it holds out, as a
blocker or as a child; DEPTH is the longest chain to that tier. DEPTH and REACH
count each open ancestor, and CLOSES the ancestors that close with the issue,
each its parent's only open child. AGE is the issue's own full weeks since
`createdAt`, blank in the table at 0. The GOAL column reads `yes` for a goal-set
member and `via` for an issue holding one out.

TAKES is the command that opens the issue (`docs/agents/triage-labels.md`
§`takes:`). `none`, or two values joined by `+`, is a labelling defect (§6).

### 3. Read the caveats

These change what *you* do; relay one only where §6 asks for it.

- **DEGRADED** — an issue whose readiness could not be read was held out of the
  shortlist.
- **POSSIBLE FILE COLLISIONS** — bodies naming the same file: `possible
  collision` pairs two candidates, `in flight` pairs one with an issue a live
  session has claimed. An input to §5's substrate test, never its answer: a body
  may name a file it only refers to, and one naming no file can still collide.
  The printed in-flight list is capped; `--json` carries every pair. Held files:
  `node ${CLAUDE_PLUGIN_ROOT}/scripts/session-arbiter.js list`.
- **A goal band is a boost, not a filter.** Issues outside the goal still
  dispatch.
- **PROSE SELF-GATES** — a `**Blocked on** #<n>` line still open is already out
  of the frontier. **`NAMES NO ISSUE NUMBER` is not**: nothing excludes it, so
  each one is §5's disqualifier 2 unless you can show its condition has
  happened.
- **PULLED IN FROM OTHER REPOS** — issues elsewhere that hold one here out.
  Report them; the refill loop launches them from their own checkout, and
  `HELD OUTSIDE THE LOOP` means no checkout here tracks that repo.
- **GATED** — a condition gate is yours to judge. For each `**Gated on:**` row
  carrying a `check:`, run `node ${CLAUDE_PLUGIN_ROOT}/scripts/check-gates.js --issue <n>` and read
  the reading against the condition; no exit code is a verdict.
  - **Met:** comment the evidence on the issue, strip the marker line and its
    `**Gate basis:**` line, and re-run the script so the issue enters the batch.
    Leave a gate naming a `queue/duet-<n>` ref in place, met or not: the Duet
    dispatch settles it (`docs/agents/duet-dispatch.md` step 1).
  - **DEAD, NO-OUTPUT, OVER-BUDGET, NOT-A-COMMAND, RELEASE-ANCESTRY or
    TRACKER-RUNS** is neither met nor unmet: repair or delete the segment.
  - **No `check:`** — §5's disqualifier 2, unless you can show the condition has
    happened.

### 4. Break the tail with judgement

Issues level on every sort level above issue number are a **tie band**. Its
printed order is issue number, which carries no meaning, so you order it. Two
issues that differ on any level above it, AGE included, are no tie.

**First read the run's band-read line** — `bandReadRequired` in `--json`, or
`BAND READ REQUIRED THIS RUN` / `NO BAND READ REQUIRED THIS RUN`:

- **Not required** — dispatch no subagent and store nothing. Take every
  write-set as given, order the ties off the gists you have, and go to §5. The
  pairs in `conflictGraph.mergeable` still go through §5's merge test.
- **Required** — **read `references/band-read.md` and follow it.** It splits
  the bodies across subagents, which size every one they read, and has you
  launch a first wave while they read.

**Order every tie band whole, never a sample of it**, off the subagents' gists,
or the stored ones where no read was required. A body you must open yourself is
in §2's dump directory; use `gh issue view` only where the run could not dump
them, and say so.

1. **The adopter's ranking rules come first.** Read them on every run, at the
   path `node ${CLAUDE_PLUGIN_ROOT}/scripts/lib/workflow-core-config.js pick-next-ranking` prints, and
   open any file a rule points at. No such file means no rules.
2. **Then what the script cannot see:** which unlocks a decision others wait on,
   which is cheap enough to finish in one session, which the user has context on
   now, which has gone stale enough that its body no longer matches the tracker.

Both order ties only and never move an issue across a sort level.

**A write-set the run predicted (`writeSetCache.provisional`) is a guess**:
trust it on `docs/doc-map.md` alone. It never refuses or reorders a candidate,
and its `predictedSize` is not a size — §5's merge test reads `sizeBand` only.
A warm entry's write-set, size and gist stand as given, except one marked
`unrevalidated`, whose paths may have been renamed.

**Done when** every issue in a tie band carries a write-set, and each band is
ordered.

### 5. Re-pick: dispatch every issue that can start now

Answer one question: *given what is running, which issues can start right now?*
**Admit by default and remove only on a named disqualifier**, to the largest set
admission allows. A candidate you cannot name one for is dispatched; a sense that
the set is crowded is not one.

**Remove a candidate only for one of these:**

1. **It shares a substrate** with a running session, or with a member already in
   the set. Read write-sets, not §3's collision pairs, which are the floor. Try
   the merge test below first; where it fails, keep the one §4 ranked higher.
2. **It is self-gated** — its own body holds it until a date or condition you
   cannot show has happened. Quote that sentence, so the user can overrule it.
   The script already excludes `**Gated until:** YYYY-MM-DD — <why>` and
   `**Gated on:** <condition> — check: <command> — abandon if: <clause>`, so
   this covers a gate written any other way, §3's `NAMES NO ISSUE NUMBER` rows
   included.
   Judge it off the body, never off a cached `gist`, which has no field for a
   gate. **A line on how the session must run is never a gate** — a permission
   mode, "interactive", "founder approving each write". Dispatch it; an
   auto-mode refusal is handled per `docs/agents/rules/founder-handover.txt`.
3. **Admission has no slot left.**

#### Substrate or stamp

A ticket's write-set splits in two, every file it writes one or the other:

- Its **substrate** is where the work lives: the files it opens early and edits
  throughout. Two issues sharing one cannot run together, and neither can run
  against a session already holding one.
- Its **stamp** is a file it writes once, at the end, to record a result: on this
  repo, canonically a `docs/doc-map.md` §B entry. **Issues sharing a stamp run
  together.**

Judge by **when** the ticket writes the file, never by how many candidates name
it. A file holding part of the work itself is a substrate, however small the
edit. **Dispatch on a tie**, such as a body that names no file for its work, as
the two errors are not equal: a substrate misread as a stamp costs one merge
conflict, while a stamp misread as a substrate holds work back and nobody finds
out.

**Two paths are stamps by ruling, for every ticket: `docs/doc-map.md` and
`CLAUDE.md`.** The `DOC-MAP QUEUE` the run prints is therefore no blocked queue:
read down it to the admission figure. A path joins them only on a ruling. Where
a ticket's whole output is one `CLAUDE.md` clause, merge it with the others like
it.

**Before classifying `docs/reference-roadmap.html` or `docs/roadmap-digest.md`,
read `references/roadmap-file.md`**: that pair is judged per ticket.

The run's `SUBSTRATE-CONFLICT GRAPH` (`conflictGraph`) is an input to this test,
never its answer. It shows which candidates name one file, which files a running
session holds, a proposed disjoint set, and the `mergeable` pairs, which share a
file and are both `small`: the rest of the merge test is yours. It cannot tell a
substrate from a stamp, so its proposed set drops issues you should dispatch.

#### Merging: several issues, one line, one session

A candidate merges onto a dispatch-set member's line when all of these hold:

- it works in the **same file** as a member already on that line. One such member
  is enough: the others may share no file with it; <!-- ruling:R8505-1 -->
- its **edit target is disjoint** from theirs in every file it shares with them —
  the section, not just the file;
- **every issue in the merge is sized `small`**, by a band read's `sizeBand`;
- all of them carry the same `takes:` value;
- none has `unclosedLaunch` on its `frontier` row.

A merge takes no admission slot of its own, so a candidate ranked below the last
slot still joins. Whether the file is a substrate or a stamp does not matter
here, there is no cap on members, and a merge is never refused on cost
(`references/measured-figures.md`, "Merging pays"). A member that blocks another
open issue goes first. How the launched session works through its members:
`references/bundle-session.md`.

**Retro-sweep findings bundle by their own rule.** The run prints `RETRO TRIAGE
BUNDLES` (`retroBundles`, entries `{issues, prompt}`). Each entry is one
session, one slot, one §6 line (`**<n>, <n>** - takes:triage`) and one §7
prompt, copied as printed and never rebuilt from `issues`. Other `takes:triage`
issues launch singly.

#### Admission

**Immediately before writing §6's lines, once per wave, run**

```bash
node ${CLAUDE_PLUGIN_ROOT}/scripts/admission.js
```

It reads the machine as it now stands and prints the slot count. Exit 0 admits,
exit 1 is a HOLD, and **exit 2 — a figure it could not read — means start
nothing**: an over-admission freezes the machine.

Compare the set with `min(the run's DISPATCHABLE FLOOR, that slot count)`. Where
the set is smaller, dispatch the difference or name why in `Not launched:`. The
floor over-counts, so a set below it is ordinary.

- **A `reclaimable` row** means the headroom is understated (`unknown
  (<reason>)`: by an unknown amount). Size the set on the figure as read and do
  not reap: each session you start reaps on its way up.
- **The `test suites` row never caps the set.** It governs concurrent suite
  launches, one whole suite at a time, and `${CLAUDE_PLUGIN_ROOT}/scripts/guard-dispatch.js` applies
  it inside each session (`${CLAUDE_PLUGIN_ROOT}/docs/environment.md` §6).
- **Memory is rarely what binds.** Where a substrate is the real ceiling, name
  that file.

#### Account for the whole frontier

**Done when** every frontier issue is dispatched, carries one of the three
disqualifiers, or sits in the band **no command opens** — and the three counts
add up to the frontier's size. Do that sum before you write §6's line.

**`no command` is a band, not a fourth disqualifier**: `takes:human` issues,
which are unblocked founder work sitting idle, plus any `takes:children`
container whose last child has closed. Copy the figure from the RUN SUMMARY,
never count it.

<!-- guard-registry:begin -->
<!-- Every rule here carries **Enforced** / **Advisory** / **Unenforced** / **Unenforceable**; `${CLAUDE_PLUGIN_ROOT}/scripts/check-guard-registry.js` gates it. -->

- **Every dispatch or hold message states that sum, on the run's own frontier and `no command` counts.** **Enforced** (mantahostels#844, mantahostels#1321, mantahostels#1486, mantahostels#1626): `${CLAUDE_PLUGIN_ROOT}/scripts/guard-selection-sum.js`, a `Stop` hook, blocks a message that omits the line, does not add up, or states another count — at most **3 blocks a session per stake tier**, then silent. It examines only a session ${CLAUDE_PLUGIN_ROOT}/scripts/pick-next.js has run for without `--no-log`.
<!-- guard-registry:end -->

**An empty set is a hold. Say which of these caused it, and what would clear
it:**

- **Nothing new is unlocked** — the top candidate is the one from before the
  last close, and no closed issue cleared a blocker.
- **Every candidate shares a substrate**, with a running session or with each
  other.
- **Headroom below one slot** — admission says `HOLD`.

**The set is recomputed on every issue close**, not when it has drained. A
recompute costs only the issues created or edited since the last run, so never
skip one as expensive.

### 6. Dispatch

Print only what changes what the user does next. One line per session, in start
order, with no preamble above them:

> **`<issue number(s)>`** - `takes:<value>`. More info only where
> absolutely essential.

A merged bundle is one line, its issues comma-separated in work order, with the
`takes:` value once. Titles, gists and the merge rationale are never printed:

> **341, 353, 366** - takes:implement. workflow-core#341 first: it blocks workflow-core#412.

Essential info is a blocker: a self-gate to check first, a file a running
session holds, a decision or measurement it needs, a sequencing constraint
against another issue, or a body stale enough to mislead. With none, the line
ends at its `takes:` value.

Then §5's sum, always, on a line of its own:

> `Frontier 60: 5 dispatched + 51 disqualified + 4 no command.`

`Frontier` is every issue the run left unexcluded, never the `--limit` table or
the goal set. `dispatched` counts issues, so a bundle counts each member. Mark
rotted containers for retagging. Issues under `ALREADY DISPATCHED` were launched
inside the last hour and are outside the frontier; `DISPATCH LEDGER DEGRADED`
means none could be excluded, so the launcher may drop some.

**Then three blocks, on every dispatch or hold** — on a two-wave dispatch, the
closing wave only:

> **Not launched:**
> - no admission slot: workflow-core#1317, workflow-core#1320
> - gated in its body: workflow-core#1332 — "<the gating sentence>"
>
> **Memory:**
> <the `memory` rows of the latest `admission.js` read, verbatim>
>
> **Open:** <the RUN SUMMARY's `open tally` row, verbatim>

`Not launched:` names by number every frontier issue that did not start, under
the first reason that applies: `no command`, `file held by a running session`,
`shares a file with #<n>`, `gated in its body`, `no admission slot`, `already
dispatched`, `allowance cap`, `memory refused at spawn`, `launch failed`. Start
from `--json`'s `notLaunched`, keeping its file and session details; confirm or
clear each provisional `shares a file`, quote disqualifier 2's sentence, re-set
`no admission slot` on §5's re-read, and add §7's drops. A merged issue counts
as launched.

<!-- guard-registry:begin -->
<!-- Every rule here carries **Enforced** / **Advisory** / **Unenforced** / **Unenforceable**; `${CLAUDE_PLUGIN_ROOT}/scripts/check-guard-registry.js` gates it. -->

- **Say `none` rather than omitting the `Not launched:` block.** **Enforced** (mantahostels#1321, workflow-core#592): the same `${CLAUDE_PLUGIN_ROOT}/scripts/guard-selection-sum.js` hook blocks a dispatch message with no such block where the sessions dispatched, both waves together, reach the free slots ${CLAUDE_PLUGIN_ROOT}/scripts/pick-next.js measured; it shares the sum rule's cap of 3 blocks. **Its reasons, `Memory:` and `Open:` are Unenforced.**
<!-- guard-registry:end -->

Then only these, one line each, where each applies:

- **Hold** — which of §5's causes, and the single event that lifts it. A hold
  still ends at §8.
- **A window the set closes** — a candidate takeable only while nothing runs,
  which starting the set forecloses.
- **A labelling defect** — a frontier issue whose `takes:` reads `none` or two
  values joined by `+`, pointing at `npm run check:labels`. Frontier-wide, not
  the dispatch set.
- **DEGRADED** — one clause: the shortlist is not the whole frontier.
- **Come back when an issue closes, not when the set drains.**

### 7. Launch

**Start the set yourself; it needs no confirmation.** One call per wave, one
prompt per §6 line, in the same order:

```
${CLAUDE_PLUGIN_ROOT}/scripts/dispatch-sessions.js "/<skill> <issues>" ["<prompt>" ...]
```

**A lone issue's prompt is its `prompt` in `summary.proposed` (or its `frontier`
row), copied as printed, never composed.** A bundle's is the launch command:
`"/implement 341 353 366"`. Launch by this script alone, never `claude --bg` or
`claude agents --model`: it applies the allowance cap and drops duplicates.

A second wave's call sees the first wave's sessions as running, and
charges each of them against the cap below at a full session's spend — yet <!-- ruling:R7738-134 -->
still launches one while the bar reads under 100%.

**Read what it printed before believing §6's list ran in full** — a partial
launch exits 0:

- **`CAPPED: launching N of M on the <bar> bar`** — a rate-limit bar is near its
  limit, so only the first N of the set, in order, started.
- **`Launching N of M set(s)`** — it dropped members already dispatched, naming
  each on stderr.
- **Exit 3** — a bar at 100%, or no trustworthy reading of one: it says which,
  and an unreadable bar is likely transient, so re-run.
- **Exit 4** — every member was already dispatched, or the drop list could not
  be read.

`--force` skips the cap and the duplicate drop, never the memory re-read before
each spawn. `--force-memory` skips that re-read alone; the CPU ceiling still
holds. `--dry-run` prints the commands and starts nothing.

**Top up a duplicate drop before sending the message.** The slots it freed are
still yours: re-read `node ${CLAUDE_PLUGIN_ROOT}/scripts/admission.js`, then launch the next
candidates in §4's order, with no fresh `pick-next.js` run, until the slots or
the candidates run out. **A `CAPPED:` cut frees nothing and is never topped
up.** The message states the combined total, and `Not launched:` loses each
issue the top-up started.

**Report what every call printed**: its `Allowance OK: week N%, session N%` or
`CAPPED:` line, and any `WARNING:`, `NOTE:` or refusal in full. On a refusal the
set is not started, and §6's lines stand as the record of what to launch once
the bar refills. Dropped members go in `Not launched:` under the launcher's
reason.

### 8. Send the refill loop what this command asked

**Every run ends here** — after §7's last launch call, and equally after a <!-- ruling:R7738-618 -->
hold, an admission refusal or a launcher refusal: release §2's launch hold, then
run once

```bash
node ${CLAUDE_PLUGIN_ROOT}/scripts/refill-loop.js set --release-launches
node ${CLAUDE_PLUGIN_ROOT}/scripts/refill-loop.js start --unless-stopped [--repo <dir>]… [--goal '<bare issue numbers, or the drain or unblock text>']
```

and, for a free-text goal, `start` carries no `--goal`; follow it with

```bash
node ${CLAUDE_PLUGIN_ROOT}/scripts/refill-loop.js set --goal-issues '<dir>#N,<dir>#N…' --goal-text '<the text, verbatim>'
```

so the loop's goal reads `topic "<text>"`, never a bare list of numbers. Every <!-- ruling:R7738-950 -->
goal value goes inside single quotes, each `'` in it written `'\''`: an unquoted
`#` starts a shell comment.

- **`--repo`** ticks each sibling checkout the founder's command named, by its
  directory name.
- **`--goal`** replaces the loop's goal with §1's bare issue numbers, each ref
  written `<dir>#N`, or with the `drain` or `unblock` text.
- **`--goal-issues`** takes §1's set, comma-joined.
- Never pass a mode.

`start` undoes no setting: a stopped loop stays stopped and a paused one paused.
**Where a call is refused, the whole call did nothing:**

| Refusal | Then |
|---|---|
| `start`: a `--repo` | run it again without that directory, and drop its refs from `--goal-issues` |
| `start`: a `--goal` ref | copy the refusal, and run it again without `--goal` |
| `set`: a ref named closed, not ticked or not served | drop that ref and run it again; with no ref left, skip it |
| `set`: a ref that will not read | run it again unchanged |
| either: a busy lock | run it again unchanged |
| a damaged control file (exit 1) | copy the line naming it into the message |
| `start`: anything else | skip `set --goal-issues` |

Copy the lines `start` and `set` print — the loop's state, mode, repos, goal,
seats, and that this repo is unchecked on the panel — and any `WARNING:`, into
the message. **Unenforced**: no hook checks the call was made.

---

`references/measured-figures.md` holds the evidence behind the figures and
rules above. Read it only when a run needs a figure or its condition.
