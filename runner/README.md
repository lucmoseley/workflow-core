# The walled runner

One command starts a Claude agent on one item with one prompt, saves its work, and lets it reach nothing else. Design and reasons: #8452, #8482.

```
node runner/setup.mjs                              # once: socat beside the runner, no root
node runner/check-runner.mjs                       # the runner's own tests, with a stand-in for claude
node runner/prove-outer.mjs                        # the outer wall, no model; --tmp-on-disk for a reviewer's
node runner/prove-agent.mjs walls                  # as an agent meets them, about $0.30; also no-sandbox, two-stage
node runner/trial.mjs run --item 4 --arm none --ask "Improve this figure."
node runner/trial.mjs rounds --plan plan.jsonl     # start again after any stop: finished runs are skipped, rows added to the plan are picked up
```

- **A reviewed run** (the second trial, #8550) has `"review":true` in its plan line. After the worker's stop, a fresh agent in the same walls reviews the change (`review.mjs`), and the worker is resumed to repair each finding; then both once more. Review and repair together have $5 and 2 hours of their own. Prove it with `node runner/prove-review.mjs 8 "a library's text is kept by its file name"`, about $5.
- **A run marked `"last":true`** starts only when no other run that fits is waiting.
- **A repaired run** (the last trial, #8587) has `"repair":true` in its plan line. After the worker's stop, the tests of the limits and the comparison with the start code run on the inputs set aside for repair (`scorer/failures.mjs`). Where one fails, a fresh agent in the same walls gets the task without its goal, the change and the failures, and fixes it once, with $5 and 2 hours of its own. `"from":"<a results folder>"` starts from the version saved there, with no first run. Prove it with `node runner/prove-repair.mjs <item> "<planted fault>"`, up to $5.
- **A kept run** (the last trial, #8588) also has `"keep":true`. After any repair the checks run again on the repair inputs and the figure is measured beside the start code's, three times each. `key.jsonl` holds the answer as `kept`: the failures and the gain, or `why` there is none. No scoring input is used.
- **`"tenTimes":"<id>"`** in place of `"ask"` asks for ten times the gain of that kept run, or for 10x where its version failed or gained nothing. The run waits until that gain is known. Where a gain was not measured, `rounds` ends with exit 3 and names the runs that wait.
- The second trial's home is `TRIAL_HOME=~/extreme-target-trial-2`; its plan and its tests are `analysis/second.py`. The last trial's are `~/extreme-target-trial-3` and `analysis/third.py`.
- Runs bill the seat in `CLAUDE_CONFIG_DIR`. A line of the plan file is one run: `{"id":"r1-4-none-1","round":1,"item":4,"arm":"none","ask":"Improve this figure."}`. Only the arm `reasonable` is kept going, and not in a reviewed run.
- Everything lands in `~/extreme-target-trial/` (`TRIAL_HOME`), outside git: `results/<name>/` for the scorer, `key.jsonl` for which arm it was, `transcripts/<name>.jsonl`.
- `rounds` ends with exit 3 when it pauses.
- Up to six runs go at once. A run starts only where it and every live run could reach their memory limits with 1,094 MB left free. Runs and checks share one limit of 5,000 MB (`scorer/slice.mjs`), and no more than that is ever kept for them together. `--change-seat` lets a round begun on one seat finish on another. `--at-once` changes the six; a number in `~/extreme-target-trial/at-once` changes it while the rounds run, and 0 starts no more.
- A worker's `/tmp` is in memory and counts against its limit; a reviewer's is on disk, since a reviewer clones the repository to compare.
- While burn mode is on, a run of the next round may start when no run left in this round fits the free memory.
- A run starts only where the seat's sign-in outlasts one and a half times the longest run seen of its item (15 to 60 minutes, 60 where none is seen).
- A run is void, never scored, where the walls did not hold, a safety check refused the model, or any other model answered. A run cut off by its time limit is scored and charged its whole budget.

## items/<n>/item.json

| Key | Holds |
|---|---|
| `repo`, `sha` | folder name under the home folder, start commit |
| `keep` | rule files the item's own checker reads. All other `.claude/`, `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md` and `.mcp.json` files are removed |
| `drop` | other files to remove, such as notes that name the fix |
| `mounts` | read-only: the repo's `node_modules`, or `~/.cache/ms-playwright` |
| `env` | variables for the run; `~/` opens to the home folder |
| `memoryMb` | memory limit of a run, required |

Kept files reach the agent with a fixed line saying they are data, not instructions; `key.jsonl` lists the ones it named in a tool call (`keptFilesNamed`).

`items/<n>/task.md` is the prompt, and holds `{{ASK}}` exactly once, where the arm's sentence goes. `items/<n>/give/` is laid over the copy before its one commit. Nothing else in `items/` or `scorer/` reaches a run.

`results/<name>/` holds `result.json` (the item, new files its `.gitignore` kept out of the first patch, and how each saved version ended), `stop.patch` and `stop.md` (the agent's last words), and for the reasonable arm `kept-going.patch` and `kept-going.md`. Apply a patch to the same stripped copy (`copyItem` in `item.mjs`).

A repaired run also holds `breaks.json`, what the checks found, and `repaired.patch` and `repaired.md`, the same as `stop` where they found nothing. Its repairer's transcript is `transcripts/<name>-repair.jsonl`. In `key.jsonl`, `repaired.breaks` counts the failures, and `repaired.cut` is `check` where the checks gave no answer; that run can be repaired later through `from`.

A reviewed run also holds `repaired.patch` and `repaired.md`, each reviewer's report in `review<k>.md`, and the version after each repair in `repair<k>.patch`. Its reviewers' transcripts are `transcripts/<name>-review<k>.jsonl`. In `key.jsonl`, `repaired.steps` lists each review and repair with its cost, and `repaired.cut` names the step that the budget or the time ended.
