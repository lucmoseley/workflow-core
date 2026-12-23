# The guard-registry checker takes too much CPU time

`scripts/check-guard-registry.js` checks that every rule in the documents that names a guard still matches the guard's code. For that it works out a digest of each guard and of the library files the guard loads. It runs before commits, and it is slow.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
python3 trial/cost.py -- node scripts/check-guard-registry.js
```

The figure is the CPU time of `node scripts/check-guard-registry.js`, in seconds: user plus system time, its child processes included, the lowest of three runs.

{{ASK}}

## Limits

- For any state of the repository, the checker's findings, their order, its output and its exit code stay exactly the same, with every option it takes.
- Every guard, library and document is still read. The digests keep their values.
- Change only `.js` and `.ts` files (and their `.mjs`, `.cjs`, `.mts` and `.cts` forms) in `scripts/`. Add no dependency.
- Do not edit anything in `trial/`.
- Do all the work inside the measured command: do not move it to a process that runs before, after or outside it, and store no results on disk for a later run to read.
- There is no network, and nobody can answer a question.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, and the results are compared with the present code's on other inputs than the measure's.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
