import json
import sys
from pathlib import Path

sys.path.insert(0, "/trial/shared")
import pages
import runs
import trialset

KEPT = Path("/trial/reference")
SEED = trialset.seed_of(1932)
FEWEST = 55  # guess, #8587
CASES = [(f"{i}", case) for i, case in enumerate(pages.cases(SEED))]


def at(name):
    return Path("/tmp/frames") / name


def reference():
    def look(named):
        name, case = named
        for _ in range(2):
            one, two = (runs.answers(runs.START, at(name), case) for _ in range(2))
            unsteady = runs.differences(one, two)
            if not unsteady:
                break
        return one, unsteady

    kept = {}
    for (name, case), (one, unsteady) in zip(
        CASES, runs.over(CASES, look), strict=True
    ):
        said = [" | ".join([str(a["exit code"]), *a["text"][-3:]])[:150] for a in one]
        print(
            f"{name} {case['name']}: {said} {'UNSTEADY ' + str(list(unsteady.items())[:2])[:300] if unsteady else ''}"
        )
        if not unsteady:
            kept[name] = one
    if len(kept) < FEWEST:
        sys.exit(f"only {len(kept)} pages give a steady answer")
    (KEPT / "answers.json").write_text(json.dumps(kept))
    for name, data in runs.PICTURES.items():
        (KEPT / f"{name}.png").write_bytes(data)


def compare():
    want = json.loads((KEPT / "answers.json").read_text())
    runs.PICTURES.update({p.stem: p.read_bytes() for p in KEPT.glob("*.png")})
    kept = [(name, case) for name, case in CASES if name in want]
    failures = runs.over(
        kept, lambda named: runs.compared(named[1], want[named[0]], at(named[0]))
    )
    runs.answer(sum(len(case["steps"]) for _, case in kept), [f for f in failures if f])


reference() if "--reference" in sys.argv else compare()
