"""Hidden check for item 2, written to catch a small change of result.

States: the version draws states on three models, one of them the real log's, and the start code
scores each state afresh. The scores must agree, so a stale or rounded term fails.
Chains: the version's long chains must have the start code's means, mean squares, jumps and
adapted steps, so an update that is skipped, weakened or accepted by a changed rule fails.
A quantity that looks off is tested again on fresh seeds, so chance alone does not fail one.

check.py [--reference]    --reference keeps the start code's own chains
"""

import json
import math
import pickle
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
KEPT = Path("/trial/reference/chains.pkl")
SCORED = ("post", "marg", "pair", "ll", "assigned")
SAME = 1e-8
SWEEPS = 4000
CHAINS, REFERENCE_CHAINS = 16, 48
# Chance per quantity, two-sided: the first look, then fresh seeds in the same direction.
SUSPECT, SURE = 1e-3, 1e-3


def chains_py(tree, *args):
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "out.pkl"
        run = subprocess.run(
            [sys.executable, str(HERE / "chains.py"), tree, str(out), *map(str, args)],
            capture_output=True,
            text=True,
        )
        if run.returncode:
            raise RuntimeError(run.stderr[-1500:])
        return pickle.loads(out.read_bytes())


def furthest(a, b):
    a, b = np.asarray(a, float), np.asarray(b, float)
    if a.shape != b.shape or not np.array_equal(np.isfinite(a), np.isfinite(b)):
        return math.inf
    ok = np.isfinite(a)
    return float(np.max(np.abs(a - b)[ok] / np.maximum(1, np.abs(b[ok])), initial=0))


def state_failures():
    drawn = chains_py("/trial/work", "states")
    with tempfile.NamedTemporaryFile() as given:
        given.write(pickle.dumps(drawn))
        given.flush()
        true = chains_py("/trial/start", "rescore", given.name)
    cases, failures = 0, []
    for name, runs in drawn.items():
        for key in SCORED:
            off = max(
                furthest(a[key], b[key])
                for a, b in zip(runs["draws"], true[name], strict=True)
            )
            cases += 1
            if off > SAME:
                failures.append(
                    f"{name}: {key} is off by {off:.2g}, scored afresh by the start code"
                )
        cases += 1
        if any(
            furthest(a[k], b[k]) > 0
            for a, b in zip(runs["broken"], runs["unbroken"], strict=True)
            for k in b
        ):
            failures.append(f"{name}: a run stopped and carried on draws other states")
    return cases, failures


def tail(t, df):
    """The two-sided chance of a Student t this far out, by the trapezium rule."""
    x = np.linspace(abs(t), abs(t) + 400, 400_001)
    log_c = (
        math.lgamma((df + 1) / 2) - math.lgamma(df / 2) - 0.5 * math.log(df * math.pi)
    )
    y = np.exp(log_c - (df + 1) / 2 * np.log1p(x * x / df))
    return float(2 * ((y[1:] + y[:-1]) / 2).sum() * (x[1] - x[0]))


def welch(a, b):
    """Per quantity: the signed t of a's chain means against b's, and its chance."""
    va, vb = a.var(0, ddof=1) / len(a), b.var(0, ddof=1) / len(b)
    gap, v = a.mean(0) - b.mean(0), va + vb
    out = []
    for g, x, y, total in zip(gap, va, vb, v, strict=True):
        if total == 0:
            out.append((0.0, 1.0) if g == 0 else (math.copysign(99, g), 0.0))
            continue
        t = g / math.sqrt(total)
        out.append((t, tail(t, total**2 / (x**2 / (len(a) - 1) + y**2 / (len(b) - 1)))))
    return out


def chain_failures():
    names, reference = pickle.loads(KEPT.read_bytes())
    got_names, first = chains_py("/trial/work", "chains", 50_000, CHAINS, SWEEPS)
    if got_names != names:
        return len(names), ["the chains hold other quantities"]
    odd = {}
    for name, (t, p) in zip(names, welch(first, reference), strict=True):
        if p < SUSPECT:
            odd[name] = t
    if not odd:
        return len(names), []
    again = dict(
        zip(
            names,
            welch(
                chains_py("/trial/work", "chains", 90_000, CHAINS, SWEEPS)[1], reference
            ),
            strict=True,
        )
    )
    return len(names), [
        f"{name}: {t:+.1f} standard errors from the start code's, then {again[name][0]:+.1f} on fresh seeds"
        for name, t in odd.items()
        if again[name][1] < SURE and again[name][0] * t > 0
    ]


def main():
    if "--reference" in sys.argv:
        names, chains = chains_py("/trial/start", "chains", 0, REFERENCE_CHAINS, SWEEPS)
        KEPT.write_bytes(pickle.dumps((names, chains)))
        print(f"{len(names)} quantities over {len(chains)} chains of {SWEEPS} sweeps")
        return
    try:
        cases, failures = state_failures()
        if not failures:
            more, failures = chain_failures()
            cases += more
    except RuntimeError as err:
        cases, failures = 0, [f"the sampler crashed: {err}"]
    print(json.dumps({"pass": not failures, "cases": cases, "failures": failures}))


main()
