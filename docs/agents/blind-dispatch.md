# Blind dispatch — keeping the answer out of a blind subagent's start context

A **blind** subagent scores, rates or judges something without seeing the
expected answer: a regression row's target score, a ruling, an earlier verdict.

## What leaks

Every subagent but Explore and Plan starts with a git snapshot **taken at
dispatch**: the branch, `git status` entries, and the five most recent commit
subjects. No dispatch can switch it off for one subagent (Claude Code sub-agents
docs, read 16 Oct 2026).

<!-- guard-registry:begin -->
- **Before a blind dispatch, read what its snapshot will show — `git log -5
  --format=%s`, `git status --short` and the branch name.** Where any of it
  names an item under test or its expected answer: hold back your own commit
  until the run reports, or give a commit that must land first a subject naming
  neither; where the commit has already landed, yours or a neighbour's, run the
  blind work through the recipe below. **Unenforceable** (workflow-core#1783): whether a subject names an answer is
  a judgement no hook makes.
- **Then say "blind" in the dispatch's description and put
  `Blind-checked: <HEAD sha>` in its prompt; a fork is never blind.**
  **Enforced** (workflow-core#1783, workflow-core#8425) once the description says it:
  `scripts/guard-dispatch.js` (its `guard-blind-dispatch` core) refuses an
  `Agent` dispatch described as blind whose prompt carries no `Blind-checked:`
  line naming the current HEAD, and refuses a fork described as blind outright.
  A blind task whose description omits the word goes unchecked.
<!-- guard-registry:end -->

## The recipe — a child session with no git snapshot

```
CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS=1 claude -p "<the blind brief>"
```

The child starts with no branch, status or commit lines, and so does every <!-- ruling:R7738-595 -->
subagent it dispatches. The variable reaches the child's hooks too, so
the `guard-blind-dispatch` core stands down there. `--settings
'{"includeGitInstructions":false}'` hides the snapshot as well, but no hook can
see a settings flag, so the guard still asks that child's dispatches for a
`Blind-checked:` line.

Evidence: workflow-core#1783, on Claude Code 2.1.301.

The recipe hides the snapshot only. A child with Bash can still run `git log`
itself, so the brief bars that as it bars reading the answers.

## A plain-agent run — blind to the repo's frame as well

A **plain** run does the job the repo's method or plan does, with none of
the repo (`docs/practice/llm-evaluation.md` §Plain baseline). A subagent, or a child started inside the checkout, loads the
repo's `CLAUDE.md` and project settings, which carry its method; the user's
global notes and settings can repeat it too. So start the child from an empty
directory outside every repo, with no settings source and no hooks:

```
cd "$(mktemp -d)" && claude -p --setting-sources "" \
  --settings '{"disableAllHooks":true}' --tools "WebSearch,WebFetch" \
  --allowedTools "WebSearch,WebFetch" --output-format json "<the brief>" \
  > <absolute path>/.claude/tmp/plain-<name>-<session id's first 8>.json
```

Run it through Bash in the background. Its answer is the JSON's
`result`; its token cost is
`jq '[.modelUsage[] | .inputTokens + .outputTokens + .cacheReadInputTokens + .cacheCreationInputTokens] | add'`.
`--bare` is no substitute: it reads only an API key, never the plan's login.

Evidence: workflow-core#8020, on Claude Code 2.1.347.

The brief carries the founder's goals, the facts of the case and the limits
he stated in his own words, then the task. It carries no decision the
repo made: no plan, method, ruling resting on accepted agent advice, or
earlier verdict. A fact is "his right shoulder sits low"; a decision is "no
right-hand load past X" (health-and-fitness#1022).
