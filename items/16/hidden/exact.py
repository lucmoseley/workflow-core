import math

import numpy as np
import picker
import tie_screen

LD = np.longdouble
WINDOW = 6.0
SLOT = 0.5
LAST_SLOT_AT_LEAST = 1e-6


def ld(x):
    return np.asarray(x, dtype=LD)


def through(lag, median, shape):
    lag, out = ld(lag), np.zeros((len(median), *np.shape(lag)), LD)
    past = lag > 0
    for row, m in zip(out, median, strict=True):
        row[past] = 1 / (1 + (lag[past] / m) ** -shape)
    return out


class Eater:
    def __init__(self, model, config, par):
        pr = config["priors"]
        self.model, self.n = model, model.d.n
        self.shape = LD(math.pi) / (LD(pr["onset"]["kernel_log_sd"]) * np.sqrt(LD(3)))
        self.width = LD(pr["threshold"]["width"])
        self.median = np.r_[ld([pr["load"]["median_h"]]), np.exp(ld(par["mu"]))]
        self.loads = np.isin(model.d.ids, config["load_groups"])
        self.carry_h = config["carry_over"]["window_h"]
        self.bg, self.am, self.s, self.load = (
            LD(par[k]) for k in ("bg", "am", "s", "load")
        )
        self.g0, self.thr = LD(par["g0"]), ld(par["thr"])
        g1 = LD(par["g1"])
        self.shares = ld([1, g1, g1 * LD(par["h"])])

    def onsets(self, lag):
        return through(lag, self.median, self.shape)

    def chances(self, serv):
        serv = ld(serv)
        out = np.zeros(self.n + 1, LD)
        out[0] = -np.expm1(-self.load * serv[self.loads].sum())
        on = serv > 0
        band = 2 + np.log2(serv[on])
        out[1:][on] = self.s / (1 + np.exp(-(band - self.thr[on]) / self.width))
        return out

    def fires(self, serv, before, after):
        q = self.chances(serv).reshape(-1, *(1,) * before.ndim)
        c = self.shares.reshape(1, -1, *(1,) * (before.ndim - 1))
        return np.log1p(-c * q * after[:, None]) - np.log1p(-c * q * before[:, None])

    def quiet(self, edges):
        lo, hi = ld(edges[:-1]), ld(edges[1:])
        meal = np.clip(np.minimum(hi, 1) - lo, 0, None) / (hi - lo)
        rate = -np.log1p(-self.bg) * (hi - lo) * (1 + (self.am - 1) * meal)
        return np.stack([-rate, -self.g0 * rate, 0 * rate])


def patterns(held):
    return ((np.arange(2 ** len(held))[:, None] >> np.arange(len(held))) & 1).astype(LD)


def first_episode(low):
    stay = np.exp(np.concatenate([low, 0 * low[..., :1, :]], -2))
    so_far = np.cumsum(low[..., 0, :], -1)
    before = np.exp(np.concatenate([0 * so_far[..., :1], so_far[..., :-1]], -1))
    return np.exp(so_far[..., -1]), before[..., None, :] * np.diff(stay, axis=-2)


def alone(eater, serv):
    edges = np.arange(0, WINDOW + SLOT / 2, SLOT)
    f = eater.onsets(edges)
    terms = eater.fires(serv, f[:, :-1], f[:, 1:])
    held = tuple(np.flatnonzero(np.asarray(serv) > 0))
    foods = np.tensordot(patterns(held), terms[1:][list(held)], 1)
    none, start = first_episode(eater.quiet(edges) + terms[0] + foods)
    return held, np.concatenate([none[:, None], start.sum(-1)], 1)


def pair(eater, first, serv, gap):
    held = tuple(np.flatnonzero((np.asarray(first) > 0) | (np.asarray(serv) > 0)))
    on, rows = patterns(held), [1 + i for i in held]
    cuts = [c for c in np.arange(0, gap, SLOT) if gap - c >= LAST_SLOT_AT_LEAST]
    edges1, edges2 = np.array([*cuts, gap]), np.arange(0, WINDOW + SLOT / 2, SLOT)
    f1 = eater.onsets(edges1)
    terms = eater.fires(first, f1[:, :-1], f1[:, 1:])
    none1, start1 = first_episode(
        eater.quiet(edges1) + terms[0] + np.tensordot(on, terms[rows], 1)
    )
    f2 = eater.onsets(edges2)
    eaten = first + serv if gap < eater.carry_h else serv
    own = eater.fires(eaten, f2[:, :-1], f2[:, 1:])
    later = eater.onsets(np.minimum(gap + ld(edges2), WINDOW))
    later = later - later[:, :1]
    seen = f1[:, 1:, None]
    left = eater.fires(first, seen + later[:, None, :-1], seen + later[:, None, 1:])
    both = own[:, :, None] + left
    low = (eater.quiet(edges2)[:, None] + both[0])[None] + np.tensordot(
        on, both[rows], 1
    )
    none2, start2 = first_episode(low.transpose(0, 2, 1, 3))
    second = np.concatenate([none2[..., None], start2.sum(-1)], -1)
    gas = np.einsum("tlj,tjm->tlm", start1, second)
    joint = np.concatenate([(none1[:, None] * second[:, -1])[:, None], gas], 1)
    return held, joint.reshape(len(on), -1)


def every_set(model, chances):
    held, table = chances
    row = np.zeros(2**model.d.n, int)
    for j, i in enumerate(held):
        row |= ((np.arange(len(row)) >> i) & 1) << j
    return table[row]


def shared_bits(joint):
    apart = joint.sum(1, keepdims=True) * joint.sum(0, keepdims=True)
    there = joint > 0
    p, q = joint[there], apart[there]
    near = p > q / 2
    log = np.where(
        near, np.log1p(((p - q) / q).astype(float)), np.log((p / q).astype(float))
    )
    return (p * log).sum() / np.log(LD(2))


def told(model, draws, tables, groups):
    parts = []
    for group in groups:
        part = 0
        for k in group:
            part = part + ld(draws[k]["post"])[:, None] * tables(k)
        parts.append(part)
    total, n = sum(parts), len(draws)
    rest = [
        shared_bits((total - p) / (n - len(g)))
        for p, g in zip(parts, groups, strict=True)
        if len(groups) >= tie_screen.MIN_BATCHES
    ]
    return shared_bits(total / n), ld(rest)


def whole(draws):
    return [np.arange(len(draws))]


def batches(draws):
    return [np.asarray(g) for g in tie_screen.batches(draws)]


class Morning:
    def __init__(self, day, draws, groups):
        self.day, self.draws, self.groups = day, draws, groups
        self.eaters = [Eater(day.model, day.config, par) for par in draws]
        self.known = {}

    def meals(self, meals_of):

        def table(k):
            out = np.ones((2**self.day.model.d.n, 1), LD)
            for serv in meals_of[k]:
                one = every_set(self.day.model, alone(self.eaters[k], serv))
                out = (out[:, :, None] * one[:, None]).reshape(len(out), -1)
            return out

        return told(self.day.model, self.draws, table, self.groups)

    def order(self, ids):
        if ids not in self.known:
            self.known[ids] = self.meals([[v] for v in self.servings(ids)])
        return self.known[ids]

    def servings(self, ids):
        return [picker._order_servings(self.day.model, ids, par) for par in self.draws]

    def after(self, first, meals):
        model, breakfast = self.day.model, self.servings(first)
        bits, rest = (-x for x in self.order(first))
        for gap, share in picker.gaps(self.day.log):
            if gap < WINDOW:

                def table(k, gap=gap):
                    return every_set(
                        model, pair(self.eaters[k], breakfast[k], meals[k], gap)
                    )

                got = told(model, self.draws, table, self.groups)
            else:
                got = self.meals(list(zip(breakfast, meals, strict=True)))
            bits, rest = bits + LD(share) * got[0], rest + LD(share) * got[1]
        return bits, rest


def eligible(day, first, no_garlic_ids):
    cafe = day.log["dishes"][first[0]]["cafe"] if first else None
    return {
        cid: c
        for cid, c in day.cands.items()
        if cid not in no_garlic_ids
        and picker.isolated([c["dish"]], picker.BACKGROUND)
        and not (first and (c["dish"].get("breakfast") or c["dish"]["cafe"] == cafe))
    }
