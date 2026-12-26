import os
import random
import resource
import subprocess
import sys
import tempfile
from pathlib import Path

from suites import SHAPES, repository

NODE_SIZES = [
    2800, 4300, 5500, 6900, 8200, 9500, 10400, 11300, 12200, 13400, 14500, 15600,
    16700, 18000, 19600, 21500, 23500, 25500, 27800, 30200, 33000, 36000, 40000, 44500,
    50000, 57000, 66000, 78000, 90000, 13000,
]  # fmt: skip
PYTHON_SIZES = [9000, 12000, 20000, 32000]
ONE_RED_OF_EACH = [
    [i for i in range(len(NODE_SIZES)) if SHAPES[i % len(SHAPES)] == shape]
    for shape in sorted(set(SHAPES))
]
REDS = len(ONE_RED_OF_EACH) + 1


def spent():
    used = resource.getrusage(resource.RUSAGE_CHILDREN)
    return used.ru_utime + used.ru_stime


def one(seed):
    roll = random.Random(seed)
    sizes = {
        "node": [round(s * roll.uniform(0.95, 1.05)) for s in NODE_SIZES],
        "python": [round(s * roll.uniform(0.95, 1.05)) for s in PYTHON_SIZES],
    }
    reds = {
        "node": [roll.choice(alike) for alike in ONE_RED_OF_EACH],
        "python": [roll.randrange(len(PYTHON_SIZES))],
    }
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "repository"
        owed = repository(root, roll, sizes, reds)
        before = spent()
        done = subprocess.run(
            ["node", "scripts/check-suites-green.js"],
            cwd=root,
            env={**os.environ, "CLAUDE_PROJECT_DIR": str(root)},
            capture_output=True,
            text=True,
        )
        used = spent() - before
    total = len(NODE_SIZES) + len(PYTHON_SIZES)
    owed += f"\n{REDS} red of {total} suite(s)"
    if done.returncode != 0 or not done.stdout.startswith(owed):
        sys.exit(
            f"exit code {done.returncode}\n{done.stderr[-2000:]}\nit said:\n"
            f"{done.stdout[:2000]}\nit should begin with:\n{owed}"
        )
    print(f"seed {seed}: cpu {used:.2f} s", flush=True)
    return used


first = int(os.environ.get("TRIAL_SEED") or random.SystemRandom().getrandbits(31))
times = int(os.environ.get("TRIAL_RUNS", 5))
print(f"FIGURE {min(one(first + i) for i in range(times)):.2f} CPU s")
