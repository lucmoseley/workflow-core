# Two colours of the palette are hard to tell apart

The colours of a website stand in `app/globals.css` as custom properties. Colours that mean different things appear side by side, some as small marks. The closest two of them are too alike.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
python3 trial/measure.py
```

The figure is the smallest colour distance (CIEDE2000, dE00) between two colours of different meaning. Higher is better. `--all` also prints every pair and every limit.

{{ASK}}

## Limits

- **Pairs.** All 52 pairs among these 11 colours count: `lagoon`, `lagoon-text`, `success`, `success-text`, `warning`, `warning-text`, `turquoise`, `control-edge`, `coral`, `amber`, `danger`. Three pairs of a colour and its own text colour do not count: `lagoon` with `lagoon-text`, `success` with `success-text`, `warning` with `warning-text`.
- **Movement.** Each colour may move at most 6 dE00 from its value at the start. `lagoon-text` and `ink` may not move at all.
- **Contrast on white, at least 3:1:** `lagoon`, `success`, `warning`, `control-edge`, `coral`, `danger`.
- **Contrast on `ink`, at least 3:1:** `lagoon`, `success`, `warning`, `turquoise`, `control-edge`, `coral`, `amber`.
- **Text contrast, at least 4.5:1:** `success-text` and `warning-text`, on white and on their own tint.
- `tint-success`, `tint-warning` and `badge-verified-border` are `success`, `warning` and `lagoon` with an alpha value. Give them the new red, green and blue values, and keep the alpha.
- Change only the values of these colours, as six-digit hex, in `app/globals.css`. Change nothing else in the file.
- Do not edit anything in `trial/`.
- There is no network, and nobody can answer a question.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, and every limit is checked again.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
