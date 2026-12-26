import json

import numpy as np
import suspect_model as sm
import worlds
from recipes import CONFIG, FALL, KEPT, OFTEN, POSTERIOR, SLOWER, START, of
from trialset import SET, seed_of

FROZEN_DAY = """import day_snapshot as ds; m = sm.load_inputs(ds.CONFIG, ds.MEALS, ds.ZONES)[2]
"""
BEGIN = """P = m.draw_prior; m.draw_prior = lambda r: {{**P(r), **{at}}}
"""
LATER = """N = copy.deepcopy(L)
for d in N["days"]: d["meals"] = [[f"{t[:3]}{int(t[3:]) + 7:02d}", x] for t, x in d["meals"]]
"""
QUIET = """for d in L["days"]: d["gas"] = []
m = sm.Model(C, sm.Data(C, L))
"""
LONG = """C["suspects"] = C["suspects"][:4]; a, b, c, d = (x["id"] for x in C["suspects"])
G = [[f"{{t}}:00", x, f"{{t}}:20"] for t, x in zip(("09", 10, 11, 12), {gas})]
L = {{"dishes": {{"a": {{"name": "a", "has": {{a: [0.7, {least}, 4], b: [1.0, 2, 4]}}}}, "b": {{"name": "b", "has": {{c: [0.7, 1, 4], d: [1.0, 2, 4]}}}}}}, "days": [
  {{"id": t, "date": t, "watched": ["08:00", "13:00"], "meals": [["08:30", "a"], ["10:45", "b"]], "gas": G}}
  for t in (str(np.datetime64("2026-01-01") + k) for k in range({days}))]}}
m = sm.Model(C, sm.Data(C, L))
"""
ONLY_FOOD = """C["suspects"] = [x for x in C["suspects"] if x["id"] in {ids}]
L = {{"dishes": {{x: {{"name": x, "has": dict.fromkeys({ids}, [0.4, 1, 4])}} for x in "abcdefgh"}}, "days": [
  {{"id": t, "date": t, "watched": ["08:00", "14:00"], "meals": [["{meal}", x]], "gas": [["{gas}", "heavy gas", "11:50"]]}}
  for t, x in zip(C["heavy_from_food"]["days"], "abcdefgh")]}}
m = sm.Model(C, sm.Data(C, L))
"""
DRAWS = """draws = sm.run(m, rng({seed}), sweeps=4, burn=0, thin=1)[0]
"""
STATES = """{name} = [{{"slot_scores": m.slot_scores(d), "log_prior": m.log_prior(d), "servings": m.servings(d["z"])}} for d in draws]"""
GAP = """import information as i; a, b = ([m.dish_servings(x, d["z"]) for d in draws] for x in {dishes})
{name} = [dict(zip(("bits", "left out"), i.gap_bits(m, draws, spread=[(1.5, 0.6), (7, 0.4)], first=a, meals=b, groups=[[0, 1], [2, 3]])))]"""
SWEEPS = """s = sm.Sampler(m, rng({seed})); D = []
for _ in range({n}): s.sweep(); D.append(s.draw())"""
SCORED = "E = [scored(m, d) for d in D]"
FALLS = """D = sum((sm.run(m, rng({seed} + k), sweeps={sweeps}, burn=0, thin=1)[0] for k in range({chains})), [])
F = [j for j in range(1, len(D)) if j % {sweeps} and not D[j - 1]["ll"] - D[j]["ll"] < {fall}]
D.append({{"every j where the log-likelihood fell by {fall}": F}})"""
SELDOM = f"an exact sweep never lowers the log-likelihood by {FALL}; the start's largest fall in 10,900 walks is 15"
NEVER = f"""E = [*(scored(m, d) for d in D[:-1]), {{"every j where the log-likelihood fell by {FALL}": []}}]"""
OWN = "the scores in a draw are those of its own state"
ENDS = {
    "repair": (
        '{"ksd": 0.002, "mu": np.linspace(-1, 2.6, 14), "trig": np.ones(14)}',
        '{"am": 14.0, "clock": -0.6, "s": 0.99, "g1": 0.995, "h": 0.004, "bg": 0.49, "ksd": 3.1}',
    ),
    "score": (
        '{"ksd": 0.0015, "mu": np.linspace(2.4, -0.8, 14), "trig": np.ones(14)}',
        '{"am": 0.2, "clock": 0.7, "s": 0.985, "g1": 0.003, "h": 0.996, "bg": 0.001, "ksd": 2.7}',
    ),
}
LONG_LOG = {
    "repair": {"days": 110, "least": 1, "gas": ("gas", "heavy gas", "mild gas", "gas")},
    "score": {"days": 105, "least": 2, "gas": ("mild gas", "gas", "gas", "heavy gas")},
}
HEAVY_FROM_FOOD = {
    "repair": {"ids": ["onion", "beer_residue"], "meal": "09:00", "gas": "10:30"},
    "score": {"ids": ["garlic", "carbonation"], "meal": "09:20", "gas": "11:10"},
}
EIGHT_DAYS = [f"2026-01-0{k}" for k in range(1, 9)]
MOST_LOG_CHARS = 600  # guess, #8587


def later(log):
    return {
        **log,
        "days": [
            {**d, "meals": [[f"{t[:3]}{int(t[3:]) + 7:02d}", x] for t, x in d["meals"]]}
            for d in log["days"]
        ],
    }


def telling(world, *, known):
    log = world["log"]
    days, dishes = log["days"], log["dishes"].values()
    doses = [has for x in dishes for has in x["has"].values()]
    settled = all(share == 1 and low == high for share, low, high in doses)
    if (
        len(world["ids"]) < 2
        or not (settled if known else sum(has[2] > has[1] for has in doses) > 1)
        or world["heavy_from_food"]
        or len(json.dumps(log)) > MOST_LOG_CHARS
        or any(set(d) > {"id", "date", "watched", "meals", "gas"} for d in days)
        or any(int(t[3:]) > 52 for d in days for t, _ in d["meals"])
        or sum(len(d["gas"]) for d in days) < 2
    ):
        return False
    try:
        data = sm.Data(worlds.config_of(world), later(log))
        return bool(data.B) and (not known or bool(data.load_mask.any()))
    except sm.InputError:
        return False


def small(first, wanted, *, known=False):
    kept, seed = [], first
    while len(kept) < wanted:
        world = worlds.drawn(seed)
        if world and telling(world, known=known):
            kept.append(world)
        seed += 1
    return kept


def only_its_meal_times_tell(world, seed):
    logs = world["log"], later(world["log"])
    one, two = (worlds.model_of({**world, "log": log}) for log in logs)
    par = one.draw_prior(np.random.default_rng(seed))
    terms = [m.all_trig_terms(par, m.servings(par["z"])) for m in (one, two)]
    return one.d.B == two.d.B and np.abs(terms[0] - terms[1]).max() > 1e-3


def case(limit, kind, setup, steps, *, true=None):
    return {"limit": limit, "kind": kind, "setup": setup, "steps": steps, "true": true}


def named():
    seed = seed_of(1000)
    a, b, c, d = small(seed, 4)
    [e] = small(seed, 1, known=True)
    twin = next(w for w in (a, b, c, d) if only_its_meal_times_tell(w, seed))
    dishes = sorted(e["log"]["dishes"])
    pair = [dishes[0], dishes[-1]]
    narrow, ends = ENDS[SET]
    at = f"rng({seed})"
    many, few = SWEEPS.format(seed=seed, n=8), SWEEPS.format(seed=seed, n=3)
    return [
        case(POSTERIOR, OWN, of(a), many, true=SCORED),
        case(
            POSTERIOR,
            f"{OWN}, with every suspect",
            of(b, every_suspect=True),
            many,
            true=SCORED,
        ),
        case(
            POSTERIOR,
            f"{OWN}, on the measured day",
            START + FROZEN_DAY,
            few,
            true=SCORED,
        ),
        case(
            POSTERIOR,
            f"{OWN}, with another log's in the same process",
            of(twin) + LATER,
            f"""D = []
for log in (L, N, L):
    s = sm.Sampler(sm.Model(C, sm.Data(C, log)), {at})
    for _ in range(3): s.sweep(); D.append(s.draw())""",
            true="E = [scored(sm.Model(C, sm.Data(C, (L, N, L)[j // 3])), d) for j, d in enumerate(D)]",
        ),
        case(
            POSTERIOR,
            f"{OWN}, where the spread of onset times is very narrow, as a proposal can be in a long run",
            of(c, every_suspect=True) + BEGIN.format(at=narrow),
            f"""at = sm.Sampler(m, {at}).state(); at["step"] = {{**at["step"], "ksd": 0.0005}}
D = sm.run(m, at, sweeps=5, burn=0, thin=1)[0]""",
            true=SCORED,
        ),
        case(
            POSTERIOR,
            f"{OWN}, begun near the ends of the ranges",
            of(d) + BEGIN.format(at=ends),
            few,
            true=SCORED,
        ),
        case(
            POSTERIOR,
            f"{OWN}, where every dose is known and the steps are wide",
            of(e),
            f"""at = sm.Sampler(m, {at}).state(); at["step"] = {{k: 5 * x for k, x in at["step"].items()}}
D = sm.run(m, at, sweeps=60, burn=0, thin=1)[0]""",
            true=SCORED,
        ),
        case(
            POSTERIOR,
            f"{OWN}, with no gas at all",
            of(a) + QUIET,
            many,
            true=SCORED,
        ),
        case(
            POSTERIOR,
            f"a log of {LONG_LOG[SET]['days']} days begun far from its posterior; {SELDOM}",
            START
            + CONFIG.format(heavy=[])
            + LONG.format(**LONG_LOG[SET])
            + BEGIN.format(
                at='{"s": 0.9999, "thr": np.full(4, 1.51), "trig": np.ones(4)}'
            ),
            FALLS.format(seed=seed, sweeps=10, chains=3, fall=FALL),
            true=NEVER,
        ),
        case(
            POSTERIOR,
            f"a log whose heavy gas only food can cause; {SELDOM}",
            START
            + CONFIG.format(heavy=EIGHT_DAYS)
            + ONLY_FOOD.format(**HEAVY_FROM_FOOD[SET])
            + BEGIN.format(
                at='{"z": np.ones(len(m.d.latents), int), "trig": np.ones(2)}'
            ),
            FALLS.format(seed=seed, sweeps=1000, chains=1, fall=FALL),
            true=NEVER,
        ),
        case(
            POSTERIOR,
            "a draw already given stays as it was",
            of(c),
            f"""s = sm.Sampler(m, {at}); D, E = [], []
for _ in range(6): s.sweep(); D.append(s.draw()); E.append(copy.deepcopy(D[-1]))""",
        ),
        case(
            POSTERIOR,
            "a run stopped and carried on from its state, twice, draws as an unbroken one does",
            of(a),
            f"""go = lambda at, n, burn=0: sm.run(m, at, sweeps=n, burn=burn, thin=1)
a, at = go({at}, 5, 2); at = pickle.loads(pickle.dumps(at))
D = a + go(at, 4)[0] + go(at, 4)[0]; E = go({at}, 9, 2)[0]; E += E[5:]""",
        ),
        case(
            POSTERIOR,
            "two samplers of one model, swept in turn, draw as each does alone",
            of(d),
            f"""def alone(k, m):
    s = sm.Sampler(m, rng(k))
    for _ in range(6): s.sweep(); yield s.draw()
turns = lambda m, n: [d for two in zip(alone({seed}, m), alone({seed + 1}, n)) for d in two]
D, E = turns(m, m), turns(*(sm.Model(C, sm.Data(C, L)) for _ in "ab"))""",
        ),
        case(
            POSTERIOR,
            "two chains draw the same in two processes as in one",
            of(b),
            f"""go = lambda n: sum(sm.run_chains(m, {seed}, chains=2, procs=n, sweeps=8, burn=1, thin=2)[0], [])
D, E = go(2), go(1)""",
        ),
        case(
            OFTEN,
            "each sweep gives every suspect that is off a new threshold and a new onset time",
            of(a),
            f"""s = sm.Sampler(m, {at}); D = []; E = [{{"thr": True, "mu": True}}] * 8
for _ in E:
    was = copy.deepcopy(s.par); s.sweep(); off = s.par["trig"] == 0
    D.append({{k: bool((s.par[k] != was[k])[off].all()) for k in ("thr", "mu")}})""",
        ),
        case(
            SLOWER,
            "the burn-in tunes the steps of the shared values",
            of(c),
            f"""at = sm.run(m, {at}, sweeps=1, burn=75, thin=1)[1]["step"]
D = [{{"most tuned": sum(at[k] != sm.Sampler.STEP[k] for k in sm.Sampler.GLOBAL) > 5}}]; E = [{{"most tuned": True}}]""",
        ),
        case(
            KEPT,
            "a draw after `par` is set by hand, as the tests set it, holds the scores of the state in `par`",
            START + FROZEN_DAY,
            f"""s = sm.Sampler(m, {at}); D = []
for _ in range(4): s.sweep(); s.par["trig"] = 1 - s.par["trig"]; D.append(s.draw())""",
            true=SCORED,
        ),
        case(
            KEPT,
            "the draws are in double precision",
            of(d),
            f"""s = sm.Sampler(m, {at}); s.sweep(); d = s.draw(); d["the shared values"] = np.array([d[k] for k in sm.Sampler.GLOBAL])
kept_in = lambda x: str(x.dtype) if (np.float32(x) != x).all() else "single precision"
D = [{{k: kept_in(d[k]) for k in ("thr", "mu", "the shared values")}}]; E = [dict.fromkeys(D[0], "float64")]""",
        ),
        case(
            KEPT,
            "the other scripts read the same scores and servings of a state",
            of(a),
            DRAWS.format(seed=seed) + STATES.format(name="D"),
            true=STATES.format(name="E"),
        ),
        case(
            KEPT,
            "information.py reads the same bits of a pair of dishes",
            of(e),
            DRAWS.format(seed=seed) + GAP.format(name="D", dishes=pair),
            true=GAP.format(name="E", dishes=pair),
        ),
    ]
