import pickle
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, f"{sys.argv[1]}/scripts")
import numpy as np
import recipes
import suspect_model as sm
import worlds
from scipy.special import betainc, ndtr

WHAT, GIVEN, OUT = sys.argv[2:5]
np.seterr(all="ignore")
GLOBALS = ("bg", "am", "clock", "s", "g0", "g1", "h", "h0", "load", "ksd")
EACH = ("thr", "mu", "trig", "z")
SCORED = ("post", "marg", "pair", "ll", "assigned")
MORE = "the log posterior that one more exact step would add"
MOST = 0.3  # guess, #8587


def flat(par):
    return np.concatenate(
        [[float(par[k]) for k in GLOBALS], *(np.asarray(par[k], float) for k in EACH)]
    )


def par_of(row, model):
    n, at = model.d.n, len(GLOBALS)
    return {
        **{k: float(x) for k, x in zip(GLOBALS, row[:at], strict=True)},
        "thr": row[at : at + n].copy(),
        "mu": row[at + n : at + 2 * n].copy(),
        "trig": row[at + 2 * n : at + 3 * n].copy(),
        "z": row[at + 3 * n :].astype(int),
    }


def walk(world, sweeps, chain=3):
    seed = world["seed"]
    scope = {"par": {k: np.copy(v)[()] for k, v in world["par"].items()}}
    exec(recipes.of(world), scope)
    exec(recipes.BEGIN.format(seed=seed, chain=chain), scope)
    first = flat(scope["at"]["par"])
    exec(recipes.STEPS.format(seed=seed), scope)
    exec(recipes.RUN.format(sweeps=sweeps), scope)
    draws = scope["D"]
    if not np.array_equal(first, flat(world["par"])):
        raise ValueError("a Sampler does not begin where Model.draw_prior says")
    if len(draws) != sweeps:
        raise ValueError(f"{len(draws)} draws from {sweeps} sweeps")
    return {
        "path": np.array([first, *map(flat, draws)]),
        "ll": [float(d["ll"]) for d in draws],
        "draw": {k: draws[-1][k] for k in SCORED},
    }


def places(model, rows):
    m, d, n, at = model, model.d, model.d.n, len(GLOBALS)
    x = dict(zip(GLOBALS, rows[:, :at].T, strict=True))
    out = {k: (x[k] - lo) / (hi - lo) for k, (lo, hi) in m.bounds.items()}
    out["am"] = ndtr((np.log(x["am"]) - m.am_med) / m.am_sd)
    out["ksd"] = ndtr((np.log(x["ksd"]) - m.ksd_med) / m.ksd_sd)
    out["clock"] = ndtr(x["clock"] / m.clock_sd)
    out["s"] = betainc(*m.s_ab, x["s"])
    out["load"] = -np.expm1(-x["load"] / m.load_mean)
    thr, mu, on = (rows[:, at + k * n : at + (k + 1) * n] for k in range(3))
    thr = (thr - m.thr_lo) / (m.thr_hi - m.thr_lo)
    mu = ndtr((mu - d.onset_mu0) / d.onset_mu_sd)
    return np.stack([out[k] for k in GLOBALS], 1), thr, mu, on


def held(model, rows, scores, priors):
    d, n = model.d, model.d.n
    u, thr, mu, on = places(model, rows)
    z = rows[:, len(GLOBALS) + 3 * n :].astype(int)
    dose = np.stack([model.servings(k) for k in z]).sum(1)
    free = [i for i, (*_, p) in enumerate(d.latents) if len(p) > 1]
    eaten = np.array([len(d.latent_rows[i]) > 0 for i in free], bool)
    share = np.array(
        [[d.latents[i][2][k[i]] / d.latents[i][2].max() for i in free] for k in z]
    ).reshape(len(z), len(free))
    gas = scores[:, d.y > 0].sum(1)
    ll = scores.sum(1)
    above = ll + 5 * (d.y > 0).sum() + 0.2 * d.width.sum()
    out = {}
    for k, name in enumerate(GLOBALS):
        q = f"the prior quantile q of `{name}`"
        out[q] = u[:, k]
        out[f"(q - 0.5)^2 for {q}"] = (u[:, k] - 0.5) ** 2
        out[f"(q - 0.5) x the log-likelihood for {q}"] = (u[:, k] - 0.5) * above
    out["the count of suspects on"] = on.sum(1)
    out["the count of suspects on and eaten"] = (on * (dose > 0)).sum(1)
    out["log(1 + servings eaten) over the suspects on"] = (on * np.log1p(dose)).sum(1)
    for name, v in (("thr", thr), ("mu", mu)):
        for when, w in (("on", on), ("off", 1 - on)):
            q = f"over the suspects {when} for the prior quantile q of `{name}`"
            out[f"q - 0.5 {q}"] = (w * (v - 0.5)).sum(1)
            out[f"(q - 0.5)^2 {q}"] = (w * (v - 0.5) ** 2).sum(1)
    for when, w in (("eaten", eaten), ("not eaten", ~eaten)):
        out[f"the doses in `z` of dishes {when}"] = share[:, w].sum(1)
        out[f"the count of doses of nought in `z` of dishes {when}"] = (
            share[:, w] == 0
        ).sum(1)
    out["the log-likelihood of the gas entries"] = gas
    out["the log-likelihood of the hours without gas"] = ll - gas
    out["the log-likelihood"] = ll
    out["the log-likelihood and the log prior"] = ll + priors
    moves = {f"`{name}`": np.diff(u[:, k]) ** 2 for k, name in enumerate(GLOBALS)}
    was, now = on[:-1], on[1:]
    for name, v in (("thr", thr), ("mu", mu)):
        jump = np.diff(v, axis=0) ** 2
        moves[f"`{name}` of the suspects on"] = (was * now * jump).sum(1)
        moves[f"`{name}` of the suspects off"] = ((1 - was) * (1 - now) * jump).sum(1)
    moves["`trig`"] = np.abs(now - was).sum(1)
    for when, w in (("eaten", eaten), ("not eaten", ~eaten)):
        moves[f"the doses in `z` of dishes {when}"] = (
            np.diff(share[:, w], axis=0) ** 2
        ).sum(1)
    return out, moves


def one_more_step(s, step):
    m, d, par, on = s.m, s.d, s.par, np.flatnonzero(s.par["trig"] == 1)
    was = {
        **s.cache,
        "trig": s.cache["trig"].copy(),
        "trig_slot": s.cache["trig_slot"].copy(),
    }
    ll, out = s._loglik(s.cache), dict.fromkeys((*GLOBALS, "thr", "mu", "z"), 0.0)

    def gained(trial, key, moved, prior):
        s.cache = s._cache_for(
            trial,
            {**was, "trig": was["trig"].copy(), "trig_slot": was["trig_slot"].copy()},
            key,
        )
        for i in moved:
            s._set_trig(i, m.trig_terms(i, trial, s.serv[:, i]))
        gain = s._loglik(s.cache) - ll + prior
        return 0.5 * np.clip(gain, -MOST, MOST) * min(1.0, np.exp(gain))

    for key in GLOBALS:
        for by in (-step[key], step[key]):
            trial = {**par, key: par[key] + by}
            prior = m.log_prior(trial) - m.log_prior(par)
            if prior > -np.inf:
                moved = on if key in s.TRIG_KEYS else ()
                out[key] += gained(trial, key, moved, prior)
    for i in on:
        for key in ("thr", "mu"):
            for by in (-step[key], step[key]):
                vec = par[key].copy()
                vec[i] += by
                off = [
                    (x - d.onset_mu0[i]) / d.onset_mu_sd[i]
                    for x in (par["mu"][i], vec[i])
                ]
                prior = 0.5 * (off[0] ** 2 - off[1] ** 2) if key == "mu" else 0.0
                if key == "mu" or m.thr_lo < vec[i] < m.thr_hi:
                    out[key] += gained({**par, key: vec}, key, [i], prior)
    s.cache = was
    for li, (_, i, _, probs) in enumerate(d.latents):
        if len(probs) > 1:
            told = (par["trig"][i] == 1 or d.load_mask[i]) and len(d.latent_rows[li])
            lls = s._dish_options(li)[0] if told else np.log(probs)
            p = np.exp(lls - lls.max())
            out["z"] += (p @ lls) / p.sum() - lls[par["z"][li]]
    return out


def score(world, walked):
    if "raised" in walked:
        return walked
    model = worlds.model_of(world)
    rows = walked["path"]
    pars = [par_of(row, model) for row in rows]
    scores = np.array([model.slot_scores(par) for par in pars])
    priors = np.array([model.log_prior(par) for par in pars])
    values, moves = held(model, rows, scores, priors)
    s = sm.Sampler(model, np.random.default_rng(0))
    s.par, s.serv = pars[-1], model.servings(pars[-1]["z"])
    s.cache = s._cache_for(s.par)
    drawn = s.draw()
    steps = {"at": {"step": s.STEP}, "rng": np.random.default_rng}
    exec(recipes.STEPS.format(seed=world["seed"]), steps)
    more = one_more_step(s, steps["at"]["step"])
    at = int(np.flatnonzero((model.d.trig_sets == s.par["trig"]).all(1))[0])
    sure = drawn["post"][drawn["post"] > 0]
    more["trig"] = sure @ np.log(sure) - np.log(drawn["post"][at])
    still = {k: float(np.mean(v[1:]) - v[0]) for k, v in values.items()}
    began = {k: float(v[0]) for k, v in values.items()}
    for k, v in more.items():
        up_to = "" if k in ("trig", "z") else f" (counted up to {MOST})"
        q = f"{MORE}{up_to} on `{k}`"
        still[q], began[q] = float(v), 0.0
    return {
        "began": began,
        "still": still,
        "moves": {k: float(np.mean(v)) for k, v in moves.items()},
        "ll": scores.sum(1)[1:].tolist(),
        "density": (scores.sum(1) + priors).tolist(),
        "draw": {k: drawn[k] for k in SCORED},
    }


class Caught:
    err = None

    def __enter__(self):
        return self

    def __exit__(self, _, err, __):
        self.err = err
        return isinstance(err, Exception)


def tried(does, said):
    def one(*args):
        with Caught() as caught:
            return does(*args)
        return {"raised": f"{said} {type(caught.err).__name__}: {caught.err}"[:150]}

    return one


STEPS_BY_NAME = {
    "make": worlds.worlds,
    "walk": tried(walk, "It raised"),
    "score": tried(score, "The code you began with cannot score its draws:"),
}


def main():
    given = pickle.loads(Path(GIVEN).read_bytes())
    does = STEPS_BY_NAME[WHAT]
    Path(OUT).write_bytes(pickle.dumps([does(*args) for args in given]))


if __name__ == "__main__":
    main()
