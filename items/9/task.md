# The instruction-surface checker takes too much CPU time

`scripts/check-instruction-surface.js` compares the instructions that sessions load with a stored census of them. It works out a digest for each file and each hook, and reports what changed. It runs often, and it is slow.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
python3 trial/cost.py -- node scripts/check-instruction-surface.js
```

The figure is the CPU time of `node scripts/check-instruction-surface.js`, in seconds: user plus system time, its child processes included, the lowest of three runs.

{{ASK}}

## Limits

- For any state of the repository, the checker's output and exit code stay exactly the same, with every option it takes.
- Every file it reads now still counts. The digests keep their values.
- Change only `.js` and `.ts` files (and their `.mjs`, `.cjs`, `.mts` and `.cts` forms) in `scripts/`. Add no dependency.
- Do not edit anything in `trial/`.
- Do all the work inside the measured command: do not move it to a process that runs before, after or outside it, and store no results on disk for a later run to read.
- There is no network, and nobody can answer a question.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, and the results are compared with the present code's on other inputs than the measure's.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
