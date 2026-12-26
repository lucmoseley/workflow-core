import hashlib
import json
import pathlib
import sys

sys.path.insert(0, sys.argv[1])
import siblings

frames = siblings.load(sys.argv[1], "check-frames.py")
runner = siblings.load(sys.argv[1], "runner.py")
at = pathlib.Path(sys.argv[2]).resolve()
said = []
with runner.chromium(frames.HASH_ARGS) as browser:
    for name in ("first", "second", "first"):
        at.write_text(at.with_name(f"{name}.txt").read_text("utf-8"), "utf-8")
        load = frames.Load(at.as_uri(), {"width": 560, "height": 360}, 60000)
        prep = frames.read_timeline(browser, load, 1)
        times = frames.key_times(prep, None)
        context, page, again = frames.open_page(
            browser, load, 1, timeline=prep["timeline"]
        )
        shots = frames.seek_shots(page, times)
        context.close()
        context, page, _ = frames.open_page(browser, load, 1, timeline=prep["timeline"])
        frames.seek(page, times[1])
        alone = page.screenshot()
        frames.refuse_chain(page)
        context.close()
        said.append(
            {
                "page": name,
                "read_timeline": prep,
                "open_page": again,
                "key_times": [frames.ms(t) for t in times],
                "key_times of 40 and end": frames.key_times(prep, [40, "end"]),
                "still_note": frames.still_note(prep["end"]),
                "seek_shots": [hashlib.sha256(png).hexdigest() for _, png in shots],
                "seek": hashlib.sha256(alone).hexdigest(),
            }
        )
at.with_name("said.json").write_text(json.dumps(said), "utf-8")
