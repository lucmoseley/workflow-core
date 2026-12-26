# Choosing the day's meals takes too much CPU time

`scripts/picker.py` chooses the breakfast and the second meal that would teach most about which foods cause a symptom. It scores every candidate over many draws from the model in `scripts/suspect_model.py`, and `scripts/tie_screen.py` says which scores the draws cannot tell apart. `scripts/suspects.py` runs it every morning, so its cost is paid daily.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
python3 trial/measure.py
```

The figure is the CPU time, in seconds, of one morning's calls: `dish_scores`, `no_garlic`, `todays_picks` and `challenge_order`, over 240 draws. The draws, dishes, log and gaps between meals are made up in `trial/made_up.py` from a fresh random seed at each run, which it prints. `TRIAL_SEED` sets the seed and `TRIAL_RUNS` the number of mornings averaged. Making the draws is not counted.

{{ASK}}

## Limits

- In `picker.py`, `dish_scores`, `no_garlic`, `order_scores`, `todays_picks` and `challenge_order` keep their names, their arguments and what they return. So do `batches`, `left_out`, `tie_set` and `break_tie` in `tie_screen.py`. Every other name that a script in `scripts/` reads from `picker.py`, `suspect_model.py` or `tie_screen.py` stays too. Everything else in the three files may change.
- Every score is right to 1 part in 10^9 or to 10^-12 bits, whichever is the wider. It is compared with the model's own formulas worked out in more precision, so a score nearer the truth than today's is no fault. A score near zero is mostly rounding error today, and may change within the 10^-12.
- That holds for any inputs the present code gives an answer for:
  - draws that each have their own chances of the trigger sets (`post`), as the sampler's do, draws that share them, and draws certain of one set;
  - one draw or many, in any number of chains;
  - meals that hold many suspects, few or none, and any amount of one, zero and next to zero included;
  - any gap between meals: shorter than the carry-over time, equal to it or longer, and inside the 6-hour window, at its end or beyond it;
  - any parameters in a draw, such as a chance `s` next to 0 or 1 and a threshold `thr` far out on either side, and any setting in `plan/suspects.json`, such as a very narrow or very wide onset spread.
- The picker still hands `tie_screen.tie_set` its scores as `{id: (score, scores with each batch of draws left out)}`, and those with a batch left out are right to the same limit. With fewer than 10 batches there are none.
- The picks, and which dishes are listed and in what order, stay the same. Only where two true scores are closer than the limit above allows may they swap, with the pick that follows from it by the present rules.
- An answer depends only on the values passed in that call. A caller may change a draw, a dish, the log or the settings in place and ask again, or ask with another model, and must get the answer for the new values.
- The calls leave their arguments as they were.
- Use no approximation: do not score fewer draws, gaps, outcomes or candidates.
- Change only `.py` files in `scripts/` and `tests/`. Add no dependency.
- Do not edit anything in `trial/`.
- Do all the work inside the measured calls: do not move it to a process that runs before, after or outside them, nor into making the model or the draws, and store no results on disk for a later run to read.
- The figure counts the CPU time of any helper process too.
- There is no network, and nobody can answer a question.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, and the answers are checked on other inputs than the measure's.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
