# One test file takes too much CPU time

`test/gate-wording.test.js` checks that the wording of each gate question stands in one file only. It has 962 tests: for each question, one plants a copy in a file and sees that the copy is found. The file is the slowest in the suite.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
python3 trial/cost.py --runs 2 -- node --test test/gate-wording.test.js
```

The figure is the CPU time of `node --test test/gate-wording.test.js`, in seconds: user plus system time, its child processes included, the lowest of two runs.

{{ASK}}

## Limits

- All 962 tests stay, with their names. Each still makes the assertions it makes now, on the same values, about the same files.
- For any state of the repository, each test passes or fails as it does now.
- Change only `test/gate-wording.test.js`. Add no dependency.
- Do not edit anything in `trial/`.
- Do all the work inside the measured command: do not move it to a process that runs before, after or outside it, and store no results on disk for a later run to read.
- There is no network, and nobody can answer a question.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, and the results are compared with the present code's on other inputs than the measure's.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
