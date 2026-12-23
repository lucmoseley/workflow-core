# Rebuilding the test map after one edit takes too much CPU time

`scripts/generate-test-read-edges.js` builds `docs/test-read-edges.json`, a map from each file to the tests that read it. It keeps a cache of what it learned from each file, so that a later run does less. After an edit of one shared library file, a run still does far too much.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
python3 trial/measure.py
```

The figure is the CPU time of one run, in seconds, after one comment line was added to `scripts/lib/shell-parse.js` while the cache was warm: user plus system time, its child processes included, the lowest of three.

{{ASK}}

## Limits

- After any edit, the map is byte for byte the one that a run with no cache would build, whatever file was edited, added or removed. The generator writes the map itself, so its file may change.
- The generator's own cache may be changed, and may hold more or other things. The cache is written only by the generator's runs, and a run with no cache may not cost more than 1.5 times what it costs now.
- Change only `.js` and `.ts` files (and their `.mjs`, `.cjs`, `.mts` and `.cts` forms) in `scripts/`. Add no dependency.
- Do not edit anything in `trial/`.
- Do all the work inside the measured command: do not move it to a process that runs before, after or outside it.
- There is no network, and nobody can answer a question.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, and the results are compared with the present code's on other inputs than the measure's.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
