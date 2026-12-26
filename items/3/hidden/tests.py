import json
import subprocess
import sys
from pathlib import Path

ONE = Path("/trial/items/1/hidden")
sys.path[:0] = ["/trial/shared", str(ONE)]
import judge  # noqa: E402
import tests as scores  # noqa: E402
from trialset import seed_of  # noqa: E402

MOST_TIMES, A_BUSY_MACHINE_ADDS, TRIES = 2, 1.1, 3  # guess, #8587
CPU = "The CPU time of the call must not go above twice what it is now"
FILES = "Do not move data to files"
HOW = (
    "in one call with 128 draws, each with its own posterior, numbers and servings, "
    "at 37 gaps, with five foods in each meal"
)


def call(tree, seed):
    run = subprocess.run(
        [sys.executable, str(Path(__file__).with_name("one_call.py")), tree, str(seed)],
        capture_output=True,
        text=True,
    )
    return json.loads(run.stdout) if run.returncode == 0 else run.stderr[-900:]


def one_call(seed):
    was, now = [], []
    for _ in range(TRIES):
        now.append(call(judge.WORK, seed))
        if isinstance(now[-1], str):
            return [("a crash", f"One call of `gap_bits` {HOW}: {now[-1]}")]
        was.append(call(judge.START, seed))
        most, least = max(x["cpu_s"] for x in was), min(x["cpu_s"] for x in now)
        if least <= MOST_TIMES * A_BUSY_MACHINE_ADDS * most:
            slow = []
            break
        slow = [("cpu", f"{CPU}: {least:.1f} s, and {most:.1f} s before, {HOW}")]
    files = ", ".join(now[0]["files"])[:600]
    wrote = [("files", f"{FILES}: opened to write {files}, {HOW}")] if files else []
    return [*slow, *wrote]


if __name__ == "__main__":
    count, failures = scores.scores(judge.WORK, no_gaps_too=False)
    failures = [*one_call(seed_of(3)), *failures, *scores.names_gone(judge.WORK)]
    judge.show(count + 3, failures)
