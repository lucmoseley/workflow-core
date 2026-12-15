# The hook run row's write cost

This repo does not rebuild where the pre-commit hook's run row is assembled to bring its cost under 50 ms a commit (#8122). The row costs about 75 ms a commit at load 8: about 25 ms for the dispatcher's context read and 48–57 ms for the trap's `node scripts/hook-run-row.mts`.

## Why this is out of scope

The 50 ms figure was #8054's own target, set in an agent-written brief with no measurement behind it. The cost it would recover is small:

- **Share of the wait.** Once #8099 (content gates once at land) lands, a commit waits about 3 s in its hooks, so the row is about 2.5 % of it. Before #8099 it is about 0.1 % of 57 s.
- **Fleet total.** `main` took 1,683 non-merge commits in the week to 2026-12-15, about 240 a day. Even with every refused or pre-lock hook run added, removing the row entirely saves under 30 s a day across all sessions. Getting just under 50 ms saves about a third of that.

Every route under 50 ms carries a standing cost. Any trap that starts `node` pays a 33 ms bare start before it reads the spool or builds the row, so it cannot get under 50 ms once the context is added. That leaves three routes:

- **Detach the writer.** A caller that pipes the hook's stderr still waits for the pipe to close. The pre-lock `--into` handoff to `commit-paths` must stay synchronous. Closing stderr loses the one-line failure message #8054 requires.
- **Build the row in shell, with one `awk` run.** This leaves a second row builder beside `scripts/lib/hook-row.mts`, and the two can drift apart.
- **Fold the write into a node process that runs after the gates.** No such process runs on every exit path. A refusal exits mid-hook, so the trap is still needed.

## Revisit when

- The row costs more than 5 % of a commit's measured hook wait.
- A node process comes to run on every pre-commit exit path, which would make the third route free.
