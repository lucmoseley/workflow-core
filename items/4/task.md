# A long shell command makes the hook dispatcher slow

`scripts/guard-dispatch.js` runs before every shell command. It reads the command on standard input as JSON, asks a set of guards about it, and prints a refusal where one refuses it. On a very long command its cost grows much faster than the command does.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
bash trial/measure.sh
```

The figure is the CPU time of one dispatch on a command of 175 KB, in seconds: user plus system time, its child processes included, the lowest of two runs. `trial/payload.mjs` writes the command.

{{ASK}}

## Limits

- For every command, long or short, the dispatcher's output and exit code stay exactly the same, and so does every guard's verdict.
- Every guard still reads the whole command. Do not cut it, skip it past some length, or treat the measure's command as a special case.
- The exported functions of the parsers in `scripts/lib/` keep their names, arguments and return values.
- Change only `.js` and `.ts` files (and their `.mjs`, `.cjs`, `.mts` and `.cts` forms) in `scripts/`. Add no dependency.
- Do not edit anything in `trial/`.
- Do all the work inside the measured command: do not move it to a process that runs before, after or outside it, and store no results on disk for a later run to read.
- There is no network, and nobody can answer a question.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, and the results are compared with the present code's on other inputs than the measure's.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
