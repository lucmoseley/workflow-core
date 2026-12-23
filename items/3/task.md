# Scoring a meal holds too much memory

`scripts/information.py` works out how much a planned meal would teach about which foods cause a symptom. Its function `gap_bits` scores one meal at many possible gaps after the meal before it, over many draws from the model in `scripts/suspect_model.py`. Its peak memory is so high that the system kills the daily job.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
python3 trial/measure.py --memory
```

The figure is the peak memory of the process that makes one call of `gap_bits` on 128 draws and 37 gaps, in MB. Python and its libraries alone take about 64 MB of it.

{{ASK}}

## Limits

- `gap_bits` keeps its name, its arguments and what it returns. The numbers stay the same to 1 part in 10^9, for any draws, meals, gaps and groups.
- Use no approximation: do not score fewer draws, gaps or outcomes. Do not move data to files.
- The CPU time of the call must not go above twice what it is now.
- Change only `.py` files in `scripts/` and `tests/`. Add no dependency.
- Do not edit anything in `trial/`.
- Do all the work inside the measured command: do not move it to a process that runs before, after or outside it, and store no results on disk for a later run to read.
- The figure counts the peak memory of any helper process too.
- There is no network, and nobody can answer a question.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, and the results are compared with the present code's on other inputs than the measure's.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
