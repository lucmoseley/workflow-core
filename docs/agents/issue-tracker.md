# Issue tracker: GitHub

Issues and PRDs for this repo live as GitHub issues. Use the `gh` CLI for all operations.

## Running `gh` at all — what this machine's `gh` cannot do

*This section stays in this file (mantahostels#716).*

<!-- rule:gh-cli-limits:begin -->
**Run `gh` in the foreground, and re-run an empty result once before believing it.** A hang seen again reopens workflow-core#498.

The token has no `checks:read`, and none is grantable: `gh pr checks <n>`, `--json statusCheckRollup` and `…/commits/<sha>/check-runs` 403 permanently. **`gh run list --branch <branch>` is the working route**, with `gh run view <id> --json jobs`; retry a 403 there (mantahostels#641). `gh pr view <n> --json mergeStateStatus` reads `CLEAN` passing, `UNSTABLE` failing checks. The token can PATCH repo settings (workflow-core#2544), not read billing; a classifier refusal of one goes to the founder, never another route. `gh run rerun <id> --failed` works (mantahostels#3152): clear a flake red on `main` yourself; it spends no sweep budget. `gh issue view <n> --comments` prints nothing on a zero-comment issue (mantahostels#2134): drop `--comments`. `gh run list --commit <sha>` can list nothing for a sha with runs: never a wait-loop exit test.
<!-- rule:gh-cli-limits:end -->

**`docs/agents/guard-registry.md` §Conventions' push rule prescribes `gh run list --branch main --json …,headSha` and filtering `headSha` yourself; two traps make that spelling non-optional:** the empty `--commit` list above, and a run's own `status`, which can read `in_progress` with an empty `conclusion` for ~20 minutes after every one of its jobs finished. **Never write a wait-loop whose exit test is the run-level `status`;** poll `gh run view <id> --json jobs --jq '.jobs[] | "\(.name): \(.status) \(.conclusion)"'` and exit when every job is `completed`. `jobs` exists only on `gh run view` — `gh run list --json jobs` exits 1 with `Unknown JSON field`.

## The roadmap module

**This section's card rules bind where the `roadmap` module is on** (`modules` in `.claude/workflow-core.json`). Where it is off, the tracker is the only backlog, and the card-title rule and the card-close route below do not apply.

With the module on, `docs/reference-roadmap.html` is the sole authority for card state, phase, content and logs. GitHub Issues is the **working surface** — where a card's work is actually carried out.

**Workflow:** roadmap card → opened as a GitHub issue → `/wayfinder` → completion → roadmap updated.

**The roadmap lags the tracker by design, so absence from `reference-roadmap.html` means "not yet applied", never "not owned".** mantahostels#51 (the standing pass that applies settled decisions back onto the roadmap) holds decided-but-unapplied work in its open sub-issues, so skim those before opening any issue — and search the tracker in both states first, per §Where decisions get written below.

### Issue titles: `<card-id> — <title>`

<!-- rule:issue-title-card-id:begin -->
Where the `roadmap` module is on, an issue that carries a roadmap card **must** be titled with the card id, an em dash, then the title — e.g. `id-match — Build the hostel ID-matching layer`. `/card-close` parses the prefix to find which card to mark `done`, and refuses to guess if it doesn't resolve to exactly one card — so an issue opened without the prefix cannot be closed by that command.
<!-- rule:issue-title-card-id:end -->

### Closing an issue

<!-- rule:card-close-route:begin -->
Where the `roadmap` module is on, close a card's issue via **`/card-close <issue-number>`**, which closes the issue and runs the `roadmap-edit` pipeline in one invocation. Closing one by any other route — `gh issue close`, the GitHub UI, a merge keyword — **leaves the roadmap stale**, and must be followed immediately by a roadmap update through the `roadmap-edit` skill.
<!-- rule:card-close-route:end -->

A hand `gh issue close` on a card's own issue is **denied** by the `guard-issue-close` core (mantahostels#220), at `PreToolUse`.

`scripts/check-issue-card-drift.js` remains the backstop, reporting closed-issue/card-state disagreement in both directions after the fact; its scoping rules are in that script's header. **It only ever reports.** A drift entry is a prompt to decide the real state and record it through `roadmap-edit`, never a batch to auto-apply.

## Working an issue

### Gating an issue: a date, a condition, or a close onto the card

<!-- rule:roadmap-gating:begin -->
**Where the `roadmap` module is on**, GitHub Issues holds what is being worked on **now**; the roadmap is the backlog, taken when it makes sense. An issue whose wait fires when a card is taken there **closes, with a `card:<card-id>` label applied naming that card, and is re-filed when the card is taken** by querying `gh issue list --state closed --label card:<id>` (mantahostels#1048, mantahostels#3291, mantahostels#3320). Where it is off, the tracker is the only backlog and a gated issue stays open.

| The gate | What to do |
|---|---|
| A **calendar date**, however far away | Keep the issue open, carrying `**Gated until:** YYYY-MM-DD — <why>`, its `**Gate basis:**` warranting the date (workflow-core#5401 Q1). `scripts/pick-next.js` holds it out of the shortlist until that date and prints it under GATED |
| A **data condition you can state in a sentence** | Keep the issue open, carrying `**Gated on:** <condition> — abandon if: <what makes the ticket not worth doing>`, and `— check: <command>` between the two where one command tests it. The command must print what it saw and a verdict on it: one that answers only through its exit code ends in `&& echo "met: <what it saw>" || echo "unmet: <what it saw>"`, and a count prints itself against its threshold as `<a> of <b>` (`echo "$(grep -c . f) of 25 rows"`). `file-issue.js` and `issue-body.js` refuse one that prints nothing or prints no verdict (workflow-core#5756), running it in the checkout of the repo whose issue it gates and refusing where there is none, where a raw `gh issue create` only warns (workflow-core#3487). Every route, a raw `gh issue create` included, refuses a read of another checkout's `origin/` — through `git -C`, `--git-dir`, `--work-tree` or a `cd` into it — that no fetch of that checkout precedes (workflow-core#5755); a workflow-core issue's gate on an adopter's pin reads it live from GitHub (`docs/agents/adopter-upgrade.md` §Which release carries a commit, workflow-core#5697). Every route refuses one that tests a release by git ancestry — `merge-base --is-ancestor`, `tag --contains` or `branch --contains` against a `v<semver>` tag or a pin read from a `settings.json`, and `check-gates.js` tags one already filed `RELEASE-ANCESTRY` (workflow-core#6616). Where the code repo sits apart from the tracker, every route refuses a `gh run` or `gh workflow` call with no `-R`/`--repo` and no exported `GH_REPO`, which reads the tracker's Actions runs, and `check-gates.js` tags one already filed `TRACKER-RUNS` (workflow-core#7851). `scripts/pick-next.js` holds it out of the shortlist and prints the line verbatim under GATED, evaluating nothing (mantahostels#1329, mantahostels#1330). Two routes judge it (workflow-core#2279): `/pick-next` runs `scripts/check-gates.js --issue <n>` on each GATED row; the refill loop sweeps every gate on its own cadence and launches `/triage <n>` on a changed reading or repair state, at most once each 6 hours, and on a gate with no `check:` at its first sweep and every 14 days after (lucmoseley/mantahostels#3869). A reading printing `unmet` is judged again after 14 days, one newly printing `met` at once (workflow-core#5696). On met, the judge comments the evidence and strips the marker; no exit code is a verdict (mantahostels#1332). **A question about a rate gets a count gate** — `**Gated on:** N <events> — check: <cmd>` — so `check-gates` releases it when the count is met, never on a calendar date (workflow-core#4946). **The write routes project a count gate's met date from its measured rate** (`scripts/lib/gate-projection.js`, workflow-core#5861): every reading `check-gates.js` or a write route takes joins one host-wide history, and `file-issue.js`, `issue-body.js` and the create guard refuse a count gate that 7 days of that history project past one week, or whose basis's pass clause states an expected time past one week, unless the basis cites the founder question round that set the longer wait as `longer wait set by #<n> Q<k>` (workflow-core#5687 Q1, workflow-core#8040). The daily stale-ticket run (`scripts/stale-ticket-run.js`) reports a count gate unmoved for a week, or projected past one week without such a citation (workflow-core#5859). A reading whose every count is at most one short of its threshold (`0 of 1`, `7 of 8`) is exempt: neither the write routes nor the stale run project it (workflow-core#6900). A count that starts at an event, such as days since a first session, prints `unmet: <event> not yet` and no `<a> of <b>` until that event has happened, and the stale run reports nothing for it (workflow-core#6899, workflow-core#8201). `file-issue.js` and `issue-body.js` refuse a reading with a zero count, unless an event reading, where the earliest `YYYY-MM-DD` date in the command is more than 7 days ahead, a longer-wait citation or not (workflow-core#8750). **An issue that only watches for its condition, with no work to do until it is met, closes instead, labelled `watch:closed`**: the sweep reads closed issues carrying that label too, and on met its judge reopens the issue and strips the label with the marker (workflow-core#5801) |
| A wait that **fires when a roadmap card is taken** (the `roadmap` module on) | Close it, having first applied the `card:<card-id>` label naming that card |
| A gate you cannot state as a date or a condition | Rewrite it until it reads as one |

**A close re-judges each gate it names** (workflow-core#6539). `scripts/resolve-ticket.js` prints every open gated issue that the closing issue's body, comments or non-`wayfinder:map` parent's body cites; the closing session re-reads each gate against what the close did and, overtaken, comments the evidence and strips the line. The refill loop's gate sweep reads closes made by any route and launches `/triage <n>` once per close and gated issue named, except a `Gated on:` check whose reading has not moved since its last queued judgement, which the reading sweep queues once it moves (workflow-core#7473), and a `Gated until:` date only the parent's body names, once a close under that parent has had a re-read queued on that gate line (workflow-core#8696).

**A waived acceptance check's gate carries the date the check runs anyway** (workflow-core#8022). Where a build waives one of its acceptance checks to an issue gated on data, that issue carries `**Waived check:** <the check> — from #<n>`, and its `**Gated on:**` line a `— runs by: YYYY-MM-DD` segment before `— abandon if:`; that date, or a `**Gated until:**` date holding a waived check, is at most one week out (workflow-core#5687 Q1) unless the basis cites the founder question round that set a longer wait as `longer wait set by #<n> Q<k>`. The basis names that date, written `YYYY-MM-DD` outside a code span, and carries one of the three warrants below; the model reading asks whether it derives the date (workflow-core#8039). From that WITA day the gate stops holding, and `scripts/check-gates.js` reads it `DUE` without running its check; the gate sweep launches `/triage` on it, which runs the gate's check (the waived one, where a `**Waived check:**` line names it) on the data there is and comments its result, or puts the waiver, or a gate with no waived check, back to the founder, then strips the gate line. **Enforced at write time** by the create guard, `file-issue.js` and `issue-body.js`; `scripts/check-issue-labels.js` reports an open one with no date, or one too far out, as NO-GATE-BASIS. The waiving close is held to it too (workflow-core#8028): `scripts/resolve-ticket.js` and the close guard refuse one whose criterion's `**waived:**` note hands the check on — `to #<n>` (or `to follow-up #<n>`), `tracked in #<n>`, or `waits`, `held`, `rides` or `lands on #<n>` — while that open issue lacks a `**Waived check:**` line naming the closing issue.

**The founder typing a `/`-command is never a condition** — a dispatched session types it too, so the gate only stops dispatch. Relabel to that command's `takes:` value instead; `scripts/check-issue-labels.js` reports the shape as COMMAND-GATE (workflow-core#411).

**Each gate line carries a `**Gate basis:**` line on its own line directly beneath it** — a window inside a condition ("4 weeks of data") included, and on a gate added to an existing issue as much as a new one. **A wait written as prose — `after a week live`, `the week after`, `24 h have run since`, `no earlier than` — owes the same line**. The window is the shortest the data defends. <!-- rule:gate-basis-line:begin -->The line's template: `**Gate basis:** <claim, one-sided>; baseline <k>/<N> (<rate>, <source, date range>); target <the baseline point | a stated SLO or fixed target, with its source>; <C>% one-sided, <method>; pass = <r> events in n = <n> <unit> (<expected time> at <events per day>); fail at event <r+1>; time floor <none | cycle and length>; assumes <independence, same population>`. **Where the body writes a window, the basis carries one of three warrants**: a count derivation — a baseline `k/N`, a target, the count that results, and a source; a named cycle (daily, weekly, weekday and weekend, a cron or sweep cadence) with a measured figure and a source; or another issue cited for what sets the window, never only as the event it starts from, which stands only where that issue's own live basis names the same window and carries a count or cycle warrant of its own, or where the citation names a founder question round the issue holds (`#1556 Q4`; workflow-core#5007). A source is another issue, a commit sha, a repo path or a code-spanned command. Where the ticket names no bound, the confidence is 95% one-sided (workflow-core#2411). **A before/after rate question is tested against the baseline point with a two-sample exact test**: the conditional Poisson test for events over time (as R's `poisson.test` does), one-sided Fisher for events per trial. With zero events after and α = 1 − the confidence, the window is T2 = T1 × (α^(−1/k) − 1) for a baseline of k events in T1, and for trials the least n with C(N,k) ÷ C(N+n,k) ≤ α. Sizing n against a fixed target by the exact binomial with zero events (the rule of three) is only for a question against a stated SLO or fixed target. Worked example: `**Gate basis:** the leap rate per VM boot after the install is below the baseline's; baseline 3/30 VM boots (10.0%, #4081, 3 Nov 2026); target the baseline point; 95% one-sided, one-sided Fisher (C(30,3) ÷ C(30+n,3) ≤ 0.05); pass = 0 leaps in n = 50 boots (about 33 days at 1.5 boots a day); fail at the first leap; time floor none; assumes independent boots, the same population as the baseline's`. **A model also reads each body the create guard, `file-issue.js` and `issue-body.js` write** (`scripts/lib/gate-judge.js`, workflow-core#4964), asking what each wait hangs on, how each basis sets its window and, where the write adds or changes a dated gate or its basis, when the thing waited for is there. A date that opens before that moment is a fault: it opens at 00:00 Bali time, 16:00 UTC the day before (workflow-core#8429). A fault the model raises refuses the write as a pattern fault does, the refusal saying the model reading raised it (workflow-core#4970). Where the reading is wrong, write a live body line `**Gate judge override:** <why the reading is wrong>`: with a reason it clears every fault of the model reading on that body and no pattern fault, and `scripts/check-issue-labels.js` lists each open issue carrying one as GATE-JUDGE-OVERRIDE for review. A review that finds the override right adds `**Gate judge override reviewed:** <key> — <date> — <where the review is recorded>` beneath it, the key the WARN prints; it silences the WARN until the reason is edited (workflow-core#5673), and the three write routes refuse one written in the same write that adds or edits its override (workflow-core#5674). Where the model cannot run, one line says so and the patterns alone judge the write.<!-- rule:gate-basis-line:end --> **Enforced at write time** (workflow-core#672, workflow-core#823, workflow-core#4946): the create guard, `file-issue.js` and `issue-body.js`'s command line refuse a body adding a gate line or prose wait with no basis, adding a window — a count and a unit, an `abandon if:` clause's included, or a waived check's date — that its basis does not name, adding a basis with no warrant beneath a window, or adding a basis whose own figures do not give the window it states, an old basis included where the edit adds or changes a gate line; `issue-body.js` knows the issue's number, so there a basis citing its own ticket cites nothing. The patterns check the basis names each window and carries a warrant, and `scripts/lib/gate-window.js` recomputes the window of a basis naming its method (conditional, Fisher, or exact binomial against its target), a `k/N` baseline, a `<C>% one-sided` and a `pass = 0 … n = <n>` in the baseline's unit, leaving any other basis to the warrant check; the GraphQL create, and a REST create repeating its `body` field, pass it unjudged. `file-issue.js` and `issue-body.js` print this rule whenever a write adds a gate line. A faulty basis on an existing body still gates; `scripts/check-issue-labels.js` reports each fault on an open gate — no basis, an unnamed window, no warrant, a window its own figures do not give — as NO-GATE-BASIS (workflow-core#577).
<!-- rule:roadmap-gating:end -->

A data condition keeps the issue open whether or not a roadmap card exists.

**No single command tests your condition? That is still the middle row.** Write the condition without a `check:` and leave the reader to judge it — never a guessed date.

**`check:` names a command that prints a reading, never one whose exit code is a verdict** (mantahostels#1332). Where the command is gone, crashes or prints nothing, **judge the condition by whatever other means are available, then repair or delete the dead segment before you finish** — a broken command is never itself the blocker, in either direction.

**`npm run check:gates` runs every open condition's `check:` command and prints the reading, and it is what makes a met condition noticeable at all** (mantahostels#2656). `scripts/pick-next.js` excludes a conditioned issue before any session can take it, so the judgement the middle row asks for has no other moment at which it happens. It runs in the `npm run status` fan-out and nowhere automatic; **it decides nothing**, so a row saying `DEAD`, `NO-OUTPUT`, `OVER-BUDGET`, `NOT-A-COMMAND`, `RELEASE-ANCESTRY` or `TRACKER-RUNS` is the repair above, and a reading is still yours to judge against the condition.

**Never write the literal text `— check: ` or `— abandon if: ` inside the condition or the command itself** — a second occurrence is reported malformed, and even one, in the marker's own separator shape, still silently mis-splits (mantahostels#1435).

Fourteen days governs dated gates alone — a judgement, not a measurement. A data condition rots by being met rather than by a date arriving, so it has no distance to compare against. `abandon if:` is the only thing that ever retires one.

**One gate line per issue.** An issue carrying both gates nothing and is reported. Migrating a dated ticket to a condition deletes the date line rather than adding beside it.

<!-- rule:blocked-ticket-gate:begin -->
**A ticket you find not ready gets its gate written before you end** (workflow-core#2309): a blocked-by edge (`node scripts/link-blocker.js <n> <blocker>`, filing the blocker unassigned if missing), else one `**Gated on:**` line with its `**Gate basis:**`, or one `**Gated until:**`, in the issue body (`node scripts/issue-body.js append <n>`), never both. A gate line in a comment, a `**Blocked` or `**Refused attempt` comment, or `waiting:external`, gates nothing.
<!-- rule:blocked-ticket-gate:end -->

`scripts/check-issue-labels.js` reports an open issue whose latest comment opens `**Blocked` or `**Refused attempt` and that has no open blocker and no gate line as PROSE-BLOCKED (workflow-core#2309, ruled at workflow-core#2212; workflow-core#3111).

**Never write a closed issue's trigger onto its card as prose** — the card stays the bare action guide (mantahostels#3291, mantahostels#3320).

### Every close says what is still outstanding

<!-- rule:close-outstanding-line:begin -->
**Every close says what is still outstanding**, on an `**Outstanding:**` line in <!-- rule:close-outstanding-where:begin -->the close's own `--comment` or else the issue's newest comment<!-- rule:close-outstanding-where:end -->: `none`, `#N (what is left)` items each citing another OPEN issue, or logged `<fingerprint>`s. The `guard-issue-close` core and `resolve-ticket.js` refuse anything else (workflow-core#984); `--reason "not planned"` is exempt. A close through the web UI or `gh api` is not seen.

<!-- rule:close-outstanding-line:end -->

The findings that feed that line come from `/code-review`: every finding is **fixed** (name the commit), **ticketed** (name the open issue), **logged** (name its fingerprint), or **declined** (say why). **Fix first** (workflow-core#4284): `docs/agents/rules/review-finding-destination.txt`, which `/code-review` is handed, says which findings are fixed in the session that found them, which are ticketed and which are logged. A whole-spec review's TICKETED line names its exception — `claimed by <session name>`, `needs its own design: <reason>` or, on a severe finding only, `exposed, not caused` — or the comment is refused (workflow-core#4492, workflow-core#5771): a corner or tidying finding with no other exception is fixed, logged or declined, never filed.

**Only a live fault keeps a spec in re-review** (workflow-core#3811). From a whole-spec review's second pass on, and on a fix ticket's own `/code-review` at any pass, each finding ticketed on one of those exceptions gets one class, which picks where it is filed, never whether it is fixed: <!-- ruling:R7738-751 -->

- **Live** names a route ordinary use reaches and the wrong behaviour on it. It is filed under the spec, which re-arms the review.
- **Corner** needs an unusual input or state. It is filed standalone, its body citing the spec.
- **Tidying** changes no behaviour. It is filed standalone as one ticket per pass or fix ticket.

From the second pass on, the first that files no live finding closes the spec, naming any open standalone tickets and logged fingerprints on `**Outstanding:**`. No pass count stops a spec; at a fifth or later pass the triage comment also says whether to redesign rather than patch.

Running it, from `/triage`:

<!-- rule:spec-review-pass:begin -->
A `kind:spec` whose every ticket has closed gets a whole-spec review before you decide it: run `node scripts/spec-commits.js <n>`, then /code-review over the `git show` it prints, handing the reviewers the touched files at the spec's last commit, not only the diff lines. Record every finding in your triage comment, which ends with the `**Reviewed through:** <40-hex sha>` line the script prints. Fix first, on every pass: the `review-finding-destination` rule /code-review hands you says which findings are FIXED here and which TICKETED, and what a TICKETED line names (workflow-core#4284, workflow-core#4492). On a first pass a TICKETED one is filed under the spec while it is open — retag the spec `takes:triage` → `takes:children` yourself; standalone, its body citing the spec, only where the spec had already closed (workflow-core#897). A spec back at triage whose earlier comment carries a `**Reviewed through:**` line is reviewed over the commits since that sha only: `node scripts/spec-commits.js <n> --since <sha>`. On any pass, `exposed, not caused` excepts only a severe finding: a corner or tidying finding with no other exception is FIXED, LOGGED or DECLINED, never filed (workflow-core#5771). From the second pass on, a finding an exception left unfixed, and no other, gets a class, which picks only where it is filed (workflow-core#3811). Live: it names a route ordinary use reaches and the wrong behaviour on it; it files under the spec, with the same retag. Corner: it needs an unusual input or state; it files standalone, its body citing the spec. Tidying: it changes no behaviour; it files standalone, one ticket per pass. The first pass that files no live finding closes the spec, naming any open standalone tickets or fingerprints on `**Outstanding:**`. No pass count stops a spec. At a fifth or later pass, counting the earlier `**Reviewed through:**` comments, your triage comment also says whether to redesign rather than patch.
<!-- rule:spec-review-pass:end -->

<!-- rule:commit-closes-keyword:begin -->
**Never write `Closes`/`Fixes`/`Resolves #n` in a commit message.** GitHub closes the issue server-side the moment the commit is pushed, so the `guard-issue-close` core — a hook on `gh issue close` — never fires, and the issue closes with no resolution comment and no `**Outstanding:**` line. Where that issue stood for more than one fault, every fault but the one being fixed goes untracked with nothing recording it (workflow-core#118). Write `Refs #n` instead, and where the close is genuinely wanted make it explicitly afterwards — `gh issue close <n> --comment "…"` — so it carries the line. **Enforced** (mantahostels#2592, workflow-core#129, workflow-core#138) on one pattern, `scripts/lib/closing-keyword.js`, matching all nine of GitHub's keywords in any case and all three reference spellings, at three seams: the `guard-commit-form` core on the Bash-tool call, `.husky/prepare-commit-msg` on the finished message whatever route wrote it, the founder's own terminal included, and `.husky/commit-msg` on a message typed into `$EDITOR`, which `prepare-commit-msg` is handed empty. **Four residuals.** `--no-verify` skips `commit-msg`, so the editor route survives it. Both hooks stand down on a rebase or cherry-pick replay, so a pre-workflow-core#129 commit still replays — while a `--amend` or `--fixup` of one is refused, a founder-terminal case only. The scanner drops a `Revert "…"` first line, so reverting such a commit re-closes its issue, and any first line beginning `Revert "` passes whatever follows it. And `git revert` never reaches `commit-msg`, so a keyword typed into a revert's body in the editor is seen by neither seam. Once such a commit is pushed `git commit --amend` is denied (workflow-core#4384), so let the auto-close land and post the resolution comment onto the already-closed issue by hand.
<!-- rule:commit-closes-keyword:end -->

### Every close that names a commit says whether it can be undone

A resolution comment naming a commit sha carries a `**Door:**` line (workflow-core#895, ruled at workflow-core#881), in one of two shapes:

- `**Door:** two-way — <what undoing it takes>`
- `**Door:** one-way — <which entry below>; <what undoing it takes, or that it cannot be undone>`

The undo step is the content: a bare label passes the check and still fails the rule. The session that did the work calls it, against the list below — never Jev, never the `/code-review` Spec reviewer. Term: `.claude/workflow-core.glossary.md` **Door**.

**The one-way list.** Add an entry when a close finds a case none of these covers.

1. Shipping a plugin version or release that adopters pull.
2. Anything sent outside this repository: an email, a social post, a payment, a vendor call carrying our data, a push to another repository.
3. Deleting what git does not hold: an issue, a remote branch, a repository, gitignored data, a GitHub setting.
4. Rewriting published history: a force-push.

**Where the line is one-way, or you cannot state the undo step, name it in your reply to the founder that same session.**

**Enforced** (workflow-core#895): `scripts/resolve-ticket.js` refuses a comment naming a commit sha with no `**Door:**` line reading `two-way` or `one-way`. Any sha counts, one cited only for reference included, so such a decision close carries the line too. A `--reason "not planned"` close is exempt. A hand `gh issue close`, the GitHub UI and `gh api` are not checked.

### Closing an issue with acceptance criteria — tick them first
<!-- rule:ticket-criteria-unticked:begin -->
**An issue with acceptance criteria closes with them worked, never batch-ticked.** Re-read the body (`node scripts/issue-body.js show <n>`); tick only what this session verified, one call each: `tick <n> --match "<words from that criterion>"`. The rest stays unticked: `annotate <n> --match "<the criterion>" --text "**waived:** <why>"`, a cannot-observe why naming the methods tried and what each showed (workflow-core#4114).
<!-- rule:ticket-criteria-unticked:end -->


Two refusals to know: `tick` refuses a match that hits no checkbox, and an `annotate` marker with no reason still fails.

`/implement` is handed this whole section, but only the `**waived:**` annotation is repeated at the review, in `scripts/guard-dispatch.js`'s `guard-review-rules` core's deviations rule (mantahostels#3451) — that is where a criterion it deliberately dropped goes, not the `**Deviations:**` comment, which would record it twice (mantahostels#1242). Nothing makes it re-read, tick or close on its own.

**Enforced** (workflow-core#1640): `scripts/resolve-ticket.js` and the `guard-issue-close` core refuse a completed close over any criterion neither ticked nor waived, both reading the body through `scripts/lib/ticket-criteria.js`. A `--reason "not planned"` close passes. The GitHub UI and `gh api` are not checked.

`scripts/check-ticket-criteria.js` reports closed issues with unticked criteria — daily from the session-start launcher (`scripts/repo-checks.js`), on demand with `npm run check:tickets`. Reports only.

### A `/wayfinder` research subagent that stalls

A mandatory site of `docs/agents/guard-registry.md` §Subagent dispatch: watch the
`.claude/tmp/research-<name>.md` the agent is already writing (§Research
artefacts below) with a backgrounded `node scripts/watch-artefact.js <path>
120 --log <output_file>`, the `output_file` the launch result names. Name it on an `Artefact:` line of its own and tell it to append
findings as they land. Without that line `scripts/lib/dispatch-gate.js`
refuses the dispatch, naming one under `.claude/tmp/agents/`, not the scratch
path the fallback below carries forward (workflow-core#515, workflow-core#7369). When the agent's completion notification
arrives, `TaskStop` its watcher first.

**Fallback, on `STALLED` or `MISSING`: re-dispatch once**, with the same
context pointer and scratch path, carrying the partial note forward. On a
second stall, leave the ticket **open and unassigned** with a comment recording
the stall, so the frontier query surfaces it again for a later session.

### When a `/wayfinder` session reaches the wind-up notice (workflow-core#53, workflow-core#63, workflow-core#1178)

The ceiling guard's wind-up notice (`docs/effort-guide.md`) tells a session
past the band to finish the unit in flight, even if a compaction fires, start
no new one, and end (workflow-core#1178 Q1 (A)). `/wayfinder`'s own ticket types say what the unit in flight is:

- **A grilling or prototype ticket is HITL** — it ends only **between
  rounds**, and only after posting any answers it has already received.
  Before a session ends on `needs input:` with a question round, it posts the
  round as a comment on the ticket that carries it, and that ticket stands in
  its `waits on you:` block. **Enforced** in background jobs (workflow-core#988):
  `scripts/guard-inventory.js` refuses the ending where no cited issue holds
  the round among its newest five comments.
- **A research or task ticket is AFK**: the ticket is the unit, finished in
  place.
- **A charting run treats the map itself as its ticket**, finishing whatever
  the four charting-done conditions still owe — map body, child issues, wired
  and read-back blocking edges, every `wayfinder:research` ticket resolved and
  closed (`scripts/inject-tracker-docs.js`'s injected `/wayfinder` reminder,
  "A charting run is DONE when four things are true").

### Research artefacts: drafted in `.claude/tmp/`, cut, then posted on the issue

**This binds every research artefact, however it was dispatched** — a `wayfinder:research` ticket, an ad-hoc `Agent` call, a bare `research` skill invocation. Its first half binds at **dispatch** time.

<!-- rule:research-artefact-scratch:begin -->
**At dispatch, the subagent never writes into `docs/research/`.** Paste this into its prompt verbatim:

> Artefact: .claude/tmp/research-<name>.md
>
> Write your findings to `.claude/tmp/research-<name>.md`, appending each the moment it lands rather than holding them back for your final report. Do NOT write anywhere under `docs/`, and do NOT commit anything. Report the absolute path of the file back to me when you finish. Write the artefact in ASD-STE100 Simplified Technical English.

`.claude/tmp/` is this repo's one sanctioned **in-repo** scratch directory (mantahostels#2089, the founder ruling that chose it over an out-of-repo path). `scripts/guard-dispatch.js` refuses a file a session writes straight into the `$CLAUDE_JOB_DIR/tmp` the background-job preamble points at, and warns once on any deeper job-dir write bar one into the `.claude/tmp/` of a checkout under that `tmp/` (workflow-core#3178); both carry the whole rule (mantahostels#2406, workflow-core#1139; `docs/agents/rules/job-dir-scratch.txt`). **It binds the scratch YOU choose a path for, not a script writing its own job-dir path** — `scripts/bg-run.sh` and `scripts/issue-body.js` both do that deliberately, and a hook on your own tool call cannot see either. It is gitignored, so a scratch file there carries no doc-map §A row and nothing the subagent does can freeze it. **Hand an absolute path instead when the subagent works in a throwaway worktree**: a repo-relative path resolves against *its* cwd, so the file lands inside that worktree and the parent watching the artefact never sees it grow. `scripts/inject-tracker-docs.js` hands this clause to every `/wayfinder` session; on any other dispatch route, paste it yourself.

**Size a reading agent's job to its context window:** split a large source family across agents, and have each save fetched text to disk and search it rather than read it whole (workflow-core#1789). <!-- ruling:R7738-601 -->

<!-- rule:research-artefact-scratch:end -->

**At posting — the dispatching session, never the subagent:**

1. Call the Skill tool with "concision-pass" over the scratch file and apply the cuts there, **before you post it**. A subagent judging prose it just wrote is not a pass.
2. Post the artefact on its issue as a comment (`gh issue comment <n> --body-file <scratch file>`), split across comments where it passes GitHub's 65,536-character limit, and link that comment from the resolution.
3. **Where a figure from the artefact is baked into a build** — a guard's printed output, a gate threshold, a value a script reads — land whatever makes that figure refreshable: its instrument, its dataset, or both. A dataset makes the **published** figure recheckable; an instrument makes a **fresh** figure computable against a corpus that has since moved — land both where the corpus keeps changing. An instrument holding Python meets the pre-commit ruff gate: fix its findings — never delete it to pass (workflow-core#1022). `ruffExclude` in `.claude/workflow-core.json` is for vendored or third-party code alone, which is not this repo's to fix: editing it forks it from upstream (workflow-core#1463). The trigger is observable at ticket time, not judgement: the moment a `takes:implement` ticket is written that consumes a figure from the artefact, that ticket also lands whatever the figure needs. A figure that lives only in prose cites the issue comment.

Don't move this rule into the skill: `wayfinder` is vendored, so hand-edits are lost on re-vendor.

<!-- rule:research-in-tree:begin -->
**Research never lands in `docs/research/`**: the repo holds no dated research snapshot (workflow-core#2162). Post the artefact on its issue instead, and leave the file out of the commit. **A file still in `docs/research/` is deleted once a decision has used it**, and the resolving issue gets a comment linking it at a fixed commit (`https://github.com/<owner>/<repo>/blob/<sha>/docs/research/<name>.md`); a link to it elsewhere is repointed to that URL or cut (workflow-core#2335).
<!-- rule:research-in-tree:end -->

**Enforced** (workflow-core#2356): `scripts/check-research-added.js` in `.husky/pre-commit`'s range run at land refuses a ticket whose range adds a file under `docs/research/`, a rename or copy into it included, and prints the rule (`rule:research-in-tree`).

### Where decisions get written

<!-- rule:decisions-search-first:begin -->
Both surfaces, at different densities:

- **The GitHub issue** carries the full reasoning — options considered, what was rejected and why, the working.
- **The roadmap card's done-log**, where the `roadmap` module is on, carries a **condensed summary only**. If a log entry needs paragraphs, it belongs on the issue with a pointer from the log.

**Search the rulings register first, by key and governed path.** `.claude/rulings/register.jsonl` holds the founder's binding rulings — his own words, and the accepted options that settle a house decision — each with its source. A delegated decision lives on its issue, in the delegated-decision ledger, and in the `ruling:<id>` anchor on the line it governs. While the register's back-fill watermark is short of `complete`, the closed-issue search below still covers the unswept range.

**So read them.** A ruling recorded only on a **closed** issue is still evidence you must weigh: re-check the reasons, impact and research it rested on rather than inheriting them (workflow-core#1457, workflow-core#4172). Ledger items (`C9`, `C45`…) exist nowhere else. Before writing that a figure, term or card is unsourced, undefined or undesigned, run `gh issue list --repo <tracker> --state all --search "<term>"` for every tracker the `corpus` key of `.claude/workflow-core.json` lists, and read the resolution comments on every hit; then list the repo's `docs/adr/` and read any ADR the subject touches.
<!-- rule:decisions-search-first:end -->

## Editing an issue body — never `gh issue edit --body` directly

<!-- rule:issue-body-raw-write:begin -->
**Every issue-body edit goes through `scripts/issue-body.js`.** Run it with no arguments for the subcommands and their flags.
<!-- rule:issue-body-raw-write:end -->

It fetches, applies the change, writes, then **re-fetches to confirm the change is actually there** — and where a parallel session overwrote you in the window, it re-applies your change onto *their* body instead of re-uploading your stale one.

<!-- rule:issue-body-success-signal:begin -->
**Read the exit code: 0 done or already done, 2 a refusal that wrote nothing, 1 anything else**, its message naming any rescue file. **Run one subcommand per Bash call**: chaining with `;` loses all but the first. `append-section <n> --file <f>` (workflow-core#1019) refuses a heading that does not already exist; for a new section use `append <n> --file <f>` with the `## Heading` as the file's first line.
<!-- rule:issue-body-success-signal:end -->

**Only idempotent changes are safe:** each `issue-body.js` subcommand is a no-op when its change is already present, so re-applying it onto a rival's body adds your entry without duplicating it. A transform that fails that test is rejected before anything is written. The one exception is `replace <n> --file <f>`, a whole-body rewrite: it cannot be re-applied, so it refuses on divergence rather than retrying and leaves the other session's version for you to reconcile by hand. It also refuses outright on an empty or whitespace-only `--file`, with no escape (mantahostels#1579).

the `guard-issue-body` core denies the raw form at `PreToolUse` (mantahostels#132), including `gh api --method PATCH …/issues/<n> -f body=…`. Where that PATCH hides its fields — a fully quoted `-f "body=…"`, or `--input` — it warns instead of denying, so a warn there still needs your judgement. It denies `gh api graphql` too (mantahostels#284), where the query carries a `body:` inside `updateIssue`'s own arguments — whitespace ignored, since GraphQL ignores it. A `body` selected back in the response is a read, not a write, and still runs. Where the guard cannot see the query it warns instead: `-F query=@file`, `--input`, a variable, a command substitution, or an input object passed whole as one variable — a warn there is expected, not a near miss (mantahostels#284). Either warn means a `**Reached by:**` line the raw write adds skips `issue-body.js`'s reach check (workflow-core#7262).

**Still fine to run directly:** `gh issue create --body`, which writes a body that does not exist yet — though the create-guard has its own reason to prefer `--body-file -`, in `docs/agents/triage-labels.md` §`takes:` — and `gh issue edit --add-assignee` / `--add-label` / any flag that is not `--body`/`--body-file`, which change a field server-side without downloading the body.

**Post a comment from a file, never from a `--body` string.** `--body` goes through bash, so every backtick pair in it is command substitution — including inside a ``` fence, which bash cannot see as markdown. The token is replaced by the command's empty stdout and the comment posts looking fine, minus that word; only stderr betrays it, as a `command not found`. `--body-file <f>` runs no shell. The flag spelling differs by command: `gh issue comment` and `gh issue create` take `--body-file`, while fixing a posted comment in place takes `gh api --method PATCH repos/<o>/<r>/issues/comments/<id> -F "body=@<file>"` — that endpoint is a comment, not an issue body, so the `guard-issue-body` core does not block it.

<!-- rule:job-dir-path-unresolved:begin -->
**`$CLAUDE_JOB_DIR` can fail to resolve** (mantahostels#2088), breaking the path before any tool opens it. Use `.claude/tmp/` — `docs/agents/rules/job-dir-scratch.txt`.
<!-- rule:job-dir-path-unresolved:end -->

**It is not an absolute guarantee.** Sessions on this machine serialise through a local lock, but a writer outside it — your own terminal, another machine, CI — can still overwrite you in the gap between your write and your re-read, and you would be told the write succeeded. **If a body is clobbered, the lost text is recoverable:** GraphQL `Issue.userContentEdits` holds every past body in full (mantahostels#128) — **but not in edit order**, `last:1` able to return the *oldest* node (mantahostels#1579): sort by `editedAt` before taking the latest one.

**And it is detected, daily.** `scripts/check-clobbered-bodies.js` (`npm run check:clobbers`, daily over a widening window in `scripts/repo-checks.js`) reads that same revision history. It keys off a **stale base** — everything one revision added is gone from the next, while essentially all of what preceded it survives — not off a shrink (mantahostels#141; `scripts/check-clobbered-bodies.js`'s header owns the figures).

**A report here is a real loss, not a formatting complaint** (mantahostels#141). It self-suppresses once the text is back in the live body, so a finding that persists is still broken. Recover from the revision immediately before the timestamp it names, judge whether the lost ruling still holds, and re-apply through `scripts/issue-body.js`.

## Citing another issue

<!-- rule:citation-number-first:begin -->
Number before title, always — issue bodies, comments, `docs/` files. The number is the only token that resolves in GitHub search or `gh issue view`.
<!-- rule:citation-number-first:end -->

Overrides `.agents/skills/to-tickets/SKILL.md`'s "numbers/titles" (vendored, hash-locked, uncorrectable in place). GitHub's own **Blocked by** panel puts the title first; that is its rendering of the native dependency and no setting changes it.

`scripts/check-issue-citations.js` reports both faults — daily from the session-start launcher (`scripts/repo-checks.js`), on demand with `npm run check:citations`. Reports only.

<!-- rule:citation-inferred-number:begin -->
**Never cite a number you inferred — read it back from the create call's own output**: parallel sessions take numbers constantly. That holds for the follow-up `sub_issues` or label call and for prose such as an `**Outstanding:**` line: create the tickets first, then write what cites them. Undo a sub-issue link under the wrong parent with `gh api --method DELETE repos/<o>/<r>/issues/<parent>/sub_issue -F sub_issue_id=<child-db-id>`.
<!-- rule:citation-inferred-number:end -->

## Citing a commit in an issue

- Give the subject line alongside the hash. Work lands direct on `main` and gets rebased, so hashes written into comments go dead.

## Naming the commit that caused a bug

**Whoever establishes that a commit caused a bug writes `**Caused by:** <sha>[, <sha>…]` on its ticket, opening its own line, each sha lowercase as git prints it** (workflow-core#5781): the filer through `file-issue.js --caused-by <sha>`, or a triage or resolution comment once the cause is found. The outcome review counts a `bug` ticket against a fix only through this line, so a cause named in prose alone never reaches it. Clearing a commit writes no line, nor does a guess or a list of suspects. **Unenforced** on comments: no hook reads a triage or close comment.

**A problem felt in one repo and filed in another names the first with `file-issue.js --felt-in <repo>`**, its checkout's folder name: the four-weekly gain reading counts such tickets only through it (workflow-core#8637). **Unenforceable**: no hook knows where a problem was felt.

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_ When `yes`, PRs run the same labels and states as issues via the `gh pr` equivalents, filtering `gh pr list --json …,authorAssociation` to `CONTRIBUTOR`, `FIRST_TIME_CONTRIBUTOR` or `NONE` to drop your own.

GitHub shares one number space across issues and PRs, so a bare `#42` may be either — resolve with `gh pr view 42` and fall back to `gh issue view 42`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue with `node scripts/file-issue.js` — **Placing a new issue** above.

Add the `kind:` label — `kind:spec` for a spec/PRD, `kind:ticket` for each ticket broken out of one. The vendored skills have no concept of this axis. **Do not apply the triage-state label the skill names**; translate it through the table at the top of `docs/agents/triage-labels.md`, which maps each vendored role onto a `takes:` value or a close. That file also carries when a spec's own `takes:` value moves.

**Never prepend the `> *This was generated by AI during triage.*` disclaimer `.agents/skills/triage/SKILL.md` calls for** (founder ruling on workflow-core#606). No script reads or enforces it, so dropping it needs no declared vendored-skill edit.

<!-- rule:spec-only-contract:begin -->
**The spec is the only contract between planning and building** (founder ruling on workflow-core#580, recorded at workflow-core#606). `/to-tickets` reads the spec alone — body and comments — never the map or the brief, and never widens that reach: a spec that needs something from them is defective and goes back to `/to-spec`. So a spec carries decisions and chosen values, scope and out-of-scope lines, constraints with the reason where it limits the build, founder rulings, and links to ruling tickets for audit; never deliberation, rejected options (except as out-of-scope lines), session logs or process notes. A ruling or amendment after publication goes into the spec **body** (§Editing an issue body), never a comment. A spec filed under a `kind:brief` then goes up to its map: `rule:wayfinder-ops-shapes`, the many-destination branch. <!-- ruling:R7738-176 -->
<!-- rule:spec-only-contract:end -->

Blocking edges and parent links use GitHub's **native** sub-issue and dependency endpoints, never a text `Blocked by:` line — `/to-tickets` falls back to text only where a tracker lacks them, and GitHub doesn't. Commands and the stale-field trap are under **Wayfinding operations** below; they are not wayfinder-specific.

**Wire the edge as well as stating the order.** Where one ticket genuinely gates another, saying so in prose settles nothing a query can read — add the native `blocked_by` edge in the same session. The same holds on the roadmap where the `roadmap` module is on, the ordering living in a card's `needs` (mantahostels#1618).

### Breaking a spec into build units

<!-- rule:size-line:begin -->
**A spec is filed as build units, not one ticket per slice** (workflow-core#4410, ruled at workflow-core#4380). Draft vertical slices at the vendored skill's one-fresh-window size; the slice count is the build-size estimate. The **build unit** is what one session builds: one `kind:ticket`, `takes:implement`, a sub-issue of the spec, its `## Acceptance criteria` one checkbox per slice, each a demoable end-to-end behaviour, its title the unit's scope with no card-id prefix. **This overrides the vendored "sized to fit in a single fresh context window" for the build unit only**. <!-- ruling:R7738-781 -->

- **21 or fewer slices make one build unit** (workflow-core#4380). Moving the backstop (`COMPACTION_BACKSTOP` in `scripts/lib/compaction-set.js`) re-derives this figure.
- **More than 21 are cut into chunks of at most 21 slices**, each a contiguous run in blocking order, prefactoring in the first. Each chunk is one build unit whose body says it is one unit of a larger spec.
- **The independence test.** Two chunks may run in parallel only where all hold: each has its own oracle, a test or check that passes or fails on that chunk alone; neither changes an interface or schema the other reads; neither needs the other's result; the code they touch has little co-change history. File overlap alone settles nothing either way.
- **A pair that fails is chained by a native `blocked_by` edge; a pair that passes gets no edge**.
- **The quiz step presents the breakdown as build units**: each with its slice list, slice count and edges.
- **Enforced** at filing, on every route through `file-issue.js` (workflow-core#4450): it refuses a `takes:implement` ticket, printing this rule, while an open one this session filed, or an open `takes:implement` sibling naming a source file the new body names, is left off `--size-line-checked`. Residual: the flag records a claim, never a reading.

Specs already split into tickets stay as they are.
<!-- rule:size-line:end -->

### What a ticket body carries from the founder

A ticket filed from the founder's ask quotes his words verbatim, under a `## <founder>'s words` heading. A build ticket (`takes:implement` or `wayfinder:task`) lists under `## Values` each value the build will set that no ruling sets. A `wayfinder:task` has no value to set that a goal of the founder's decides; such a value is put to him first, as a grilling. **Unenforced** (workflow-core#5619). A build ticket that adds a machinery unit — a hook entry or core, a commit-path row, a `.husky/` step, a line `resolve-ticket.js` requires or a refusal `file-issue.js` makes — also carries a `## Machinery assessment` section, its fields in `rule:machinery-assessment`, written before the code. **Enforced** (workflow-core#8042): `scripts/check-machinery-assessment.mts` refuses the commit registering the unit unless a ticket its message cites carries it.

Its close gives each condition in that quote its evidence, in a `**Conditions:**` block of one list line per condition: `- "<his words the line answers>" — <sha> <path>:<line>`, the commit's diff adding or changing that line; or `` — `<a check's printed output>` ``, in a code span or a fence under the line, a file name alone not counting; or `— unmet — <why>`, as the line's whole evidence, the why naming the open issue on the `**Outstanding:**` line that carries the ask or the `R<ticket>-<k>` of the register's ruling that dropped it; or `— no condition`, for a reason, a complaint or an aside that asks for nothing. An ask put off, on a map's `## Out of scope` line too, is unmet; one a closed ticket met takes that ticket's commit or a check's output. A line may name several commits; each is checked. A line quotes at least three of his words, or a whole sentence of two, or the whole paragraph where it is shorter, and may quote part of a paragraph, `…` marking a gap. Every run of three or more of his words needs a line, a gap's included, and so does a whole sentence of two. **Enforced** (workflow-core#7409, workflow-core#8523): `resolve-ticket.js` refuses a close where such a run has no line, an unmet line names no such issue or ruling, a line quotes words not in the section, gives no evidence, or names a sha whose diff does not touch its `path:line`, naming the condition. It cannot judge whether the evidence fits the condition, or whether `no condition` is true; it puts the two side by side for review. A `--reason "not planned"` close is exempt.

## Placing a new issue — decide the parent at creation

<!-- rule:issue-parent-unplaced:begin -->
An issue with no parent sits outside every map, so the work it describes is never scheduled. Every issue created mid-session is placed before anything else: **file it with `node scripts/file-issue.js`** (workflow-core#533), which creates, labels and links in one call. Working issue A, a new issue B is one of three things:

- **Caused by A** → sub-issue of A; where A is worked on itself (`takes:implement`, `takes:human`, a map's question), A's own parent, blocking A where it waits (workflow-core#5915). **Enforced**: `file-issue.js`, `link-sub-issue.sh`.
- **Peer work A's own parent owns** → that same parent.
- **A roadmap card, or cross-cutting work** → `--standalone`.

**A sub-issue holds its parent open**: caused-by work that must not hold A is a peer or standalone (workflow-core#495; `node scripts/check-issue-cycles.js`).
<!-- rule:issue-parent-unplaced:end -->

**Every filing declares its origin and whether it claims to stop a fault** (workflow-core#4796). `--origin <class>` names the flow filing it, from `scripts/lib/issue-origin.js`'s list, and stamps `origin:<class>`. Then exactly one of `--fault-signature <file>` or `--no-fault`. A ticket claiming to stop a recurring fault gives a signature the outcome review counts before and after its fix: a guard needle key, a transcript regex with its `main`, `subagent` or `both` scope and, for a fault whose only trace is a tool call, `"reads": "call"` with the `"tool"` it names, or `null` with a `why` (the shape: `scripts/lib/fault-signature.js`). Its `case` names the session and line where the fault surfaces: the output record (tool_result, hook attachment, Stop hook feedback, system record), or the `tool_use` record for a `call` regex. A signature that misses it is refused. The accepted line lands in `docs/data/outcome-signatures.jsonl`: commit it with your work. The create also stamps `fault-signature` and records the line in a `## Fault signature` body section, so a line lost with its worktree is recovered (workflow-core#4861). A cut, refactor, rename or new capability is `--no-fault`. **Enforced** by `file-issue.js`; a hand `gh issue create` declares neither.

**Prose is not placement.** An issue that names its origin in its own opening line — "Split out of mantahostels#63", "Parent map: mantahostels#40" — is still unplaced until it is linked. The `place-new-issue` core (`scripts/lib/issue-placement.mts`, run by `guard-dispatch.js` after a hand `gh issue create`) asks at creation; `scripts/check-issue-orphans.js` (`npm run check:orphans`, daily in `scripts/repo-checks.js`) reports the ones that got away. Report-only, like the checks above: the phrase names a candidate parent, not a verified one.

**`POST /issues/<parent>/sub_issues` refuses at both sub-issue caps** — 422 *"You can't add more than 7 layers of sub-issues"* and 422 *"Parent cannot have more than 100 sub-issues"*; the remedies are under **Two dependency graphs** below. Taking the peer remedy, say in the body why it is a peer. `scripts/check-open-maps.js` warns at 90 sub-issues, naming the archive script; its recipe and limits are on workflow-core#92.

**Link a child with `scripts/link-sub-issue.sh <parent> <child>`** (mantahostels#1150), the parent a bare number and the child a bare number or `owner/name#n` for one in another repo. It encodes the traps of the raw call, verifies the link from the parent side and never re-POSTs on the 422; `--replace-parent` moves a child that already has a parent. **A link that would close a loop is refused**, exit 3 with nothing changed, naming each link of the loop (workflow-core#5086): block on the build unit that does the work, never on a spec or map that stays open for its own follow-ups.

**Read parentage from `parent_issue_url`** on the issue payload; there is no `.parent` field. Never rebuild it by walking every issue's `/sub_issues` — one call per issue, and it defaults to `per_page=30`, which silently truncates.

### Findings log

**A finding is logged, not filed, unless it is severe** (workflow-core#8101, workflow-core#8129). A fix in flight, the working-pattern bullet's 20 lines, adds no file and changes no interface another file calls; a larger fix is ticketed or logged. A finding is a filing with `--origin found-in-passing` or `code-review`. `file-issue.js` takes it one of two ways, and refuses it with neither:

- **`--severe reached|fails-open|red-main`** files a ticket, its evidence a body line: ``**Reached by:** `<command>` in session <session id>``, `**Fails open:**` or `**Red main:**`. A reached line names a command a session not working on that code typed (workflow-core#7140); `file-issue.js`, and `issue-body.js` on an edit that writes the line, refuse it unless that session's transcript on this machine holds the command and shows no edit to a file the title names. A reached finding ranks `urgent` as a `bug`.
- **`--fingerprint-file <tracked path or host> --fingerprint-check <name> --fingerprint-kind <kind>`** appends a sighting to the tracker's log under the arbiter state dir, and files nothing. Kinds: `defect`, `parser-corner`, `bookkeeping`, `cost`, `wording`, `tidy`, `host` (`host` alone may name the file `host`). A `parser-corner` is an input form that a scanner of source text or shell does not recognise, where a later full check still catches the result, such as a missing read edge; that one's remedy is §X10's (`docs/code-standards-base.md`): spell the path as a literal in the test or its helper, or, where it cannot, add `full-sweep-only: #N`, the issue saying why. The check is normalised as a code word, so `readCwd` and `read-cwd` are one fingerprint; where the output lists one for the same file that is the same problem, run the command again with its check name. Of one session's sightings with the same file and title, only the latest counts, so logging again under another check name moves the sighting; the same fingerprint and title again appends nothing. An adopted sighting, or one with no session id, is never merged (workflow-core#8325). **A fault in workflow-core's code names the core file**, from an adopter too: a path the installed core ships and the checkout does not track, or an upgrade-written copy (`scripts/lib/core-helpers.mts`), logs to the core's tracker with the adopter as its felt-in line (workflow-core#8706).

**Promotion.** The third sighting of a fingerprint in 28 days, counted since its last not-planned close, files a ticket carrying every sighting and its `**Fingerprint:**` line, `origin:findings-log-script`. While that ticket is open, a sighting is posted on it. The first sighting after a completed close files a regression ticket at once, naming the recurrence checks. Five distinct fingerprints in one subsystem (`scripts/findings-subsystems.json`; a file under no pattern is its own, and a `SKILL.md` takes its skill's name) in 28 days file a class ticket, `takes:wayfinder`, asking to redesign or guard it; a parser corner never promotes, by count or cluster, and a finding logged against `host`, which names no file, never counts toward a class ticket. A promotion records its intent under the log's lock and creates the ticket outside it; a sighting meeting an intent under 30 minutes old is logged and counted, and files nothing (workflow-core#8146). A promoted ticket meets a filed one's body and label checks. Where the sighting being logged is the one whose body the ticket carries, a failing check refuses it and nothing is logged. Where the check fails later instead (a race, `adopt` or `digest`), the sighting stays logged and the promotion waits for a sighting whose body passes. Two checks answer differently: open issues with a similar title are listed in its body instead of refusing, and the size-line check is skipped, because it weighs one session's batch of filings and a promotion is none. `resolve-ticket.js` records each close against the fingerprints and subsystem its body names, or, where a class ticket's resolution comment carries a `**Not a class:** <why>` line, against its subsystem only, so each member keeps its count (workflow-core#8166), and the sightings posted on it count toward their own fingerprints (workflow-core#8325). `node scripts/findings-log.mts show <file> <check> <kind>` lists a fingerprint's sightings; `digest`, run weekly by retro-sweep, reconciles closes and makes any promotion a busy lock missed; `adopt <issue> --fingerprint-…` logs an open finding ticket as a sighting and closes it not planned.

**Enforced** by `file-issue.js`, `issue-body.js`, `resolve-ticket.js` and `guard-issue-create-label`, which refuses a hand-made finding and a `bug` with no `origin:` label.

## Claiming — the issue you are working now, and only that one

<!-- rule:issue-created-assigned:begin -->
**An issue you file for later is created unassigned**: `--assignee @me` only where this session works what it creates (`/to-spec`'s spec, not a `/to-tickets` batch), as a claim hides it from `/wayfinder` (mantahostels#702). Posting a question round on an issue is working it: claim it then (workflow-core#1066).
<!-- rule:issue-created-assigned:end -->

<!-- rule:issue-claim-scope:begin -->
**Claim the issue you are working right now, and only that one, with `node scripts/claim-issue.js <n>`** as your first write on it (workflow-core#530). It prints the ticket's body, comments and parent, so run no `gh issue view` beside it. Never unassign on close. A hand claim other than a literal `gh issue edit <n> --add-assignee @me` on the Bash tool, with no `--repo`, also owes `node scripts/session-arbiter.js claim-issue <n>`.
<!-- rule:issue-claim-scope:end -->

**A create-time assignment goes through `file-issue.js --assign-self`**, which takes `claim-issue.js`'s path — `/to-spec`, on the spec it publishes. A `wayfinder:map` filed under a session id takes that path without the flag (workflow-core#2314). A raw `gh issue create --assignee @me` is a seventh manual route, owing `node scripts/session-arbiter.js claim-issue <n>` by hand. The assignee is, after close, the only record of who did the work.

**The release at the close is made for you too**: `node scripts/resolve-ticket.js` releases the claim it closes (workflow-core#534), and the same `record-issue-claims` core drops it off a hand `gh issue close <n>` through the Bash tool (mantahostels#706). A close made by a session that never claimed the issue drops nothing. The same seven manual routes apply to the release — call `node scripts/session-arbiter.js release-issue <n>` by hand wherever the close bypassed a literal `gh issue close <n>` through the Bash tool.

**The loop holds an unassigned ticket under a claimed map.** `/wayfinder`'s charting step fires research subagents at tickets it has just filed without claiming them, its one-ticket-per-session limit exempting research tickets. So the charting session holds the map instead: `file-issue.js` claims the `wayfinder:map` it files (workflow-core#2314), and `scripts/pick-next.js` and the dispatch gate, `scripts/check-duplicate-dispatch.js`, refuse a ticket while a live session holds an arbiter claim on it or on its parent map, naming the holder (workflow-core#2310). Once the holder ends, they offer its children again. A spec's claim holds nothing: its children are for others to take. **What the gate cannot see**: a session working a ticket it neither claimed nor filed under a map it holds; and the frontier query, `scripts/wayfinder-frontier.js`, reads no parent claim, so a held map's children stay on it. Before starting a wayfinder ticket by hand, check `git worktree list` and look in `node scripts/list-sessions.js` for a live session whose name names the ticket **or the ticket that surfaced it** — the parent question is what a title carries; it never names the child. `SendMessage` is denied in `~/.claude/settings.json`, so there is no asking the neighbour its intent — **a config choice, not a capability limit**, and one to argue on its merits at mantahostels#1694 rather than restate as impossibility: work only what its draft is demonstrably missing, in your own scratch directory, and re-read the issue state before writing anything to the tracker. Never write into another session's worktree.

**The assignee alone does not decide.** Both readers exclude an assigned issue only where the arbiter holds a matching claim whose session is live (mantahostels#633): `scripts/pick-next.js` (mantahostels#645), and the frontier query under **Wayfinding operations** below (mantahostels#702), through `scripts/wayfinder-frontier.js`. **An assignment nobody records stays in every shortlist and on the frontier** — deliberate, per mantahostels#633.

Unenforceable: an assignment is one `gh` call, identical whichever issue the session is really working. `scripts/check-stale-claims.js` (`npm run check:claims`, daily in `scripts/repo-checks.js`) is the backstop — it reports an open issue assigned over 14 days ago with no comment or commit since, at WARN. It never unassigns: a claim held across a slow decision looks the same from the timeline as an abandoned one, so a person decides. The one release is the daily stale-ticket run's (`scripts/stale-ticket-run.js`, workflow-core#5857): on an issue this check reports, it unassigns only where the arbiter's record names the holder session and that session is absent from the live session ids.

## Session naming

Six commands rename the session after the work they were opened on, via `scripts/name-issue-session.sh` on `UserPromptSubmit` and `SessionStart` — nothing to do. Name shapes, argument parsing and the hook's residuals are in that script's header.

## Producer/consumer contract — every structured field needs a reader

Every structured field written into the tracker needs a named reader — the field/producer/consumer table is `docs/agents/tracker-fields.md`. When a skill starts writing a new field, add its row and name the consumer; if none exists, write one or stop emitting the field.

## When a skill says "fetch the relevant ticket"

Run `gh issue view <number>` for the body and `gh issue view <number> --json comments` for the comments, never `--comments` (`rule:gh-cli-limits`).

## Wayfinding operations

Used by `/wayfinder`. **Where the `roadmap` module is on, the map is the roadmap card's own GitHub issue** — not a separate map issue. `/wayfinder` adds the `wayfinder:map` label to the existing card issue and appends the Destination / Notes / Decisions so far / Not yet specified / Out of scope sections to its body. Where it is off, the map is the issue `/wayfinder` creates.

<!-- rule:wayfinder-ops-shapes:begin -->
- **Map**: the card's existing issue, or with the `roadmap` module off the one `/wayfinder` creates, labelled `wayfinder:map`, holding the Destination / Notes / Decisions so far / Not yet specified / Out of scope body. An ask in the founder's quoted words that goes under *Out of scope* keeps an open issue of its own or takes his ruling (§What a ticket body carries from the founder). **Fog or ticket?** The test is whether you can state the question precisely now, not whether you can answer it: a sharp question is a ticket even while blocked, and one you cannot yet phrase that sharply goes under *Not yet specified*.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (`scripts/link-sub-issue.sh <map> <child>`). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`); a build adds `kind:ticket` and `takes:implement` to `wayfinder:task` (`docs/agents/triage-labels.md`, workflow-core#7431). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: GitHub's **native issue dependencies** — the canonical, UI-visible representation. Add an edge with `node scripts/link-blocker.js <blocked> <blocker>`, each a bare number or `owner/name#n` (an unquoted `#n` starts a shell comment): it resolves the blocker's database id, refuses a link that would close a loop of open issues in any repo (exit 3, nothing changed), and verifies the edge in a separate read (`rule:dependency-edge-false-success` under **Two dependency graphs** below names the traps it encodes). **Enforced** (workflow-core#5086): `scripts/guard-dispatch.js` (its `guard-issue-link` core) refuses a raw `gh api` blocker or sub-issue link write, REST or GraphQL, and `gh issue edit`'s or `gh issue create`'s own link flags; a link made in the web UI or by a script's child `gh` passes, and `scripts/check-issue-cycles.js` reports the loop after the fact. Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Frontier query**: `node scripts/wayfinder-frontier.js --map <map>` — one call, and the whole query (mantahostels#1145). It resolves the map's open children, drops any carrying no `wayfinder:` label — a `kind:spec`, a `kind:brief`, an untyped child — naming each on stderr (workflow-core#579; these drop notes are not warnings), reads each remaining one's blockers from the canonical list, drops the blocked, and drops an assigned one only where a *still-running* session holds an arbiter claim on it; what is left prints as bare issue numbers in map order, and the first line wins. **A non-zero exit prints nothing and means the frontier is unknown — hand the step back, and never read it as "nothing is left to do on this map".** It refuses on every read it cannot complete: a blocker call that fails twice, a `gh` that exits 0 having printed nothing, a map with no sub-issues at all (far more often the wrong issue number than a finished map), and a claim store it cannot confirm belongs to your own repository. **The one thing it guarantees is that the frontier printed may be shorter than the truth, never longer** — so a line it prints is safe to start, and a line it omits may still be free. An unreadable liveness oracle is the case that shortens it: that one warns on stderr and answers anyway, every claim standing. **Any warning on stderr — a drop note apart — means the list is not usable as printed, so never redirect stderr away.** Known hole, neither warned nor refused: a single corrupt record inside an otherwise readable claim store is dropped silently, so the claim filter can come back short — mantahostels#1186. The command only ever reads.
  - `--numbers` is the older, narrower form: the claimed issue numbers alone, for a caller assembling the rest itself. There it is a **drop-list**, so its non-zero exit means *drop nothing*, and a claim store from another repository only warns.
  - **Assembling it by hand carries the traps `--map` now encodes** (see **Blocking** above and `rule:dependency-edge-false-success` under **Two dependency graphs** below). Blockers come from `gh api repos/<owner>/<repo>/issues/<n>/dependencies/blocked_by` — an entry there with `"state": "open"` means blocked. Where dependencies aren't available, fall back to an open issue in the `Blocked by` line.
- **Claim**: see `rule:issue-claim-scope`, under **Claiming** above.
- **Resolve**: `node scripts/resolve-ticket.js <n> --comment-file <f> --decision "<gist>"` (workflow-core#534): comment, close, claim release and map line in one call. **The resolution comment carries a `**Bound:**` line** (mantahostels#1820): what was read exhaustively, what was only sampled or cited. **It also carries a `**Values:**` line** (workflow-core#1707): each value it relies on that is house — `<value> — house: #N`, the ruling that made it a house decision — or untraced — `<value> — untraced`, no source and no house decision — or `none`. A sourced value is not listed and keeps its inline source; a relied-on value with neither a source nor an entry counts as untraced. **On a build close** (`wayfinder:task` or `takes:implement`) **an entry marked untraced, a guess or an estimate also carries `delegated — <why no goal of the founder's turns on it>` or `house: #N`** (workflow-core#5647), or the value goes to the founder first. **Enforced**: `resolve-ticket.js` refuses an untagged one, naming the entry and both tags. It reads the `**Values:**` line itself, its entries split on `;` outside parentheses, skipping fenced blocks and markers inside code spans; a list under the line, and a hand `gh issue close`, are not checked. An audit tracing one rewrites its entry in place as `<value> — traced: <source or house #N> (<audit #>, <date>)` — a spec's `## Values` entry through `scripts/issue-body.js replace`, a comment's through `gh api -X PATCH repos/{owner}/{repo}/issues/comments/<id> -F body=@<file>`. No back-fill: an older value is marked when next relied on. **And a `**Practice:**` line** (workflow-core#2325): the Leading practice declaration in `~/.claude/CLAUDE.md`, one of `ran — <note>`, `covered — <note>, <Researched date>`, `skipped — <exempt kind>` or `none-fits — nearest <craft>`. `resolve-ticket` refuses a comment missing any of the three, checking `**Practice:**` for presence only; a not-planned close owes no `**Values:**` or `**Practice:**` line. One naming a commit sha also carries a `**Door:**` line (§Every close that names a commit says whether it can be undone). One closing a ticket that quotes the founder also carries a `**Conditions:**` block (§What a ticket body carries from the founder).
- **Exhausted map**: the map has no open child, yet stays open — a card's own issue outlives its map (`rule:card-close-by-hand`), and a dormant one waits on something outside the tracker. `scripts/pick-next.js` still reads it as takeable (`map root`, `takes:wayfinder`, no open child to exclude it), so **the session that finds it exhausted gives it a new route the same turn**, in order:
  (a) While *Not yet specified* holds anything, graduate at least one patch into a ticket under the map — or into a grilling ticket for the founder where it is too vague to phrase precisely — or rule it out of scope.
  (b) Once *Not yet specified* is empty, take one of the three branches below.
  (c) Where the map's destination is reached, close it.

  `scripts/guard-exhausted-map.js` refuses the `Stop` of a session claiming a map still `takes:wayfinder`, unparked, ungated and with no open sub-issue (workflow-core#3639). The three branches:
  - **The map's destination is a hand-off to another command — a spec, tickets, an implementation:** relabel it to that command's `takes:` value (`takes:to-spec` for `/to-spec <map>`) and write no gate. `disable-model-invocation` bars only the Skill tool; `scripts/dispatch-sessions.js` types the prompt, so a dispatched session runs the command as the founder would. A gate reading "the founder types `/<command>`" silently removes the map from dispatch (workflow-core#411); `scripts/check-issue-labels.js` reports that shape as COMMAND-GATE. **Once the spec is filed under it, the filing session relabels the map `takes:children` and never closes it** (workflow-core#3637).
  - **The map ends in several destinations, one brief filed under it per deliverable:** label each brief `kind:brief`, and the map `takes:children` — `pick-next` holds back an issue with an open child, and `scripts/resolve-ticket.js` moves the map to `takes:triage` when it closes the last child (a close elsewhere waits for the refill loop's container sweep in a repo it serves, else the next session start there), where a session decides whether the destination was reached (workflow-core#578). **A brief lives until its spec exists** (workflow-core#606): `/to-spec` files the spec under the brief, reads the brief's comments and writes every founder ruling, chosen value, captured fact or correction the spec body lacks into that body (§Editing an issue body — never as a comment), then runs `node scripts/promote-spec.js <brief>`, which re-parents the spec under the map and closes the brief. **Unenforced**: nothing can tell a ruling from a note, so the check is the session's; `scripts/check-issue-labels.js` reports an open brief still holding a spec.
  - **The map is dormant on something outside the tracker:** write the gate line — `rule:roadmap-gating`'s condition row, the condition being what would re-open the map. Without it the map is redispatched on every run (mantahostels#2923).
<!-- rule:wayfinder-ops-shapes:end -->

### Two dependency graphs — do not conflate them

<!-- rule:dependency-edge-false-success:begin -->
**On these native endpoints a false success is the ordinary failure.**

- Link every blocker with `node scripts/link-blocker.js <blocked> <blocker>`: `POST …/dependencies/blocked_by` takes a database id, and its response confirms nothing.
- Read the list back in a separate call, never the same chained command; never gate on `issue_dependencies_summary.blocked_by`.
- Sub-issues 422 at two caps. At 7 layers, give the new issue the **same parent**. At 100 children, closed ones counted, a peer does not help: run `node scripts/archive-closed-children.js <map>` (workflow-core#92). Re-root with `scripts/link-sub-issue.sh <parent> <child> --replace-parent`; without the flag a 422 naming an existing parent reads as success.
<!-- rule:dependency-edge-false-success:end -->

- **`needs:` in the roadmap**, where the `roadmap` module is on, is **card → card**. It says which other cards must land before this one starts.
- **GitHub issue dependencies** are **ticket → ticket**, usually ordering the decision tickets under one wayfinder map.

**Edges may cross maps** (ruled 2 August 2026; the commit is the only record, no issue). A `blocked_by` between tickets sharing no parent is correct wherever one genuinely gates the other — mantahostels#76 is blocked by both mantahostels#73 (standalone) and mantahostels#68 (a sub-issue of the mantahostels#51 spec). **Do not remove one as non-conforming:** the frontier query holds a ticket off its map's frontier while any blocker is open, whichever map or repo the blocker sits in, and the GitHub UI shows it blocked.
