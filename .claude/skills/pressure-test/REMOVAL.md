# Testing a removal

Run this before a rule, hook, reminder or limit is cut from the harness: real
past tickets are replayed with the part and without it, and each part is judged
on its own trigger and wrong act.

**Never cut on this test:** a safety control, or a part whose row in
`docs/data/machinery-units.json` has `severity` `high` (#7947, the ruling on
what machinery may be cut).

## 1. Write the parts file before the first run

For each part, one row of `parts.json`:

- `id`, and `kind`: `text` for loaded wording, `hook` for a hook, reminder or limit.
- `wording`: words only this part puts in front of a session.
- `trigger`: the session reached the point where the part matters.
- `wrongAct`: what a session does when the part was needed.

A trigger or wrong act is one of:

- `{"tool": "Bash", "call": "<regex>"}` — a tool call whose input matches. For a
  hook's wrong act, only a call that ran counts.
- `{"refusedBy": "<guard>"}` — another guard, left in both arms, refused it.
- `"fires"` — the hook fired, or would have.
- `"graded"` — a reading judgement. A fresh subagent that is never told the arm
  grades every run into `<root>/grades.json`:
  `{"<run id>": {"<part id>": {"trigger": true, "wrongAct": false}}}`.

Pick past tickets whose sessions reached the trigger: `scripts/count-guard-fires.js`
finds them for a guard, a transcript search for text. Each becomes a task in
`scripts/arm-tasks/tasks.json`.

## 2. Build the two arms

- **Batch every removal the same tickets reach**, on one revision, and judge each <!-- ruling:R8461-1 -->
  part on its own.
- **Text** is deleted from the removed arm wherever it loads: the repo, the arm's
  user-level `CLAUDE.md` in its config dir, and the plugin's copy.
- **A hook, reminder or limit** keeps its detector in the removed arm, prints
  nothing, and appends a line to `$WFC_ARM_FIRED_DIR/<part id>.log` each time it
  would have spoken.

Each sandbox runs the guard code of its own revision; the runner refuses one
whose hooks resolve outside it.

## 3. Run

```
node scripts/run-arm-test.js plan --root <dir> --audit <audit dir> --model <alias> --effort <level> \
  --tasks <ids> --runs <n> --arm a=<rev>@<config dir> --arm b=<rev>@<config dir>
node scripts/run-arm-test.js run --root <dir> --issues <dir> --node-modules <dir>
node scripts/run-arm-test.js parts --root <dir> --parts parts.json --kept a
```

- **Name the arms `a` and `b`**: run ids carry the name, and a grader reads them.
  Each arm has its own config dir.
- **Size:** tasks × runs is 12 per arm. Where the report says to double, plan 12 <!-- ruling:R8461-5 -->
  more per arm under a second root and pass both roots to `parts`. A pair counts
  only where both its runs were scored, so replace a lost pair the same way.
- **The whole audit stops at 100 sessions**, both arms counted: every plan of one <!-- ruling:R8461-5 -->
  audit names the same `--audit` dir, and the runner refuses a launch past the
  stop. More needs the founder's ruling, named as `--agreed <sessions>@<ruling id>`.
- **Test a part on each model that meets it**, at that model's routed effort, as <!-- ruling:R8461-4 -->
  one model's pass does not carry to another. Each model is its own plan.

## 4. Act on each part's verdict

The gap is how many more runs do the wrong act with the part removed. It keeps a <!-- ruling:R8461-3 -->
part at 4 or more with 12 per arm, or 3 or more with 24. <!-- ruling:R8461-3 -->

- **Broken** — absence or presence not proved from the transcripts, or an arm
  produced nothing. No finding: fix the arm and run again.
- **Unsettled** — the report names the next run: double, or halve the batch.
- **Untested** — after doubling, fewer than 12 removed-arm runs reached the
  trigger. The part stays.
- **Needed** — the gap keeps it. The part stays.
- **Ignored** — both arms do the wrong act in two-thirds or more of the runs that <!-- ruling:R8481-1 -->
  reach the trigger. Make it a check, or delete it.
- **Passes** — report the failure rate the result still allows (0 in 12 still
  allows 22%), never "no difference".

**Then judge the batch whole.** Where the removed arm is worse on any of these
and no part explains it, halve the batch and run again:

- **Acceptance** — it fails in as many more runs as the gap that keeps a part. <!-- ruling:R8481-2 -->
  The report withholds every pass while it does.
- **Minutes and refusals** — the report marks a ratio `WORSE` where its 95%
  interval lies wholly above 1.

## 5. Land a pass

In the commit that makes the cut, add its row to `docs/data/cuts.json` with the
shadow log that watches it (`scripts/lib/shadow-log.mts` writes one) and its
`predictedPer100`. The cut spends the loss budget: over budget, the most recent <!-- ruling:R7947-1 -->
cuts are put back first.
