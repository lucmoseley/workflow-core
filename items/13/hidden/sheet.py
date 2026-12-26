import json
import re
import sys
from pathlib import Path

sys.path.insert(0, "/trial/items/13/give/trial")
import measure

MAY_MOVE = [n for n in measure.NAMES if n not in measure.FIXED]


def read(tree):
    return Path(tree, measure.SHEET).read_text(encoding="utf-8")


def answer(cases, failures):
    print(json.dumps({"pass": not failures, "cases": cases, "failures": failures}))


def blanked(css):
    colours = measure.palette(css)
    for name in measure.BUILT_ON:
        css = css.replace(measure.built_line(name, colours), f"--{name}: <built>;")
    return re.sub(
        rf"^(\s*--(?:{'|'.join(MAY_MOVE)}):\s*)#[0-9a-fA-F]{{6}};",
        r"\1<colour>;",
        css,
        flags=re.M,
    )
