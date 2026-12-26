import json
import queue
import random
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, "/trial/shared")
import faults
import runs
import trialset

KEPT = Path("/trial/reference/seen.json")
ENOUGH = 2
AT_ONCE = 2  # guess, #8587: the start's file alone opens four browsers
START_RUNS = 5


def cases():
    roll = random.Random(trialset.seed_of(18))
    page, driver = runs.page(), runs.driver()
    out = []
    for group in faults.NO_TEST_FAILS_ON_TWO_OF_A_GROUP:
        names = roll.sample(group, len(group))
        text = faults.plant(driver, names)
        out.append((f"{len(names)} faults", names, runs.varied(page, roll), text))
    out.append(("no fault", [], runs.varied(page, roll), driver))
    return out


def named(names):
    return [faults.ONLY[n] for n in names if n in faults.ONLY]


def over(tree, look, *each):
    folders = queue.SimpleQueue()
    for i in range(AT_ONCE):
        folders.put(Path(f"/tmp/target-{i}"))
        runs.set_up(tree, Path(f"/tmp/target-{i}"))

    def one(*args):
        folder = folders.get()
        try:
            return look(folder, *args)
        finally:
            folders.put(folder)

    with ThreadPoolExecutor(AT_ONCE) as pool:
        return list(pool.map(one, *each))


def reference():
    def look(folder, case):
        title, names, page, text = case
        got = [
            runs.run(text, page, *named(names), target=folder)
            for _ in range(START_RUNS)
        ]
        everyone = sorted(set().union(*(g.asserted for g in got)))
        failed = [set(g.failed) for g in got]
        steady = [t for t in everyone if len({t in f for f in failed}) == 1]
        if not names and any(failed):
            sys.exit(f"the start fails without a fault: {got[0].said}")
        both = sorted(set.intersection(*failed))
        print(
            f"{title}: {len(both)} of {len(everyone)} tests fail, {len(everyone) - len(steady)} unsteady"
        )
        return {"steady": steady, "failed": both}

    KEPT.write_text(json.dumps(over(runs.START, look, cases())))


def wrong_in(got, want):
    failed = set(got.failed)
    out = {}
    for t in want["steady"]:
        if t not in got.asserted:
            out[t] = "did not run"
        elif (t in failed) != (t in want["failed"]):
            out[t] = "fails" if t in failed else "passes"
    code = 1 if want["failed"] else 0
    if len(want["steady"]) == len(got.asserted) and got.code != code:
        out["the run"] = f"ends with code {got.code}, not {code}"
    return out


def culprit(names, page, tests, beside):
    runs.set_up(runs.START, beside)
    for n in names:
        text = faults.plant(runs.driver(), [n])
        got = runs.run(text, page, *tests, target=beside)
        if set(tests) <= set(got.failed):
            return n, got.said
    return None, ""


def told(case, wrong, *, want, got, folder):
    _, names, page, _ = case
    first = next(iter(wrong))
    out = [
        f"LIMIT: the tests catch what they catch now. {len(wrong)} of {len(want['steady'])} differ, in each of {trialset.TRIES} runs of python3 {runs.TEST}:",
        *(f"{t} {how}"[:150] for t, how in list(wrong.items())[:3]),
    ]
    if wrong[first] == "passes":
        name, said = culprit(names, page, [first], Path(f"{folder}-beside"))
        alone = name and wrong_in(
            runs.run(faults.plant(runs.driver(), [name]), page, first, target=folder),
            {"steady": [first], "failed": [first]},
        )
        if alone:
            names = [name]
            out.append(f"With the start's test file {first} fails:\n{said[-450:]}")
    elif wrong[first] == "fails":
        out.append(f"With the start's test file it passes. Now:\n{got.said[-450:]}")
    if names:
        out.append(f"This was with {len(names)} edits to {runs.DRIVER}:")
        for n in names:
            find, put = faults.edit(n)
            out.append(f"- {n}:\n{find}\n  becomes\n{put}")
    else:
        out.append(
            f"The driver was unchanged. These lines of {runs.PAGE} were:\n{runs.differs(runs.page(), page)}"
        )
    return "\n".join(out)[: trialset.MOST_CHARS]


def compare():
    failures = []

    def look(folder, case, want):
        _, names, page, text = case
        if len(failures) >= ENOUGH:
            return 0
        wrong = None
        for _ in range(trialset.TRIES):
            got = runs.run(text, page, *named(names), target=folder)
            now = wrong_in(got, want)
            wrong = {t: h for t, h in now.items() if wrong is None or t in wrong}
            if not wrong:
                break
        if wrong:
            failures.append(told(case, wrong, want=want, got=got, folder=folder))
        return len(want["steady"])

    wants = json.loads(KEPT.read_text())
    count = sum(over(runs.WORK, look, cases(), wants))
    runs.answer(count, failures[:ENOUGH])


reference() if "--reference" in sys.argv else compare()
