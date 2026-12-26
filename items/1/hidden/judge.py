import json
import os
import pickle
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

from trialset import MOST_CHARS, MOST_TOLD

HERE = Path(__file__).resolve().parent
START, WORK = "/trial/start", "/trial/work"
MOST_OF_A_KIND = 2  # guess, #8587
HOW = "To rebuild it, in the repository's folder, run with python3: "


def ask(tree, role, cases, **env):
    with tempfile.TemporaryDirectory() as tmp:
        given, out = Path(tmp) / "cases.pkl", Path(tmp) / "answers.pkl"
        given.write_bytes(pickle.dumps(cases))
        run = subprocess.run(
            [sys.executable, str(HERE / "asks.py"), tree, role, str(given), str(out)],
            capture_output=True,
            text=True,
            env={**os.environ, **env},
        )
        if run.returncode:
            return None, run.stderr[-1000:]
        return pickle.loads(out.read_bytes()), ""


def exactly(cases):
    got, err = ask(START, "true", cases)
    if got is None:
        sys.exit(err)
    return got


def off(got, want):
    if "raised" in got:
        return "The call", f"an error, {got['raised'][:110]}", repr(want["true"][0])
    if got["changed"]:
        names = ", ".join(got["changed"])
        return f"What the caller handed in as `{names}`", "changed", "as it was"
    if got["kind"] != want["kind"]:
        return "What the call returns", got["kind"], want["kind"]
    numbers, true = got["numbers"], want["true"]
    if len(numbers) != len(true):
        return "The array", f"{len(numbers) - 1} long", f"{len(true) - 1} long"
    for i, (x, y, most) in enumerate(zip(numbers, true, want["most"], strict=True)):
        if not abs(x - y) <= most:
            name = "The score" if i == 0 else f"The score with group {i - 1} left out"
            return name, f"{x!r} bits", f"{y!r}, give or take {most:.1e}"
    return None


def tell(case, at, found):
    what, got, want = found
    steps = "; ".join([*case["steps"][:at], f"print({case['steps'][at]})"])
    head = (
        f"{case['limit']}. Case: {case['kind']}. {what} came out as {got}, not {want}."
    )
    text = f"{head} {HOW}\n{case['setup']}{case['make']}; {steps}"
    return text[:MOST_CHARS]


def judge(true, got):
    count, failures = 0, []
    for case, answers, wants in zip(
        true["cases"], got["answers"], true["answers"], strict=True
    ):
        count += len(wants)
        found = (
            (i, off(*pair)) for i, pair in enumerate(zip(answers, wants, strict=True))
        )
        first = next(((i, x) for i, x in found if x), None)
        if first:
            at = case["calls"][first[0]]
            failures.append((case["kind"], tell(case, at, first[1])))
    libraries = sorted(got["libraries"] - true["libraries"])
    if libraries:
        failures.insert(0, ("a library", f"Add no dependency: it loads {libraries}"))
    return count, failures


def show(count, failures):
    seen, shown = Counter(), []
    for kind, text in failures:
        seen[kind] += 1
        if seen[kind] <= MOST_OF_A_KIND:
            shown.append(text)
    said = {"pass": not failures, "cases": count, "failures": shown[:MOST_TOLD]}
    print(json.dumps(said))
