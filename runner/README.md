# The walled runner

One command starts a Claude agent on one item with one prompt, saves its work, and lets it reach nothing else. Design and reasons: #8452, #8482.

```
node runner/setup.mjs                              # once: socat beside the runner, no root
node runner/check-runner.mjs                       # the runner's own tests, with a stand-in for claude
node runner/prove-outer.mjs                        # the outer wall, no model
node runner/prove-agent.mjs walls                  # as an agent meets them, about $0.30; also no-sandbox, two-stage
node runner/trial.mjs run --item 4 --arm none --ask "Improve this figure."
node runner/trial.mjs rounds --plan plan.jsonl     # start again after any stop: finished runs are skipped
```

- Runs bill the seat in `CLAUDE_CONFIG_DIR`. A line of the plan file is one run: `{"id":"r1-4-none-1","round":1,"item":4,"arm":"none","ask":"Improve this figure."}`. Only the arm `reasonable` is kept going.
- Everything lands in `~/extreme-target-trial/` (`TRIAL_HOME`), outside git: `results/<name>/` for the scorer, `key.jsonl` for which arm it was, `transcripts/<name>.jsonl`.
- `rounds` ends with exit 3 when it pauses.
- Up to four runs go at once. A run starts only where it and one live run could both reach their memory limits, and each other live run a tenth of the way to its own, with 1,094 MB left free. `--at-once` changes the four; a number in `~/extreme-target-trial/at-once` changes it while the rounds run, and 0 starts no more.
- While burn mode is on, a run of the next round may start when no run left in this round fits the free memory.
- A run starts only where the seat's sign-in outlasts one and a half times the longest run seen of its item (15 to 60 minutes, 60 where none is seen), so short runs fill the time before a renewal.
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
