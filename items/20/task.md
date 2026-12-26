# The access check takes too much CPU time on an ordinary page

`plugin/skills/design-round/scripts/check-access.py` opens a web page in a real browser and answers some twenty questions about it: whether its text can be read, whether the keyboard reaches everything, whether motion can be paused. It does so at the width of a desktop and of a phone, and again in a dark scheme and under more contrast. It runs on every page a session draws, many times a day, beside other work on the same machine.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
python3 trial/measure.py
```

The figure is the CPU time of the check on two small pages, one after the other, in seconds: user plus system time of Python, of the browser and of every other process it starts, the lowest of two runs. The pages are `contrast.html` and `loop.html` of `test/fixtures/access/` with other colours and words. They are drawn from a seed that is new each time and is printed; `TRIAL_SEED` sets it.

{{ASK}}

## Limits

- `python3 plugin/skills/design-round/scripts/check-access.py <page> --out <folder>` writes the same `access.json` and prints the same report as now, on every page: each answer, fault, exemption, note and reason why a part cannot be measured, with the same subjects, words and figures, in the same order. What counts as a finding does not change.
- That holds on pages that are themed, animated or drawn on by scripts, and on damaged ones: tags that never close, a page cut short, missing files, scripts that throw, an empty page.
- `run_at` in `access.json` is the time of the run it stands in.
- The exit codes stay: 0 where every answer passes, 1 with a fault, 6 where a part cannot be measured, 2 for a wrong selector or a file that is not there, 4 for a page that never loads, 5 for a page the browser cannot load. The messages that go with 2, 4 and 5 stay too.
- `--logotype`, `--parts`, `--contrast-table`, `--pointer`, `--pointer-table` and `--timeout` do what they do now.
- The page is still measured in the real browser, afresh in each run.
- Change only Python files in `plugin/skills/design-round/scripts/` and `plugin/skills/design-project/scripts/`, and files in `test/`. Add no dependency.
- Do not edit anything in `trial/`.
- Do all the work inside the measured command: do not move it to a process that runs before, after or outside it, and store no results on disk for a later run to read.
- There is no network, and nobody can answer a question.

These may differ: how long the run takes by the clock, how many times and in what order the page is loaded, and any value that already differs between two runs of the present code on the same page. No other difference is allowed, not even in the last digit of a figure.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, on other seeds. The answers are compared with the present code's on other pages.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
