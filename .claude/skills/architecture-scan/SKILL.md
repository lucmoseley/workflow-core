---
name: architecture-scan
---

# architecture-scan

Wraps the vendored `improve-codebase-architecture` skill
(`${CLAUDE_PLUGIN_ROOT}/.claude/skills/improve-codebase-architecture/SKILL.md`) so it runs with no
one there: it follows the vendored explore step as written and replaces every
step that needs a live human or breaks unattended. One run builds at most one
thing, its strongest candidate. Spec: workflow-core#6103. The vendored file is never edited.

**Run it from the scanned repo's checkout.** Every issue it files goes to that
repo's own tracker. Dates are UTC.

## The vendored steps

Read the vendored file first. Its step headings:

- `### 1. Explore` — **followed as written**, with the hot files as the named
  direction (its "the user named a direction" branch). Its own sub-agent is
  allowed.
- `### 2. Present candidates as an HTML report` — **replaced** by §5 below:
  no HTML file, no temp file, no browser, no question. Kept from it: each
  candidate's Files, Problem, Solution, Benefits and strength, its top
  recommendation and its ADR-conflict rule. Dropped: the diagrams.
- `### 3. Grilling loop` — **replaced**: it never runs. The build ticket's
  session makes the accept or decline call instead (§5).

## Mode

**`scan <due-issue>`**, from an *Architecture scan due* issue: §0–§8.

## 0. Scratch

```
R="$PWD/.claude/tmp/architecture-scan/$(date -u +%F)-scan"
mkdir -p "$R"
```

Append to `$R/search.md` and `$R/candidates.md` as each search and judgement
lands, never held for the end.

## 1. Read the current count

```
node ${CLAUDE_PLUGIN_ROOT}/scripts/report-arch-scan-due.js --dry-run > "$R/count.txt"
```

A non-zero exit prints a `BROKEN:` line on stderr: stop, comment it on the due
issue, and leave the issue open. Otherwise `count.txt` pins the run: the
window's `since` and its 40-hex head, the ten hot files, the newest qualifying
commit and the pending state. These hot files, not the due issue's, steer the
run. A reading saying a filing run would file nothing still runs, saying why
in §8.

## 2. Search before filing — required

Write each search and what it found to `$R/search.md`.

- **Earlier build tickets**, every state:
  `gh issue list --state all --search '"Architecture scan build:" in:title' --limit 200 --json number,title,state,stateReason,body`.
  One closed `NOT_PLANNED` is a decline; one closed `COMPLETED` was built.
- **Earlier scan maps**, the history older runs filed:
  `gh issue list --state all --label wayfinder:map --search '"Architecture scan" in:title' --limit 100 --json number,title,state,body`.
  For each map, its Notes' "already deep" modules, and its children:
  `gh api --paginate repos/{owner}/{repo}/issues/<map>/sub_issues --jq '.[] | {number, title, state, state_reason, body}'`.
  A candidate closed `not_planned` is a decline; one closed `completed` was
  accepted and built.
- **Earlier defects:**
  `gh issue list --state all --search '"Architecture scan finding" in:body' --limit 200 --json number,title,state`.
- **Open issues on each hot file and each suspect module**, retro-sweep findings
  included: `gh issue list --state open --search '<file name> in:title,body' --limit 100 --json number,title`.
- **ADRs:** every file in this repo's `docs/adr/`.
- **In workflow-core and mantahostels only**, the two hand-run maps
  `lucmoseley/mantahostels#145` and `lucmoseley/mantahostels#1792` and their
  children (`gh issue view <n> --repo lucmoseley/mantahostels --comments`, and
  the sub-issues call above with `lucmoseley/mantahostels`).
  `lucmoseley/mantahostels#1802` is their only recorded decline.

Run each `gh` call in the foreground and re-run an empty result once before
believing it.

## 3. Explore

Follow the vendored `### 1. Explore` with the hot files in `count.txt` as the
direction. Next after each hot file: its strongest change-coupling partner,
the code file most often in the same commits over the window:

```
node ${CLAUDE_PLUGIN_ROOT}/scripts/report-arch-scan-due.js --partners "$R/count.txt" > "$R/partners.json"
```

It prints each hot file with its top three partners, the first the strongest,
over `count.txt`'s own window and through the counter's code filter, so a test,
vendored, generated or `archScan.exclude` path is never named. A non-zero exit
is handled as §1's.

## 4. Judge

Apply the deletion test to each suspect. Each candidate gets a strength:
`Strong`, `Worth exploring` or `Speculative`. Write each to
`$R/candidates.md` as it is judged. Then, against `search.md`:

- A candidate matching an earlier decline, an "already deep" note or an ADR is
  **dropped** — unless the run can say what has changed since. Then it stays,
  carrying an **Earlier ruling** note naming the ruling and the change.
- A finding matching an **open** issue becomes a comment on that issue, and is
  not filed again.
- A breach of a standards-base rule is neither a candidate nor a defect: on a
  new diff it is `/code-review`'s, and an existing one is the clean-up of the
  spec that adds the rule.
- A **defect** — a guard that fails open, a gate with no tests — is not a
  candidate; it goes to §6.

## 5. File one build ticket

Pick the single strongest candidate: `Strong` before `Worth exploring`, then <!-- ruling:R7738-884 -->
the one the run judges most worth building first, the vendored step's top
recommendation. Where every candidate is `Speculative`, or none survived §4,
file nothing and go to §6. The other candidates are filed nowhere.

```
node ${CLAUDE_PLUGIN_ROOT}/scripts/file-issue.js \
  --title "Architecture scan build: <the deepening, and the friction it removes>" \
  --label takes:implement \
  --standalone "Architecture scan build (spec lucmoseley/workflow-core-tracker#6103)" \
  --origin architecture-scan --no-fault --body-file "$R/build.md"
```

The title prefix is what the due report's pending gate and the next run's §2
find it by: keep it exact. Exit 1 is a `gh` call that did not land: read its
message before re-running, since a create that landed files a duplicate.
Exit 2 listing similar titles: read each, and re-run with the
`--distinct-from` it names only where none is this candidate.

`$R/build.md`:

```markdown
## Files

## Problem

## Solution

## Benefits

<in terms of locality, leverage and how tests improve>

## Strength

<Strong | Worth exploring>

## Earlier ruling

<only where §4 kept one: the ruling, and what has changed since>

## Before building

1. Apply the vendored improve-codebase-architecture skill's deletion test to the module this names, at HEAD.
2. Accept or decline: accept where the deepening passes the deletion test and the Problem still holds; decline where it fails, or where an ADR or earlier ruling stands against it and nothing has changed.
3. Record the call with `node ${CLAUDE_PLUGIN_ROOT}/scripts/record-delegated-decision.js <this issue>`.
4. Accepted: build it through the normal build flow. Declined: close this issue with `node ${CLAUDE_PLUGIN_ROOT}/scripts/resolve-ticket.js <this issue> --reason "not planned" --comment-file <f>`, naming why.
```

Propose no interfaces.

## 6. File each defect outside the build

```
node ${CLAUDE_PLUGIN_ROOT}/scripts/file-issue.js --title "<the fix, and the fault it stops>" \
  --label <takes:implement | takes:triage> \
  --standalone "Architecture scan finding (<owner/name>#<due-issue>)" \
  --origin architecture-scan (--fault-signature "$R/defect-<k>.sig.json" | --no-fault) \
  --body-file "$R/defect-<k>.md"
```

A defect that recurs in sessions takes `--fault-signature`, its file shaped as
`${CLAUDE_PLUGIN_ROOT}/scripts/lib/fault-signature.js` says, its `case` the transcript line that
showed it; one that leaves no trace takes `"signature": null` with a `why`.
A defect read off the code alone, never seen recur, is `--no-fault`.

`takes:implement` where the fix is fully specified, `takes:triage` where it is
not. The standalone line is what the next run's §2 searches for. §8's close
comment lists each.

## 7. Append the scan line

Build one compact line in `$R/record.json`:

```
{"date","mode":"scan","head","since","hotFiles":[{"path","commits","net"}],
 "build","candidates","defects":[],"release"}
```

- `head` and `since` are `count.txt`'s. `hotFiles`:
  `node ${CLAUDE_PLUGIN_ROOT}/scripts/report-arch-scan-due.js --hot-files "$R/count.txt"`
- `build` is §5's ticket as `<owner/name>#<n>`, or `null` where none was
  filed; each `defects` entry is `<owner/name>#<n>`; `candidates` is the count
  judged in §4.
- `release`: `self` in workflow-core; elsewhere the `ref` this repo pins the
  plugin to:
  `jq -r '.enabledPlugins as $e | .extraKnownMarketplaces | to_entries[] | select($e["workflow-core@" + .key] == true) | .value.source.ref' .claude/settings.json`.

```
node ${CLAUDE_PLUGIN_ROOT}/scripts/session-arbiter.js claim docs/data/arch-scan-runs.jsonl
jq -c . "$R/record.json" >> docs/data/arch-scan-runs.jsonl
node ${CLAUDE_PLUGIN_ROOT}/scripts/commit-paths.js -F <file: what changed, a blank line, why, then the tally> -- docs/data/arch-scan-runs.jsonl
```

Exit 3, warning that a live session also holds the file, means your merge at
landing will likely conflict on it (workflow-core#4249): append anyway, and resolve that
conflict when you land.

Push by this repo's push rule.

## 8. Close the due issue

`node ${CLAUDE_PLUGIN_ROOT}/scripts/resolve-ticket.js <due-issue> --comment-file "$R/close.md"`.

The comment names the build ticket, or says none was filed and why; the
candidate and defect counts, each defect listed; the issues §4 commented on
instead of filing; and the record commit, then:

- `**Door:**` two-way: revert the record commit and close the issues it
  filed.
- `**Bound:**` which hot files and partners were read in full and which only
  sampled, and any §2 search that failed twice.
- `**Values:**` each value the comment relies on that is house or untraced,
  or `none`.
- `**Practice:**` the Leading practice call: `ran`, `covered`, `skipped` or
  `none-fits`.
- `**Outstanding:**` the build ticket, or none.
