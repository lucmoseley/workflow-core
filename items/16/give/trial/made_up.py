"""A made-up log, menu and set of draws in the shapes that scripts/suspects.py gives scripts/picker.py."""

import copy
import json
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import orders
import suspect_model as sm

CONFIG = json.loads(Path("plan/suspects.json").read_text(encoding="utf-8"))
IDS = [s["id"] for s in CONFIG["suspects"]]
BREAKFAST_CAFE, CAFES = "Cafe A", ("Cafe B", orders.OBEYS)
FLOOR = 100_000
LAST = date(2026, 11, 20)


def clock(minutes):
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def doses(rng, low, high):
    lo, hi = sorted(int(x) for x in rng.integers(1, 5, 2))
    return [round(float(rng.uniform(low, high)), 2), lo, hi]


def dish(rng, name, cafe, tests, others, **flags):
    """A dish that holds the suspects `tests` for all but sure, and `others` more by a small chance."""
    rest = [i for i in IDS if i not in (*tests, "alcohol", "fructans")]
    has = {i: doses(rng, 0.6, 1) for i in tests}
    has |= {
        str(i): doses(rng, 0.05, 0.4)
        for i in rng.choice(rest, size=others, replace=False)
    }
    return {
        "name": f"{name} ({cafe})",
        "cafe": cafe,
        "source": "recipe",
        "has": has,
        **flags,
    }


def dishes(rng, breakfasts, sides, logged, menu, others):
    """The logged dishes, the menu's own and the prices. The suspect each one tests differs from seed to seed."""
    single = [i for i in IDS if i not in ("fat", "alcohol", "fructans", *orders.LEAVE)]
    turn = [str(i) for i in rng.permutation(single)]
    log, more, prices = {}, {}, {}
    for k in range(breakfasts):
        log[f"breakfast-{k}"] = dish(
            rng,
            f"Breakfast {k}",
            BREAKFAST_CAFE,
            [turn[k % len(turn)]],
            others,
            breakfast=True,
        )
        # Every breakfast holds some fat, as every one in the real log does.
        log[f"breakfast-{k}"]["has"]["fat"] = [1, 1, int(rng.integers(1, 4))]
        prices[f"breakfast-{k}"] = int(rng.integers(11, 16)) * 5000
    for k in range(sides):
        log[f"side-{k}"] = dish(
            rng, f"Side {k}", BREAKFAST_CAFE, [], int(k % 3), side=True
        )
        prices[f"side-{k}"] = int(rng.integers(3, 9)) * 5000
    for k in range(logged + menu):
        did = f"dish-{k}"
        cafe = CAFES[k % len(CAFES)]
        tests = [turn[-1 - k % len(turn)]]
        if k % 5 == 1:
            tests.append("garlic")
        (log if k < logged else more)[did] = dish(rng, f"Dish {k}", cafe, tests, others)
        prices[did] = int(rng.integers(8, 30)) * 5000
    return log, more, prices


def days(rng, gaps, log):
    """A day for each gap in minutes between breakfast and the next meal, some with a third meal, and gas."""
    mornings = [d for d, x in log.items() if x.get("breakfast")]
    rest = [d for d, x in log.items() if not x.get("breakfast") and not x.get("side")]
    out = []
    for back, gap in enumerate(gaps):
        on = (LAST - timedelta(days=len(gaps) - 1 - back)).isoformat()
        at = 60 * 7 + 5 * int(rng.integers(0, 30))
        meals = [
            [clock(at), str(rng.choice(mornings))],
            [clock(at + gap), str(rng.choice(rest))],
        ]
        if rng.random() < 0.5:
            meals.append([clock(20 * 60 + 5), str(rng.choice(rest))])
        gas = [
            [clock(at + int(rng.integers(30, 600))), str(level)]
            for level in rng.choice(["mild gas", "gas"], size=int(rng.integers(0, 2)))
        ]
        out.append(
            {
                "id": on,
                "date": on,
                "watched": ["07:00", "22:30"],
                "meals": meals,
                "gas": gas,
            }
        )
    return out


def draw(model, seed, chain, fix=None):
    """What the sampler saves, from the prior: made-up parameters with the exact chances of every trigger set under them."""
    got = sm.Sampler(model, np.random.default_rng(seed)).draw()
    got["chain"] = chain
    for key, value in (fix or {}).items():
        got[key] = np.full(model.d.n, value) if np.ndim(got[key]) else value
    return got


def make(
    seed,
    *,
    gaps,
    draws=240,
    chains=4,
    breakfasts=4,
    sides=6,
    logged=6,
    menu=4,
    others=3,
    challenges=None,
    fix=None,
    onset_spread=None,
    carry_h=None,
):
    """Everything one morning's picks need. The gaps are in minutes; `fix` sets parameters of every draw."""
    rng = np.random.default_rng([seed, 1])
    config = copy.deepcopy(CONFIG)
    config["daily_picks"] = {
        "breakfast_cafe": BREAKFAST_CAFE,
        "cafe_breakfast_through": "2026-12-31",
        "gluten_through": "2026-12-31",
        "breakfast_floor": FLOOR,
        "paused": [],
    }
    config["challenges"] = config["challenges"][:challenges]
    if onset_spread is not None:
        config["priors"]["onset"]["kernel_log_sd"] = onset_spread
    if carry_h is not None:
        config["carry_over"]["window_h"] = carry_h
    log, menus, prices = dishes(rng, breakfasts, sides, logged, menu, others)
    log = {"dishes": log, "days": days(rng, gaps, log)}
    model = sm.Model(config, sm.Data(config, log))
    size = -(-draws // chains)
    return SimpleNamespace(
        seed=seed,
        config=config,
        settings=config["daily_picks"],
        log=log,
        prices=prices,
        cands=orders.candidates(log, menus),
        model=model,
        draws=[draw(model, [seed, 2, k], k // size, fix) for k in range(draws)],
    )
