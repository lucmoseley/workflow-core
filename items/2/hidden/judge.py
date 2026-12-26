import json
import os
import pickle
import subprocess
import sys
import tempfile
from collections import Counter
from pathlib import Path

import numpy as np
from trialset import MOST_CHARS, MOST_TOLD

HERE = Path(__file__).resolve().parent
START, WORK = "/trial/start", "/trial/work"
MOST_OF_A_KIND = 2  # guess, #8587
SINGLE_PRECISION_IS_OFF, THE_START_ITSELF_IS_OFF = 1e-7, 1e-11  # guess, #8587
SAME = (SINGLE_PRECISION_IS_OFF * THE_START_ITSELF_IS_OFF) ** 0.5
HOW = "To rebuild it, in the repository's folder, run with python3:\n"
ONE_THREAD = {"OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1"}


def run(program, tree, *said, given=None, **env):
    with tempfile.TemporaryDirectory() as tmp:
        put, out = Path(tmp) / "given.pkl", Path(tmp) / "out.pkl"
        put.write_bytes(pickle.dumps(given))
        done = subprocess.run(
            [
                sys.executable,
                "-P",
                str(HERE / program),
                tree,
                *said,
                str(put),
                str(out),
            ],
            capture_output=True,
            text=True,
            cwd=tree,
            env={**os.environ, **ONE_THREAD, **env},
        )
        if done.returncode < 0:
            sys.exit(f"{program} on {tree} was stopped by signal {-done.returncode}")
        if done.returncode:
            return None, f"exit code {done.returncode}. {done.stderr[-1000:]}"
        return pickle.loads(out.read_bytes()), ""


def by_the_start(program, *said, **more):
    got, err = run(program, START, *said, **more)
    if err:
        sys.exit(err)
    return got


def off(got, want):
    x, y = np.asarray(got), np.asarray(want)
    if x.shape != y.shape or y.dtype.kind not in "fiu":
        same = x.shape == y.shape and np.array_equal(x, y)
        return None if same else ("", str(x)[:120], str(y)[:120])
    x, y = x.astype(float), y.astype(float)
    near = (x == y) | (np.abs(x - y) <= SAME * np.maximum(1, np.abs(y)))
    if near.all():
        return None
    apart = np.where(near, -1.0, np.nan_to_num(np.abs(x - y), nan=np.inf))
    at = np.unravel_index(np.argmax(apart), y.shape)
    return "".join(f"[{i}]" for i in at), repr(float(x[at])), repr(float(y[at]))


def tell(case, wrong, ends=""):
    code = f"{case['setup']}{case['steps']}{ends}"
    return f"{case['limit']}. Case: {case['kind']}. {wrong} {HOW}{code}"


def first_wrong(case, got, want):
    if len(got["D"]) != len(want):
        return tell(case, f"It gave {len(got['D'])} draws, not {len(want)}.")
    for j, (d, e) in enumerate(zip(got["D"], want, strict=True)):
        for k in e:
            wrong = off(d[k], e[k]) if k in d else ("", "missing", "there")
            if wrong:
                where, x, y = wrong
                of = f"D[{j}][{k!r}]"
                whose = (
                    ", which the code you began with gives for the same state"
                    if case["true"] and not isinstance(e[k], (bool, list))
                    else ""
                )
                more = "" if case["true"] else f", E[{j}][{k!r}]{where}"
                return tell(
                    case,
                    f"{of}{where} is {x}, not {y}{whose}.",
                    f"\nprint({of}{where}{more})",
                )
    return None


def show(count, failures):
    seen, shown = Counter(), []
    for kind, text in failures:
        seen[kind] += 1
        if seen[kind] <= MOST_OF_A_KIND:
            shown.append(text[:MOST_CHARS])
    said = {"pass": not failures, "cases": count, "failures": shown[:MOST_TOLD]}
    print(json.dumps(said))
