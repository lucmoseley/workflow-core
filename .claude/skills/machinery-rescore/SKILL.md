---
name: machinery-rescore
---

# machinery-rescore

The method a session follows on a *Machinery re-score due* issue: give every
unit in `docs/data/machinery-units.json` a verdict on this quarter's figures by
the verdict rule (#7947), enact the cuts R7947-1's loss budget allows, put any
that narrow a binding ruling to the founder, and re-set the lapse check's
baseline and budget. Spec: #8065, ruled at #7948.

On a `Re-score <unit>` ticket the weekly lapse check filed, run the one-unit
form: steps 2–5 for that unit alone, with `--unit <id>`. It re-sets nothing.

**Run it from workflow-core's own checkout.** Dates are UTC; the quarter runs
from the newest seed or quarter row of `docs/data/machinery-rescore.jsonl` to
today.

## 0. Scratch

```
R="$PWD/.claude/tmp/machinery-rescore/$(date -u +%F)"
mkdir -p "$R"
```

## 1. Update the registry

- **Add** each unit that landed since the last row of
  `docs/data/machinery-rescore.jsonl`: search closed issues carrying a
  `## Machinery assessment` section (`gh search issues "Machinery assessment"
  in:body is:closed`), and for each whose build is on `main` add a row with
  its stated `seconds` and `catchesPer100`, its severity, the binding rulings it enforces, verdict
  `keep`, and `review` from its Review line: `{ "date", "successCatches" }`.
- **Clear `pending`** on a unit whose pending ticket has closed, after setting
  its `seconds` and `catchesPer100` to what that build left.
- **Set the verdict** of a unit whose cut or demotion has landed to `cut` or
  `demote`, keeping its row, so a lapse-check flag can re-score it; a cut's id
  in `docs/data/cuts.json` is its unit id. Drop a unit whose removal at sunset
  has landed.

## 2. Measure

Write `$R/measured.json`, one entry per unit that is not pending:

- **Catches scoring:** `{ "seconds": <s per ticket>, "catches": <true catches>,
  "tickets": <closed tickets> }` over the quarter. Fires and their true share
  from `node scripts/count-guard-fires.js --since 91d --json` and
  `node scripts/check-stop-guard-outcomes.js --days 91`; escapes traced to a
  unit from the quarter's rows of `docs/data/lapse-check.jsonl`; tickets from
  `python3 scripts/claim_to_close.py --since <quarter start>`.
- **Growth, time-saved or unmeasured scoring:** `{ "verdict": "keep" | …,
  "why": "<the figure judged>" }`, adding `"predictedPer100"` (the escapes
  per 100 tickets it lets through) to a cut, demotion or removal. The concision pass is judged by the growth
  it prevents (R7947-2); a time-only deny by whether it saves more minutes
  than it costs.

## 3. Judge

```
node scripts/rescore-machinery.mts --root . --measured "$R/measured.json" > "$R/rescore.txt"
```

Each line is one unit's verdict. A reading the ruling behind its verdict
already weighed carries that verdict; the script says so.

## 4. Act on each line

- **Delegated** (cut, demote to sampled, remove at sunset, rebuild cheaper):
  record it on the due issue with `scripts/record-delegated-decision.js`, which
  reports it in the morning review (R7738-615); then file the build,
  `takes:implement`, standalone on the due issue, `--origin retro --no-fault`.
  A cut or demotion build registers the cut in `docs/data/cuts.json` with its
  shadow log (the contract on #8053) and the `predictedPer100` the run
  computed, so the weekly lapse check can put it back.
- **A round to the founder:** a non-keep verdict on a unit enforcing a binding
  ruling. Put it as a priced `❓` round on the due issue; it stays open on him.
- **Held under the loss budget:** nothing filed; name it in the close.
- **Put back:** a cut unit whose figures no longer warrant the cut; file the
  build that restores it, as for a delegated cut.
- **Renew:** clear the unit's `review` in the registry.

## 5. Record

```
node scripts/session-arbiter.js claim docs/data/machinery-rescore.jsonl
node scripts/rescore-machinery.mts --root . --measured "$R/measured.json" --write --issue <due issue>
```

Commit the record and
the registry, citing the due issue.

## 6. Close

`node scripts/resolve-ticket.js <due issue> --comment-file <f>`: the verdict
count by kind, each filed build and round, the new baseline and budget and
why, and the measured figures carried rather than measured on the
`**Bound:**` line.
