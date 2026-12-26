import numpy as np
from trialset import seed_of

IMPORTS = """import sys; sys.path[:0] = ["trial", "scripts"]
import numpy as np, measure, information, suspect_model as sm
"""
PARTS = {
    "model(": """def model(window, carry):
    c = dict(measure.CONFIG)
    c["onset_window"] = {**c["onset_window"], "h": window}
    c["carry_over"] = {**c["carry_over"], "window_h": carry}
    return sm.Model(c, sm.Data(c, measure.LOG))
""",
    "draw(": """def draw(seed, **fix):
    r = np.random.default_rng(seed)
    w = r.gamma(0.5, size=2**14)
    return {**m.draw_prior(r), "post": w / w.sum(), "chain": 0, **fix}
""",
    "eat(": """def eat(seed, foods, n):
    v = np.zeros((n, 14))
    v[:, foods] = np.random.default_rng(seed).uniform(0.2, 4, (n, len(foods)))
    return list(v)
""",
    "bits_of(": """def bits_of(got):
    return float(got[0])
""",
    "score()": """def score():
    return information.gap_bits(m, d, spread=w, first=a, meals=b, groups=g)
""",
}
MODEL = "sm.Model(measure.CONFIG, sm.Data(measure.CONFIG, measure.LOG))"
SCORE = "information.gap_bits(m, d, spread=w, first=a, meals=b, groups=g)"
AGAIN = "score()"
CALLS = ("information.", AGAIN, "bits_of(")
RUNS = "[[x, y] for x, y in zip(a, b)]"
SAME = (
    "The numbers stay the same to 1 part in 10^9, for any draws, meals, gaps and groups"
)
EVERY = "Use no approximation: do not score fewer draws, gaps or outcomes"
ALONE = "The numbers stay the same for any draws, meals, gaps and groups, whatever was asked before"
KEPT = "`gap_bits` keeps its name, its arguments and what it returns"
OTHERS = "The other scores in scripts/information.py, which other scripts read, stay the same"
WINDOW = 6.0


class Case:
    def __init__(self, number, limit, kind, n=8):
        self.seed, self.n = seed_of(1000 * number), n
        self.limit, self.kind = limit, kind
        self.rng = np.random.default_rng([self.seed, 7])
        self.code, self.also = {"m": MODEL, "d": self.draws()}, []
        self.meals(2, 2).gaps(self.some_gaps(3)).split(min(n, 3))
        self.steps = [SCORE]

    def whole(self, low, high):
        return int(self.rng.integers(low, high))

    def draws(self, fix="", n=None):
        given = f"s, {fix}" if fix else "s"
        return (
            f"[draw({given}) for s in range({self.seed}, {self.seed + (n or self.n)})]"
        )

    def every(self, fix, before=""):
        self.code["m"] += before
        self.code["d"] = self.draws(fix)
        return self

    def one_posterior(self):
        return self.every("post=p", f'; p = draw({self.seed - 1})["post"]')

    def foods(self, count):
        return sorted(int(i) for i in self.rng.choice(14, count, replace=False))

    def meals(self, first, second):
        one, two = (self.foods(x) if isinstance(x, int) else x for x in (first, second))
        self.code["a"] = f"eat({self.seed}, {one}, {self.n})"
        self.code["b"] = f"eat({self.seed + 1}, {two}, {self.n})"
        return self

    def some_gaps(self, near, far=1):
        close = self.rng.integers(2, 100 * WINDOW, near) / 100
        past = np.round(WINDOW + self.rng.uniform(0, 5, far), 2)
        return [*close.tolist(), *past.tolist()]

    def gaps(self, gaps, weights=None):
        if weights is None:
            parts = self.rng.dirichlet(np.ones(len(gaps)))
            weights = [round(float(p) + 0.001, 3) for p in parts]
        self.code["w"] = str(list(zip(gaps, weights, strict=True)))
        return self

    def split(self, count):
        self.code["g"] = f"[np.arange(i, {self.n}, {count}) for i in range({count})]"
        return self

    def put(self, **code):
        self.code |= code
        return self

    def and_then(self, *lines):
        self.also += lines
        return self

    def ask(self, *steps):
        self.steps = list(steps)
        return self

    def plain(self):
        make = "; ".join([*(f"{k} = {v}" for k, v in self.code.items()), *self.also])
        text = " ".join([make, *self.steps])
        return {
            "limit": self.limit,
            "kind": self.kind,
            "setup": IMPORTS + "".join(t for k, t in PARTS.items() if k in text),
            "make": make,
            "steps": self.steps,
            "calls": [i for i, x in enumerate(self.steps) if x.startswith(CALLS)],
        }


class Cases(list):
    def __init__(self, first):
        super().__init__()
        self.first = first

    def add(self, limit, kind, n=8):
        self.append(Case(self.first + len(self), limit, kind, n))
        return self[-1]

    def plain(self):
        return [case.plain() for case in self]


def at_random(cases, count):
    for _ in range(count):
        rng = np.random.default_rng([seed_of(cases.first + len(cases)), 3])
        n = int(rng.integers(2, 16))
        case = cases.add(SAME, "drawn at random", n)
        case.meals(int(rng.integers(1, 4)), int(rng.integers(1, 4)))
        case.gaps(case.some_gaps(int(rng.integers(1, 5)), int(rng.integers(0, 3))))
        case.split(int(rng.integers(1, n + 1)))


def posteriors(cases):
    cases.add(SAME, "one posterior shared by every draw").one_posterior()
    many = cases.add(SAME, "one posterior shared by every draw, a group each", 12)
    many.one_posterior().split(12)
    odd = cases.add(SAME, "a posterior that differs in two trigger sets", 10)
    i, j, k = odd.whole(0, 2**13), odd.whole(2**13, 2**14), odd.whole(1, 10)
    odd.every("post=p.copy()", f'; p = draw({odd.seed - 1})["post"]')
    odd.and_then(f'd[{k}]["post"][[{i}, {j}]] = p[[{j}, {i}]]').split(10)
    alike = cases.add(SAME, "posteriors a little apart", 6)
    alike.one_posterior().and_then(
        "d = [{**x, 'post': q / q.sum()} for k, x in enumerate(d) "
        "for q in [p * (1 + 1e-4 * np.sin(k * np.arange(2**14)))]]"
    )
    sure = cases.add(SAME, "each draw sure of one trigger set", 9)
    sure.every(f"post=np.eye(1, 2**14, s * {2 * sure.whole(100, 999) + 1} % 2**14)[0]")
    cases.add(SAME, "every draw sure of the same trigger set").every(
        f"post=np.eye(1, 2**14, {sure.whole(1, 2**14)})[0]"
    )
    cases.add(SAME, "trigger sets that no draw believes in").and_then(
        "d = [{**x, 'post': q / q.sum()} for x in d for q in [x['post'] * (np.arange(2**14) % 3 > 0)]]"
    )
    same = cases.add(SAME, "draws that differ in their posteriors alone", 11)
    same.every('post=draw(s)["post"]').split(11)
    same.code["d"] = same.code["d"].replace("draw(s,", f"draw({same.seed},", 1)
    twice = cases.add(SAME, "one draw given many times", 7)
    twice.put(d=f"[draw({twice.seed})] * 7")
    table = cases.add(SAME, "posteriors that are the columns of one table", 5)
    table.and_then(
        "t = np.stack([x['post'] for x in d], 1); d = [{**x, 'post': t[:, k]} for k, x in enumerate(d)]"
    )


def eaten(cases):
    zero = "[np.zeros(14)] * {}"
    same = cases.add(SAME, "every draw with the same two meals", 9)
    same.put(a=f"eat({same.seed}, [7], 1) * 9", b=f"eat({same.seed + 1}, [7], 1) * 9")
    odd = cases.add(SAME, "one draw's meal unlike the others'", 9)
    odd.put(b=f"eat({odd.seed}, {odd.foods(2)}, 1) * 8 + eat(4, {odd.foods(3)}, 1)")
    for n in (7, 12):
        case = cases.add(SAME, "foods that differ from draw to draw", n)
        case.put(
            a=f"[eat(s, s * np.array([5, 9]) % 14, 1)[0] for s in range({case.seed}, {case.seed + n})]",
            b=f"[eat(s, [s % 13, 13], 1)[0] for s in range({case.seed + 50}, {case.seed + 50 + n})]",
        )
        case.gaps(case.some_gaps(2)).split(n)
    big = cases.add(SAME, "ten foods in two meals", 3)
    foods = big.foods(10)
    big.meals(foods[::2], foods[1::2]).gaps(big.some_gaps(1))
    cases.add(SAME, "nothing eaten first").put(a=zero.format(8))
    cases.add(SAME, "nothing eaten second").put(b=zero.format(8))
    cases.add(SAME, "nothing eaten first in some draws").and_then(
        "a[1][:] = a[4][:] = 0"
    )
    past = cases.add(SAME, "nothing eaten, gaps past the window")
    past.put(a=zero.format(8), b=zero.format(8)).gaps(past.some_gaps(0, 2))
    every = cases.add(SAME, "all fourteen foods in two meals", 2)
    every.meals(list(range(0, 14, 2)), list(range(1, 14, 2))).gaps([4.35]).split(2)
    cases.add(SAME, "meals given as one table").and_then(
        "a, b = np.array(a), np.array(b)"
    )
    whole = cases.add(SAME, "whole servings given as whole numbers", 6)
    whole.and_then("a, b = ([np.ceil(v).astype(int) for v in x] for x in (a, b))")
    few = cases.add(SAME, "a trace of one food and a heap of another")
    one, two = few.foods(2)
    few.meals([one, two], [one, two]).and_then(
        f"b[3][{one}] = 1e-9; a[5][{two}] = 1e6; b[6][{two}] = 1e-300"
    )


def grouped(cases):
    cases.add(SAME, "one draw", 1)
    cases.add(SAME, "one draw a group", 12).split(12)
    cases.add(SAME, "nine groups", 11).split(9)
    cases.add(SAME, "ten groups", 13).split(10)
    cases.add(SAME, "empty groups", 9).put(g="[[], range(0, 4), [], range(4, 9), []]")
    cases.add(SAME, "empty groups among twelve", 9).put(
        g="[[]] + [[k] for k in range(9)] + [[], []]"
    )
    cases.add(SAME, "one group of most draws", 23).put(
        g="[range(0, 13)] + [[k] for k in range(13, 23)]"
    )
    cases.add(SAME, "groups that share draws").put(g="[range(0, 6), range(3, 8), [2]]")
    cases.add(SAME, "draws in no group", 10).put(g="[[7, 1], [4], [9, 0, 2]]")
    mixed = cases.add(SAME, "groups in no order", 11)
    order = [int(k) for k in mixed.rng.permutation(11)]
    mixed.put(g=str([order[:2], order[2:7], order[7:]]))
    long = cases.add(SAME, "150 draws in 31 groups", 150)
    long.meals(1, 2).gaps(long.some_gaps(1)).split(31)
    batch = cases.add(SAME, "130 draws in batches one after the other", 130)
    batch.meals(1, 1).gaps(batch.some_gaps(1, 0))
    batch.put(g="np.array_split(np.arange(130), 13)")


def spread(cases):
    twice = cases.add(SAME, "gaps given twice")
    x, y = twice.some_gaps(1)
    twice.gaps([x, y, x, y, y, x])
    cases.add(SAME, "one gap").gaps([round(cases[-1].some_gaps(1)[0], 2)])
    cases.add(SAME, "one minute between the meals").gaps([1 / 60, 2 / 60])
    cases.add(SAME, "gaps at the edges of the half-hour slots").gaps(
        [0.5, 0.5 + 5e-7, 0.5 + 2e-6, 1.0, 1.0 - 1e-9, 5.5]
    )
    cases.add(SAME, "gaps at the end of the carry-over").gaps(
        [3.0, 3.0 - 1e-9, 3.0 + 1e-9, 2.99]
    )
    cases.add(SAME, "gaps at the end of the onset window").gaps(
        [6.0, 6.0 - 1e-9, 6.0 - 1e-3, 6.0 + 1e-9, 24.0]
    )
    cases.add(SAME, "every gap past the window").gaps([6.0, 7.5, 11.25, 7.5])
    cases.add(SAME, "every gap inside the window").gaps([5.75, 0.2, 2.9, 3.4])
    cases.add(SAME, "gaps of whole hours").gaps([3, 1, 5, 6, 7])
    many = cases.add(SAME, "forty gaps", 3)
    many.meals(1, 1).put(
        w=f"[(x, 0.025) for x in np.random.default_rng({many.seed}).uniform(0.1, 8, 40).round(2)]"
    )
    cases.add(SAME, "weights that differ by 10^9").gaps(
        [1.7, 4.4, 8.0], [1.0, 1e-9, 1e-5]
    )
    cases.add(SAME, "weights that do not add up to 1").gaps(
        [2.6, 5.1, 9.0], [0.0, 3.5, 1.25]
    )


EXTREMES = {
    "a chance to fire near 0": "s=1e-12",
    "a chance to fire near 1": "s=1 - 1e-9",
    "every food sure to fire": "s=1.0, thr=np.full(14, -60.0), ksd=0.5",
    "thresholds near -60": "thr=np.full(14, -60.0)",
    "thresholds near 60": "thr=np.full(14, 60.0)",
    "a very narrow spread of onsets": "ksd=0.02",
    "a very wide spread of onsets": "ksd=8.0",
    "no share for the heavier levels": "g0=0.0, g1=0.0, h=0.0, h0=0.0",
    "a full share for the heavier levels": "g0=1.0, g1=1.0, h=1.0, h0=1.0",
    "no background gas": "bg=0.0",
    "gas all day": "bg=0.99",
    "no load": "load=0.0",
    "a heavy load": "load=9.0",
    "gas far likelier late in the day": "clock=0.6",
    "gas far likelier early in the day": "clock=-0.6",
    "gas far likelier after a meal": "am=20.0",
    "onsets within a minute": "mu=np.full(14, -5.0)",
    "onsets after a week": "mu=np.full(14, 5.0)",
}


def extremes(cases, kinds=EXTREMES):
    for kind in kinds:
        cases.add(SAME, kind, 6).every(EXTREMES[kind])
    some = cases.add(SAME, "one draw at an extreme", 7)
    some.and_then('d[2]["s"] = 1e-12; d[4]["ksd"] = 0.02; d[5]["bg"] = 0.99')
    for size in (4, 40):
        light = cases.add(SAME, "a meal that teaches almost nothing", 12)
        light.one_posterior().put(a="[np.zeros(14)] * 12").meals([], [7]).split(12)
        light.and_then(f"b = [v / {size} for v in b]")


CHANGES = {
    "a draw's numbers changed in place": 'd[3]["bg"] *= 1.5; d[0]["s"] *= 0.8',
    "a draw's arrays changed in place": 'd[2]["mu"] += 0.3; d[4]["thr"] -= 0.4',
    "a draw's posterior changed in place": 'd[1]["post"][:] = d[1]["post"][::-1].copy()',
    "two draws' posteriors swapped": 'd[0]["post"], d[5]["post"] = d[5]["post"], d[0]["post"]',
    "a meal changed in place": "b[2] *= 1.75; a[6] *= 0.5",
    "a gap changed in place": "w[0] = (w[0][0] + 0.25, w[0][1])",
    "a weight changed in place": "w[1] = (w[1][0], w[1][1] + 0.125)",
    "the groups changed in place": "g[0] = g[0][:-1]",
    "new draws in the old ones' place": "d[:] = [draw(s) for s in range({0}, {0} + 8)]",
}


def changed(cases, kinds=CHANGES):
    for kind in kinds:
        case = cases.add(ALONE, kind)
        case.ask(AGAIN, CHANGES[kind].format(case.seed + 500), AGAIN)
    again = cases.add(ALONE, "the same draws under another model, then the first again")
    again.put(m="model(6, 3)")
    again.ask(
        AGAIN, "k, m = m, model(3, 3)", AGAIN, "m = model(6, 4)", AGAIN, "m = k", AGAIN
    )


def others(cases):
    run = f"information.run_bits(m, d, {RUNS}, g)"
    cases.add(OTHERS, "`run_bits`, a run of two meals", 11).split(11).ask(run)
    cases.add(OTHERS, "`meal_bits`, one meal").ask("information.meal_bits(m, d, b, g)")
    cases.add(OTHERS, "`of_meals`, asked twice").ask(
        f"information.of_meals(m, d, {RUNS})",
        "b[1] *= 2",
        f"information.of_meals(m, d, {RUNS})",
    )
    kept = cases.add(OTHERS, "`Draws`, whose scores are kept on disk under a key")
    kept.ask(
        "d = information.Draws(d, key='one', model=m)",
        AGAIN,
        AGAIN,
        "b = [2 * v for v in b]",
        AGAIN,
        f"d = information.Draws({kept.draws().replace('draw(s)', 'draw(s + 500)')}, key='two', model=m)",
        AGAIN,
    )


def one_group_alone(cases):
    case = cases.add(SAME, "outcomes that only one group thinks likely", 12)
    case.gaps(case.some_gaps(2)).split(12)
    rare = 'dict.fromkeys(["g0", "g1", "h", "h0"], 1e-8)'
    case.and_then(f"[x.update({rare}) for x in d[1:]]")


def many():
    cases = Cases(1)
    posteriors(cases)
    eaten(cases)
    grouped(cases)
    spread(cases)
    extremes(cases)
    changed(cases)
    others(cases)
    at_random(cases, 14)
    one_group_alone(cases)
    return cases.plain()


def returned(cases):
    cases.add(KEPT, "ten groups, each left out in turn", 10).split(10)
    cases.add(KEPT, "nine groups, none left out", 10).split(9)


def numbers(cases):
    some = cases.add(SAME, "any draws", 11)
    some.and_then('d[2]["s"] = 1e-12; d[4]["thr"][:] = -60; d[5]["ksd"] = 4.0')
    some.split(11)
    cases.add(SAME, "any meals", 9).meals(4, 3).and_then("a[3][:] = 0; b[5] *= 1e-3")
    gaps = cases.add(SAME, "any gaps")
    gaps.gaps([*gaps.some_gaps(3), 3.0, 6.0, 6.0, 0.5])
    odd = cases.add(SAME, "any groups", 21)
    odd.put(g="[[], range(2, 9), [1], *([k] for k in range(9, 20))]")


def nothing_dropped(cases):
    draw = cases.add(EVERY, "one draw of eighty unlike the rest", 80)
    draw.meals(1, 1).gaps(draw.some_gaps(1, 0)).split(4)
    draw.put(d=f"[draw({draw.seed})] * 79 + [draw({draw.seed + 1})]")
    draw.put(b=f"eat({draw.seed + 1}, {draw.foods(1)}, 1) * 80")
    gap = cases.add(EVERY, "one gap of little weight")
    near, far = gap.some_gaps(1)
    gap.gaps([near, far, near / 2, far], [0.4, 0.4, 1e-6, 0.2])
    rare = cases.add(EVERY, "outcomes that come about once in 100,000 meals")
    rare.every("g0=1e-3, g1=1e-3, h=1e-2, h0=1e-2")


def asked_again(cases):
    draws = cases.add(ALONE, "asked, two draws changed in place, asked again")
    draws.ask(AGAIN, 'd[3]["s"] *= 0.7; d[6]["post"][:] = d[1]["post"]', AGAIN)
    meals = cases.add(ALONE, "asked, two meals changed in place, asked again")
    meals.ask(AGAIN, "b[2] *= 1.5; a[7] *= 0.4", AGAIN)
    fresh = cases.add(ALONE, "asked with other draws, then with the first again")
    other = fresh.draws().replace("draw(s)", "draw(s + 500)")
    fresh.ask(AGAIN, f"k, d = d, {other}", AGAIN, "d = k", AGAIN)


def limits(*, no_gaps_too):
    cases = Cases(501)
    returned(cases)
    numbers(cases)
    nothing_dropped(cases)
    asked_again(cases)
    others(cases)
    if no_gaps_too:
        cases.add(SAME, "no gaps at all").put(w="[]").ask("bits_of(score())")
    return cases.plain()
