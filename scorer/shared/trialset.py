"""Which of the two sets of inputs this check uses: "repair" is shown to a repairing agent, "score" never is."""

import os

SET = os.environ["TRIAL_SET"]
if SET not in ("repair", "score"):
    raise SystemExit(f"TRIAL_SET is {SET!r}, not repair or score")


def seed_of(n):
    """A seed that the other set never draws from."""
    return n + 0x40000000 if SET == "score" else n


def share(items):
    """This set's part of a hand-written list: every third entry for a repair, the others for the score."""
    return [x for i, x in enumerate(items) if (i % 3 == 0) == (SET == "repair")]
