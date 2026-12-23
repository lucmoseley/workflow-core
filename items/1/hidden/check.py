"""Hidden check for items 1 and 3: every score within one part in a billion of the start code's, on
draws, meals, gaps and groups the agent never saw.

check.py [--reference]    --reference keeps the start code's own scores
"""

import json
import subprocess
import sys
from pathlib import Path

LIMIT = 1e-9
WANT = Path("/trial/reference/scores.json")


def scores(tree):
    here = Path(__file__).resolve().parent
    run = subprocess.run(
        [sys.executable, str(here / "scores.py"), tree], capture_output=True, text=True
    )
    if run.returncode:
        return None, run.stderr[-1500:]
    return json.loads(run.stdout.splitlines()[-1]), ""


def off_by(got, want):
    flat, true = ([bits, *rest] for bits, rest in (got, want))
    if len(flat) != len(true) or any(a != a for a in flat):
        return float("inf")
    return max(abs(a - b) for a, b in zip(flat, true, strict=True)) / max(
        1, *map(abs, true)
    )


def main():
    if "--reference" in sys.argv:
        want, err = scores("/trial/start")
        if want is None:
            sys.exit(err)
        WANT.write_text(json.dumps(want))
        print(f"{len(want)} scores, {min(w[0] for w in want.values()):.3g} bits and up")
        return
    want = json.loads(WANT.read_text())
    got, err = scores("/trial/work")
    if got is None:
        failures = [f"scoring crashed: {err}"]
    else:
        off = {
            name: off_by(got[name], w) if name in got else float("inf")
            for name, w in want.items()
        }
        failures = [
            f"{name}: off by {x:.2g} of its size"
            for name, x in off.items()
            if x > LIMIT
        ]
    print(json.dumps({"pass": not failures, "cases": len(want), "failures": failures}))


main()
