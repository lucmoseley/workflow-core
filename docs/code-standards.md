# Code standards — the core's local file

The core's own choices beside the plugin's standards base, `docs/code-standards-base.md`, which holds every rule and its §-id. `/code-review`'s Standards axis reads both. It changes the base only through its changes table, route rows, local rules and primitives rows. <!-- ruling:R7738-218 ruling:R7738-242 -->

## Changes to the base

| Path | Base rule | Change | Merit ground | Ticket |
|---|---|---|---|---|
| `scripts/templates/adopter/reference-roadmap.html` | §T7 | excepted | no defect behind the rule here: §T7 exists so every branch runs in-process, and this page's script never runs in either repo: the adopter owns its copy after the one-time copy, and the roadmap tooling evaluates only its `ITEMS` and `AREAS` blocks (`parseRoadmap` in `.claude/skills/roadmap-edit/scripts/validate.js`); an injected document would be a seam with one adapter, which §G7 removes | #6030 |

## Route rows

| Path | Code kind |
|---|---|
| `scripts/**/test_*.py`, `scripts/**/*_test.py`, `scripts/conftest.py`, `scripts/pytest_pass_plugin.py` | test: pytest's cases and the support files only pytest loads (#1262) |
| `scripts/**/*.py`, shebang or not | program, the `scripts/lib/` modules included (#1262) |
| `scripts/**/*.ps1`, `scripts/**/*.vbs` | program: the Windows-side scripts, the C# a `.ps1` compiles from a here-string included (#7807) |
| `.claude/skills/*/types/*.d.ts` | hook module: a mod's `$.state` contract, typing the state its hooks module keeps (#3267) |
| `.agents/skills/**` | none: vendored from `skills-lock.json`; `.agents/vendored-skill-edits.json` records its local edits, to Markdown alone, and its one script is a template agents copy before running (#1828, #5719) |

## Primitives

| Job | Primitive | Exemplar | Rule | Enforcing check |
|---|---|---|---|---|
| Quoting a word for sh | `shellQuote` in `scripts/lib/sh-quote.mts`, or `shellQuoteAlways` there for a run spliced into a live glob word; `sp_shell_word` in `scripts/lib/script-path.sh` in shell | `scripts/guard-plugin-gap.js`, `scripts/lib/script-path.sh` | §LG1 | Standards axis criterion |
| Splicing a computed name or word into a literal `${…}` in a template string | `dollarBrace` in `scripts/lib/sh-quote.mts` | `scripts/check-host-root.js` | §LG21 | Standards axis criterion |
| Reading a file that may be absent | `readText`, `readBytes` or `readJson` in `scripts/lib/file-read.js`, answering absent, read or unreadable, a JSON parse failure unreadable; `readTail` there for a file's last N bytes; `dataOrThrow` there where an unreadable file should throw, `dataOrNull` where a read only reports; a session's tree ports' `read` in `scripts/lib/guard-host-ports.js` for a file under its tree | `scripts/lib/agent-poll-host.js` | §LG2 | Standards axis criterion |
| Whether a path sits inside a directory | `isUnder` for a path and a set of roots spelt alike, `relativeUnder` for a root and a path wanted relative to it, in `scripts/lib/is-under.mts`; in Python, `relative_under` in `scripts/lib/is_under.py` | `scripts/lib/session-worktrees.js`, `scripts/lib/call_cost_harness.py` | §LG3 | Standards axis criterion |
| Blocking the thread for a wait | `sleepSync` in `scripts/lib/sleep-sync.mts` | `scripts/check-kernel-stall.js` | §LG4 | Standards axis criterion |
| Escaping a literal into a regex | `escapeRe` in `scripts/lib/regex-group.mts` | `scripts/lib/run-cost-report.js` | §LG5 | Standards axis criterion |
| Reading a regex capture group the pattern guarantees | `requiredGroup` in `scripts/lib/regex-group.mts` | `scripts/lander-ci.js` | §T8 | Standards axis criterion |
| Reading a list entry a broken invariant guarantees | `entryAt`, or `lastEntry` for the last entry, in `scripts/lib/list-entry.mts` | `scripts/lib/shell-parse.js` | §T8 | Standards axis criterion |
| A callback with nothing to do | `noop` in `scripts/lib/noop.js` | `scripts/queue-run.js` | §LG6 | Standards axis criterion |
| A throw nothing reads | `ignoreFailure` for a side effect, `orFallback` for a read with a default, in `scripts/lib/caught.js` | `scripts/lib/atomic-write.js` | §LG6 | Standards axis criterion |
| Checking the shape of an untyped value read from JSON | `isObject`, `isStrings` and `isStringRecord` in `scripts/lib/json-shape.mts`; a reader there such as `asObject`, `objectsIn`, `stringMembers` or `stringRecord` to keep what fits, `objectOrThrow` or `objectsOrThrow` to refuse what does not | `scripts/lib/arbiter-records.js` | §LG7 | Standards axis criterion |
| Passing a child's ending on as an exit status | `childStatus` in `scripts/lib/signal-status.js`, 128+n for a signal; `statusSignal` there to read one back | `scripts/queue-run.js` | §LG8 | Standards axis criterion |
| Recognising a session UUID | `UUID` in `scripts/lib/session-uuid.js` for a whole value; `UUID_SOURCE` there, spliced into a pattern flagged `i`, where the id sits inside a longer one | `scripts/lib/refill-decide.js`, `scripts/lib/finding-route.mts` | §G2 | Standards axis criterion |
| Reading a `**Label:**` marker line in an issue, comment, commit message or tracked file | `buildLineRe` or `hasLine` in `scripts/lib/marker-line.js`; `buildLooseLineRe` there for a marker whose colon may sit outside the bold, in any case | `scripts/resolve-ticket.js` | §LG9 | Standards axis criterion |
| Spawning a child fed on stdin | `spawnRaw` or `spawnChild` in `scripts/lib/child-spawn.js`, or `spawnGitSync` in `scripts/lib/git.js` for git, which strip a late EPIPE through `withoutLateEpipe` in `scripts/lib/child-failure.js`; that call wrapped round `spawnSync` where the options do not fit | `scripts/lib/guard-code.js` | §LG10 | Standards axis criterion |
| Spawning a child whose output is read | `spawnRaw` or `spawnChild` in `scripts/lib/child-spawn.js`, `spawnOrThrow` there where a failure should throw as `execFileSync` does, `runTickChild` there for a short child, `NO_TIMEOUT` there for one with no fair bound; `spawnGitSync` in `scripts/lib/git.js` for git, `execProgram` there for the `ExecFn` port | `scripts/check-always-loaded-pass.js` | §LG13 | Standards axis criterion |
| Reading a numeric tunable from the environment | `envNumber` in `scripts/lib/env-number.mts`, its options allowing zero, whole numbers only or an exclusive upper bound | `scripts/lib/link-writer.js` | §LG11 | Standards axis criterion |
| Finding the Claude config dir | `configDir`, or `configDirFrom` for another process's or an injected environ, and `configJson` or `configJsonFrom` for the global config file, `seatConfigJsons` or `seatConfigJsonsNewestFirst` for a seat dir's, in `scripts/lib/config-dir.js`; `config_dir`, and `config_json` for the global config file, in `scripts/lib/config-dir.sh` in shell; `config_dir`, and `seat_config_jsons` or `seat_config_jsons_newest_first` for a seat dir's global config file, in `scripts/lib/config_dir.py` in Python | `scripts/lib/presence.js`, `scripts/practice-guard.sh`, `scripts/lib/transcript_corpus.py` | §LG14 | Standards axis criterion |
| Pulling `#N` issue citations out of prose | `citedIssues` in `scripts/lib/cited-issues.js` for the bare issues a text names; `parseBareCitations` or `parseCitations` there for each one's span, the latter repo-qualified ones included, and `replaceCitations` to rewrite those spans; `buildBareCitationGrep` there for `git log --grep` | `scripts/lib/dispatch-ledger.js` | §LG15 | Standards axis criterion |
| Writing a whole file another process reads | `writeFileAtomic` in `scripts/lib/atomic-write.js`, its `fs` option where the caller writes through an injected fs; `createFileExclusive` there for a file created once | `scripts/lib/repo-holds.js` | §LG16 | Standards axis criterion |
| Reading a measurement window's `--since` / `--until` | `parseWindow` in `scripts/lib/window-arg.mts`, `isInWindow` there to test an instant against it and `parseInstant` for any other time a program reads; `parse_window` and `parse_instant` in `scripts/lib/window_arg.py` in Python | `scripts/measure-dispatch-compliance.js`, `scripts/measure-effort-arms/scan_rework.py` | §LG17 | Standards axis criterion |
| Reading a markdown file's frontmatter | `splitFrontmatter` in `scripts/lib/frontmatter.mts` for the fenced block and the body, `frontmatterValue` there for one top-level scalar | `scripts/lib/output-styles.js` | §LG18 | Standards axis criterion |
| Splitting a markdown table row into cells | `tableRowCells` in `scripts/lib/markdown-table.mts`, which reads `\|` and `\\` as a literal pipe and backslash; `escapeTableCell` there writes a cell it reads back | `scripts/lib/doc-map.js` | §LG20 | Standards axis criterion |
| Building a git repo for a test | `defineTemplate` in `scripts/lib/git-fixture.ts` (`defineKeyedTemplate` where each case names its repo's shape by a key) at module or describe scope, never inside a hook or `it`, building the repo once per file; `instantiate` copies it into the directory each `beforeEach` mints | `scripts/lib/review-hold-gate-testkit.ts` | §X8 | Standards axis criterion |
| Setting an environment variable in a test | `vi.stubEnv`, `undefined` to unset, undone before each test by `unstubEnvs: true` in `vitest.config.ts` | `scripts/lib/wait-loop.test.ts` | §X2 | `scripts/check-test-env-writes.js` |
| Waiting in a test for a condition | `waitUntil(what, check)` in `scripts/lib/wait-for.ts`, its ceiling `WAIT_CEILING_MS` and interval `WAIT_POLL_MS`; a shorter or longer limit through a named constant carrying its derivation | `scripts/lib/wait-for.ts` | §LG12 | Standards axis criterion |
| Splitting a bash command line into its commands, in Python | `commands` in `scripts/lib/shell_words.py`, each command's words from its program on as `scripts/lib/shell-bridge.mts` reads them through `shell-parse.js`; `script_args` there for a script's arguments, `git_subcommand` for git's words from its subcommand on, `heredocs` for heredoc bodies | `scripts/measure-docmap-bookkeeping/scan_bookkeeping.py` | §LG19 | Standards axis criterion |

## Local rules

### §LG1 · A word quoted for a shell goes through the one quoter — **hard**

**Every code kind.** Code that writes a word into a command a shell will read quotes it with `shellQuote`, `shellQuoteAlways` for a quoted run spliced beside a live glob's bare characters, or, in bash, `sp_shell_word`. Its own regex, escape or hand-written quotes are the breach (#3609).

Outside it: an expansion in a shell script, which is §S1; quoting for anything other than a shell, such as `scripts/lib/systemd-user-units.js`'s systemd `Environment=` line; `scripts/self-plugin-canary.sh`'s marked copy, which prints when `script-path.sh` cannot load (#3798); and `scripts/run-pinned-guards.js`'s marked copy, which must load when no repo lib does (#4227).

### §LG2 · A file that may be absent is read through the one reader — **judgement**

**Every code kind.** A read of a file that may be absent goes through `readText`, `readBytes`, `readJson` or, for its last N bytes, `readTail` in `scripts/lib/file-read.js`, or a session's tree ports' `read`, and maps its absent, read and unreadable answers onto the caller's own values. A hand-written ENOENT catch, or an `existsSync` test before the read, is the breach (#3902).

Outside it: a catch that guards more than the one read, such as a rename then a read, a `readdir`, a `readlink`, or a JSON parse inside the same `try`; and `scripts/lib/resolve-core.js`, which loads node builtins only, as it runs before the core is found (#5504).

### §LG3 · Path containment goes through the one module — **hard**

**Every code kind but shell.** Code asking whether a path is a given directory or sits beneath it calls `isUnder` or `relativeUnder` in `scripts/lib/is-under.mts`, or in Python `relative_under` in `scripts/lib/is_under.py` (#5374); strictly beneath is a `relativeUnder` or `relative_under` truthy answer, or `isUnder` with the path unequal to the root. A hand-written `startsWith(dir + sep)` test, or a `path.relative` or `os.path.relpath` answer tested for a leading `..`, is the breach (#4021).

Outside it: a glob or pathspec match, such as the sensitive-paths match (#1654); a prefix test on a name that is no directory.

### §LG4 · A synchronous pause goes through the one sleeper — **hard**

**Every code kind but shell.** Code that blocks its thread for a wait calls `sleepSync` in `scripts/lib/sleep-sync.mts`. An `Atomics.wait` written outside it is the breach (#4029).

Outside it: a stub program held in a string and run as its own process, such as the held `file-morning-review.js` stub in `scripts/refill-loop-run-morning-review.test.ts`, which stays self-contained so it runs from wherever the test writes it.

### §LG5 · A literal put into a regex goes through the one escaper — **hard**

**Every code kind but shell.** Code that writes a literal string into a JavaScript regex source escapes it with `escapeRe` in `scripts/lib/regex-group.mts`. A hand-written escaping `replace` is the breach (#4644).

Outside it: escaping for another syntax or a narrower slot — a POSIX ERE (`scripts/lib/posix-ere.js`) or a bracket expression's body — and a glob translator that escapes only what its glob leaves literal (`scripts/lib/self-match.js`).

### §LG6 · An empty block goes through the named helpers — **hard**

**Every code kind but shell and Python.** A callback with nothing to do is `noop` from `scripts/lib/noop.js`; a throw that leaves nothing to do goes through `ignoreFailure`, and a read that has a default through `orFallback`, both in `scripts/lib/caught.js`. Any other empty block is restructured until it holds a statement. A comment put inside an empty block to pass Biome's `noEmptyBlockStatements` is the breach (#5488).

### §LG7 · A JSON value's shape is checked through the one module — **hard**

**Every code kind but shell and Python.** Code that tests whether an untyped value is a plain object (neither `null` nor an array), a list of strings or a record of strings, or reads one as such, calls `isObject`, `isStrings`, `isStringRecord` or a reader in `scripts/lib/json-shape.mts`; a stricter test, such as non-empty strings, runs after one of them. A hand-written `typeof v === "object"` test carrying its `null` and `Array.isArray` clauses, or an `every` or `filter` keeping `typeof x === "string"` over an untyped list or record's values, or a loop copying a record's string values, is the breach (#6383).

Outside it: a test for any non-null object, arrays included, such as reading a field off a caught error; a filter over a list the code builds itself, such as one field projected from each of several objects; a walker that branches on each JSON type in turn rather than testing for one shape, such as `scripts/lib/canonical-json.js`; `scripts/lib/resolve-core.js`, which loads node builtins only, as it runs before the core is found (#5504); and a mod's hooks module, such as `.claude/skills/wfc-liveness/hooks/register.tsx`, which loads no core library.

### §LG8 · A child's ending passed on as a status goes through the one converter — **hard**

**Every code kind but shell and Python.** Code that passes on a `spawnSync` or `spawn` child's ending as its own status calls `childStatus` in `scripts/lib/signal-status.js`. A hand-written `.status ?? <n>` is the breach (#7383).

Outside it: a child whose kill is the caller's own ending, such as `scripts/lib/chrome-child.js`'s; code that reads `signal` before the fallback; and `scripts/lib/resolve-core.js`, which loads node builtins only, as it runs before the core is found (#5504).

### §LG9 · A marker line is read through the one reader — **hard**

**Every code kind but shell.** Code that reads a `**Label:**` marker line in an issue, comment, commit message or tracked file builds its regex with `buildLineRe`, `hasLine` or `buildLooseLineRe` in `scripts/lib/marker-line.js`, which anchors it at a line head indented 0–3 (CommonMark §4.4). A hand-written `\*\*Label:\*\*` reader regex is the breach (#7385).

Outside it: a pattern that finds mentions mid-line or in a quoted span, such as `scripts/lib/review-findings.js`'s record heads, read after `maskMentions`, and `scripts/lib/ticketed-tags.js`'s `HEADS`; a grammar where the bold is optional, such as `scripts/lib/hand-off.js`'s fields; and `docs/doc-map.md`'s bullet grammar (`scripts/check-doc-map.js`, `scripts/lib/doc-map.js`).

### §LG10 · A child fed on stdin is judged through the late-EPIPE strip — **hard**

**Every code kind but shell and Python.** A synchronous child given `input` that exits before reading it all comes back with an EPIPE `error` beside the status it really ended with. Code that reads `.error` before the status spawns through `spawnRaw` or `spawnChild` in `scripts/lib/child-spawn.js`, or `spawnGitSync` in `scripts/lib/git.js`, which strip it, or wraps its `spawnSync` in `withoutLateEpipe` from `scripts/lib/child-failure.js`. A bare `spawnSync` given `input` whose `.error` reads as "could not run" is the breach (#7384).

Outside it: code that judges the status before `.error`; an async `spawn`; and a sweep whose verdict must cover every byte it is fed, where a child that stops reading has not swept, such as `gitleaksRefusal` in `scripts/lib/gitleaks-sweep.mts`.

### §LG11 · A numeric tunable read from the environment goes through the one reader — **hard**

**Every code kind but shell and Python.** Code that reads a number from an environment variable to override a default calls `envNumber` in `scripts/lib/env-number.mts`, its floor picked from how the value is used: `allowZero` where 0 means none, as a test's sleep does. It reads a plain decimal only, so `1e3` or `0x10` keeps the default. A hand-written `Number(process.env.X)` with `||`, `??` or its own range test is the breach (#7386).

Outside it: a variable that is no tunable, such as a pid, an issue number or a file descriptor; and a read that refuses a bad value aloud rather than falling back, such as `scripts/lib/clock.js`'s `WFC_STEP_MS`.

### §LG12 · A test waits for a condition through the one waiter — **hard**

**Every code kind's tests.** A test that waits for a condition calls `waitUntil` in `scripts/lib/wait-for.ts`, which rejects on timeout naming what it waited for. It takes the file's ceiling unless the case needs another limit, passed through a named constant carrying its derivation (§G2). A hand-written poll loop on `Date.now()` or a retry count, a direct `vi.waitFor`, or a timeout literal at the call is the breach (#7389).

Outside it: a busy-spin waiting for the clock to tick, not for a condition, such as `scripts/lib/cpu-sample.test.ts`'s; a wait inside a child process's script string or shell text, such as the child in `scripts/lib/arbiter-locks.test.ts` or a `shWaitFor` command; and a test asserting that something does not happen within a window.

### §LG13 · A child whose output is read spawns through the one primitive — **hard**

**Every code kind but test, shell and Python.** A synchronous child's piped output past Node's 1 MiB `maxBuffer` default kills it with `ENOBUFS` and loses what it printed (#1440). Code that reads a synchronous child's stdout, stderr or a further descriptor spawns through `spawnRaw`, `spawnChild` or `spawnOrThrow` in `scripts/lib/child-spawn.js`, or `spawnGitSync` in `scripts/lib/git.js` for git, or `execProgram` there behind the `ExecFn` port, which set `CHILD_MAX_BUFFER`. A direct `spawnSync`, `execFileSync` or `execSync` with piped output is the breach (#7396).

Outside it: an async `spawn` or `execFile`, which sets its own buffer; a child whose output is inherited or ignored, nothing read; the git primitive's own memo, `scripts/lib/git-read-memo.js`; `scripts/lib/resolve-core.js`, which adopters copy and which loads Node built-ins alone; and `scripts/lib/wsl-version.js`, which decodes bytes in whichever encoding WSL chose.

### §LG14 · The Claude config dir is found through the one rule — **hard**

**Every code kind.** Code that finds the config dir of the seat it runs under calls `configDir` or `configDirFrom` in `scripts/lib/config-dir.js`, or `configJson` or `configJsonFrom` for the global config file, which takes a seat's `CLAUDE_CONFIG_DIR` value rather than its resolved dir, or, reading a seat by its dir, `seatConfigJsons` or `seatConfigJsonsNewestFirst`, which name both files the default dir's sessions write (#7717); in shell it sources `scripts/lib/config-dir.sh` and calls `config_dir`, or `config_json` for the global config file; in Python it calls `config_dir` in `scripts/lib/config_dir.py`, or `seat_config_jsons` or `seat_config_jsons_newest_first` there for a seat dir's global config file. All three read an empty `CLAUDE_CONFIG_DIR` as unset. A hand-written `CLAUDE_CONFIG_DIR` fallback or `~/.claude` join is the breach (#7387).

Outside it: the machine's own `~/.claude`, shared by every seat, which `machineMarkerPath` in `scripts/lib/machine-marker.js` names, as do its shell copy in `scripts/refill-wake.sh`, its Python copy `refill_path` in `scripts/lib/refill_dir.py`, the machine copies `scripts/check-user-settings-drift.js` compares and `scripts/practice-guard.sh`'s craft list; `scripts/lib/resolve-core.js` and `scripts/lib/resolve_core.py`, which load builtins only, as they run before the core is found (#5504); a test fake that records or forwards `CLAUDE_CONFIG_DIR`; and `scripts/lib/transcript_corpus.py`'s list of every seat.

### §LG15 · A `#N` citation in prose is found through the one extractor — **hard**

**Every code kind but shell and Python.** Code that pulls the issue numbers cited as `#N` out of free prose calls `citedIssues`, `parseBareCitations` or `parseCitations` in `scripts/lib/cited-issues.js`, and a `git log --grep` for one builds its pattern with `buildBareCitationGrep` there. A hand-written `#(\d+)` regex over prose is the breach (#7392).

Outside it: a pattern that reads a fixed line format, such as a `**Label:** #N` marker line, a commit subject's `(#N)` tail or the shed ledger's `**#N, <date>` entry head in `scripts/lib/always-loaded-pool.js`.

### §LG16 · A whole-file write another process reads goes through the one atomic writer — **judgement**

**Every code kind but shell and Python.** Code that writes a whole file another process or a later run reads calls `writeFileAtomic`, or `createFileExclusive` for a file that must be created once, in `scripts/lib/atomic-write.js`. A bare `writeFileSync` over such a file, or its own write-aside then rename or link, is the breach (#2085, #7382).

Outside it: an append; an empty marker created with `flag: "wx"`; another program's lock protocol, such as git's `<ref>.lock` in `scripts/repair-main.js`; a test fixture a `record-*` script writes, or a test-only stub; and a file written inside a fresh directory no reader opens until its builder returns, which renames it into place whole or removes it whole on failure, such as `scripts/lib/tsc-seed.mts`'s staging directory and `scripts/lib/plugin-tree.js`'s `buildTree` output.

### §LG17 · A measurement window is read through the one parser — **hard**

**Every code kind but shell.** A program that reads a `--since` / `--until` window itself passes the raw flag strings to `parseWindow` in `scripts/lib/window-arg.mts`, or `parse_window` in `scripts/lib/window_arg.py`, and compares instants half-open, through `isInWindow` or `Window.holds` where it tests both bounds. A hand-written date grammar, a bare `Date.parse` or `fromisoformat` on such a flag, or a timestamp compared as a string is the breach (#7554).

Outside it: a flag passed straight to `git`, `gh` or `journalctl`, which keeps that tool's grammar; and a date that bounds no window, such as `scan_machine.py`'s `--since-config`.

### §LG18 · A markdown file's frontmatter is read through the one reader — **hard**

**Every code kind but shell and Python.** Code that reads a skill, agent, output-style or other markdown file's frontmatter calls `splitFrontmatter` or `frontmatterValue` in `scripts/lib/frontmatter.mts`, which agree on a BOM, CRLF, a closing fence with trailing blanks and a `---` in the body. A hand-written fence split or `^key:` regex is the breach (#7391). A program that validates the block as YAML takes `splitFrontmatter`'s text and hands it to js-yaml, as `scripts/check-skill-frontmatter.js` does.

Outside it: a test that reads a fixture's or shipped file's frontmatter by hand as an oracle independent of the reader.

### §LG19 · A bash command line is split, in Python, through the one splitter — **hard**

**Every code kind, in Python.** Code that reads the commands inside a bash command line calls `commands` in `scripts/lib/shell_words.py` or a helper the Primitives row names there. Its own split on `;`, `&&` or `|`, its own quote or heredoc tracking, or its own wrapper-stepping or git-global-option-stepping list is the breach (#7449, #7805).

Outside it: a regex searched over the whole command text that splits nothing, such as `scripts/measure-docmap-bookkeeping/scan_arbiter.py`'s.

### §LG20 · A markdown table row is split through the one cell reader — **hard**

**Every code kind but shell and Python.** Code that splits a markdown table row into cells calls `tableRowCells` in `scripts/lib/markdown-table.mts`. A hand-written `.split("|")` over a row is the breach: an escaped `\|` in a cell shifts every later cell (#7399).

Outside it: a split of a matcher or glob alternation, such as `scripts/lib/registrations.js`'s, and a test fixture reading a row it wrote.

### §LG21 · A literal `${…}` round a computed inner is spelt through the one speller — **hard**

**Every code kind but shell and Python.** Code that splices a computed name or word into a literal `${…}` in a template string, a shell expansion or a JavaScript placeholder, calls `dollarBrace` in `scripts/lib/sh-quote.mts`. A local helper of its own, or an inline `` `\${${x}}` `` or `` `$\{${x}}` ``, is the breach (#7472).

Outside it: a regex that matches a `${…}`, such as `scripts/check-host-root.js`'s; a GitHub Actions `${{ … }}` expression or a JavaScript template written out as generated code, such as `scripts/lib/adopter-ci.js`'s; and a fixed `\${NAME}` escape.

---

## §W — what tooling already enforces

**Check a candidate rule against base §0's floor, then this, before writing one, and a finding before citing one.** A breach a tool already refuses is a duplicate finding, not a standard: formatting, import order, `any` *presence*, `==`, unused variables, the `node:` protocol, nullish dereference, `catch (e): unknown`.

Measured at mantahostels#1537; pinned by `scripts/tooling-matrix.test.ts`, which fails naming the row a config change falsifies.

**"Enforced" is three claims, not one:**

- **on** — the rule is configured, or auto-enabled without being configured;
- **run** — a gate invokes the checker;
- **refuses** — that gate fails rather than warns.

A rule can be on and never run, or run and never refuse (`tsc` at commit: base §0's `commands.typecheck` row).

### Which checker sees which surface

| Surface | Biome | ESLint | `tsc` |
|---|---|---|---|
| `app/**`, `lib/**` `.ts`/`.tsx` | yes | **yes** (mantahostels#999, mantahostels#1133) | yes, plus `noUncheckedIndexedAccess` via `tsconfig.strict.json` (mantahostels#1064) |
| `scripts/**` `.js`, `.claude/skills/*/scripts/*.js` | yes | `scripts/**` outside tests: **2 rules**, eslint-plugin-regexp's super-linear pair, Sonar's S8786 and S5852 class (#4642); none elsewhere | in the program (mantahostels#1067) and checked, `checkJs` being on across it (mantahostels#1464, §N8), plus `noUncheckedIndexedAccess` via `tsconfig.strict.json` outside test files (#1336) |
| `scripts/**` `.ts`/`.mts`, `.claude/skills/*/scripts/*.{ts,mts}` | yes | as the `.js` row | yes (mantahostels#1138), plus `noUncheckedIndexedAccess` via `tsconfig.strict.json` outside test files (#1336) |
| `.claude/skills/wfc-delivery/{hooks,tests}/*.ts`, the delivery mod | yes | no | yes locally, against its own `tsconfig.json` and an untracked copy of the engine's declarations: `npm run typecheck`'s third pass (#854), skipped on CI, which has no copy (#1960) |
| `.claude/skills/wfc-liveness/{hooks,tests,types}/*.{ts,tsx}`, the liveness mod | yes | no | yes locally, as the delivery mod: `npm run typecheck`'s fourth pass (#865), skipped on CI (#1960) |
| `hooks/register.ts`, the plugin's entry module | yes | no | yes locally, against `hooks/tsconfig.json` with the liveness mod's engine declarations and the liveness and delivery mods' state contracts: `npm run typecheck`'s fifth pass (#946), skipped on CI (#1960) |
| Every tracked shell file `scripts/lib/formatters.js shell-files --tracked` lists: the husky hooks, `.sh` and `.bash` files, and extensionless files with a shell shebang, minus `.gitattributes`' vendored and generated paths (#1828) | no | no | no |
| YAML outside `.agents/`, formatter only | yes | no | no |
| `*.py` | no | no | no |
| `*.md` | no | no | no |
| `app/globals.css` | yes | no | no |
| `.agents/skills/*/agents/*.yaml` | no | no | no |
| `scripts/win-interop-watchdog/*.ps1`, `*.vbs` | no | no | no |
| `scripts/desktop-helper.ps1` | no | no | no |
| `scripts/chrome-windows.ps1` | no | no | no |
| `scripts/chrome-groups.ps1` | no | no | no |
| `scripts/lib/desktop-session.ps1` | no | no | no |
| `scripts/copied-code.ps1` | no | no | no |

Shell is shellcheck's (mantahostels#1134), which `npm run check:sh` runs in CI at `-x --severity=style --exclude=SC2016` (#1315 Q2, #1331, #3032) plus SC2292's `[[ ]]` from the repo-root `.shellcheckrc`, which the shipped pre-commit gate does not carry to adopters (#3384), workflow YAML is actionlint's (mantahostels#1137), Python is ruff's at `select = ["E4","E7","E9","F","B","BLE001","DTZ","N","PLR0917","RUF100"]` (mantahostels#1135, #1314, #1333, #1443, #3364), so a catch-all `except` names its exceptions and takes no `noqa` (`docs/comment-kinds.md` K3, #5546), and a Python name breaking base §G5's scheme is refused, as is an exception class whose name does not end in `Error` and that carries no `# noqa: N818 - <reason>` (#1406 Q3 (A)). **Markdown is nobody's, by decision (mantahostels#1540)**, and so are the Windows-side watchdog scripts (mantahostels#1131) the desktop helper's executor (#6302) and the Chrome window lister (#8188) — all under *Not measured, by decision* below. Biome 2.6 reads Markdown and YAML. `biome.json` turns off its Markdown formatter and linter, so Markdown meets no Biome refusal. Its YAML formatter refuses unformatted YAML at commit and in CI everywhere but the vendored `.agents/`, which an override turns it off for; every YAML rule is `nursery` and unpinned, so YAML meets no Biome lint (#6126).

**The 23 `.yaml` files under `.agents/skills/` are vendored and get nothing** (mantahostels#1131). actionlint locates `.github/workflows` itself and never opens them; they are upstream's to fix, so a finding here would be unactionable.

Excluded from everything: `docs/`, `public/`, `skills-lock.json`, `hooks/hooks.json` (#946 — the plugin hook manifest, rendered by `scripts/generate-plugin-hooks.js`), `scripts/fixtures`, `scripts/templates` (#5 — an adopter skeleton's templates, whose `{{placeholder}}` does not parse as the language they template), `.claude/worktrees`, `.claude/tmp`, `.claude/settings*.json`, `.claude/skills/*/.claude-plugin/types` (#854 — a mod's untracked copy of the engine's API declarations, #1960), `.local` (mantahostels#2206 — sessions put throwaway git worktrees there). `.claude/` as a whole is not excluded (mantahostels#1138), and Biome cannot re-include inside an excluded path, so no narrower spelling exists.

### Which gate runs it in CI

At land, the range run's `commands.check_staged` is Biome over the range's paths (mantahostels#179, #8106) and `commands.test` has passed its verdict probe on `scripts/verdict-canary.test.ts` (#5294), so no commit runs the suite.

| Checker | CI `Lint and tests` |
|---|---|
| Biome | refuses — whole repo |
| ESLint | refuses |
| `tsc` | refuses |
| shellcheck, through `npm run check:sh` | refuses |
| actionlint | refuses |
| ruff | refuses, in the `python` job |
| `scripts/check-swallowed-errors.js` | refuses — `--all` over the whole tree, in the `python` job |
| `scripts/check-ts-module-loads.mts` | refuses — whole repo |
| shfmt, `ruff format` | refuse — shfmt in this job, `ruff format` in the `python` job |
| Vitest, pytest | refuses |
| The JSDoc-`any` count, `scripts/check-jsdoc-any.mts` (a JSDoc `{any}` or `{*}` in an in-scope `.js`) | refuses — the `JSDoc any gate` step, `--against` HEAD's merge-base with `main`, refusing a raised touched file's count (#6265); `npm run check:jsdoc-any` also prints every one and the total at WARN, as `npm run status` does; **refuses at commit** too, its `jsdoc-any` gate row (#6115) |
| The lib async-graph check, `scripts/lib-async-graph.test.ts` (a lib `.mts` with a top-level `await` anywhere in its import graph) | refuses, as a Vitest case (#6115) |
| The read-shape listing, `scripts/generate-test-read-edges.js --unseen` (every read the diff selector cannot attribute) | not run; on demand only |
| The run-cost report, `scripts/run-vitest.js` and `scripts/run-pytest.js` (a new or changed test file over 10 s of its own wall time, or an existing one grown past 2.5× its CI record, base §X8 (5); pytest's in worker-seconds) | **reports only** (#1797): printed after every suite run through either wrapper, never at commit, and never changing the suite's exit code (#1883, #1884). Under `CI` it names each file of the CI record grown past 2.5× its row, changed or not (#4289) |
| The per-file CI time check, `scripts/check-file-ci-time.js` (a test file whose median CI time over the last three runs of its current version, scheduled sweeps and the lander's batch runs on `main` alike, is over `FILE_LIMIT_MS`, 60 s) | not run here; **refuses in the scheduled sweep**, its `Test file CI times` job a need of `Suite passed` there, and skipped on every push run (#4293) |

Every push to a `lander/batch-<k>` ref, a queue lander batch, runs the full suite, and the lander reads that run as its tester (#2413, #4458), so a pushed head's CI verdict lags it by one run (#3349). Four scheduled sweeps a day (mantahostels#3490) re-test the still tree. The cron asks for a 6h gap; GitHub delivers the slots late, and the gap is not this repo's to set (mantahostels#2204).

### Biome's effective set is wider than `biome.json`

**Beyond `biome.json`, Biome's `react` and `next` domains auto-enable off the installed dependencies**, so rules fire that the config never names: `correctness/useHookAtTopLevel` and `correctness/useExhaustiveDependencies` both fire at `error` on `app/**/*.tsx`, deliberately kept out of `biome.json` since they already fire this way (mantahostels#1616). Read the effective set, never the config file.

Deriving it: `biome lint --only=<rule>` **cannot** verify a rule's config took effect — it forces the rule on globally and ignores both configured severity and `overrides` (mantahostels#1518). Write a probe file at a real repo path and read `biome lint --reporter=json`. `--stdin-file-path` does not work with that reporter, and a probe outside the repo matches no `overrides` glob, so neither can test a path-scoped rule.

**A plain `biome check` or `biome lint` in a session worktree misses the rules that read `node_modules`** — noFloatingPromises and noMisusedPromises on a third-party import, noUntrustedLicenses and noDeprecatedImports (#4639, #4085): the worktree's `node_modules` links a dependency store outside it, and Biome reads no dependency whose real path lies outside its project. `check_staged` raises them where the host allows a mount in an unprivileged user namespace, bind-mounting the store into the tree it lints; CI's real install raises them too.

**Path scope follows #1318's merit ruling** (the re-judge of rules declined on corpus or fix-up cost). The `app/**`+`lib/**` override holds 15 rules today, each product-only on merit: `noImplicitCoercions`, `useMaxParams` (which `scripts/` carries under its own override, below), `useSimplifiedLogicExpression`, `noGlobalDirnameFilename`, `noProcessGlobal`, `noAwaitInLoops`, `noDelete`, `noCommonJs`, `noParameterAssign`, `noProcessEnv`, `noConsole`, `noEqualsToNull`, `noMisplacedAssertion`, `noUnnecessaryConditions` and `useArraySortCompare`. Cognitive complexity covers four paths under its own override, below. `nursery/noImpliedEval` is the reverse case: on repo-wide, off under `scripts/**` and `.claude/**`.

**#1318's defect and spelling rules refuse repo-wide.** A defect rule refuses code that is wrong wherever it sits (#1318 Q4 (A)). A spelling rule enforces one form where it reads at least as clearly and raises no false findings (Q1 (A)). Landed — defect: `useUniqueElementIds`, `noUnusedInstantiation`, `useConsistentMethodSignatures`, `useErrorCause`, `noShadow`, `noEmptyBlockStatements`, `noUndeclaredDependencies` (off under `hooks/**` and `.claude/skills/wfc-*/**`, where the engine supplies `claude-code`), `useReduceTypeParameter`, `useDomNodeTextContent`, `useIncludes`; spelling: `useStringStartsEndsWith`, `useArraySome`, `useRegexpTest`, `useFlatMap`, `useIndexOf`, `useExponentiationOperator`, `useShorthandFunctionType`, `useForOf`, `useArrayFind`, `noInferrableTypes`, `noExcessiveClassesPerFile`, `useNumberNamespace`, `useConsistentArrayType`, `noUselessUndefined`, `useAtIndex`, `noUnusedTemplateLiteral`, `useNumericSeparators`, `useExplicitLengthCheck`, `noNestedTernary`, `noNegationElse`, `noForEach`, `useConsistentTypeDefinitions`. **Do not raise what these refuse, on any path**: it is a duplicate.

**#6093's settings refuse repo-wide** (#6071, #6095). Defect: `nursery/useExhaustiveSwitchCases` with `requireExplicitCase`; `nursery/usePromiseRejectErrors`; `nursery/noArrayDelete`; `nursery/noUnsafeUnaryMinus`. Spelling: `style/useArrayLiterals`. **`nursery/noUnsafeReturn` refuses only in non-test TypeScript**: Biome does not apply JSDoc types, so in checkJs `.js` its findings are false, and tests and test-support modules stay outside it as they do base §G22. `nursery/noMisusedSpread` was declined on false findings (#6095). **Do not raise what these refuse, on the paths they cover**: it is a duplicate.

**`nursery/useExplicitReturnType` refuses a missing return type in `lib/**/*.ts` and `app/**/*.ts`, tests excluded** (#1335). It is `nursery` under a caret pin, so a Biome bump is re-checked by `scripts/tooling-matrix.test.ts`. **Raise a missing return type only in a `.tsx` file's non-component function**; elsewhere in the library it is a duplicate.

**`complexity/useMaxParams` also refuses in the JS and TS under `scripts/**` and `.claude/skills/*/scripts/**`** (#1313), at Biome's default of 4 positional parameters — no measurement argued for another. Python's is ruff's `PLR0917`, at the same 4, over every tracked `.py` file (#1314). **Do not raise a long parameter list in JS or TS on any of these paths, or in any Python**: it is a duplicate.

**`complexity/noExcessiveCognitiveComplexity` refuses a function scoring over 15 in `app/**`, `lib/**`, `scripts/**` and `.claude/**`** (mantahostels#1518; widened by #1318 Q2 (A), #1400), at Biome's default. **Do not raise a tangled function on any of these paths**: it is a duplicate.

**`style/useNamingConvention` refuses base §G5's tool-checkable names repo-wide, tests included** (#1328, #1418): an all-capitals `const` below module scope, `describe`/`it` bodies included; a `let` or parameter in all-capitals; a snake_case local, parameter or class method, bar a shorthand destructure of an external key (`const { tool_input } = payload`); a class, interface or type alias not in PascalCase. **Do not raise these shapes on any path**: it is a duplicate. **Four limbs of §G5 stay review's**, since no selector expresses them:

- module-scope constants in `SCREAMING_SNAKE` — the `const` + `global` selector cannot tell a literal-valued constant from a `require` or function binding, so a top-level `const maxTries = 3` passes;
- React components in PascalCase — no selector marks a component;
- house object keys, type members, and object-literal and interface methods in camelCase — no selector separates them from external keys;
- `isX`/`hasX` predicates, `buildX` builders, `parseX` parsers, `readX` readers — no selector works by role or by type, bar the one builder shape below.

**The Biome plugin `scripts/biome/test-builder-name.grit` refuses a test or test-support builder not named `buildX`** (#5941, #5953): in a test file (`*.{test,spec}.*`) or a test-support module — named for `testkit`, `harness`, `fixture`, `stub` or `fake`, or under a `fixtures/`, `testkit(s)/`, `stubs/` or `fakes/` directory — a function whose whole body is an object literal — a concise arrow, or a body that is one `return` of it, through `as` or `satisfies` — unless it is named `buildX`, `readX`, `parseX` or `fakeX` (a fake standing in for an injected port). **Do not raise that shape in such a file**: it is a duplicate. Stay review's: a builder doing work before its `return`, an async or generator builder, a builder held as an object property or class member, and any builder in another file.

### A warning is a refusal here

`lint`, `check` and `check:staged` all carry `--error-on-warnings`; `check:eslint`, ESLint's entry point under `lint` and in CI, carries `--max-warnings 0`. So a rule sitting at `warn` fails `check:staged` at land, and CI, exactly as an `error` does — never read a rule's severity as making it advisory. (`suspicious/noExplicitAny` and `style/noNonNullAssertion` are `error` outright, so they do not depend on this.) §G3 governs what a *retained* one owes.

### Not measured, by decision

- **Test coverage — declined outright** (mantahostels#1136): not measured on a schedule, not reported, not gated, Python included. `scripts/`'s coverage figure measures test *style*, not test absence: most of those tests spawn a child process, which vitest's v8 provider does not instrument. A floor would make "convert a subprocess test into an in-process import" the cheapest way to raise it, which stops testing the parts of the process boundary the husky hooks depend on that §X3's in-process seam does not carry, the shebang among them.
- **The mutation hold — off here, for the same reason** (#1851, #1871). `mutation` stays out of `modules`: Stryker's per-test coverage cannot see code a test spawns in a child, so on most of `scripts/` every mutant would read NoCoverage and refuse the commit.
- **Markdown formatting, linting and link integrity — all three declined** (mantahostels#1540; its measurements date from 26 August 2026, so re-measure before quoting one). **Formatting** (#1822): no defect behind the gap, since nothing Prettier 3.9.10 changes at `proseWrap: "preserve"` renders differently in CommonMark. Its one structural change does harm here: it pads every table column to its widest cell, so a one-cell edit rewrites the whole table. The only setting that stops the padding, `proseWrap: "never"`, joins hard-wrapped lines, which is the rewrap that fights `concision-pass`. Biome 2.6's Markdown formatter pads table columns the same way under every `proseWrap` value and has no table setting (measured on 2.6.9, 1 December 2026), so `biome.json` turns it off (#6126). **Linting**: the corpus passed every rule that carries meaning when measured, so there is nothing to ratchet. **Link integrity**: a checker scoped as hard as it can be still flags more legitimate prose than dead paths.
- **The Windows-side watchdog scripts — declined, because the only free checker is the thing they exist to catch** (mantahostels#1131). `scripts/win-interop-watchdog/` is the whole surface; the decline is priced on its size, so re-measure it against mantahostels#1131's latest figure before re-opening this. Nothing in the repo imports them: `scripts/install-interop-watchdog.sh`, shellcheck's already, copies them to the Windows side, `scripts/install-pfn-watch.sh` copies `live-dump.ps1`, and only `wsl-disk-compaction.js` and `pfn-watch.mts` start one, through Task Scheduler. `[System.Management.Automation.Language.Parser]::ParseFile` needs no module, but it reaches the file across the WSL-to-Windows interop bridge, and a wedged bridge is the exact fault `watchdog.ps1` was written to catch — so a gate on it would block commits precisely when the machine is already broken. **PSScriptAnalyzer, the real linter, is not installed and has no npm route**, so adopting it means a Windows-side `Install-Module` — a third hand-placed toolchain after shellcheck and actionlint. **Failure here is mostly loud**, unlike the silent fail-open that justified shellcheck at mantahostels#1134: a broken watchdog shows up as the launch hang it was written to prevent. The quiet exceptions, the keep-alive (#4057) and `compact-disk.ps1` (#5044), and how each surfaces are listed on mantahostels#1131.
- **The desktop helper's executor — declined, because a broken one refuses loudly** (#6302, #6202). `scripts/desktop-helper.ps1` is the second exact Windows-side surface; re-measure it against #6302's figure before re-opening this. §W's watchdog reasons hold for it: PSScriptAnalyzer is not installed and has no npm route, and `ParseFile` reaches the file only across the interop bridge. The reason written for it differs. It decides only what must share one PowerShell call with `SendInput`: the 5 s idle floor with its own-input exemption, and the stops on the founder's input and on a lost foreground between events. Every other rule sits in `scripts/lib/desktop-helper.mts` and `scripts/lib/desktop-rules.mts` under vitest. A linter would not see a wrong decision in those few checks, and a parse or compile error stops the helper at its first call, refusing every verb. `scripts/lib/desktop-helper.contract.test.ts` loads the same script through the same `powershell.exe` on its live run, so a broken executor shows there first.
- **The Chrome window lister — declined, because it decides only what must run inside Windows** (#8188, #8190). `scripts/chrome-windows.ps1`, 119 lines, is the third exact Windows-side surface. §W's watchdog reasons hold for it. It lists Chrome's windows, posts a close to the ones it is handed, starts a profile with no window, and opens a page in a new window and waits for that window; `scripts/lib/chrome-windows.mts` decides, under vitest, which windows a session owns, when to close them and whether Chrome must quit. A parse or compile error fails the call, which the launch hooks and the stop check log to the guard-error log and the close command prints.
- **The Chrome tab-group deleter — declined, because it decides only what must run inside Windows** (#8542). `scripts/chrome-groups.ps1`, 220 lines, is an exact Windows-side surface. §W's watchdog reasons hold for it. It reads the tab groups on the Chrome windows it is handed, presses "Delete group" on the ones named, and says which are still there; `scripts/lib/chrome-groups.mts` decides, under vitest, which groups a child or session owns. A parse or compile error fails the call, which the child's `notes`, the close command and the record's last reason carry.
- **The desktop-session relay — declined, for the same reasons** (#8347). `scripts/lib/desktop-session.ps1`, 178 lines, is the fourth exact Windows-side surface. It runs a Windows command line in the desktop's session through a one-off interactive scheduled task, carrying its stdin, stdout, stderr and exit code over named pipes. A parse error or a relay that fails ends the relayed call nonzero with a `desktop-session:` reason on stderr, which its callers print.
- **The copied-code reader — declined, for the same reasons** (#8524). `scripts/copied-code.ps1`, 18 lines, is the fifth exact Windows-side surface. It polls the desktop's clipboard for a sign-in code copied after it started and prints it to `scripts/claude-sign-in.mts`, which decides everything else under vitest. A parse error ends the sign-in nonzero before any page opens; a clipboard it never reads a code from ends it when its wait does, with the page closed.
- **The CRAP score (Crap4J's `comp² × (1−cov)³ + comp`) — declined** (mantahostels#1131): CRAP cubes `(1−coverage)`, and mantahostels#1136 measured this corpus's uncovered fraction as an artefact of test *style*, so CRAP would rate the best-tested guards as the most defect-prone. **Re-read rather than re-derive once product code lands**: the decline is priced against a pre-launch landing page plus repo machinery, not against the auth/RLS, availability, money and reward-code paths CRAP is designed for.
- **Function and file length — declined** (mantahostels#1518): `complexity/noExcessiveLinesPerFunction` and `style/noExcessiveLinesPerFile`, each on its own measurement. Length and tangle identify near-disjoint sets in this corpus, and most length findings are table-driven test cases (mantahostels#1518).

### Unclaimed by any tool

`exactOptionalPropertyTypes` and `noPropertyAccessFromIndexSignature` are the only `tsc` flags still off; mantahostels#1065 and mantahostels#1444 turned the other six on. Everything else the base rules on is unclaimed by construction — §T1's component limb and a `.tsx` file's helpers, whether to throw at all versus return an outcome (§T3 — `style/useThrowOnlyError` only catches a throw of a non-`Error` value, not this choice), what a retained escape hatch owes (§G3), the exit-code alphabet (§N4), fail-open in guards (§N5, §S3), which shell options a script's kind needs (§S5). **Adding a rule here means first showing its row above is empty.**

### Base rules, as the core's tools meet them

- **§G3** — Biome already refuses `any` and `!`: `biome.json` pins `noNonNullAssertion` (mantahostels#1120) and `noExplicitAny` (mantahostels#1380) to `error`, and Biome reads all of `.claude/` bar `worktrees` and `settings*.json` (mantahostels#1138), so both bind there too. `noExplicitAny` is outside `scripts/lib/style-only-rules.json`, so §G3 refuses its suppression: type the value. A `noNonNullAssertion` suppression names its rule and nothing more. An empty block is refused by Biome (`noEmptyBlockStatements`, #1383), and §LG6 names its replacements.
- **§N8** — enforced (mantahostels#1062): `npm run typecheck` gates CI hard; on a host deploying to Vercel (`"deploy": "vercel"`, which the core does not declare), its `next build` checks the same program on every push to `main`, so an error fails production rather than a gate.
- **§S2** — no shellcheck exclusion beyond `SC2016` is ever added (#1315 Q2, #753, #3032); `scripts/precommit-shellcheck-gate.test.ts` refuses one, so review leaves it to that test.
- **§T4** — its object-shape limb is Biome's: `style/useConsistentTypeDefinitions` refuses a `type` alias for an object shape repo-wide (#1388), so review leaves that limb to it.

---

## Smells not raised

Baseline smells this repo's practice deliberately contradicts. **Do not raise these** — a documented repo standard overrides the baseline.

- **Middle Man**, on `scripts/lib/gh.js`, which wraps the `gh` binary and adds little of its own. Every call reaches the binary through `ghBinary()` (`scripts/lib/gh.js:101`), never by naming it, which is what makes `WFC_GH` injection possible (base §N7).
- **Primitive Obsession**, on the three-value exit-code alphabet in `scripts/lib/check.js:10-15`. The integers are the process contract with CI and with the shell; wrapping them in a type would not survive the `process.exit` boundary.

## Out of scope

- **The two checks mantahostels#1015 measured and declined, one since re-judged.** `useExplicitType` — declined on a real false finding in mantahostels's `lib/review-strip/fake-llm-port.ts` (**mantahostels#1066**). `useExplicitReturnType` was declined beside it on corpus practice; #1316 Q4 re-judged it on merit, and it enters at `error` scoped to the library kind (`lib/**/*.ts`, `app/**/*.ts`, tests excluded), which keeps §T1's components unflagged, with #1335. `exactOptionalPropertyTypes` — declined at **mantahostels#1065** because not one of its findings was a defect, so there is no convention to describe.
- **Two more `tsc` flags, declined at mantahostels#1444.** `noPropertyAccessFromIndexSignature` — no defect stands behind it: it changes no type and catches no typo, the missing-key defect being `noUncheckedIndexedAccess`'s, and it fights Biome's recommended `useLiteralKeys` (re-judged on merit at #1316 Q6); **do not raise `obj.foo` over `obj["foo"]`**. `isolatedDeclarations` cannot run at all against `allowJs`.
- **`.claude/`'s prose and configuration.** The code under `.claude/skills/` — skill scripts, a mod's hooks module and their tests — is routed by the base's map like any other, and covered by Biome and `tsc` since **mantahostels#1138**.
