---
name: retro-sweep
---

# retro-sweep

One run reviews a week's sessions from every repo that runs the plugin for
**environment faults** — what in the hooks, guards, scripts, skills or
steering let a session go wrong — and files only the ones no tracker, file or
later commit already covers. Spec: workflow-core#948.

**Run it from the workflow-core checkout.** The run files issues and commits one
record line; it never edits `CLAUDE.md`, the always-loaded pool or any
finding's target. Dates and weeks are UTC throughout.

## 0. Mode and inputs

- **`weekly <due-issue>`** (the default, from a "Weekly retro due" issue):
  `node ${CLAUDE_PLUGIN_ROOT}/scripts/lib/workflow-core-config.js retro-count` prints N. Exit 1 is
  its SKIP line — `retro.weeklyCount` is unset because calibration has not
  set it: **stop**, run nothing, and comment that line on the due issue,
  leaving it open; the route out is the open calibration ticket
  (`gh issue list --search "retro calibration in:title"`). Exit 2 is a
  malformed key: stop and comment the BROKEN line the same way.
- **`calibrate <week-start-date> <ticket>`** (the calibration ticket): 12
  sessions — the top 8 by signal plus 4 random controls — from the week
  starting that date. Where the ticket names no week, take the latest
  **finished** one: its start at least 7 days before now (`date -u`). The
  seed is
  `<ticket>-<week-start-date>`.

Scratch: `R="$PWD/.claude/tmp/retro-sweep/<UTC date>-<mode>"`, then
`mkdir -p "$R/snapshot"`. Everything the run writes before step 7 goes under
it. Pin `H=$(git rev-parse --short HEAD)` now: the briefs and the record
carry this one value.

## 1. Pick

- weekly: `node ${CLAUDE_PLUGIN_ROOT}/scripts/pick-retro-sessions.js --top <N> > "$R/picks.json"`
- calibrate: `node ${CLAUDE_PLUGIN_ROOT}/scripts/pick-retro-sessions.js --calibrate --week <date> --seed <seed> > "$R/picks.json"`

The picks are `.sessions[]`. Calibrate picks carry `pick`, `"rank"` or
`"control"` (weekly picks are all `"rank"`), and a control's `rank` is its
place in the whole pool. Zero picks: skip to step 7 with an empty `picks`,
§6c first in weekly mode, then step 8.

## 2. Tracker snapshot — once, before any coverage check

The trackers are the union of `node ${CLAUDE_PLUGIN_ROOT}/scripts/lib/workflow-core-config.js corpus`
and each picked repo's own, read as
`CLAUDE_PROJECT_DIR=<repoRoot> node -p "require('$PWD/scripts/lib/workflow-core-config.js').resolveKey('tracker')"`.
For each:

```
gh issue list --repo <owner/name> --state all --limit 10000 \
  --json number,title,body,state,closedAt,createdAt,labels > "$R/snapshot/<owner>-<name>.json"
gh api --paginate "repos/<owner/name>/issues/comments?per_page=100" \
  --jq '.[] | {issue: (.issue_url|split("/")|last|tonumber), created_at, body}' \
  > "$R/snapshot/<owner>-<name>.comments.jsonl"
```

Re-run an empty or failed call once; a tracker
still failing is named on the close's `**Bound:**` line, and its candidates
take the live search instead. Every coverage search after this reads these
files (`jq` over `title` and `body`) — a candidate's, and §6's for every
other issue the run files; a live `gh search issues` is a second look only
(`brief.md` §3).

## 3. Reduce

For each pick: `node ${CLAUDE_PLUGIN_ROOT}/scripts/retro-transcript.js <transcript> --out "$R/<sessionId>.txt"`.
Subagent logs fold in on their own. A non-zero exit drops that pick from
the run; record why in step 7.

## 4. Dispatch one subagent per pick, in parallel

Fill `brief.md` once per pick — every `{{…}}` replaced — and send all the
`Agent` calls in one message: `subagent_type: "general-purpose"`,
`model: "sonnet"`. Fill-ins, every path absolute:

- `{{ARTEFACT}}` `$R/<sessionId>.md` · `{{TRANSCRIPT}}` `$R/<sessionId>.txt` ·
  `{{SNAPSHOT}}` `$R/snapshot`
- `{{WFC}}` this checkout · `{{WFC_HEAD}}` `$H`
- `{{RAW_LOG}}`, `{{SUBAGENT_DIR}}`, `{{SESSION_ID}}`, `{{FIRST_TIMESTAMP}}`,
  `{{REPO_ROOT}}`: the pick's `transcript`, `subagentDir`, `sessionId`,
  `firstTimestamp`, `repoRoot`
- `{{RELEASE}}`: the pick's `release`, glossed — `self` is workflow-core's own
  checkout; `null` is the plugin enabled with no pinned release
- `{{POOL}}`: `CLAUDE_PROJECT_DIR=<repoRoot> node ${CLAUDE_PLUGIN_ROOT}/scripts/check-context-budget.js 2>&1 | grep -m1 '^ALWAYS-LOADED POOL'`
  — the session repo's own pool, not this one's

Note each dispatch's `agentId`: the agent's own log is `$A/agent-<agentId>.jsonl`,
where `A=$(echo "${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects/*/"$CLAUDE_CODE_SESSION_ID"/subagents)`
— check `[ -d "$A" ]`: an unmatched glob or two matches leaves no one
directory, and every log read below then fails.
Then, per artefact, one backgrounded `node ${CLAUDE_PLUGIN_ROOT}/scripts/watch-artefact.js "$R/<sessionId>.md" 120 --log "$A/agent-<agentId>.jsonl"`,
and end the turn — in a background job, hold it instead (`rule:job-holds-turn`).

## 5. Stalls, cost and model

The watcher reads the agent's log at each check: a log reading stopped is
`DONE` (workflow-core#5496), and a call in flight counts as growth (workflow-core#5421). Where its
stderr says `judging on growth alone`, the log did not read and a
`STALLED` is growth alone: fix the `--log` path and re-arm once.

A `DONE` is a stopped agent: read its report, or where it sent none, treat it as a `STALLED` below. A `STALLED` for an agent that has **not** reported, or a `MISSING`: abandon
that agent (`TaskStop`) and finish its work yourself from its artefact — every candidate it lists
without a class gets one, by the same checks and class rules as `brief.md`
§3; a `MISSING` artefact means the session's retro is redone here or
dropped, said in step 7. `CEILING` is a working agent: re-arm the watcher
once. When an agent's completion notification arrives, `TaskStop` its
watcher first.

**Cost per session** is the agent's **final context** — its last turn's
size, not its spend summed over turns (workflow-core#1052). For a reported agent,
take the `subagent_tokens` figure in its completion notification's
`<usage>`. For an abandoned one, its log's last real assistant turn, short of
`subagent_tokens` by that turn's unlogged output:
`jq -s '[.[]|select(.type=="assistant" and .message.model!="<synthetic>")][-1].message.usage|.input_tokens+.output_tokens+.cache_creation_input_tokens+.cache_read_input_tokens' "$A/agent-<agentId>.jsonl"`.

**Model per session** is read from the same log (workflow-core#1036). It prints a JSON <!-- ruling:R7738-326 -->
value for the record —
the one model id, or a sorted array of ids where the log shows more than
one:
`jq -cs '[.[]|select(.type=="assistant" and .message.model!="<synthetic>").message.model]|unique|if length==1 then .[0] else . end' "$A/agent-<agentId>.jsonl"`.
Only where no log exists, or it prints `[]`, is it the dispatch's requested
alias.

## 6. Merge, judge, file

1. **Merge** the NEW candidates across sessions: one fault seen in several
   sessions becomes one finding citing each session and its lines.
2. **Judge** each merged NEW finding **ticket-worthy** or **low-value**.
   Ticket-worthy: a concrete environment change that would have saved the
   session real turns, tokens or a founder ask, or would have stopped a wrong
   result — and is plausibly hit again. Low-value: cosmetic, one-off, or a
   change costing more than the fault. Low-value ones go to the record only
   (workflow-core#883 Q3 (A)). A brief's **Waived** mark — a remediation the founder
   waived in that session — binds that session alone: a merged finding is
   judged on its other sessions, and is low-value at most only where every
   session it cites is Waived (workflow-core#1073).
3. **Route** each ticket-worthy finding by who owns the thing to change.
   - Shipped with the plugin — hooks, guards, `scripts/`, skills, the
     `code-reviewer` agent, rule fragments, the core-owned
     `.claude/workflow-core.md` — or anything in workflow-core's own repo:
     file in workflow-core, whichever repo's session showed it.
   - Adopter-owned — its `CLAUDE.md`, `AGENTS.md`, output style, standards
     file, lint or CI: file in that adopter's tracker, by prefixing
     `CLAUDE_PROJECT_DIR=<repoRoot>` to the command below, whose `<spec>` is
     then `lucmoseley/workflow-core-tracker#948`: a bare `#948` resolves in the
     adopter's own tracker. One line shared verbatim by two repos is
     one finding per tracker.
4. **Search before every filing** — not only the candidates': a founder act,
   a side finding, any issue the run writes outside a candidate takes the
   same snapshot search (§2) (workflow-core#1073). A match is not filed; add to it
   instead.
5. **File** each, unassigned:

   ```
   node ${CLAUDE_PLUGIN_ROOT}/scripts/file-issue.js --title "<the change, and the fault it stops>" \
     --label takes:triage --standalone "retro-sweep finding (<spec>)" \
     --origin retro --fault-signature "$R/sig-<k>.json" --body-file <f>
   ```

   `$R/sig-<k>.json` is the finding's fault signature, shaped as
   `${CLAUDE_PLUGIN_ROOT}/scripts/lib/fault-signature.js` says: a guard needle key or a transcript
   regex with its scope, a prediction, and the `case` — the session id and
   raw-log line where the fault surfaces (`agent` where it is a subagent's
   line). A regex reads `output` by default: the case is then the output
   record — a tool_result, a hook attachment, a Stop hook feedback `user`
   record, a system record. Give `"reads": "call"` for a fault whose only
   trace is a tool call the session made, with `"tool"` naming the tool
   (`"Bash"`); the case is then that `tool_use`
   record, never the session's prose about it. `"signature": null`
   with a `why` where the fault leaves no countable trace in a transcript,
   such as a relaunch, whose trace is the refill loop's launch records
   (`${CLAUDE_PLUGIN_ROOT}/scripts/lib/refill-state.js`); the `why` names that record. file-issue.js
   refuses a signature that misses its case: fix the signature, or move the
   case to the line where the fault surfaces.

   `<spec>` is `#948` in workflow-core. Exit 1 is a `gh` call that did not
   land: re-run once, reading its message first, since a create that landed
   before the failure files a duplicate. Exit 2 listing similar titles:
   read each listed issue, and only where none is this finding re-run with
   the `--distinct-from` it names.

   That `Standalone:` line is what bundles the finding: `/pick-next` launches
   the open findings as `/triage` sessions of at most 8, one decision each <!-- ruling:R7738-362 -->
   (workflow-core#1105). Keep the flag's wording, write no `Standalone:` line into the
   body yourself, and launch nothing from this run.

   The body carries, each under its own bold lead: the session id(s) and
   transcript path(s); the reduced-transcript line evidence — `L<n>` is the
   raw log's line, `[<agentId>] L<n>` the line of
   `<subagentDir>/agent-<agentId>.jsonl`; the retro category; the proposed
   environment change; the searches that came back empty; the plugin release
   each session ran on against workflow-core at `$H`. Any founder line it
   quotes, it quotes whole; a body written outside a candidate files no
   remediation the founder waived in that session (`brief.md` §4).

## 6a. Outcome review — on demand

Runs only in weekly mode, where the run's issue or the founder asks for an outcome reading; <!-- ruling:R8257-1 -->
otherwise skip to §6b. Judges each fault-stopping fix due a reading (workflow-core#4796). Budget 30k tokens; record what the step spent. Closes
per hour (workflow-core#3212) is read only as a trend over 25 or more days and never
decides a verdict.

```
node ${CLAUDE_PLUGIN_ROOT}/scripts/measure-outcome-review.js --json > "$R/outcomes.json"
```

It reads every repo this machine's sessions ran in, listed in `.repos`
(workflow-core#4858). Exit 1 still writes the report, naming each failed read; a reading it could
not take stays `waiting`. The close's `**Bound:**` line names each repo in
`.repos` and each tracker that failed to read. Then:

1. **Copy** each entry of `.outcomes` into the record's `outcomes[]` (§7)
   as it stands. Never change a verdict.
2. **File each unwind** in `.unwinds.file` (at most 5, ranked harm first),
   after the §2 snapshot search for an open one:

   ```
   node ${CLAUDE_PLUGIN_ROOT}/scripts/file-issue.js --title "Unwind <fix sha>: <what it changed>, which did not stop <fault>" \
     --label takes:implement --standalone "retro-sweep outcome review (#4796)" \
     --origin retro --no-fault --body-file "$R/unwind-<k>.md"
   ```

   The body names the finding, the fix sha, the signature, the observed and
   expected counts over the window and sessions, and the guardrail readings
   (reverts, follow-on tickets: `bug` tickets carrying a `**Caused by:**`
   line that names the fix, `docs/agents/issue-tracker.md` §Naming the commit
   that caused a bug). Write its number into that outcome's
   `unwindIssue`. **An adjust** — the fault is real and the fix was wrong — is
   an unwind plus a new finding filed as in §6, with its own signature and
   prediction. `.unwinds.carried` goes to `outcomeStep.backlog` unfiled.
3. **Confirm each miss** in `.misses` and each `.noFaultBug` ticket against its
   body and closing commit: the script's cap already fits them to the budget,
   so leave `.overCap` unread, and copy `.outcomeStep.listed` and
   `.outcomeStep.overCap` into the record's `outcomeStep` (§7). For each confirmed miss, write its signature as
   in §6, its `case` the record that triggered it, and log it late, checked
   against that case as a filing is:

   ```
   node ${CLAUDE_PLUGIN_ROOT}/scripts/log-late-signature.js --issue <owner/name>#<n> \
     --filed-at <the ticket's createdAt> --fault-signature "$R/late-<k>.json"
   ```

   **Restore each lost line** in `.lostLines`, a ticket whose declared line
   never reached `main`. Where its `line` is set, append it unchanged:
   `node ${CLAUDE_PLUGIN_ROOT}/scripts/log-late-signature.js --restore <owner/name>#<n>`. Where it is
   `null` (UNRECOVERABLE), log it late as above. Each `.conflicts` entry names
   one issue's differing lines: keep the one without `late` (the original
   filing) and drop the other from the log.
   **Re-sign each finding its fix reworded**, an outcome whose `why` starts
   "its fix removed": write a signature on wording both sides of the fix
   share, keeping its `case`, or `null` with a `why` where none survives, and
   run `node ${CLAUDE_PLUGIN_ROOT}/scripts/log-late-signature.js --resign <owner/name>#<n>
   --fault-signature "$R/resign-<k>.json"`.
   **Read each unmeasurable baseline by hand**, an outcome whose `why` starts
   "baseline unmeasurable", once: where the finding's issue carries no
   `**Hand reading:**` comment (§2 snapshot), compare the fault's rate before
   and after the fix by evidence other than the signature, and post that
   comment naming keep, adjust or unwind and the counts it rests on, or what
   reading would decide it. An unwind or adjust
   files as in step 2.

## 6b. Ticket mix — on demand

Runs only where the run's issue or the founder asks for a ticket-mix
reading; otherwise skip to §6c (workflow-core#7373). Reads the week's filed issues
(workflow-core#4796, workflow-core#4629). Budget 60–70k tokens; record what the step spent.
Its history is the earlier runs that ran the step, not consecutive weeks:
a limit or trend it reports spans the gaps between them, so name the
weeks those points cover wherever you cite one.

1. **Count**, over every §2 snapshot, for the picker's `window`:

   ```
   node ${CLAUDE_PLUGIN_ROOT}/scripts/measure-ticket-mix.js --issues <owner/name>=$R/snapshot/<owner>-<name>.json [--issues …] \
     --week-start <window.start> --week-end <window.end> --json > "$R/mix-counts.json"
   ```

   Exit 1 with a report written names
   each run line it could not read; repair that line in the record.
2. **Assign** every title of the week, in batches, to one kind in <!-- ruling:R7738-790 -->
   `docs/data/ticket-kinds.json`, reading titles only. Add a kind —
   `{id, meaning, firstSeen}`, `firstSeen` today's UTC date (`date -u +%F`) — only where none fits;
   never re-cluster. Write `$R/assigned.json`, `{"<owner/name>#<n>": "<kind id>"}`.
3. **Trigger**:

   ```
   node ${CLAUDE_PLUGIN_ROOT}/scripts/measure-ticket-mix.js … --assigned "$R/assigned.json" --json > "$R/mix.json"
   ```

   `.triggers.candidates` are the candidates.
4. **Before filing a candidate**, search the whole tracker, open and closed
   at all dates (§2 snapshot, then `gh search issues` as a second look), and
   read the candidate's cases' bodies to confirm the grouping. Where a closed
   issue covers the kind, its fix did not hold: reopen it, or file a follow-up
   citing it. Where an open one covers it, add to it.
5. **File at most 2**, ranked by count × cost (what a ticket of that kind
   costs the queue), each:

   ```
   node ${CLAUDE_PLUGIN_ROOT}/scripts/file-issue.js --title "<the kind, and the systemic cause it points to>" \
     --label takes:triage --standalone "retro-sweep ticket mix (#4796)" \
     --origin retro --no-fault --body-file "$R/mix-<k>.md"
   ```

   The body gives the kind, its counts over the runs read and limit, the trigger, the
   cases read, and the searches. Every other candidate is watch-only: it
   joins `ticketMixStep.watch` (§7) and is listed in the close comment.

## 6c. Lapse check — weekly only

Budget about 45 minutes; run both commands with a 10-minute timeout.

```
NOW=$(date -u +%FT%TZ)
node ${CLAUDE_PLUGIN_ROOT}/scripts/measure-lapse-check.mts --now "$NOW" > "$R/lapse.txt"
```

Write down the `NOW` it used: the record command takes the same one.

1. **Classify** each candidate it lists from its title, opening its body
   where the title leaves it open. An escape is a behaviour fault that reached `main`, a red `main` or
   red scheduled sweep included; a style-only fault or a planned change is
   not (workflow-core#7947).
   Write `$R/lapse-verdicts.json`,
   `{"<repo>": {"<n>": {"escape": true|false, "founderReaching": bool, "outsideVisible": bool}}}`:
   `founderReaching` where the fault reached the founder, `outsideVisible`
   where it is hard to undo or seen outside.
2. **Judge** each sampled commit it lists, by repo and cut: did the skipped
   check miss a behaviour fault that reached `main`? Read what the cut's
   ticket says the check did, then the commit's diff at the paths listed. Call
   a fault only where you can quote what is wrong and the check would have
   shown it; a style-only fault is not one (workflow-core#7947). Write `$R/lapse-sampled.json`,
   `{"<repo>": {"<cut>": {"<sha>": {"fault": true|false, "outsideVisible": bool, "why": "<what you found>"}}}}`,
   with every sha as printed.
3. **Record:**

   ```
   node ${CLAUDE_PLUGIN_ROOT}/scripts/session-arbiter.js claim docs/data/lapse-check.jsonl
   node ${CLAUDE_PLUGIN_ROOT}/scripts/measure-lapse-check.mts --now <NOW> --classified "$R/lapse-verdicts.json" \
     --sampled "$R/lapse-sampled.json" --write > "$R/lapse-row.txt"
   ```

   An `untraced` reading names a cut whose log it could not read here, so
   no commit was sampled for it, and exit 1 means a log is present but will
   not read: say either in the close. Exit 3 measured nothing and wrote no
   row: name the unread input in the close.
4. **Act on each reading** it prints, each a delegated decision recorded on
   the run's issue with `${CLAUDE_PLUGIN_ROOT}/scripts/record-delegated-decision.js`, then filed
   after the §2 snapshot search for an open one:

   ```
   node ${CLAUDE_PLUGIN_ROOT}/scripts/file-issue.js --title "Put back <cut>: <reading>" --label takes:implement \
     --standalone "retro-sweep lapse check (#8064)" --origin retro --no-fault --body-file "$R/lapse-<k>.md"
   ```

   Another repo's reading, or the pool's, is filed the same way, in
   workflow-core, with `--felt-in <repo>`, left off for the pool. One that asks for a
   pin move is titled `Move the pin past <cut>: <reading>`.

   A re-score reading files `Re-score <cut> by the verdict rule (#7947): <reading>`
   the same way; its session runs the `machinery-rescore` skill's one-unit form.
5. **Findings digest:**

   ```
   node ${CLAUDE_PLUGIN_ROOT}/scripts/findings-log.mts digest > "$R/findings-digest.txt"
   ```

   Put its output in the close comment under `**Findings digest:**`.

## 6d. Gain reading — weekly only, every 28 days

1. **Draw** a sample of each repo's closed tickets:

   ```
   node ${CLAUDE_PLUGIN_ROOT}/scripts/measure-repo-gain.mts --draw --if-due > "$R/goal-sample.json"
   ```

   A repo it names as not drawn has no purpose line: file a ticket to give
   its `CLAUDE.md` one, and go on. Where the file says `Not due`, skip to §7.
   Exit 3 drew nothing: name the unread input in the close and skip to §7.
2. **Mark** them: dispatch one agent, `subagent_type: "general-purpose"`, <!-- ruling:R8645-1 -->
   `model: "sonnet"`, with this brief, both paths absolute:

   > Read `$R/goal-sample.json`. It holds, for each repo, its purpose and some
   > closed tickets, each with its title and opening text. Mark every ticket
   > against its own repo's purpose, from that text alone:
   > `step` — the result itself is a step towards the purpose: what its user
   > gets, or a decision or finding that shapes that.
   > `support` — tests, tooling, checks, speed, tidying, documents agents read.
   > `neither` — anything else.
   > Where the purpose is itself to provide tools or checks, a change to what
   > its users get from them is a `step`.
   > Write `$R/goal-marks.json`:
   > `{"<repo>": {"<number>": "step"|"support"|"neither"}}`.
3. **Read.** First bring `docs/data/repo-states.json` up to date where a repo
   has become active, stopped, or begun to block another (R8623-6). Claim
   `docs/data/repo-gain.jsonl` with `session-arbiter.js`, and run in the
   background:

   ```
   ${CLAUDE_PLUGIN_ROOT}/scripts/bg-run.sh run gain node ${CLAUDE_PLUGIN_ROOT}/scripts/measure-repo-gain.mts --sample "$R/goal-sample.json" --marks "$R/goal-marks.json" --write
   ```

   `${CLAUDE_PLUGIN_ROOT}/scripts/bg-run.sh check gain` names the `out=` file it printed to. Put its
   table in the close comment whole, its notes included. Exit 3 wrote no row:
   mend a missing mark, or pass the `--now` it names, and run it again; else
   name the unread input in the close. File nothing on a figure (R7738-725).

## 7. Run record

Build one compact JSON line (`jq -c`) in `$R/record.json`:

```
{"date","mode","week":{"start","end"},"seed","wfcHead",
 "picks":[{"sessionId","repo","release","pick":"rank"|"control","rank","score",
   "signals":{…},"classes":{"NEW","OPEN","FIXED-SINCE","COVERED-THEN","DECLINED","WRONG"},
   "ticketWorthy","tokens","model","stalled","dropped"}],
 "findings":[{"issue","class","cites","signature","why","baseline","prediction"}],
 "lowValue":["<one line each>"],
 "outcomes":[…],"outcomeStep":{"tokens","misses","listed","overCap","backlog"},
 "kinds":{"<kind id>":{"count","share"}},
 "ticketMixStep":{"tokens","total","filed","watch"},
 "tokenMeasure":"final-context","medianTokens"}
```

- `findings` has one entry per merged candidate, filed or not: `issue` the
  filed `<owner/name>#<n>` or `null`; `class` its §6 class (`NEW`, `OPEN`, …);
  `cites` the earlier issue or commit it pointed at; `signature` (or `null`
  and `why`) and `prediction` as filed; `baseline` the signature's count and
  sessions over the week before filing, the trigger week excluded: `.baseline` of `node ${CLAUDE_PLUGIN_ROOT}/scripts/measure-outcome-review.js
  --baseline "$R/sig-<k>.json" --filed-at <its createdAt> --json`, `null` for
  a null signature.
- `outcomes` is §6a's copy; `outcomeStep` its token cost, confirmed misses,
  `.outcomeStep.listed` and `.outcomeStep.overCap` as the script gives them
  (all three `null` where `.outcomeStep.misses` is: a tracker went unread) and
  `.unwinds.carried` refs. `kinds` is §6b's `.triggers.runLine.kinds`;
  `ticketMixStep` its cost, the week's total, the issues it filed and the
  watch kinds; both only on a run that ran §6b, as `outcomes` and
  `outcomeStep` are only on one that ran §6a. A calibrate line carries none of the four.

- `week` is the picker's `window`; `seed` is `null` in weekly mode; `wfcHead`
  is `$H`.
- `tokens` and `model` are §5's, `null` for a dropped pick. `tokenMeasure` <!-- ruling:R7738-326 -->
  names §5's measure; a line written before the field existed lacks it and is the same one (workflow-core#1052).
- `classes` count the pick's candidates before merging; `ticketWorthy` counts
  the merged ticket-worthy findings that pick showed — a finding seen at two
  ranks counts at both.
- `dropped` is the reason a pick produced no retro, else `null`;
  `medianTokens` is over the picks that were not dropped.

Then append, commit and push:

```
node ${CLAUDE_PLUGIN_ROOT}/scripts/session-arbiter.js claim docs/data/retro-runs.jsonl
jq -c . "$R/record.json" >> docs/data/retro-runs.jsonl
node ${CLAUDE_PLUGIN_ROOT}/scripts/commit-paths.js -F <file: what changed, a blank line, why, then the tally> -- docs/data/retro-runs.jsonl docs/data/outcome-signatures.jsonl docs/data/ticket-kinds.json docs/data/lapse-check.jsonl docs/data/repo-gain.jsonl docs/data/repo-states.json
```

Exit 3, warning that a live session also holds the file, means your merge at
landing will likely conflict on it (workflow-core#4249): append anyway, and resolve that
conflict when you land.

Push by the repo's push rule.

## 8. Close

Close the issue the run came from with
`node ${CLAUDE_PLUGIN_ROOT}/scripts/resolve-ticket.js <issue> --comment-file <f>`. Every close
comment carries each session's cost, the median, and the ceiling line, which
names the model or models the picks ran on: where `medianTokens` exceeds <!-- ruling:R7738-326 -->
250,000, say the run passed the ceiling (target 150k per session, workflow-core#948
§Ceiling). It names the record commit, so it carries a
`**Door:**` line — two-way: revert the record commit and close the issues it
filed — a `**Bound:**` line naming which picks had a full retro and
which were read selectively, finished from an artefact or dropped, a
`**Values:**` line naming each house or untraced value it relies on, or
`none`, a `**Practice:**` line, and an `**Outstanding:**` line naming the filed issues, or none, each
with the snapshot search that came back empty for it.
`resolve-ticket.js` refuses an issue with an unticked criterion: tick each
the run met with `node ${CLAUDE_PLUGIN_ROOT}/scripts/issue-body.js tick <issue> --match "<criterion>"`
first.

**weekly** adds each pick's class tally, the filed issues and the low-value
count; from §6a, on a run that ran it, the verdict table (finding, fix sha, observed against
expected, verdict), late verdicts listed apart, the unwinds filed, the carried
backlog, the miss count and the over-cap count; from §6c, the faults each repo's and the pool's cuts
let through per 100 with their interval, against the budget, each sampled
fault, each escape's trace and the tickets filed; from §6b, on a run that ran it, the tickets filed and the kinds on
watch; and each new step's token cost against its budget.

**Flip check:** where the line just appended is the **fourth** `weekly` line
in `docs/data/retro-runs.jsonl`, file a `takes:wayfinder` issue,
`--standalone "retro-sweep flip check (#948)"`: the share of NEW candidates
over those four runs (sum of NEW over sum of all classes), against workflow-core#883's
flip condition — under about 20% NEW means drop the practice to on-demand
(workflow-core#883 Q1 (B)).

**calibrate** adds:

- NEW ticket-worthy findings at each rank 1–8, and for the 4 controls, a
  finding counted at every rank that showed it, plus the merged total;
- each repo's NEW findings per session — every repo picked and every corpus
  repo, one with no pick saying so;
- **a proposed N with its reasoning**: the rank where NEW ticket-worthy
  findings fall below about one per session, capped by the tickets triage
  can absorb a week (state the cap you assumed, for the founder to correct) —
  or, where picks 7–8 yield as much as picks 1–2, a larger batch instead of
  N.

The founder confirms N on its own ticket; this run never writes
`retro.weeklyCount`.
