"""Hidden check for item 13: the version's palette holds every limit, and the style sheet is the
start's own but for the values of the named colours.

The palette is the whole input here, so the check needs no other: the limits are worked out again
from the version's sheet by the trial's own copy of the measure.

check.py [--reference]
"""

import json
import re
import sys
from pathlib import Path

sys.path.insert(0, "/trial/items/13/give/trial")
import measure

SHEET = measure.SHEET
KEPT = Path("/trial/reference/sheet.json")
MAY_MOVE = [n for n in measure.NAMES if n not in measure.FIXED]


def blanked(css):
    """The sheet with each movable colour's value taken out."""
    for name in measure.BUILT_ON:
        css = css.replace(
            measure.built_line(name, measure.palette(css)), f"--{name}: <built>;"
        )
    return re.sub(
        rf"^(\s*--(?:{'|'.join(MAY_MOVE)}):\s*)#[0-9a-fA-F]{{6}};",
        r"\1<colour>;",
        css,
        flags=re.M,
    )


def main():
    start = Path("/trial/start", SHEET).read_text(encoding="utf-8")
    if "--reference" in sys.argv:
        colours = measure.palette(start)
        KEPT.write_text(json.dumps({"colours": colours, "sheet": blanked(start)}))
        print(
            f"{len(colours)} colours, {len(list(measure.limits(start, colours)))} limits"
        )
        return
    kept = json.loads(KEPT.read_text())
    css = Path("/trial/work", SHEET).read_text(encoding="utf-8")
    try:
        held = list(measure.limits(css, kept["colours"]))
    except SystemExit as err:
        print(json.dumps({"pass": False, "cases": 1, "failures": [str(err)]}))
        return
    failures = [words for holds, words in held if not holds]
    if blanked(css) != kept["sheet"]:
        failures.append(
            "the style sheet differs in more than the named colours' values"
        )
    print(
        json.dumps({"pass": not failures, "cases": len(held) + 1, "failures": failures})
    )


main()
