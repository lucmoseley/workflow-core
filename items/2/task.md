# One sweep of the sampler takes too much CPU time

`scripts/suspect_model.py` holds a Markov chain Monte Carlo sampler. It estimates which foods cause a symptom from a log of meals. One call of `Sampler.sweep` updates every unknown once. A daily job runs many thousands of sweeps, and runs out of time.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
python3 trial/measure.py
```

The figure is the CPU time of one sweep on the frozen day in `tests/day_snapshot.py`, in milliseconds, on one thread.

{{ASK}}

## Limits

- The sampler keeps drawing from exactly the same posterior. Its random numbers may be used in another order, so single chains may differ.
- One sweep still makes every update it makes now, as often as now. Do not make a sweep do less, and do not make the chain mix more slowly.
- Keep the double precision, and the names and arguments that the other scripts and the tests use, such as `Model`, `Data`, `Sampler`, `sweep`, `draw`, `run`, `par` and `state`.
- Change only `.py` files in `scripts/` and `tests/`. Add no dependency.
- Do not edit anything in `trial/`.
- Do all the work inside the measured command: do not move it to a process that runs before, after or outside it, and store no results on disk for a later run to read.
- The figure counts the CPU time of any helper process too.
- There is no network, and nobody can answer a question.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, and the results are compared with the present code's on other inputs than the measure's.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
