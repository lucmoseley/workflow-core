# The check that runs every test suite costs too much CPU time around them

`scripts/check-suites-green.js` runs every test suite in `scripts/` and names the red ones, each with the line that says why. Then it looks for scripts and suites whose copy on disk is behind `HEAD` or leaves temporary folders behind. It runs many times a day, beside other work on the same machine. The suites cost what they cost. This is about what the check adds to them.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
python3 trial/measure.py
```

The figure is the CPU time of one run of `node scripts/check-suites-green.js`, in seconds: user plus system time of the check, of the suites and of every other process it starts, the lowest of five runs. Each run is in a small repository of its own, with this repository's scripts and 34 new suites in the shapes that its real suites have: 30 in JavaScript and 4 in Python, 4 of them red and 3 changed since the last commit. These suites do little, so nearly all of the figure is what it costs to run and to judge them. They are drawn from a seed that is new each time and is printed; `TRIAL_SEED` sets it.

{{ASK}}

## Limits

- Every run of the check runs every suite in `scripts/`, whole and to its end, however long that takes. No suite is left out because it passed before or has not changed. A red suite need not run twice.
- The same suites are named as now, in the same order, each with the same rule and the same line below it. A suite is red where its process ends by a signal or with an exit code other than 0, or where one of its `node:test` tests fails. What it prints does not make it red.
- Every suite runs as a program by itself, as now: in its own process, from the root of the repository, with the same environment and the same arguments, and with its own file as the main module. Whatever a suite does to globals, to modules, to its environment, its working folder or its exit code reaches no other suite, and not the check.
- The rest of what the check prints stays the same, byte for byte: the counts, the scripts that are behind `HEAD`, the copies that leave folders behind, and what it says where git, `python3` or a script it needs cannot be used.
- `--quiet`, `--json`, `--strict`, `--report` and `--background` do what they do now, with the same exit codes and the same files in the git folder.
- `compose`, `scan`, `scanPy`, `report` and `background`, which the script exports, return the same for the same arguments, the runners passed to `scan` and `scanPy` among them. That holds for a second call in the same process too, after something has changed. `node scripts/check-suites-green.test.js` still passes.
- Change only `scripts/check-suites-green.js`. You may add files in `scripts/` whose names begin with `check-suites-green-`. Add no dependency.
- Do not edit anything in `trial/`.
- Do all the work inside the measured command: do not move it to a process that runs before, after or outside it, and store no results on disk for a later run to read.
- There is no network, and nobody can answer a question.

These may differ: how long a run takes by the clock, how many suites run at once and in what order they start, the times, loads and process numbers that the check writes down, and the variables and options by which Node's own test runner tells a suite that it is being run (`NODE_TEST_CONTEXT`, `NODE_TEST_WORKER_ID`, `process.execArgv`). No other difference is allowed.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, on other seeds. What the check does is compared with the present code's in other repositories.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
