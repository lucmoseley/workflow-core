"""What the picker should answer: exact scores, and every pick they allow where two are too close for ordinary arithmetic to part."""

import numpy as np
import picker
import tie_screen
from exact import Morning, batches, eligible, whole
from near import close, slack

NEAR = picker.TOP * picker.RESCORE
MOST_PATHS = 8


def flat(got):
    bits, rest = got
    return [float(bits), [float(x) for x in rest]]


def screened(rough):
    """The candidates scored on every draw: (those sure to be, those the coarse scores leave open)."""
    if len(rough) <= NEAR:
        return list(rough), []
    ranked = sorted(rough.values(), reverse=True)
    inside, outside = ranked[NEAR - 1], ranked[NEAR]
    sure = [c for c, b in rough.items() if b > outside and not close(b, outside)]
    return sure, [
        c
        for c, b in rough.items()
        if c not in sure and (b >= inside or close(b, inside))
    ]


def tied(lead, scored):
    """The candidates tied with this leader: (sure, open)."""
    top, top_rest = scored[lead]
    k, n = len(scored), len(top_rest)
    if k == 1 or n < tie_screen.MIN_BATCHES:
        return [], []
    t = tie_screen.t_quantile((1 - tie_screen.TIE_ALPHA) ** (1 / (k - 1)), n - 1)
    sure, unsure = [], []
    for cid, (bits, rest) in scored.items():
        if cid == lead:
            continue
        gap = top_rest - rest
        over = float(t * np.sqrt((n - 1) / n * ((gap - gap.mean()) ** 2).sum()))
        off = over - float(top - bits)
        if abs(off) <= slack(top, bits) * (1 + 2 * t * np.sqrt(n)):
            unsure.append(cid)
        elif off > 0:
            sure.append(cid)
    return sure, unsure


def winners(scored, *, dirt, price, seed, day):
    """Every candidate that may win: one, unless two scores are within rounding of each other where it matters."""
    top = max(float(b) for b, _ in scored.values())
    out = []
    for lead in (c for c, (b, _) in scored.items() if close(float(b), top)):
        sure, unsure = tied(lead, scored)
        base = [lead, *sure]
        for more in ([], *([c] for c in unsure), unsure):
            out.append(
                tie_screen.break_tie(
                    [*base, *more], dirt=dirt, price=price, seed=seed, day=day
                )
            )
    return list(dict.fromkeys(out))


def second(day, first):
    """order_scores: the scores of every candidate, and who may win."""
    cands = eligible(day, first, ())
    fine, coarse = day.fine, day.coarse

    def score(at, cid):
        meals = picker._candidate_meals(
            day.model, cands[cid], cid, at.draws, seed=day.seed
        )
        return at.after(first, meals) if first else at.meals([[v] for v in meals])

    rough = (
        {cid: float(score(coarse, cid)[0]) for cid in cands}
        if len(cands) > NEAR
        else dict.fromkeys(cands, 0.0)
    )
    sure, unsure = screened(rough)
    scored = {cid: score(fine, cid) for cid in [*sure, *unsure]}
    return {
        "scored": {cid: flat(x) for cid, x in scored.items()},
        "sure": sure,
        "bases": {cid: cands[cid]["base"] for cid in scored},
        "tests": {
            cid: picker.isolated([cands[cid]["dish"]], picker.BACKGROUND)
            for cid in scored
        },
        "gluten": [cid for cid in scored if picker._holds_gluten(cands[cid]["dish"])],
        "winners": winners(
            scored,
            dirt=lambda c: picker._others([cands[c]["dish"]], picker.BACKGROUND),
            price=lambda c: day.prices.get(cands[c]["base"]),
            seed=day.seed,
            day=picker._pick_day(day.log).isoformat(),
        )
        if scored
        else [],
    }


def morning(day):
    """todays_picks, once for each way that close scores leave open."""
    scores = dishes(day)
    paths, ways, orders = [[]], [], {}
    real = picker._screen_orders, picker.order_scores
    while paths and len(ways) < MOST_PATHS:
        path = paths.pop()
        way, taken = {}, []

        def screen(model, log, draws, cands, *, price, seed, path=path, taken=taken):
            rough = (
                {o: float(day.coarse.order(o)[0]) for o in cands}
                if len(cands) > NEAR
                else dict.fromkeys(cands, 0.0)
            )
            sure, unsure = screened(rough)
            scored = {o: day.fine.order(o) for o in [*sure, *unsure]}
            orders.update({"|".join(o): flat(x) for o, x in scored.items()})
            may = winners(
                scored,
                dirt=lambda o: picker._others(
                    [log["dishes"][d] for d in o], picker.BREAKFAST_BACKGROUND
                ),
                price=price,
                seed=seed,
                day=picker._pick_day(log).isoformat(),
            )
            at = len(taken)
            if at == len(path):
                paths.extend([*path, k] for k in range(1, len(may)))
                path.append(0)
            taken.append(path[at])
            return may[path[at]], {o: (float(b), r) for o, (b, r) in scored.items()}

        def rows(*args, first=(), way=way, **kw):
            if first not in day.memo:
                day.memo[first] = second(day, first)
            way["second"] = day.memo[first]
            won = way["second"]["winners"][:1]
            return [(cid, way["second"]["scored"][cid][0]) for cid in won]

        picker._screen_orders, picker.order_scores = screen, rows
        try:
            plan = picker.todays_picks(
                day.model,
                day.log,
                day.cands,
                day.draws,
                settings=day.settings,
                scores=scores,
                prices=day.prices,
                seed=day.seed,
            )
        finally:
            picker._screen_orders, picker.order_scores = real
        way["plan"] = {k: v for k, v in plan.items() if k not in ("rows", "picks")}
        way["breakfast"] = [p for p in plan["picks"] if p[0] == "Breakfast"]
        held = plan["order"][0] if plan["order"] else ()
        way["gluten"] = any(picker._holds_gluten(day.log["dishes"][d]) for d in held)
        way["gluten_day"] = plan["day"] <= day.settings["gluten_through"]
        ways.append(way)
    return {"ways": ways, "orders": orders, "all": not paths}


def dishes(day):
    return {
        did: float(day.fine.order((did,))[0])
        for did, x in day.log["dishes"].items()
        if "cafe" in x
    }


def challenges(day):
    ids = list(day.model.d.ids)
    out = {}
    for ch in day.config["challenges"]:
        if ch.get("done"):
            continue
        meals = []
        for amount in day.config["challenge_servings"]:
            serv = np.zeros(len(ids))
            serv[[ids.index(i) for i in ch["has"]]] = amount
            meals.append(serv)
        out[ch["id"]] = float(day.fine.meals([meals] * len(day.draws))[0])
    return out


def garlic(day):
    """Every dish asked about, whether or not it gains."""
    out = {}
    trust = picker.orders.trust_of(day.log)
    for did, dish in day.log["dishes"].items():
        if (
            dish.get("cafe") == picker.orders.OBEYS
            and picker.orders.a_meal(dish)
            and dish["has"].get("garlic", [0])[0] >= picker.orders.LEAVE_FROM
        ):
            _, bare = picker.orders.without(did, dish, "garlic", trust=trust)
            out[did] = [
                float(
                    day.fine.meals(
                        [
                            [v]
                            for v in picker._prior_meals(
                                day.model, did, has, n=len(day.draws), seed=day.seed
                            )
                        ]
                    )[0]
                )
                for has in (dish["has"], bare["has"])
            ]
    return out


def truth(ask, day):
    needs_rest = ask in ("meals", "second", "morning")
    day.fine = Morning(
        day, day.draws, batches(day.draws) if needs_rest else whole(day.draws)
    )
    coarse = day.draws[:: picker.SCREEN]
    day.coarse, day.memo = Morning(day, coarse, whole(coarse)), {}
    return {
        "dishes": dishes,
        "challenges": challenges,
        "garlic": garlic,
        "meals": lambda day: second(day, ()),
        "second": lambda day: second(day, day.first),
        "morning": morning,
    }[ask](day)
