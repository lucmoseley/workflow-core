"""Asks the picker in one tree every question of a list of cases, in one process, and keeps what it answers.

python3 asks.py <tree> start|version <cases, in> <answers, out>: "start" also writes each case's draws and works out the exact scores.
"""

import json
import os
import pickle
import sys
from pathlib import Path

os.environ["OPENBLAS_NUM_THREADS"] = os.environ["OMP_NUM_THREADS"] = "1"
TREE, ROLE, GIVEN, OUT = sys.argv[1:]
HERE = Path(__file__).resolve().parent
os.chdir(TREE)
sys.path[:0] = [f"{TREE}/scripts", str(HERE.parent / "give/trial"), str(HERE)]


def libraries():
    files = {
        m: getattr(x, "__file__", None) or "" for m, x in list(sys.modules.items())
    }
    return {m.partition(".")[0] for m, at in files.items() if "site-packages" in at}


OWN = libraries() | {"numpy"}
import tie_screen  # noqa: E402

handed = []
real_tie_set = tie_screen.tie_set


def tie_set(scored, *args, **kw):
    handed.append(
        [
            [name(k), float(bits), [float(x) for x in rest]]
            for k, (bits, rest) in scored.items()
        ]
    )
    return real_tie_set(scored, *args, **kw)


tie_screen.tie_set = tie_set
import made_up  # noqa: E402
import numpy as np  # noqa: E402
import picker  # noqa: E402
from calls import CALLS  # noqa: E402

np.seterr(all="ignore")


def name(key):
    return key if isinstance(key, str) else "|".join(key)


def plain(x):
    if isinstance(x, dict):
        return {name(k): plain(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [plain(v) for v in x]
    return x.item() if isinstance(x, np.generic) else x


def short(ask, got):
    return [[ch["id"], bits] for ch, bits in got] if ask == "challenges" else got


def looks(day):
    """Everything a caller passes, as values."""
    return repr(
        [
            [
                [k, v.tobytes() if isinstance(v, np.ndarray) else v]
                for k, v in par.items()
            ]
            for par in day.draws
        ]
        + [day.log, day.cands, day.prices, day.config]
    )


def main():
    cases = pickle.loads(Path(GIVEN).read_bytes())
    if ROLE == "start":
        from truth import truth
    out = []
    make_draw = made_up.draw
    for case in cases:
        made = []

        def draw(model, seed, chain, fix=None, made=made, case=case):
            if ROLE == "start":
                got = make_draw(model, seed, chain, fix)
                made.append(pickle.dumps(got))
                return got
            made.append(None)
            return pickle.loads(case["draws"][len(made) - 1])

        made_up.draw = draw
        scope = {"made_up": made_up, "np": np, "picker": picker}
        exec(f"day = {case['make']}", scope)
        day = scope["day"]
        day.first = ("breakfast-0",)
        answers = []
        for step in case["steps"]:
            if step not in CALLS:
                exec(step, scope)
                answers.append(None)
                continue
            if ROLE == "start":
                answers.append(truth(step, day))
                continue
            before = looks(day)
            handed.clear()
            try:
                got = plain(short(step, eval(CALLS[step], scope)))
                answers.append({"got": got, "handed": list(handed)})
            except Exception as err:  # noqa: BLE001
                answers.append({"raised": f"{type(err).__name__}: {err}"[:300]})
            answers[-1]["changed"] = looks(day) != before
        out.append(answers)
        if ROLE == "start":
            case["draws"] = made
    if ROLE == "start":
        Path(GIVEN).write_bytes(pickle.dumps(cases))
    Path(OUT).write_text(
        json.dumps({"answers": out, "libraries": sorted(libraries() - OWN)})
    )


if __name__ == "__main__":
    main()
