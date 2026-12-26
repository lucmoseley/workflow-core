import os
import random
import re
import shutil
import sys
import tempfile
from pathlib import Path

from whole_cost import run

ROOT = Path(__file__).resolve().parent.parent
TEST = "test/drive-pointer.test.py"
DRIVER = "plugin/skills/design-round/scripts/drive-pointer.py"
PAGE = "test/fixtures/drivers/pointer.html"
TESTS = 51
WORDS = "Info Beds Late Room Hold Count Glide Night Tour Plan Desk River".split()


def varied(page, roll):

    def ink():
        return f"rgb({', '.join(str(roll.randint(0, 255)) for _ in range(3))})"

    for was in ("230, 230, 230", "60, 60, 60", "200, 100, 0", "0, 128, 0"):
        page = page.replace(f"rgb({was})", ink())
    for was in ("Info", "Late info", "Hold me", "Count", "Glide", "Under a veil"):
        page = page.replace(f">{was}<", f">{' '.join(roll.choices(WORDS, k=2))}<")
    return page.replace("height: 3000px", f"height: {roll.randint(2700, 3300)}px")


def one(seed):
    roll = random.Random(seed)
    with tempfile.TemporaryDirectory() as tmp:
        for part in ("test", "plugin"):
            shutil.copytree(ROOT / part, Path(tmp) / part, symlinks=True)
        page, driver = Path(tmp) / PAGE, Path(tmp) / DRIVER
        page.write_text(varied(page.read_text("utf-8"), roll), "utf-8")
        with driver.open("a", encoding="utf-8") as f:
            f.write(f"\n# {roll.getrandbits(64):x}\n")
        said, code, used = run([sys.executable, TEST], cwd=tmp)
    ran = re.findall(r"^Ran (\d+) tests? ", said, re.MULTILINE)
    if code != 0 or ran != [str(TESTS)]:
        sys.exit(f"the {TESTS} tests did not all run and pass:\n{said[-3000:]}")
    print(f"seed {seed}: cpu {used:.2f} s", flush=True)
    return used


first = int(os.environ.get("TRIAL_SEED") or random.SystemRandom().getrandbits(31))
times = int(os.environ.get("TRIAL_RUNS", 2))
print(f"FIGURE {min(one(first + i) for i in range(times)):.2f} CPU s")
