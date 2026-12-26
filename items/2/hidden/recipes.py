import json

POSTERIOR = "The sampler keeps drawing from exactly the same posterior"
OFTEN = "One sweep still makes every update it makes now, as often as now"
SLOWER = "Do not make the chain mix more slowly"
KEPT = "Keep the double precision, and the names and arguments that the other scripts and the tests use"

ALL = 14
FALL = 120  # measured, #8587: the start's largest fall in 10,900 walks is 15.4
START = """import copy, json, pickle, sys; sys.path[:0] = ["scripts", "tests"]
import numpy as np, suspect_model as sm; rng = np.random.default_rng
"""
CONFIG = """C = json.load(open("plan/suspects.json")); C["heavy_from_food"] = {{"days": {heavy}}}
"""
SOME = """C["suspects"] = [x for x in C["suspects"] if x["id"] in {ids}]
"""
LOG = """L = {log}
m = sm.Model(C, sm.Data(C, L))
"""
PAR = """par = m.draw_prior(rng({seed}))
"""
BEGIN = """m.draw_prior = lambda _: par; at = sm.Sampler(m, rng([{seed}, {chain}])).state()
"""
STEPS = """at["step"] = {{k: x * w for (k, x), w in zip(sorted(at["step"].items()), 2 ** rng([{seed}, 2]).uniform(0.5, 3, 99))}}
"""
RUN = """D = sm.run(m, at, sweeps={sweeps}, burn=0, thin=1)[0]"""


def of(world, *, every_suspect=False):
    every_suspect = every_suspect or len(world["ids"]) == ALL
    return (
        START
        + CONFIG.format(heavy=world["heavy_from_food"])
        + ("" if every_suspect else SOME.format(ids=world["ids"]))
        + LOG.format(log=json.dumps(world["log"], separators=(",", ":")))
    )


def a_walk(seed, sweeps):
    parts = (PAR, BEGIN, STEPS, RUN)
    return "".join(x.format(seed=seed, chain=3, sweeps=sweeps) for x in parts)
