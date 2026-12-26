import json
import math
from datetime import date, timedelta
from itertools import count
from pathlib import Path

import numpy as np
import suspect_model as sm

FULL = json.loads(Path("plan/suspects.json").read_text(encoding="utf-8"))
IDS = [s["id"] for s in FULL["suspects"]]
NAME = {1: "mild gas", 2: "gas", 3: "heavy gas"}
HOUR, STEP = 60, 30


def hhmm(minute):
    return f"{minute // HOUR:02d}:{minute % HOUR:02d}"


def config_of(world):
    chosen = [s for s in FULL["suspects"] if s["id"] in world["ids"]]
    return {
        **FULL,
        "suspects": chosen,
        "heavy_from_food": {"days": world["heavy_from_food"]},
    }


def model_of(world):
    config = config_of(world)
    return sm.Model(config, sm.Data(config, world["log"]))


def menu(rng, ids):
    dishes, known = {}, rng.uniform() < 0.2
    for k in range(int(rng.integers(2, 5))):
        has = {}
        most = min(6 if len(ids) == len(IDS) else 3, len(ids))
        for sid in rng.choice(ids, int(rng.integers(k == 0, most + 1)), replace=False):
            low = int(rng.integers(1, 5))
            share = float(rng.choice([1.0, 0.7, 0.4]))
            has[str(sid)] = [
                1.0 if known else share,
                low,
                low if known else int(rng.integers(low, 5)),
            ]
        dishes["abcd"[k]] = {"name": "abcd"[k], "has": has}
    return dishes


def one_day(rng, on, dishes):
    start = int(rng.integers(7 * HOUR, 14 * HOUR))
    end = start + int(rng.integers(4 * HOUR, 11 * HOUR))
    meals = sorted(
        int(x) for x in rng.integers(max(start - HOUR, 0), end, int(rng.integers(1, 4)))
    )
    eaten = list(dishes)[: max(1, len(dishes) - int(rng.integers(0, 2)))]
    day = {
        "id": str(on),
        "date": str(on),
        "watched": [hhmm(start), hhmm(end)],
        "meals": [
            [hhmm(t), str(dish)]
            for t in meals
            for dish in rng.choice(eaten, 1 + (rng.uniform() < 0.2))
        ],
        "gas": [],
    }
    if rng.uniform() < 0.15:
        day["carried"] = [
            hhmm(start),
            NAME[int(rng.integers(1, 4))],
            hhmm(start + int(rng.integers(20, 150))),
        ]
    if rng.uniform() < 0.1:
        day["recalled"] = NAME[int(rng.integers(2, 4))]
        day["meals"] = day["meals"][:1]
    if rng.uniform() < 0.05:
        day["exclude"] = "away"
    return day


class Chances:
    def __init__(self, model, par, days):
        self.par, self.m = par, model
        serv = model.servings(par["z"])
        self.meals = np.rint(model.d.meal_t * HOUR).astype(int)
        load = -np.expm1(-par["load"] * model.load_servings(serv))
        fires = [(load, model.load_median)] + [
            (
                par["s"] * model.response(serv[:, i], par["thr"][i]),
                math.exp(par["mu"][i]),
            )
            for i in np.flatnonzero(par["trig"])
        ]
        self.shares = np.array([1.0, par["g1"], par["g1"] * par["h"]])
        self.q = np.concatenate([q for q, _ in fires])
        self.median = np.repeat([mid for _, mid in fires], len(self.meals))
        self.since = np.tile(self.meals, len(fires))
        self.seen = np.zeros(len(self.q))
        self.days = days

    def mass(self, edges):
        lag = np.clip(edges - self.since[:, None], 0, None) / HOUR
        shape = self.m.shape(self.par["ksd"])
        with np.errstate(divide="ignore", over="ignore"):
            fired = np.where(
                lag > 0, 1 / (1 + (lag / self.median[:, None]) ** -shape), 0.0
            )
        return np.diff(fired, axis=1)

    def food(self, seen):
        q = self.shares[:, None, None] * self.q[:, None]
        return np.log1p(-q * seen).sum(1)

    def background(self, off, lo, hi, heavy_bg):
        inside = np.minimum(hi, self.meals[:, None] + HOUR) - np.maximum(
            lo, self.meals[:, None]
        )
        after = np.clip(np.clip(inside, 0, None).sum(0) / (hi - lo), 0, 1)
        return self.m._base(
            self.par, (lo - off) / HOUR, (hi - lo) / HOUR, after, heavy_bg=heavy_bg
        )

    def quiet(self, off, lo, hi, heavy_bg):
        edges = np.arange(lo, hi + 1)
        seen = self.seen[:, None] + np.cumsum(self.mass(edges), axis=1)
        food = self.food(seen) - self.food(self.seen[:, None])
        base = self.background(off, edges[:-1], edges[1:], heavy_bg)
        return seen, food + np.cumsum(base, axis=1)


def level_of(rng, up_to):
    return int(np.searchsorted(up_to, rng.uniform() * up_to[-1], side="right"))


def gas_on(rng, chances, day, heavy_bg):
    off = round(sm.day_offset(day) * HOUR)
    start, end = (off + round(sm.clock(x) * HOUR) for x in day["watched"])
    now = (
        min(end, off + round(sm.clock(day["carried"][2]) * HOUR))
        if day.get("carried")
        else start
    )
    row = sm.no_gas_row(day)
    score, day["gas"], day["still_gas"] = 0.0, [], []
    while now < end:
        seen, low = chances.quiet(off, now, end, heavy_bg)
        fires = low[row] < math.log(rng.uniform())
        if not fires.any():
            chances.seen = seen[:, -1]
            return score + low[row, -1]
        if row:
            return None
        x = int(np.argmax(fires))
        at, before = now + x, low[:, x - 1] if x else np.zeros(3)
        minute = np.exp([*(low[:, x] - before), 0.0])
        first = 1 + level_of(rng, minute[1:] - minute[0])
        later = [int(t) for t in chances.meals if t > at]
        stop = min([*later[:1], end])
        ends = rng.uniform()
        entry = [hhmm(at - off), ""]
        if ends < 0.3:
            stop = min(at + int(rng.integers(1, 200)), end)
            entry.append(hhmm(stop - off))
        elif ends < 0.5 and stop < end and hhmm(stop - off) in dict(day["meals"]):
            day["still_gas"].append(hhmm(stop - off))
            stop = min([*later[1:2], end])
        up = min(at + STEP, stop)
        chances.seen = seen[:, x + up - at - 1]
        step = np.ones(4)
        if up > at + 1:
            food = chances.food(seen[:, [x, x + up - at - 1]])
            base = chances.background(
                off, np.array([at + 1]), np.array([up]), heavy_bg
            )[:, 0]
            step[:3] = np.exp(food[:, 1] - food[:, 0] + base)
        level = max(first, level_of(rng, step))
        entry[1] = NAME[level]
        day["gas"].append(entry)
        same = (minute[level] - minute[level - 1]) * step[level]
        rose = (minute[level - 1] - minute[0]) * (step[level] - step[level - 1])
        score += (before[0] if x else 0.0) + math.log(same + rose)
        now = stop
    return score


def drawn(seed, days_from=2, days_to=5, most=5):
    rng = np.random.default_rng([seed, 1])
    wanted = int(rng.integers(1, most + 1)) if most < len(IDS) else most
    ids = [IDS[i] for i in sorted(rng.choice(len(IDS), wanted, False))]
    dishes = menu(rng, ids)
    first, days = date(2026, 10, 1), []
    for _ in range(int(rng.integers(days_from, days_to + 1))):
        days.append(one_day(rng, first, dishes))
        first += timedelta(days=int(rng.choice([1, 1, 1, 3])))
    days[0].pop("exclude", None)
    heavy = [d["id"] for d in days if rng.uniform() < 0.1]
    world = {
        "seed": seed,
        "ids": ids,
        "heavy_from_food": heavy,
        "log": {"dishes": dishes, "days": days},
    }
    model = model_of(world)
    par = model.draw_prior(np.random.default_rng(seed))
    chances, score = Chances(model, par, days), 0.0
    for day in days:
        if day.get("exclude"):
            continue
        got = gas_on(rng, chances, day, float(day["id"] not in heavy))
        if got is None:
            return None
        score += got
        if not day["still_gas"]:
            del day["still_gas"]
    return {**world, "par": par, "score": score}


def worlds(first, wanted, *days):
    found = (drawn(seed, *days) for seed in count(first))
    kept = (w for w in found if w)
    return [next(kept) for _ in range(wanted)]
