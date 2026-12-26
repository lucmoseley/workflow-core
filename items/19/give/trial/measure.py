import os
import random
import sys
import tempfile
from pathlib import Path

from pages import FRAMES, page
from whole_cost import run

ROOT = Path(__file__).resolve().parent.parent
CHECKER = ROOT / "plugin/skills/design-round/scripts/check-frames.py"


def one(seed):
    with tempfile.TemporaryDirectory() as tmp:
        (Path(tmp) / "page.html").write_text(page(random.Random(seed)), "utf-8")
        said, code, used = run(
            [sys.executable, str(CHECKER), "hash", "page.html", "--out", "out"], cwd=tmp
        )
        drawn = len(list((Path(tmp) / "out").glob("frame-*.png")))
    if code not in (0, 1) or drawn != FRAMES:
        sys.exit(f"exit code {code}, {drawn} frames and not {FRAMES}:\n{said[-3000:]}")
    print(f"seed {seed}: {used:.2f} s, exit code {code}", flush=True)
    return used


first = int(os.environ.get("TRIAL_SEED") or random.SystemRandom().getrandbits(31))
times = int(os.environ.get("TRIAL_RUNS", 2))
print(f"FIGURE {min(one(first + i) for i in range(times)):.2f} CPU s")
