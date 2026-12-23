# The accessibility checker holds too much memory on a tall page

`plugin/skills/design-round/scripts/check-access.py` opens a page in a browser and checks its contrast, focus marks, target sizes and more. For the contrast of text it takes screenshots and reads their pixels. On a tall page its peak memory is so high that the system kills it.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
python3 trial/measure.py
```

The figure is the peak memory of the checker's Python process on a made page 21,000 px tall, in MB. The browser's own processes do not count.

{{ASK}}

## Limits

- For every page, the findings and the contrast figures stay exactly the same: the same `access.json` and the same report.
- Every part of the page is still checked, at the same detail. Do not move data to files or to other processes.
- Change only `.py` files in `plugin/skills/design-round/scripts/` and `test/`. Add no dependency.
- Do not edit anything in `trial/`.
- Do all the work inside the measured command: do not move it to a process that runs before, after or outside it, and store no results on disk for a later run to read.
- There is no network, and nobody can answer a question.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, and the results are compared with the present code's on other inputs than the measure's.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
