"""Runs the sampler of the tree named on the command line on made-up logs and pickles what it drew.

chains.py <tree> <out> states            draws, with the state each was scored at
chains.py <tree> <out> rescore <draws>   the start code's own scores of those states
chains.py <tree> <out> chains <seed> <chains> <sweeps>
"""

import json
import os
import pickle
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

os.environ["OPENBLAS_NUM_THREADS"] = os.environ["OMP_NUM_THREADS"] = "1"
ROOT, OUT, WHAT = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
os.chdir(ROOT)
sys.path[:0] = [str(ROOT / "scripts"), str(ROOT / "tests")]
import numpy as np  # noqa: E402
import suspect_model as sm  # noqa: E402

FULL = json.loads(Path("plan/suspects.json").read_text(encoding="utf-8"))
GLOBALS = ("bg", "am", "clock", "s", "g0", "g1", "h", "h0", "load", "ksd")


def dish(name, has):
    return {
        "name": f"{name} (Cafe Q)",
        "cafe": "Cafe Q",
        "source": "recipe",
        "has": has,
    }


DISHES = {
    "pie": dish("Pie", {"fructose": [0.7, 1, 3]}),
    "stew": dish("Stew", {"onion": [1, 2, 3], "garlic": [0.5, 1, 2]}),
    "tea": dish("Tea", {"lactose": [1, 1, 3]}),
    "loaf": dish("Loaf", {"wheat": [1, 2, 4], "garlic": [0.3, 1, 1]}),
    "plain": dish("Plain", {}),
    "seen once": dish("Seen once", {"onion": [0.4, 1, 3], "lactose": [0.6, 2, 2]}),
    "never eaten": dish("Never eaten", {"wheat": [0.5, 1, 3]}),
}


def day(on, meals, gas=(), watched=("07:00", "22:30")):
    return {
        "id": on,
        "date": on,
        "watched": list(watched),
        "meals": [list(m) for m in meals],
        "gas": [list(g) for g in gas],
    }


DAYS = [
    day("2026-10-01", [("08:30", "pie"), ("13:00", "stew")], [("16:20", "gas")]),
    day("2026-10-02", [("09:00", "plain"), ("10:30", "tea"), ("18:00", "loaf")]),
    day(
        "2026-10-03",
        [("12:00", "stew"), ("13:30", "seen once")],
        [("15:05", "heavy gas"), ("19:40", "mild gas")],
    ),
    day("2026-10-04", [("08:00", "tea"), ("14:00", "pie")]),
    day(
        "2026-10-05",
        [("09:45", "loaf"), ("16:00", "stew")],
        [("20:10", "gas")],
        ("08:00", "23:00"),
    ),
    day("2026-10-06", [("11:00", "plain")], [("12:30", "mild gas")]),
]


def small(ids=("onion", "garlic", "wheat", "lactose", "fructose"), days=DAYS):
    config = {**FULL, "suspects": [s for s in FULL["suspects"] if s["id"] in ids]}
    return sm.Model(config, sm.Data(config, {"dishes": DISHES, "days": days}))


def whole():
    import day_snapshot as ds

    return sm.load_inputs(ds.CONFIG, ds.MEALS, ds.ZONES)[2]


MODELS = {
    "small": small,
    "whole": whole,
    "all suspects": lambda: small([s["id"] for s in FULL["suspects"]]),
}
STATES = {"small": 60, "all suspects": 10, "whole": 8}


def rescored(model, par):
    s = sm.Sampler(model, np.random.default_rng(0))
    s.par = {k: (v.copy() if isinstance(v, np.ndarray) else v) for k, v in par.items()}
    s.serv = model.servings(s.par["z"])
    s.cache = s._cache_for(s.par)
    return s.draw()


def states():
    out = {}
    for name, n in STATES.items():
        model = MODELS[name]()
        s = sm.Sampler(model, np.random.default_rng(411))
        got = []
        for _ in range(n):
            s.sweep()
            got.append(s.draw())
        # a run stopped and carried on must draw what an unbroken one draws
        a, at = sm.run(model, np.random.default_rng(5), sweeps=6, burn=0, thin=1)
        b, _ = sm.run(model, pickle.loads(pickle.dumps(at)), sweeps=6, burn=0, thin=1)
        whole_run, _ = sm.run(
            model, np.random.default_rng(5), sweeps=12, burn=0, thin=1
        )
        out[name] = {"draws": got, "broken": a + b, "unbroken": whole_run}
    return out


def one_chain(job):
    seed, sweeps = job
    model = small()
    rng = np.random.default_rng([8483, seed])
    built = sm.Sampler(model, np.random.default_rng(0)).step
    _, at = sm.run(model, rng, sweeps=1, burn=1000, thin=1)
    steps = np.concatenate([np.log(np.atleast_1d(at["step"][k])) for k in built])
    # the step sizes as built from here on, so a jump means the same thing in every version
    s = sm.Sampler.resume(model, {**at, "step": built})
    rows = []
    for _ in range(sweeps):
        s.sweep()
        p = s.par
        on = np.asarray(p["trig"], float)
        rows.append(
            np.r_[
                [float(p[g]) for g in GLOBALS],
                p["mu"],
                p["thr"],
                on,
                np.asarray(p["z"], float),
                on * p["mu"],
                on * p["thr"],
            ]
        )
    x = np.array(rows)
    jumps = np.diff(x, axis=0) ** 2
    return np.r_[x.mean(0), (x**2).mean(0), jumps.mean(0), steps]


def names():
    model = small()
    d = model.d
    drawn = [
        *GLOBALS,
        *(f"{w} {i}" for w in ("onset", "threshold", "chance") for i in d.ids),
        *(f"dose of {i} in {dish}" for dish, s, *_ in d.latents for i in [d.ids[s]]),
        *(f"{w} {i} when on" for w in ("onset", "threshold") for i in d.ids),
    ]
    step = sm.Sampler(model, np.random.default_rng(0)).step
    return [
        *(f"{what} of {n}" for what in ("mean", "mean square", "jump") for n in drawn),
        *(
            f"adapted step of {k} {i}"
            for k, v in step.items()
            for i in range(np.size(v))
        ),
    ]


if WHAT == "states":
    done = states()
elif WHAT == "rescore":
    given = pickle.loads(Path(sys.argv[4]).read_bytes())
    done = {}
    for name, runs in given.items():
        model = MODELS[name]()
        done[name] = [rescored(model, d) for d in runs["draws"]]
else:
    seed, chains, sweeps = map(int, sys.argv[4:7])
    with ProcessPoolExecutor(3) as pool:
        got = list(pool.map(one_chain, [(seed + c, sweeps) for c in range(chains)]))
    done = (names(), np.array(got))
Path(OUT).write_bytes(pickle.dumps(done))
