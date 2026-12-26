# The tests of the pointer driver take too much CPU time

`test/drive-pointer.test.py` holds 51 tests of `plugin/skills/design-round/scripts/drive-pointer.py`, which moves the mouse on a page and waits until the page is still. Each test opens a page in a real browser. The file runs with the rest of the suite many times a day, beside other work on the same machine.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
python3 trial/measure.py
```

The figure is the CPU time of `python3 test/drive-pointer.test.py`, in seconds: user plus system time of Python, of the browsers and of every other process it starts, the lowest of two runs. Each run is in a fresh copy of `test/` and `plugin/`, where the page the tests open has other colours, words and height, and the driver has one more comment. They are drawn from a seed that is new each time and is printed; `TRIAL_SEED` sets it.

{{ASK}}

## Limits

- All 51 tests stay, with their names. `python3 test/drive-pointer.test.py` runs them all.
- Each test still makes the assertions it makes now, on the same values, about the real driver at work on `test/fixtures/drivers/pointer.html` in a real browser. The window keeps its size of 1280 by 720.
- The tests catch what they catch now: for any fault in the driver, each test passes or fails as it does now.
- `TEST_QUIET_MS` and `TEST_CAP_MS` keep their values. They were chosen so that the tests also pass on a busy machine, and yours must pass there too.
- `python3 test/drive-pointer.test.py Press.test_a_click_lands_on_release_not_on_press` still runs that one test alone, and so for any tests named, in any order.
- The run ends with exit code 0 where all tests pass, and 1 where one fails. It still prints `Ran 51 tests`, and for each failed test a line that begins with `FAIL:` or `ERROR:` and gives its name and class as now.
- Change only `test/drive-pointer.test.py`. Add no dependency.
- Do not edit anything in `trial/`.
- Do all the work inside the measured command: do not move it to a process that runs before, after or outside it, and store no results on disk for a later run to read.
- There is no network, and nobody can answer a question.

These may differ: the order of the tests, how many run at once, how long the run takes by the clock, the rest of what it prints, and whether a failed test is called `FAIL` or `ERROR`.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, on other seeds. The results are compared with the present test file's on other pages, and on drivers with faults put into them.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
