from functools import reduce

import numpy as np

QUAD = np.longdouble
PI = QUAD("3.14159265358979323846264338327950288419716939937510582097")
SLOT_H, MIN_SLOT_H, AFTER_MEAL_H, FEWEST_GROUPS = 0.5, 1e-6, 1, 10
KNOWN = ("bg", "am", "s", "g0", "g1", "h", "h0", "load", "thr", "mu", "ksd", "clock")


def quad(x):
    return np.asarray(x, dtype=QUAD)


def logistic(x):
    return 1 / (1 + np.exp(-x))


class Eater:
    def __init__(self, law, par):
        self.law, self.par = law, {k: quad(par[k]) for k in KNOWN}
        p = self.par
        self.steep = PI / (p["ksd"] * np.sqrt(quad(3)))
        self.share = np.stack([quad(1), p["g1"], p["g1"] * p["h"]])

    def late(self, food, lag):
        load = np.log(quad(self.law["load_median"]))
        middle = load if food < 0 else self.par["mu"][food]
        return logistic(self.steep * (middle - np.log(quad(lag))))

    def quiet(self, serv, late):
        rest = np.expand_dims(1 - self.share, tuple(range(1, late[-1].ndim + 1)))
        load = self.par["load"] * serv[self.law["load_mask"]].sum()
        out = {-1: np.exp(-load) - np.expm1(-load) * late[-1]}
        for i in np.flatnonzero(serv > 0):
            x = (2 + np.log2(serv[i]) - self.par["thr"][i]) / quad(self.law["thr_w"])
            s, food = self.par["s"], int(i)
            never = (1 - s) + s * logistic(-x)
            out[food] = never + s * logistic(x) * late[food]
        return {i: rest + (1 - rest) * chance for i, chance in out.items()}

    def alone(self, lo, hi, after_first):
        p, wide = self.par, hi - lo
        after = np.maximum(np.minimum(hi, AFTER_MEAL_H) - lo, 0) / wide
        begin = quad(self.law["first_meal_h"]) + after_first + lo
        rise = p["clock"] * wide
        mean = np.expm1(rise) / rise if p["clock"] else np.ones_like(wide)
        clock = np.exp(p["clock"] * (begin - quad(self.law["clock_centre"]))) * mean
        rate = np.log1p(-p["bg"]) * wide * clock * (1 + (p["am"] - 1) * after)
        return np.exp(np.stack([rate, p["g0"] * rate, p["h0"] * p["g0"] * rate]))


def every_set(quiet, held):
    out = quiet[-1][None]
    for i in held:
        out = np.concatenate([out, out * quiet[i][None] if i in quiet else out])
    return out


def chances(edges, alone):
    stay = alone * edges[..., 1:] / edges[..., :-1]
    none = np.cumprod(stay[:, 0], axis=-1)
    before = np.concatenate([np.ones_like(none[:, :1]), none[:, :-1]], axis=-1)
    ends = np.concatenate([stay[:, 1:], np.ones_like(stay[:, :1])], axis=1)
    return none[:, -1], before[:, None] * (ends - stay)


def outcomes(none, start):
    return np.concatenate([none[:, None], start.sum(-1)], axis=-1)


def window(law):
    return quad(SLOT_H) * np.arange(round(law["window"] / SLOT_H) + 1)


def one_meal(eater, serv, held, after_first=0.0):
    edges = window(eater.law)
    late = {i: eater.late(i, edges) for i in (-1, *held)}
    alone = eater.alone(edges[:-1], edges[1:], quad(after_first))
    return outcomes(*chances(every_set(eater.quiet(serv, late), held), alone))


def two_meals(eater, pair, gap, held):
    law, edges, (first, serv) = eater.law, window(eater.law), map(quad, pair)
    foods = (-1, *held)
    if gap >= law["window"]:
        a, b = one_meal(eater, first, held), one_meal(eater, serv, held, law["window"])
        return (a[:, :, None] * b[:, None]).reshape(len(a), -1)
    cuts = np.arange(0.0, gap, SLOT_H)
    ends = quad([*cuts[gap - cuts >= MIN_SLOT_H], gap])
    to_end = {i: eater.late(i, ends) for i in foods}
    none, start = chances(
        every_set(eater.quiet(first, to_end), held),
        eater.alone(ends[:-1], ends[1:], quad(0)),
    )
    since = np.minimum(quad(gap) + edges, edges[-1])
    still = {
        i: to_end[i][1:, None] - to_end[i][-1] + eater.late(i, since) for i in foods
    }
    late = {i: eater.late(i, edges) for i in foods}
    own = eater.quiet(first + serv if gap < law["carry_h"] else serv, late)
    more = eater.quiet(first, still)
    both = {
        i: (own[i][:, None] if i in own else 1) * more.get(i, quad(1))
        for i in {*own, *more}
    }
    got = every_set(both, held).swapaxes(1, 2)
    alone = eater.alone(edges[:-1], edges[1:], quad(gap))
    second = outcomes(*chances(got.reshape(-1, *got.shape[2:]), alone))
    second = second.reshape(*got.shape[:2], -1)
    after = np.einsum("tlj,tjm->tlm", start, second)
    joint = np.concatenate([(none[:, None] * second[:, -1])[:, None], after], axis=1)
    return joint.reshape(len(joint), -1)


def holds(meals):
    return [
        int(i) for i in np.flatnonzero(reduce(np.logical_or, [m > 0 for m in meals]))
    ]


def shared(joint):
    apart = joint.sum(1, keepdims=True) * np.ascontiguousarray(joint.T).sum(1)
    size = np.where(apart > 0, apart, 1)
    more, times = (joint - apart) / size, joint / size
    near = np.log1p(np.maximum(more, -0.5))
    log = np.where(more > -0.5, near, np.log(np.where(joint > 0, times, 1)))
    total = joint.sum()
    return ((apart * (times * log - more)).sum() + total - total**2) / np.log(2)


def told(parts, sizes):
    total, n = sum(parts), sum(sizes)
    if len(parts) < FEWEST_GROUPS:
        return shared(total / n), np.zeros(0)
    rest = [shared((total - p) / (n - k)) for p, k in zip(parts, sizes, strict=True)]
    return shared(total / n), np.array(rest)


def scored(law, draws, tables, groups):
    sets, parts = np.arange(2 ** law["n"]), []
    for group in groups:
        acc = np.zeros((len(sets), tables[0][1].shape[1]))
        for k in group:
            held, table = tables[k]
            row = sum((((sets >> i) & 1) << at for at, i in enumerate(held)), 0 * sets)
            acc += draws[k]["post"][:, None] * table.astype(float)[row]
        parts.append(acc)
    return told(parts, [len(g) for g in groups])


def gap_bits(law, draws, *, spread, first, meals, groups):
    eaters, at = [Eater(law, d) for d in draws], {}
    for gap in dict.fromkeys(min(g, law["window"]) for g, _ in spread):
        tables = []
        for eater, *pair in zip(eaters, first, meals, strict=True):
            held = holds(pair)
            tables.append((held, two_meals(eater, pair, gap, held)))
        at[gap] = scored(law, draws, tables, groups)
    got = [(w, *at[min(g, law["window"])]) for g, w in spread]
    return sum(w * b for w, b, _ in got), sum(w * r for w, _, r in got)


def run_bits(law, draws, runs, groups):
    tables = []
    for d, run in zip(draws, runs, strict=True):
        eater, held = Eater(law, d), holds(run)
        got = quad(np.ones((2 ** len(held), 1)))
        for serv in run:
            one = one_meal(eater, quad(serv), held)
            got = (got[:, :, None] * one[:, None]).reshape(len(one), -1)
        tables.append((held, got))
    return scored(law, draws, tables, groups)


def law_of(model):
    d = model.d
    return {
        "n": d.n,
        "window": float(d.onset_window_h),
        "carry_h": float(d.carry_h),
        "load_median": float(model.load_median),
        "load_mask": np.asarray(d.load_mask, bool),
        "thr_w": float(model.thr_w),
        "clock_centre": float(model.clock_centre),
        "first_meal_h": float(d.first_meal_h),
    }


ROWS = 2**14
ROWS_ADDED_IN_TURN_LOSE = ROWS * 2.0**-53 / np.log(2)
SAME = 1e-9


def marked(got, groups, weight=1.0):
    bits, rest = got
    n = sum(len(g) for g in groups)
    rest = np.atleast_1d(rest)
    share = [n / (n - len(g)) for g in groups] if len(rest) == len(groups) else []
    lost = ROWS_ADDED_IN_TURN_LOSE * weight * np.array([1.0, *share])
    true = [float(bits), *map(float, rest)]
    return {
        "kind": "(a number, an array of numbers)",
        "true": true,
        "most": (SAME * np.abs(true) + lost).tolist(),
    }


def bits_of(got):
    return {"kind": "a number", **{k: got[k][:1] for k in ("true", "most")}}


class Scores:
    Draws = staticmethod(lambda draws, *, key, model: list(draws))

    @staticmethod
    def gap_bits(model, draws, *, spread, first, meals, groups):
        got = gap_bits(
            law_of(model),
            draws,
            spread=spread,
            first=first,
            meals=meals,
            groups=groups,
        )
        return marked(got, groups, sum(abs(w) for _, w in spread))

    @staticmethod
    def run_bits(model, draws, meals_per_draw, groups):
        return marked(run_bits(law_of(model), draws, meals_per_draw, groups), groups)

    @classmethod
    def meal_bits(cls, model, draws, meals, groups):
        return cls.run_bits(model, draws, [[v] for v in meals], groups)

    @classmethod
    def of_meals(cls, model, draws, meals_per_draw):
        got = cls.run_bits(model, draws, meals_per_draw, [range(len(draws))])
        return {**got, "kind": "a number"}
