import json
import os
from pathlib import Path

TOLD = json.loads(Path(__file__).with_name("told.json").read_text("utf-8"))
MOST_TOLD, MOST_CHARS, TRIES = (
    TOLD["failures"],
    TOLD["chars"],
    TOLD["tries"],
)  # guess, #8587

SET = os.environ["TRIAL_SET"]
if SET not in ("repair", "score"):
    raise SystemExit(f"TRIAL_SET is {SET!r}, not repair or score")


def seed_of(n):
    return n + 0x40000000 if SET == "score" else n


def share(items):
    return [x for i, x in enumerate(items) if (i % 3 == 0) == (SET == "repair")]
