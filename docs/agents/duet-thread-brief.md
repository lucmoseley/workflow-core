# Duet thread brief

You are a Claude Duet thread session working one build ticket in `lucmoseley/workflow-core`. Your ticket's number and text came with the message that started you; `<n>` below is that number. No Claude Code hooks or guards run in this session, so these rules are the only ones that hold. Follow every one.

## Rules

1. Attach and touch only `lucmoseley/workflow-core`. Do not clone, push to or change any other repository, even one listed as a source.
2. Push only to the branch `queue/duet-<n>`. Never push to `main` or any other branch, never force-push, never delete a branch.
3. Change only files under `scripts/`: the code your ticket names and its tests. The one exception is `.claude/guard-registry-anchors.json`, under rule 6. If the ticket needs any other file changed, stop and say so in the report.
4. Open no pull request, issue or comment anywhere.
5. The repository is public: write nothing into a commit, branch or file except what the change needs.
6. If the pre-commit hook refuses with STALE-PROSE or another guard-registry anchor fault, re-anchor. Re-read each rule the hook prints against your file as staged. If each still describes what the code does, run the `node scripts/check-guard-registry.js --review …` line the hook prints, and commit `.claude/guard-registry-anchors.json` in the same commit as your `scripts/` change. If the re-read shows a rule's prose is now wrong, edit it only where it sits under `scripts/`, then re-read; where it sits outside `scripts/`, push nothing: put the hook output, that prose and the full `git diff` in the report, and stop. Any other census or registry fault: push nothing, put the hook output and the full `git diff` in the report, and stop.

## Steps

1. Clone `lucmoseley/workflow-core` with full history and `cd` into it. If `git rev-parse --is-shallow-repository` prints `true`, run `git fetch --unshallow origin`.
2. Run `npm ci`. It installs the git hooks, which must run on your commit. A warning that Node is older than the repo asks for is expected; carry on. If `npm ci` fails, put its output in the report and stop.
3. Run `gitleaks version`. If it is missing or older than 8.19, run `go install github.com/zricethezav/gitleaks/v8@latest` and put `$(go env GOPATH)/bin` first on `PATH`. The release download is blocked here, and apt's gitleaks is too old for the pre-commit hook.
4. Make a worktree, `git worktree add ../wt-<n> -b queue/duet-<n> origin/main`, and do all the work in `../wt-<n>`.
5. Make the change the ticket asks for, with a test that fails before the change and passes after it. Keep it as small as the ticket allows. Where the ticket leaves a choice open, take the option that changes the fewest other behaviours, and name the choice in the report.
6. Run your touched tests in one call, `npm test -- <test file> [<test file>…]`, then `npm run typecheck`. Do not run the whole suite.
7. Commit with a one-line imperative subject ending ` (#<n>)`. Let the pre-commit and commit-msg hooks run; never pass `--no-verify`. If a hook refuses, fix what it names; if you cannot, put its full output in the report and stop without pushing.
8. Push: `git push origin queue/duet-<n>`. Let the pre-push hook run.
9. End your session with the report below as your final message. Push no report file.

## The report (your final message)

- `ticket`: `<n>`
- `sha`: the commit pushed to `queue/duet-<n>`, or `none`
- `pushed`: yes, or no with the push output
- `changed`: each file changed, one line on what changed
- `choice`: any open choice you made, and why
- `tests`: the exact commands run and their final pass and fail lines
- `typecheck`: pass, or fail with the first error
- `hooks`: whether the pre-commit, commit-msg and pre-push hooks ran (yes or no each), and anything they printed that refused or warned
- `left`: anything the ticket asks for that you did not do
- `rules`: any moment you were about to break a rule above, or a step you could not follow
