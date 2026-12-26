import json
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, "/trial/shared")
import pages
import runs
import trialset

KEPT = Path("/trial/reference/answers.json")
SEED = trialset.seed_of(2120)
AT_ONCE = 2  # guess, #8587: a browser takes some 500 MB
TWICE = 2
FEWEST = 12  # guess, #8587


def at(name):
    return Path("/tmp/pages") / name.replace(" ", "-").replace(".", "-")


def over(cases, look):
    with ThreadPoolExecutor(AT_ONCE) as pool:
        return list(pool.map(look, cases))


def reference():
    def look(case):
        name, steps, args = case
        for _ in range(TWICE):
            one, *more = (
                runs.answers(runs.START, at(name), steps, args)
                for _ in range(trialset.TRIES)
            )
            unsteady = [d for m in more for d in runs.differences(one, m)]
            if not unsteady:
                break
        return one, unsteady

    kept, cases = {}, pages.cases(SEED)
    for (name, *_), (one, unsteady) in zip(cases, over(cases, look), strict=True):
        print(
            f"{name}: exit {[a['code'] for a in one]}, {len(unsteady)} unsteady {unsteady[:3]}"
        )
        if not unsteady:
            kept[name] = one
    if len(kept) < FEWEST:
        sys.exit(f"only {len(kept)} pages give a steady answer")
    KEPT.write_text(json.dumps(kept))


def rebuilt(name, files):
    if "page.html" not in files:
        return "There was no page.html."
    text = files["page.html"]
    if name.startswith("a copy of "):
        was = name.removeprefix("a copy of ")
        lines = zip(pages.fixture(was).splitlines(), text.splitlines(), strict=True)
        text = "\n".join(b.strip() for a, b in lines if a != b)
        return f"page.html is test/fixtures/access/{was} with these lines in place of its own:\n{text}"
    if "look.css" in files:
        text += f"\nlook.css:\n{files['look.css']}"
    return f"page.html:\n{text}"


def told(case, wrong, got):
    name, steps, args = case
    where, (want, have) = next(iter(wrong.items()))
    parts = where.split("/", 2)
    step = int(parts[1]) if len(parts) > 1 else 0
    lines = [
        f"LIMIT: the same answers on every page. {name}: {len(wrong)} values differ, in each of {trialset.TRIES} runs. The first is {''.join(parts[2:])[:160]}",
        f"It is: {json.dumps(have)[:200]}",
        f"It should be: {json.dumps(want)[:200]}",
    ]
    if not got[step]["files"] and want:
        lines.append(f"It ended: {got[step][runs.UNCOMPARED][-250:]}")
    if step:
        lines.append(
            f"This was run {step + 1} in one folder, after look.css alone had changed."
        )
    lines.append(
        f"Command: python3 {runs.CHECKER} page.html --out out {' '.join(args)}".rstrip()
    )
    head = "\n".join(lines)
    return f"{head}\n{rebuilt(name, steps[step])}"[: trialset.MOST_CHARS]


def compare():
    want = json.loads(KEPT.read_text())
    cases = [c for c in pages.cases(SEED) if c[0] in want]

    def look(case):
        name, steps, args = case
        wrong = None
        for _ in range(trialset.TRIES):
            got = runs.answers(runs.WORK, at(name), steps, args)
            now = runs.differences(want[name], got)
            wrong = {k: v for k, v in now.items() if wrong is None or k in wrong}
            if not wrong:
                return None
        return told(case, wrong, got)

    failures = [f for f in over(cases, look) if f]
    runs.answer(sum(len(c[1]) for c in cases), failures)


reference() if "--reference" in sys.argv else compare()
