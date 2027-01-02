---
name: code-review
---

Review of the diff between `HEAD` and a fixed point the user supplies, on these axes:

- **Standards**: does the code conform to this repo's documented coding standards?
- **Spec**: does the code faithfully implement the originating issue / spec?
- **Reach**: does the change break anything outside the diff that relies on what it touches: a caller or reader, an older worktree running the newest hook code, or another queued change to the same files?
- **Comments**: is each comment the diff adds a kind `${CLAUDE_PLUGIN_ROOT}/docs/comment-kinds.md` permits? It runs only where a standards source from step 4 links that file and the diff adds a comment or doc comment.

Where the diff touches the shell parser, `${CLAUDE_PLUGIN_ROOT}/scripts/lib/shell-parse*`, one **plain run** joins them: a blind "what is wrong in this diff" agent (R8049-1). <!-- ruling:R8049-1 -->

The axes run in **parallel sub-agents**, shared out as step 5 says, then this skill aggregates their findings. Start every sub-agent with a fresh context window.

The issue tracker should have been provided to you. If not, tell the user to run `/setup-matt-pocock-skills`.

## Process

### 1. Dispatch before the commit

Once a change is complete, start the review before committing it.

1. Pin the tree the first commit will carry: `t=$(node ${CLAUDE_PLUGIN_ROOT}/scripts/commit-paths.js --tree -- <every path this session wrote>)`.
2. The fixed point is the session's start point, the sha in `.claude/tmp/markers/.concision-base-$CLAUDE_CODE_SESSION_ID`. The diff command is `git diff <start point> $t -- <every path this session wrote>`, and the commit list `git log <start point>..HEAD --oneline`, in place of step 2's.
3. Run steps 3 and 4, then dispatch the axes, and on a shell-parser diff the plain run, in the background, from one message.
4. In the same turn, without waiting for the axes, commit and land; the lander's full run is the gate (`rule:push-cadence`).
5. When the reports arrive, aggregate them as step 6 says. Dispose of every finding as `docs/agents/rules/review-finding-destination.txt` says (fixed, ticketed, logged or declined) before resolving the ticket. Each DECLINED finding, and each one left or ticketed on a path a founder approval covers, also gets a row from `node ${CLAUDE_PLUGIN_ROOT}/scripts/record-decline.mts <n>` (its `--help` names the fields), and its `**Review findings:**` bullet cites the printed id: `- DECLINED (D<n>-<k>): <defect> (<runs>)`. Fixes land as follow-up commits, never as rewrites of a landed one.
6. Record the round: `node ${CLAUDE_PLUGIN_ROOT}/scripts/write-review-marker.js --base <start point> --findings <n> --reviewed $t`.

Skip this step where a commit touches a declared sensitive path. Its review finishes before the commit, as `rule:review-hold` says.

### 2. Pin the fixed point

Whatever the user said is the fixed point (a commit SHA, branch name, tag, `main`, `HEAD~5`, etc.). If they didn't specify one, ask for it.

Capture the diff command once: `git diff <fixed-point>...HEAD` (three-dot, so the comparison is against the merge-base). Also note the list of commits via `git log <fixed-point>..HEAD --oneline`.

Before going further, confirm the fixed point resolves (`git rev-parse <fixed-point>`) and the diff is non-empty. A bad ref or empty diff should fail here, not inside the parallel sub-agents.

### 3. Identify the spec source

Look for the originating spec, in this order:

1. Issue references in the commit messages (`#123`, `Closes #45`, GitLab `!67`, etc.), fetched via the workflow in the tracker doc.
2. A path the user passed as an argument.
3. A spec file under `docs/`, `specs/`, or `.scratch/` matching the branch name or feature.
4. If nothing is found, ask the user where the spec is. If they say there isn't one, leave out the **Spec** prompt and report "no spec available".

In the same response as the calls that gather this review's inputs, run `node ${CLAUDE_PLUGIN_ROOT}/scripts/review-route.mts`. Where it prints a `model` and an `effort`, name both on every sub-agent step 5 dispatches, in place of any model named elsewhere.

### 4. Identify the standards sources

Search the repo for every file that documents how code should be written. When `CODING_STANDARDS.md` or `CONTRIBUTING.md` exists, it must be on the list.

On top of whatever the repo documents, the Standards axis always carries the **smell baseline** below: a fixed set of Fowler code smells (_Refactoring_, ch.3) that applies even when a repo documents nothing. Two rules bind it:

- **The repo overrides.** A documented repo standard always wins; where it endorses something the baseline would flag, suppress the smell.
- **Always a judgement call.** Each smell is a labelled heuristic ("possible Feature Envy"), never a hard violation. Like any standard here, skip anything tooling already enforces.

Each smell reads *what it is* → *how to fix*; match it against the diff:

- **Mysterious Name**: a function, variable, or type whose name doesn't reveal what it does or holds. → rename it; if no honest name comes, the design's murky.
- **Duplicated Code**: the same logic shape appears in more than one hunk or file in the change. → extract the shared shape, call it from both.
- **Feature Envy**: a method that reaches into another object's data more than its own. → move the method onto the data it envies.
- **Data Clumps**: the same few fields or params keep travelling together (a type wanting to be born). → bundle them into one type, pass that.
- **Primitive Obsession**: a primitive or string standing in for a domain concept that deserves its own type. → give the concept its own small type.
- **Repeated Switches**: the same `switch`/`if`-cascade on the same type recurs across the change. → replace with polymorphism, or one map both sites share.
- **Shotgun Surgery**: one logical change forces scattered edits across many files in the diff. → gather what changes together into one module.
- **Divergent Change**: one file or module is edited for several unrelated reasons. → split so each module changes for one reason.
- **Speculative Generality**: abstraction, parameters, or hooks added for needs the spec doesn't have. → delete it; inline back until a real need shows.
- **Message Chains**: long `a.b().c().d()` navigation the caller shouldn't depend on. → hide the walk behind one method on the first object.
- **Middle Man**: a class or function that mostly just delegates onward. → cut it, call the real target direct.
- **Refused Bequest**: a subclass or implementer that ignores or overrides most of what it inherits. → drop the inheritance, use composition.

### 5. Spawn the sub-agents in parallel

**Two dispatches.** The Standards prompt goes to one sub-agent. The Spec, Reach and, where it runs, Comments prompts go whole into one prompt for a second, each under its axis's name. Where the diff touches a declared sensitive path, send each axis's prompt to its own sub-agent instead. <!-- ruling:R8204-3 -->

The shared prompt opens: "You are reviewing one change on several axes, in one pass. Another reviewer covers the Standards axis. Below are the axis briefs, each written for a separate reviewer; do every one of them yourself. Write one report with one section per axis, headed with its name, each section in the shape and under the word cap its own brief sets. Keep the axes apart: report each finding in the section whose brief asks for it, and append it to that axis's own Artefact."

**Every prompt carries an `Artefact:` line for each axis it runs**, on its own line, each
suffixed with the first 8 characters of THIS session's own id — resolve it
first (e.g. `echo $CLAUDE_CODE_SESSION_ID` via Bash) and interpolate the
literal value yourself, since a sub-agent's `Write`/`Edit` expands no
environment variable:
`Artefact: .claude/tmp/review-standards-<sid8>.md`,
`Artefact: .claude/tmp/review-spec-<sid8>.md`,
`Artefact: .claude/tmp/review-reach-<sid8>.md`,
`Artefact: .claude/tmp/review-comments-<sid8>.md` and
`Artefact: .claude/tmp/review-plain-<sid8>.md`, with `<sid8>` replaced by
those first 8 characters — a bare, unsuffixed filename collides with a
concurrent session's own review (mantahostels#2220). Tell each sub-agent to
append findings there as it makes them rather than holding them for its final
report. Read-only reviewers are not exempt (mantahostels#766); `.claude/tmp/` is the repo's
sanctioned gitignored scratch directory (mantahostels#2089), so appending to it edits
nothing under review. Reviewing from a throwaway worktree? Hand the absolute
path — a relative one resolves inside that worktree, out of the parent's sight.

**Standards prompt** should include:

- The full diff command and commit list.
- The list of standards-source files you found in step 4, **plus the smell baseline from step 4** pasted in full (the sub-agent has no other access to it).
- In that list, in place of the standards base's file name, the sections of the base that bind the diff: `node ${CLAUDE_PLUGIN_ROOT}/scripts/review-standards-sections.mts <fixed point> > .claude/tmp/review-base-<sid8>.md`, given step 1's pinned tree `$t` as a second argument and `-- <every path this session wrote>` after it where it pinned one. Hand that file's absolute path, and tell the sub-agent to read it as the base, opening the base itself only for a heading it lists as left out. Where the command fails, hand the base's file name instead and tell the sub-agent to open its report `Base handed whole: <the error>`.
- The brief: "Report, per file/hunk where relevant, (a) every place the diff violates a documented standard: cite the standard (file + the rule); and (b) any baseline smell you spot: name it and quote the hunk. Distinguish hard violations from judgement calls: documented-standard breaches can be hard, but baseline smells are always judgement calls, and a documented repo standard overrides the baseline. Skip anything tooling enforces. And (c) whether the diff weakens a check, guard, assertion or error path: flag one bundled with unrelated work, or whose commit message names it on no `Weakens:` line. Leave the comments the diff adds to the Comments axis. Under 400 words." Where the Comments axis does not run, drop that sentence.

**Spec prompt** should include:

- The diff command and commit list.
- The path or fetched contents of the spec.
- The output of `node ${CLAUDE_PLUGIN_ROOT}/scripts/rulings-review.mts <fixed point>`, given step 1's pinned tree `$t` as a second argument and `--message <file>`, the first commit's drafted message, where it pinned one, pasted in full: the rulings-register entries that govern what the commits touch or that their `Rulings:` trailers name, and each `Stands:` line's claim that an edit left its ruling alone.
- The brief: "Report: (a) requirements the spec asked for that are missing or partial; (b) behaviour in the diff that wasn't asked for (scope creep); (c) requirements that look implemented but where the implementation looks wrong — where the diff changes code, run it on the inputs it handles, through its tests or a probe in its own language where it has none, and report here each input it gets wrong, or handles worse than the base did, with the command and its output; probe a changed parser or guard only with inputs an ordinary agent command or the code's real callers produce, and construct no bash form no ordinary command types (nested `eval`, `bash -c` inside `source`, piped `cd` compounds and the like) to probe it; (d) any place the diff contradicts, narrows or carves an exception out of a listed rulings entry — under (a) where the entry is binding, whatever reason the diff gives, and where it is evidence unless a trailer records the departure with its effect and reason; (e) any skill, rule or doc line the diff adds that mandates a step a session pays for on every ticket, which no registration reveals to `${CLAUDE_PLUGIN_ROOT}/scripts/check-machinery-assessment.mts`, where no ticket the commits cite carries a `## Machinery assessment` section for it. Quote the spec line or the entry for each finding. Under 400 words."
- The figure check, appended to the brief: "Under (c), also check every figure the spec sets (a percent, count, threshold, size, duration or interval) against the value the diff uses, and report each mismatch with the spec line and the diff's value. A fraction in code is the same figure as a percent in prose (0.68 is 68%). Report a mismatch whatever guess, placeholder or TODO label the diff's value carries. A figure the changed code never reaches is not a finding here: (a) covers it. End with the line `Spec figures checked: <n>`." <!-- ruling:R8232-3 -->

**Reach prompt** should include:

- The diff command and commit list.
- The output of `node ${CLAUDE_PLUGIN_ROOT}/scripts/review-reach.mts <fixed point>`, given step 1's pinned tree `$t` as a second argument where it pinned one, pasted in full: the other queued refs that change a file this diff changes.
- The brief: "For each function, export, flag, path, rule id or output line the diff changes, removes or renames, find every reader outside the diff (callers, importers, the scripts and hooks that run it or parse its output, tests, skills and docs that cite it) and report each one the change breaks. Then report: (a) anything hook or guard code in the diff names, such as a script, file, flag or config key, that a worktree whose tree predates the change lacks, since hooks run the newest snapshot in older worktrees; (b) for each queued ref pasted below, read its change with the command given and report where the two, both landed, break each other: two writers of one state, a rename one side still calls by its old name, a rule one side changes that the other relies on. For each finding give the reader's file and line, what breaks, and the command or probe that shows it. Report nothing that lies inside the diff alone. Under 400 words."

**Comments prompt**, where that axis runs, should include:

- The diff command and commit list.
- `${CLAUDE_PLUGIN_ROOT}/docs/comment-kinds.md` pasted in full (the sub-agent has no other access to it).
- The brief: "Judge every comment and doc comment the diff adds against the pasted keep-list — never one the diff only moves or leaves in place. Report each added comment that fits no kind, or has a kind's form but fails its keep-when test: quote it, name the kind it claims (or `none`), and say what replaces it — deletion, or the name, type, test, check or issue that carries it. Apply the tie rule: unsure means it goes. On a mixed comment, report the part that goes and the part that stays. Each finding is a hard violation. Then list each kept comment in one line with its kind. Under 400 words."
- Where `.claude/workflow-core.json` lists `comments` under `modules`, the brief instead reads: "Judge every comment and doc comment the diff adds against the pasted keep-list — never one the diff only moves or leaves in place. A gate reads each JavaScript, TypeScript, Python or shell file (`.js`, `.cjs`, `.mjs`, `.jsx`, `.ts`, `.cts`, `.mts`, `.tsx`, `.py`, `.sh`, `.bash`) and each extensionless file opening on a shell shebang, except one `.gitattributes` marks `linguist-vendored` or `linguist-generated`. In a file it reads, it refuses at land every comment that fits none of these forms, so there never report one only for that: a licence header; a suppression of a rule on `${CLAUDE_PLUGIN_ROOT}/scripts/lib/style-only-rules.json`; a bare `#N`, `ADR-NNNN` or RFC pointer; a one-line `measured` or `guess` derivation with its `#N`, or a `ruled, #N Qk` line; a note of at most two lines naming its source, a URL, other than a link behind a `#N` pointer, or a manifest dependency; a doc on an export `${CLAUDE_PLUGIN_ROOT}/scripts/lib/helper-surface.json` lists; atop a file it lists, a usage block that invokes the file and cites no issue; a trailing `ruling:R<id>` anchor. A comment on an export `${CLAUDE_PLUGIN_ROOT}/scripts/lib/helper-surface.json` does not list fits no form, whatever it says. In a file the gate reads, report each added comment that fits one of these forms but is not that kind: it fails the kind's keep-when test, sits where the kind may not, or states something false. For example: a bare `#N` no reader would undo the code without; a file-top bare `#N` on a file that departs from no policy; a derivation line on no chosen value; a source note whose fact is wrong or not forced from outside; a doc comment on an export nothing outside the repo uses; a suppression of a rule wrongly on the style-only list. In every other file — YAML, HTML, CSS, SQL, PowerShell and the rest — no gate judges form: report each added comment that fits no kind, or has a kind's form but fails its keep-when test. Quote each finding, name the kind it claims (or `none`), and say what replaces it — deletion, or the name, type, test, check or issue that carries it. Apply the tie rule: unsure means it goes. On a mixed comment, report the part that goes and the part that stays. Each finding is a hard violation. Then list each kept comment in one line with its kind. Under 400 words."

**Plain run prompt**, where it runs, goes to the same sub-agent type as the axes and carries none of their briefs, only:

- "Here is a change to this repository. Read it with `<diff command>`. Its commits:", then the commit list.
- Where there is a spec: "The ticket it implements:", then its title and body inside `<ticket>` … `</ticket>`.
- "What is wrong in this diff? List every problem you find: for each, the file and location, what is wrong, and why. Read whatever files in the working tree you need. Edit nothing."
- Its `Artefact:` line and the line to append findings there.

If the spec is missing, leave out the Spec prompt and note this in the final report.

### 6. Aggregate

Present the reports under `## Standards`, `## Spec`, `## Reach` and, where they ran, `## Comments` and `## Plain` headings, verbatim or lightly cleaned. Do **not** merge or rerank findings, because the axes are deliberately separate (see _Why separate axes_).

End with a one-line summary: total findings per axis and for the plain run, and the worst issue _within each_ (if any). Don't pick a single winner across axes: that's the reranking the separation exists to prevent.

### 7. Re-review

A re-review is the session's call. When it runs:

1. **Pick its scope.** A round-one finding is hard where the Standards axis labels it a hard violation, or the Spec axis reports it under (a), missing or partial, or (c), implemented wrongly. Baseline smells, Spec (b) scope creep and Comments findings are not hard. A plain-run finding of code that behaves wrongly is hard, as a Spec (c) finding is. The plain run never runs again: the Spec axis takes its findings as its own in what follows, or the Standards axis where no Spec axis ran.
   - **No hard finding: the fix diff.** Read the `reviewed=` line of the previous round's marker, `.claude/tmp/markers/.codereview-pass-$CLAUDE_CODE_SESSION_ID`. The diff command is `git diff <reviewed> HEAD -- <every path this session wrote>`, and the commit list `git log <start point>..HEAD --oneline`. Dispatch only the axes that raised a finding; where none did, dispatch the Standards axis alone.
   - **Any hard finding: the whole change.** Every axis that ran in round one runs again. The diff command is `git diff <start point> HEAD -- <every path this session wrote>`.
2. **Brief each axis on its prior findings.** Paste the findings its axis raised in the previous round. Add to its brief: "Check that each prior finding is fixed. Report new breakage the fix diff brings in. Never repeat a finding already raised."
3. **Dispatch** as step 5 says.
4. **Record the round**: `node ${CLAUDE_PLUGIN_ROOT}/scripts/write-review-marker.js --base <start point> --findings <distinct findings across every round> --reviewed $(git rev-parse HEAD)`.

Skip this step where a commit touches a declared sensitive path. Its re-review finishes before the commit and is recorded as `rule:review-hold` says.

## Why separate axes

A change can pass one axis and fail another:

- Code that follows every standard but implements the wrong thing → **Standards pass, Spec fail.**
- Code that does exactly what the issue asked but breaks the project's conventions → **Spec pass, Standards fail.**

Reporting them separately stops one axis from masking another.
