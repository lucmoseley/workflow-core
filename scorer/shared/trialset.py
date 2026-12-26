import os

SET = os.environ["TRIAL_SET"]
if SET not in ("repair", "score"):
    raise SystemExit(f"TRIAL_SET is {SET!r}, not repair or score")


def seed_of(n):
    return n + 0x40000000 if SET == "score" else n


def share(items):
    return [x for i, x in enumerate(items) if (i % 3 == 0) == (SET == "repair")]
