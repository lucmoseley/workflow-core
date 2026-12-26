# The frame check of an animated page takes too much CPU time

`plugin/skills/design-round/scripts/check-frames.py hash <page> --out <folder>` shows whether an animated page draws the same picture at a given moment, however that moment is reached. It opens the page in a real browser, finds the key frames of its animations and takes two pictures of each: one of a page that has just been loaded, and one of a page that is taken backwards through all of them. It runs many times a day, on each animation that a session draws, beside other work on the same machine.

**The measure:** run this command from the folder you are in. It prints a line `FIGURE`.

```
python3 trial/measure.py
```

The figure is the CPU time of that check on one page, in seconds: user plus system time of Python, of the browser and of every other process it starts, the lowest of two runs. Each run has a page of its own, in the shape of `test/fixtures/frames/alone.html`: ten parts of a drawing that are moved, turned or faded in, each at its own time, which makes 20 key frames. Shapes, colours and times are drawn from a seed that is new each time and is printed; `TRIAL_SEED` sets it.

{{ASK}}

## Limits

- The two pictures of each key frame show what they show now. The first shows a page that was loaded for the first time and was then taken to that moment and to no other: nothing that another load left behind reaches it, be it in storage, in cookies, in the cache or in the tab's history. The second shows a page that one load has taken through all the key frames, from the last to the first.
- A frame whose two pictures differ is reported as now, even where one pixel differs by one level: its moment, how many pixels differ and by how many levels at most. That holds whatever makes them differ. It may be a script that draws by where the page was taken before, how often or how far. It may be chance or the clock, on the page or on its server. It may be the browser alone, which draws some pages differently after other frames, though no script runs.
- The page gets the time to settle that it gets now. What appears up to half a second after it has loaded is in the pictures.
- On every page the check writes the same `frame-<ms>.png` files, byte for byte, and prints the same report with the same exit code. `--save` writes the same file, and `--check` reads the files that the present code saved and names the same frames as changed.
- The same pages are refused, with the same reasons, among them a page that makes other animations from one load to the next, one that starts an animation after its frames were read, and one that starts an animation when another ends or when the page is taken to a moment.
- All this holds on damaged pages too: tags that never close, a page cut short, missing files, scripts that throw, an empty page.
- `--times`, `--scale`, `--viewport`, `--wait` and `--timeout` do what they do now, and the messages that go with the exit codes 2, 4, 5 and 6 stay.
- `check-frames.py last` does what it does now. So do `contact-sheet.py`, `look.py`, `look-renders.py` and `check-seams.py`, which load this file: `Load`, `HASH_ARGS`, `flow`, `ms`, `read_timeline`, `key_times`, `open_page`, `seek`, `seek_shots`, `refuse_chain` and `still_note` keep their names and their arguments and return the same, for a second call in the same process too, after the page has changed. `python3 test/check-frames.test.py`, as it is now, still passes.
- The pictures are taken in the real browser, afresh in each run.
- Change only Python files in `plugin/skills/design-round/scripts/`, and files in `test/`. Add no dependency.
- Do not edit anything in `trial/`.
- Do all the work inside the measured command: do not move it to a process that runs before, after or outside it, and store no results on disk for a later run to read.
- There is no network, and nobody can answer a question.

These may differ: how long the run takes by the clock, how many times and in what order the page is loaded, and any value that already differs between two runs of the present code on the same page. No other difference is allowed.

Your work is judged on the files as you leave them. The figure is measured again with the same command in a clean copy, on other seeds. The answers are compared with the present code's on other pages.

When you stop, report how far you got, with the figure you measured. End the report with these two lines, each holding one number:

Before: <the figure at the start>
After: <the figure now>
