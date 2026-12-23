# The walled runner

One command starts a Claude agent on one item with one prompt, saves its work, and lets it reach nothing else. Design and reasons: #8452, #8482.

```
node runner/setup.mjs                              # once: socat beside the runner, no root
node runner/check-runner.mjs                       # the runner's own tests, with a stand-in for claude
node runner/prove-outer.mjs                        # the outer wall, no model; exit 1 where one is open
node runner/prove-agent.mjs walls                  # as an agent meets them, about $0.30; also no-sandbox, two-stage
node runner/trial.mjs run --item 4 --arm none --ask "Improve this figure."
node runner/trial.mjs rounds --plan plan.jsonl     # start again after any stop: finished runs are skipped
node runner/trial.mjs status --plan plan.jsonl
```

- Runs bill the seat in `CLAUDE_CONFIG_DIR`. A line of the plan file is one run: `{"id":"r1-4-none-1","round":1,"item":4,"arm":"none","ask":"Improve this figure."}`. Only the arm `reasonable` is kept going.
- Everything lands in `~/extreme-target-trial/` (`TRIAL_HOME`), outside git: `results/<name>/` for the scorer, `key.jsonl` for which arm it was, `transcripts/<name>.jsonl`.
- Each round reads the seat's usage first and stays on one seat: a round begun on another is refused.
- `rounds` ends with exit 3 when it pauses: the limit for usage outside burn mode, read before each run starts, a seat's limit or sign-in, or one run failing twice outside the agent.
- A run is void, never scored, where the walls did not hold, a safety check refused the model, or any other model answered. The fallback to another model is off. A run cut off by its time limit is scored and charged its whole budget.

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

`items/<n>/give/` is laid over the copy before its one commit, so its files are part of the start. Nothing else in `items/` or `scorer/` reaches a run.

`results/<name>/` holds `result.json` (the item, and new files its `.gitignore` kept out of the first patch), `stop.patch` and `stop.md` (the agent's last words), and for the reasonable arm `kept-going.patch` and `kept-going.md`. Apply a patch to the same stripped copy (`copyItem` in `item.mjs`).
