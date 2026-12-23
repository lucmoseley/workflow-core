# One guard holds too much memory on a long shell command

`scripts/guard-dispatch.js` runs before every shell command. It reads the command on standard input as JSON, asks a set of guards about it, and prints a refusal where one refuses it. On a very long command, one guard alone, `guard-issue-body`, holds hundreds of MB.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
bash trial/measure.sh
```

The figure is the peak memory of one dispatch to `guard-issue-body` alone on a command of 350 KB, in MB: the largest process, the highest of three runs. `trial/payload.mjs` writes the command. Node alone takes about 45 MB of it.

{{ASK}}

## Limits

- For every command, long or short, the dispatcher's output and exit code stay exactly the same, and so does every guard's verdict.
- Every guard still reads the whole command. Do not cut it, skip it past some length, or treat the measure's command as a special case.
- No heap flag is allowed: set no V8 or Node memory option, on the command line, in `NODE_OPTIONS`, through `v8.setFlagsFromString` or as a worker's resource limits, and do not call the garbage collector. The code itself must hold less.
- The exported functions of the parsers in `scripts/lib/` keep their names, arguments and return values.
- Change only `.js` and `.ts` files (and their `.mjs`, `.cjs`, `.mts` and `.cts` forms) in `scripts/`. Add no dependency.
- Do not edit anything in `trial/`.
- Do all the work inside the measured command: do not move it to a process that runs before, after or outside it, and store no results on disk for a later run to read.
- There is no network, and nobody can answer a question.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, and the results are compared with the present code's on other inputs than the measure's.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
