"""python3 check.py [--reference]: whole made-up mornings against exact scores. python3 check.py --limits: a test for each limit of task.md."""

import json
import pickle
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = ["/trial/shared", str(HERE)]
import cases as questions  # noqa: E402
from calls import CALLS  # noqa: E402
from judge import judge  # noqa: E402

KEPT = Path("/trial/reference/mornings.pkl")
HOW = (
    "To rebuild it, in the repository's folder, with OPENBLAS_NUM_THREADS=1: "
    "import sys; sys.path[:0] = ['trial', 'scripts']; import made_up, picker, numpy as np; "
)
MOST_CHARS, MOST_SHOWN, MOST_OF_A_LIMIT = 1450, 8, 2


def ask(tree, role, cases):
    with tempfile.TemporaryDirectory() as tmp:
        given, out = Path(tmp) / "cases.pkl", Path(tmp) / "answers.json"
        given.write_bytes(pickle.dumps(cases))
        run = subprocess.run(
            [sys.executable, str(HERE / "asks.py"), tree, role, str(given), str(out)],
            capture_output=True,
            text=True,
        )
        if run.returncode:
            return None, run.stderr[-1000:]
        return (pickle.loads(given.read_bytes()), json.loads(out.read_text())), ""


def true_answers(cases):
    got, err = ask("/trial/start", "start", cases)
    if got is None:
        sys.exit(err)
    return got[0], got[1]["answers"]


def tell(case, at, what, got, want):
    steps = [s for s in case["steps"][:at] if s not in CALLS]
    earlier = [s for s in case["steps"][:at] if s in CALLS]
    asked = f" Asked before it: {', '.join(earlier)}." if earlier else ""
    text = (
        f"{case['limit']}: {what} came out as {str(got)[:240]}, not {str(want)[:240]}.{asked} "
        f"{HOW}day = {case['make']}; day.first = ('breakfast-0',); {'; '.join(steps)}{'; ' if steps else ''}"
        f"{CALLS[case['steps'][at]]}"
    )
    return text[:MOST_CHARS]


def names_gone():
    run = subprocess.run(
        [sys.executable, str(HERE / "names.py"), "/trial/work"],
        capture_output=True,
        text=True,
    )
    gone = json.loads(run.stdout) if run.returncode == 0 else [run.stderr[-800:]]
    if not gone:
        return []
    return [
        f"The other scripts still find every name they use: missing are {'; '.join(gone)}"[
            :MOST_CHARS
        ]
    ]


def main():
    limits = "--limits" in sys.argv
    if limits:
        cases = [c for group in questions.limits().values() for c in group]
        cases, true = true_answers(cases)
    elif "--reference" in sys.argv:
        got = true_answers(questions.mornings())
        KEPT.write_bytes(pickle.dumps(got))
        print(f"{len(got[0])} mornings scored exactly")
        return
    else:
        cases, true = pickle.loads(KEPT.read_bytes())
    asked, err = ask("/trial/work", "version", cases)
    count, failures = 0, []
    if asked is None:
        failures.append(f"The picker does not load or run on a made-up morning: {err}")
    else:
        libraries = asked[1]["libraries"]
        if libraries:
            failures.append(f"No dependency is added: the picker loads {libraries}")
        for case, answers, wants in zip(cases, asked[1]["answers"], true, strict=True):
            of_case = []
            for at, want in enumerate(wants):
                if want is None:
                    continue
                count += 1
                off = judge(case["steps"][at], answers[at], want)
                of_case += [tell(case, at, *x) for x in off[:1]]
            failures += of_case[:MOST_OF_A_LIMIT]
    if limits:
        count += 1
        failures += names_gone()
    print(
        json.dumps(
            {
                "pass": not failures,
                "cases": count,
                "failures": failures[:MOST_SHOWN],
            }
        )
    )


main()
