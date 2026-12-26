"""Whether an answer is right, given what `truth.py` found: a list of (what is asked, what came out, what should have)."""

from near import close, most

TOP = 10


def score(what, got, true):
    if isinstance(got, (int, float)) and abs(got - true) <= most(true):
        return []
    return [(what, repr(got), f"{true!r}, to within {most(true):.1g}")]


def by_name(what, got, true):
    if set(got) != set(true):
        return [(f"what {what} scores", sorted(got), sorted(true))]
    return [x for k, b in true.items() for x in score(f"{what} of {k}", got[k], b)]


def falling(what, rows):
    """Rows ranked by true score, most first, but for scores too close to rank."""
    return [
        (f"the order of {what}", f"{a} before {b}", f"{b} first: {y!r} is over {x!r}")
        for (a, x), (b, y) in zip(rows, rows[1:])
        if y > x and not close(x, y)
    ]


def dishes(got, true):
    return by_name("dish_scores", got, true)


def challenges(got, true):
    return by_name("challenge_order", dict(got), true) or falling(
        "challenge_order", [(k, true[k]) for k, _ in got]
    )


def garlic(got, true):
    rows = {did: (plain, bare) for did, plain, bare in got}
    out = []
    for did, (plain, bare) in true.items():
        if close(plain, bare):
            continue
        if (did in rows) != (bare > plain):
            out.append((f"whether no_garlic lists {did}", did in rows, bare > plain))
    for did, (plain, bare) in rows.items():
        if did not in true:
            return [*out, (f"whether no_garlic lists {did}", True, False)]
        out += score(f"no_garlic's {did} as served", plain, true[did][0])
        out += score(f"no_garlic's {did} without garlic", bare, true[did][1])
    return out


def second(got, true):
    scored, bases = true["scored"], true["bases"]
    if not scored:
        return [] if got == [] else [("the rows of order_scores", got, [])]
    ids = [cid for cid, _ in got]
    odd = [cid for cid in ids if cid not in scored]
    if odd or not ids:
        return [("the dishes order_scores returns", ids, f"among {sorted(scored)}")]
    out = [
        x for cid, b in got for x in score(f"order_scores' {cid}", b, scored[cid][0])
    ]
    if ids[0] not in true["winners"]:
        out.append(("order_scores' pick", ids[0], " or ".join(true["winners"])))
    out += falling("order_scores under the pick", [(c, scored[c][0]) for c in ids[1:]])
    mine = [bases[c] for c in ids]
    if len(set(mine)) != len(mine):
        out.append(("order_scores' rows", ids, "one row for each dish"))
    least = min(scored[c][0] for c in ids[1:] or ids)
    for cid in true["sure"]:
        b = scored[cid][0]
        if bases[cid] not in mine:
            full = len(ids) == TOP and (b <= least or close(b, least))
            if not full:
                out.append((f"whether order_scores lists {cid}", False, True))
        elif bases[cid] != mine[0]:
            row = scored[ids[mine.index(bases[cid])]][0]
            if b > row and not close(b, row):
                out.append(
                    (f"order_scores' row for {bases[cid]}", row, f"{cid}, {b!r}")
                )
    if len(ids) > TOP:
        out.append(("the number of rows of order_scores", len(ids), TOP))
    return out


def handed(calls, true, pick):
    """The scores that went to tie_screen.tie_set: `true` is {id: (bits, bits with each batch left out)}."""
    out, seen = [], set()
    for call in calls:
        for cid, bits, rest in call:
            if cid not in true:
                continue
            seen.add(cid)
            want, left = true[cid]
            out += score(f"the score of {cid} handed to tie_set", bits, want)
            if len(rest) != len(left):
                out.append(
                    (
                        f"how many batches are left out in turn for {cid}",
                        len(rest),
                        len(left),
                    )
                )
                continue
            for k, (a, b) in enumerate(zip(rest, left, strict=True)):
                out += score(f"{cid} with batch {k} left out, handed to tie_set", a, b)
    if pick is not None and pick not in seen:
        out.append(("the scores handed to tie_set", sorted(seen), f"{pick} among them"))
    return out


def one_way(plan, way):
    want = way["plan"]
    out = [
        (f"todays_picks' {k}", plan.get(k), want[k])
        for k in ("day", "paused", "after", "order")
        if plan.get(k) != want[k]
    ]
    if out:
        return out
    out += by_name(
        "todays_picks' breakfasts", dict(plan["breakfasts"]), dict(want["breakfasts"])
    )
    if out:
        return out
    true = dict(want["breakfasts"])
    out += falling("the breakfasts", [(d, true[d]) for d, _ in plan["breakfasts"]])
    out += second(plan["rows"], way["second"])
    if out:
        return out
    top = plan["rows"][0] if plan["rows"] else None
    picks, short = [], 0
    if not want["paused"]:
        for meal, did, bits, tests in way["breakfast"]:
            picks.append([meal, did, bits, tests])
        if top:
            meal = "Another meal" if want["after"] else "Any meal"
            picks.append([meal, *top, [way["second"]["tests"][top[0]]]])
    if picks and way["gluten_day"]:
        short = 2 - way["gluten"] - bool(top and top[0] in way["second"]["gluten"])
    if [[p[0], p[1], p[3]] for p in plan["picks"]] != [
        [p[0], p[1], p[3]] for p in picks
    ]:
        return [("todays_picks' picks", plan["picks"], picks)]
    for a, b in zip(plan["picks"], picks, strict=True):
        out += score(f"todays_picks' bits for {a[1]}", a[2], b[2])
    if plan["gluten_short"] != short:
        out.append(("todays_picks' gluten_short", plan["gluten_short"], short))
    return out


def morning(plan, true):
    tries = [one_way(plan, way) for way in true["ways"]]
    if all(tries) and not true["all"]:
        return []
    return min(tries, key=len)


def judge(ask, answer, true):
    if "raised" in answer:
        return [("the call", f"raised {answer['raised']}", "an answer")]
    got = answer["got"]
    out = []
    if ask in ("meals", "second"):
        out += handed(answer["handed"], true["scored"], got[0][0] if got else None)
    if ask == "morning":
        known = dict(true["orders"])
        for way in true["ways"]:
            if plan_first(got) == plan_first(way["plan"]):
                known |= way.get("second", {}).get("scored", {})
        rows = got["rows"]
        out += handed(answer["handed"], known, rows[0][0] if rows else None)
    out += {
        "dishes": dishes,
        "challenges": challenges,
        "garlic": garlic,
        "meals": second,
        "second": second,
        "morning": morning,
    }[ask](got, true)
    if answer["changed"]:
        out.append(("the arguments after the call", "changed", "as they were"))
    return out


def plan_first(plan):
    return plan["order"] and plan["order"][0]
