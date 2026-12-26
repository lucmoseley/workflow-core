import json
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, "/trial/shared")
import runs
import suites
import telling
import trialset

KEPT = Path("/trial/reference/answers.json")
SEED = trialset.seed_of(2121)
COUNT = 20
FEWEST = 18  # guess, #8587
AT_ONCE = 3  # guess, #8587


def at(name):
    return Path("/tmp/cases") / name.replace(" ", "-")


def all_cases():
    return suites.cases(SEED, COUNT, lambda name: str(at(name) / "log"))


def over(cases, look):
    with ThreadPoolExecutor(AT_ONCE) as pool:
        return list(pool.map(look, cases))


def reference():
    runs.tools(runs.START)

    def look(case):
        first, second = (
            runs.of_start(lambda: runs.answers(runs.START, at(case["name"]), case))
            for _ in range(2)
        )
        return first, runs.differences(first, second)

    kept, cases = {}, all_cases()
    for case, (one, unsteady) in zip(cases, over(cases, look), strict=True):
        red = [sum("red-suite" in line for line in a["text"]) for a in one]
        print(
            f"{case['name']}: {red} red, {len(unsteady)} unsteady {list(unsteady.items())[:2]}"
        )
        if not unsteady:
            kept[case["name"]] = one
    if len(kept) < FEWEST:
        sys.exit(f"only {len(kept)} repositories give a steady answer")
    KEPT.write_text(json.dumps(kept))


def compare():
    runs.tools(runs.WORK)
    want = json.loads(KEPT.read_text())
    cases = [c for c in all_cases() if c["name"] in want]

    def look(case):
        name = case["name"]
        got = runs.wrong(want[name], lambda: runs.answers(runs.WORK, at(name), case))
        return got and telling.told(case, want[name], got)

    failures = [f for f in over(cases, look) if f]
    runs.answer(sum(len(c["steps"]) for c in cases), failures)


reference() if "--reference" in sys.argv else compare()
