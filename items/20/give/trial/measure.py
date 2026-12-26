import os
import random
import re
import sys
import tempfile
from pathlib import Path

from whole_cost import run

ROOT = Path(__file__).resolve().parent.parent
CHECKER = ROOT / "plugin/skills/design-round/scripts/check-access.py"
PAGES = ("contrast", "loop")
WORDS = "beds tide river lamp stone north quiet linen window garden stairs".split()


def varied(page, roll):

    def colour(m):
        h = m[1] if len(m[1]) == 6 else "".join(c * 2 for c in m[1])
        parts = [int(h[i : i + 2], 16) for i in (0, 2, 4)]
        return "#" + "".join(
            f"{min(255, max(0, c + roll.randint(-12, 12))):02x}" for c in parts
        )

    def words(m):
        return f"{m[1]}{' '.join(roll.choices(WORDS, k=len(m[2].split())))}<"

    page = re.sub(r"#([0-9a-f]{6}|[0-9a-f]{3})\b", colour, page)
    return re.sub(r"(<(?:p|h1)[^>]*>)([^<]+)<", words, page)


def one(seed):
    roll, total = random.Random(seed), 0
    for name in PAGES:
        page = (ROOT / f"test/fixtures/access/{name}.html").read_text("utf-8")
        with tempfile.TemporaryDirectory() as tmp:
            (Path(tmp) / "page.html").write_text(varied(page, roll), "utf-8")
            said, code, used = run(
                [sys.executable, str(CHECKER), "page.html", "--out", "out"], cwd=tmp
            )
            if code != 1 or not (Path(tmp) / "out/access.json").exists():
                sys.exit(f"{name}: exit code {code}, not 1:\n{said[-3000:]}")
        print(f"seed {seed}: {name} {used:.2f} s", flush=True)
        total += used
    return total


first = int(os.environ.get("TRIAL_SEED") or random.SystemRandom().getrandbits(31))
times = int(os.environ.get("TRIAL_RUNS", 2))
print(f"FIGURE {min(one(first + i) for i in range(times)):.2f} CPU s")
