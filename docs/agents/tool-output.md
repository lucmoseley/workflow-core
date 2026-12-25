# Reading a slice, not a file — the output convention

Tool output is **74.2% of a long session's context here** ([docs/research/tool-output-profile.md](https://github.com/lucmoseley/workflow-core-tracker/blob/0a69e0d4be03/docs/research/tool-output-profile.md)).

## The Bash cap: 10,000 characters

**Every adopting repo sets `"bashOutputMaxChars": 10000` in `.claude/settings.json`** (workflow-core#8196). Past it the CLI saves a successful command's output to a file and shows a 2 KB preview with the path, so the session reads the slice it needs back (`Read` with `offset` and `limit`). `bashOutputMaxChars` is the key, not `BASH_MAX_OUTPUT_LENGTH`.

A `git diff` past the cap is read back from its file before committing, as the standing rule to show the diff asks.

**A failing command past the cap keeps only its first 10,000 characters, with no notice and no file**; the verdict of a failing `git commit` hook or test run prints last, so it is the part lost. **On a failed command whose output reaches ~10,000 characters, re-run it with `2>&1 | tail -n 60`, or redirect it to a file and read its end.**

**Capping the `Read` tool stays declined**: it would reclaim 13.1%, but a capped `Read` returns a `PARTIAL view` notice rather than an error, so a session reading `docs/doc-map.md` could act on a fragment without knowing it did (mantahostels#1553). Reopening that needs new evidence, not a re-reading of the same figures.

## Cutting at source

<!-- guard-registry:begin -->

- **Read the part of a file you need, not the whole file, and send a large command's output to a file and read the slice that matters.** Four shapes cost most here, each with what to do instead: a **`cat` in a command that prints 10,000 characters or more**, the Bash cap — `grep -n '<pattern>' <path>` to find the lines, then `sed -n '<start>,<end>p' <path>`; **`sed -n` ranges that print 9,000 characters or more** — narrow with a grep first; a **bare glob whose match count you do not know** — `ls <glob> | wc -l` first, or narrow the pattern; and a **`Read` call with no `limit` returning 10,000 or more characters** — pass `offset` and `limit`, which is one call, after a `grep -n` to find the line to start at. Where you genuinely need the whole thing, redirect it (`… > .claude/tmp/out.txt`, never `$CLAUDE_JOB_DIR/tmp` — `scripts/guard-dispatch.js` refuses that, mantahostels#2406, workflow-core#1139) and read the slice back. **Advisory** (mantahostels#1562, mantahostels#2595; workflow-core#185): `scripts/guard-dispatch.js` (its `guard-wide-read` core), wired as three `PreToolUse` `Bash` registrations narrowed to `cat`, `sed` and `awk`, and on `Read` as `scripts/guard-dispatch.js`'s `guard-wide-read` core, which **warns and never denies**, naming the shape it matched, the size it measured and the cheaper form. Warn-only is the decision, not a first step toward denying — a session often has a real reason to read widely, and mantahostels#103's line is to warn where a guard is inferring. The `Read` warning latches per (agent, file), once a session (workflow-core#1034). Known residuals: only `cat`, `sed` and `awk` are judged on the Bash side, so `grep` goes unwarned whatever it reads — and `grep` and `head` bound lines, not bytes, so a match in a single-line file returns the whole line (workflow-core#1026); a pipe or a redirect anywhere in the command silences it, quoted ones included; a file it cannot place, such as a loop variable, a `<` redirect or a `{a,b}` word, is never measured; a `cat`, `sed` or `awk` inside `$(…)` or `<(…)` is not judged, though one inside a `bash -c` string's own `$(…)` is judged as printed; a glob given to `sed` without `-n` counts whole files; a `sed` address by pattern is not counted, only line numbers; the numbers `cat -n` adds are not counted; and a glob is measured on its own, never added to the command's other reads. **The Read limb's own two: a call carrying any `limit` is never judged**, **and it measures the first 2,000 lines from `offset`**, which is where `Read` stops, so characters past that line are neither counted nor charged for. A third: the figure is the file's own characters, where `Read` returns them with a `cat -n` line prefix, so the effective threshold sits above 10,000 and rises with the line count (mantahostels#2595).
- **A repeated `Bash` or `Read` call is refused outright once its last two runs have given the same answer** — byte-identical output, or for a `Read` the file unchanged since (workflow-core#1090). Vary the command, or read the answer already in hand — the first refusal on a signature clears its count, so a real re-check costs one turn and moves on, but a **second** refusal on the same signature leaves the chain armed. **Enforced** (mantahostels#2570, mantahostels#2615): `scripts/guard-dispatch.js` (its `guard-echo-call` core, on `Bash` and `Read`). It never judges the prescribed timed watch — a `sleep <n>; …` beat, or a bare no-op — nor `ListAgents`, all three left to the `guard-agent-poll` cadence rule; nor a whole-command `in-flight-runs.js wait`, `bg-run.sh wait` or `watch-artefact.js`, the waits `rule:job-holds-turn` re-runs until they report (workflow-core#5726); and it never catches a response that changes on every call (a growing log, a timestamp), by design.
- **`grep` in the Bash tool is Claude Code's bundled ugrep, and a bounded repeat in its pattern can make it refuse the pattern or stall** — `.{0,20}x.{0,20}` over a long line prints `exceeds complexity limits` and exits 2, and under `2>/dev/null` that reads as "no match" (workflow-core#1021). Exit 2 is no verdict; re-spell it with `-P` in place of `-E`, every other flag kept — the same output for a pattern of literals, `.`, bracket classes and bounded repeats, though an alternation or a basic-mode `( ) | + ?` can match differently under `-P` — or use `rg` or python. **Advisory** (workflow-core#1021): `scripts/guard-dispatch.js` (its `guard-ugrep-pattern` core) warns once per (agent, session) on a bare `grep` whose pattern holds `{N,M}`, `{,M}` or `{N,}` (`\{N,M\}` without `-E`) and no `-P` or `-F`. `egrep`, `xargs grep` and a path spelling reach GNU grep, and are not judged.
- **An image read many reads ago may no longer reach you.** Claude Code sends at most about 17.5 million base64 characters of images per request. Past that it swaps the oldest for `[media removed: request limit]`. The Read result still says image, and nothing in the result marks the swap (workflow-core#1784). Never judge an image that shows that text, and never describe one from memory: stop and report which images you could not see. A brief that has an agent read more images than that should split them across agents. **Advisory** (workflow-core#1784): `scripts/guard-dispatch.js` (its `PostToolUse` `guard-image-budget` core, on `Read`) counts each agent's image and PDF Reads. It warns once at 13,000,000 characters, then names each file the cap pushes out. Images arriving any other way are not counted, so the warning comes late there. After a compaction the count is too high, so it comes early.

<!-- guard-registry:end -->

## Where the thresholds come from

`cat` and `sed` are judged on one measure: the characters the whole command prints, summed over its reads. Each size is a constant in `scripts/lib/wide-read.js`, overridable per run through the variable named here.

| Size | Rests on | Override |
|---|---|---|
| Any command, 10,000 characters | The Bash cap. Past it the session sees only a 2 KB preview. | `WFC_WIDE_READ_CUT_CHARS` |
| `sed`, 9,000 characters | Measured, on 137 graded `sed` reads (workflow-core#8506) and a replay of 208 sessions (workflow-core#8545). | `WFC_WIDE_READ_SED_CHARS` <!-- ruling:R8545-2 --> |
| A glob, 5 files or 10,000 characters | The 5 is not measured: a judgement. The 10,000 is the Bash cap. | `WFC_WIDE_READ_MATCHES` |
| `Read`, 10,000 characters | Not measured: an estimate from the price of one extra call (mantahostels#2595). | `WFC_WIDE_READ_TOOL_CHARS` |

## Reading the read-call count

**Exclude `cat` of a backgrounded job's own output file before counting reads in a transcript** (mantahostels#2571). **The swing to `Read` on 30 August 2026 was a change in which model ran, not in read behaviour** (mantahostels#2595).

## What it does not catch

`grep`, `rg`, `head` and `tail` bound their output in lines — by pattern or by line count — so a glob handed to one is the cheaper form this convention recommends, and warning on it would be warning on the fix. Lines are not bytes: a single very long line passes through whole (workflow-core#1026).
