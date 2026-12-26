import collections
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
NOTE = Path("/tmp/note")
START = Path(os.environ.get("TRIAL_START", "/trial/start"))
WORK = Path(os.environ.get("TRIAL_WORK", "/trial/work"))
TARGET = Path(os.environ.get("TRIAL_TARGET", "/tmp/target"))
TEST = "test/drive-pointer.test.py"
DRIVER = "plugin/skills/design-round/scripts/drive-pointer.py"
PAGE = "test/fixtures/drivers/pointer.html"
TOLD = re.compile(r"^(?:FAIL|ERROR): (\w+) \((?:[\w.]*\.)?(\w+)\.\1\)", re.MULTILINE)
RAN = re.compile(r"^Ran (\d+) tests? ", re.MULTILINE)
HUNG_S = 400  # guess, #8587: over 4 times what all tests take one after another on a busy machine

Run = collections.namedtuple("Run", "code failed ran asserted waits said")


def driver():
    return (START / DRIVER).read_text(encoding="utf-8")


def page():
    return (START / PAGE).read_text(encoding="utf-8")


def set_up(tree, target=TARGET):
    shutil.rmtree(target, ignore_errors=True)
    for part in ("test", "plugin"):
        shutil.copytree(START / part, target / part, symlinks=True)
    shutil.copyfile(tree / TEST, target / TEST)
    NOTE.mkdir(exist_ok=True)
    shutil.copyfile(HERE / "note.py", NOTE / "sitecustomize.py")


WAITS = """

_settle_noted = settle


def settle(page):
    with open(__import__("os").environ["TRIAL_NOTES"], "a") as f:
        f.write(f'["waits", {QUIET_MS}, {SETTLE_CAP_MS}]\\n')
    return _settle_noted(page)
"""


def run(driver_text, page_text, *names, target=TARGET):
    (target / DRIVER).write_text(driver_text + WAITS, encoding="utf-8")
    (target / PAGE).write_text(page_text, encoding="utf-8")
    notes = target.parent / f"{target.name}-notes.jsonl"
    notes.write_text("")
    try:
        done = subprocess.run(
            [sys.executable, TEST, *names],
            cwd=target,
            capture_output=True,
            text=True,
            errors="replace",
            timeout=HUNG_S,
            env={
                **os.environ,
                "TRIAL_NOTES": str(notes),
                "PYTHONPATH": str(NOTE),
            },
        )
    except subprocess.TimeoutExpired:
        return Run(None, [], 0, {}, [], f"the run did not end in {HUNG_S} s")
    asserted, waits, ran = {}, set(), collections.Counter()
    for line in notes.read_text().splitlines():
        kind, *rest = json.loads(line)
        if kind == "waits":
            waits.add(tuple(rest))
        elif kind == "runs":
            ran[rest[0]] += 1
            asserted.setdefault(rest[0], [])
        else:
            asserted.setdefault(rest[0], []).append(" ".join(rest[1:]))
    told = RAN.findall(done.stderr)
    return Run(
        done.returncode,
        sorted({f"{c}.{t}" for t, c in TOLD.findall(done.stderr)}),
        int(told[-1]) if told else 0,
        asserted,
        sorted(waits),
        done.stderr[-1500:],
    )


def varied(text, roll):

    def ink():
        return f"rgb({', '.join(str(roll.randint(0, 255)) for _ in range(3))})"

    for was in ("230, 230, 230", "60, 60, 60", "200, 100, 0", "0, 128, 0"):
        text = text.replace(f"rgb({was})", ink())
    for was in ("Info", "Late info", "Hold me", "Count", "Glide"):
        word = "".join(roll.choices("abcdefghijklmnoprstu", k=roll.randint(3, 9)))
        text = text.replace(f">{was}<", f">{word.title()}<")
    return text.replace("height: 3000px", f"height: {roll.randint(2600, 3400)}px")


def differs(before, after):
    pairs = zip(before.splitlines(), after.splitlines(), strict=True)
    return "\n".join(b.strip()[:110] for a, b in pairs if a != b)


def answer(cases, failures):
    print(
        json.dumps(
            {
                "pass": not failures,
                "cases": cases,
                "failures": [f[:1490] for f in failures],
            }
        )
    )
