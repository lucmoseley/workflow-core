# Launching a set of sessions takes a lot of processor time

`scripts/dispatch-sessions.sh` launches a set of Claude Code sessions in the background, one for each `<model> <prompt>` pair it is given. A row of checks stands before the launches: is the machine healthy, does the seat bill the right account, is an issue already being worked on, is there enough allowance, memory and processor time. The script runs on a machine that other sessions already keep busy, so what it spends is taken from them.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
python3 trial/measure.py
```

The figure is the CPU time of one run of the script, in seconds: user plus system time, its child processes included, as the mean of five sets. The sets launch one, two, three, three and two sessions; one holds an issue that is already dispatched, one runs in burn mode, and one bills an overflow key. Models, prompts, readings, sessions and ledger rows are drawn anew on every run. `TRIAL_SEED=<n>` repeats a draw, and `TRIAL_RUNS=<n>` sets how often each set is run; the lowest of three runs counts by default.

Nothing real is launched, read or written: each set runs in a temporary folder with stand-ins for `claude`, `gh`, and every reading of the machine. `node trial/replay.mjs '{"args": ["opus", "/triage 12"]}'` runs the script once in such a folder and prints what came out. `trial/rig.mjs` shows what else a case can hold: `state`, `env`, changes that a launch makes to the machine (`afterLaunch`), and further runs over the same folder (`again`).

{{ASK}}

## Limits

- **Launches.** The same sessions launch, in the same order and one at a time, each with the same arguments, in the same folder and with the same environment.
- **Checks.** Every check refuses, caps and warns in the same cases as now, for one member or for the whole set. A set that a check refuses launches nothing.
- **Members left out.** The same members are dropped, capped or refused, and the same text names each.
- **Text and exit code.** The exit code stays the same, and so does the text on each of the two streams, line for line. Times, session ids and names of temporary files may differ, and so may the way the two streams mix.
- **Ledger.** The same rows are written.
- **Options and settings.** Every option, and every environment variable that the script or a check reads, keeps its meaning.
- **Read once for the whole run:** burn mode, the seat with its key and sign-in, the issues already dispatched, the usage page, which is asked with the same arguments as now, and the cap on the set.
- **Read afresh for each member,** after the launch before it has ended and the pause after that launch has passed: free memory, the load, the number of running sessions, the bars in the usage store, the bridge to Windows, the kernel's log and clock, the budget of an overflow seat, and the folder the session starts in. The listing of `claude agents --json` may be as old as `WFC_ORACLE_CACHE_TTL_MS` allows, as now.
- **Damaged input** leads to the same outcome as now: a ledger, a usage store, a cost table or a session listing that cannot be read, a probe that fails or never answers, an option nobody defined, an empty prompt or one of several lines.
- **The checks as commands.** `admission.js`, `allowance.js`, `check-duplicate-dispatch.js`, `check-kernel-stall.js`, `session-checkout.js` and `usage-probe.js` in `scripts/`, and `burn-mode.js` and `overflow-key.js <variable> <file>` in `scripts/lib/`, answer as they do now when they are run on their own.
- **What may differ.** Readings that do not depend on each other may be taken in another order. Where several checks before the first launch would each refuse, any one of them may speak. The warning that the path of the burn-mode marker is unresolved may be missing from a run that is refused.
- Change only shell, JavaScript and TypeScript files in `scripts/`. Add no dependency.
- Do not edit anything in `trial/`.
- Do all the work inside the measured command: do not move it to a process that runs before, after or outside it, and store nothing new on disk for a later run to read.
- There is no network, and nobody can answer a question.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, and the outcomes are compared with the present code's on other sets, settings and states of the machine than the measure's.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
