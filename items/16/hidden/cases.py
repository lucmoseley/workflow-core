"""The questions: each case makes a morning with trial/made_up.py, then asks the picker, changes something in place and asks again."""

import numpy as np
from trialset import seed_of

ALL = ["dishes", "challenges", "garlic", "meals", "second"]


class Dice:
    def __init__(self, n):
        self.rng = np.random.default_rng([8587, seed_of(n)])

    def whole(self, lo, hi):
        return int(self.rng.integers(lo, hi + 1))

    def real(self, lo, hi):
        return float(f"{self.rng.uniform(lo, hi):.4g}")

    def small(self, lo, hi):
        """A power of ten between these exponents."""
        return float(f"{10 ** self.rng.uniform(lo, hi):.3g}")

    def pick(self, *of):
        return of[self.whole(0, len(of) - 1)]

    def minutes(self, n, lo=10, hi=500):
        return [self.whole(lo, hi) for _ in range(n)]


def case(limit, steps, d, *, gaps=None, **size):
    size = {
        "gaps": gaps or d.minutes(2, 20, 350),
        "draws": d.whole(4, 7),
        "breakfasts": 2,
        "sides": 3,
        "logged": 3,
        "menu": 2,
        "others": d.whole(1, 3),
        "challenges": 2,
        **size,
    }
    given = ", ".join(f"{k}={v!r}" for k, v in size.items())
    return {
        "limit": limit,
        "make": f"made_up.make({d.whole(1, 2**30)}, {given})",
        "steps": steps,
    }


SMALL = {"logged": 2, "menu": 1, "sides": 2, "breakfasts": 1}


def limits():
    """One entry for each limit in task.md: {limit: cases}."""
    d = Dice(1)
    own = "Every score is right where each draw has its own chances of the trigger sets"
    out = {own: [case(own, [*ALL, "morning"], d) for _ in range(2)]}

    one = "Every score is right for a single draw"
    out[one] = [case(one, [*ALL, "morning"], d, draws=1, chains=1)]

    sure = "Every score is right where draws are certain of one trigger set, or all share the same chances"
    out[sure] = [
        case(
            sure,
            [
                f"for k, par in enumerate(day.draws): par['post'] = np.eye(1, 4096, ({d.whole(1, 4095)} + {d.whole(1, 999)} * k) % 4096)[0]",
                "dishes",
                "second",
                "for par in day.draws: par['post'] = day.draws[-1]['post'].copy()",
                "dishes",
                "second",
                f"for par in day.draws: par['post'] = np.random.default_rng({d.whole(1, 9999)}).dirichlet(np.ones(4096))",
                *ALL,
            ],
            d,
            **SMALL,
        )
    ]

    few = (
        "With fewer than 10 batches of draws there are no scores with a batch left out"
    )
    out[few] = [
        case(few, ["meals", "second"], d, draws=n, chains=n) for n in (9, d.whole(3, 8))
    ]
    batch = "The score with each batch of draws left out in turn is right"
    out[batch] = [
        case(batch, ["meals", "second", "morning"], d, draws=n, chains=c, **SMALL)
        for n, c in ((10, 10), (d.whole(23, 29), d.whole(11, 12)))
    ]

    gaps = "Scores are right at any gap: a minute, at the carry-over time, just inside the 6-hour window, at it and beyond it"
    out[gaps] = [
        case(gaps, ["second"], d, gaps=g, **SMALL)
        for g in (
            [1],
            [180],
            [179, 181],
            [359],
            [360],
            [d.whole(361, 600)],
            [d.whole(31, 59), 180, d.whole(200, 300), 359, 360, d.whole(361, 700)],
            [30 * d.whole(1, 11), 360],
        )
    ]

    none = "Scores are right where a meal holds none of a suspect, or nothing at all"
    out[none] = [
        case(
            none,
            [
                "day.log['dishes']['water'] = {'name': 'Water (Cafe B)', 'cafe': 'Cafe B', 'source': 'recipe', 'has': {}}",
                "dishes",
                "day.config['challenge_servings'] = [0.0, 0.0]",
                "challenges",
                f"day.config['challenge_servings'] = [{d.small(-19, -9)}, 0.0, {d.real(0.2, 30)}]",
                "challenges",
                "day.config['challenge_servings'] = [0.0]",
                "challenges",
            ],
            d,
            others=0,
        ),
        case(none, ["dishes", "meals", "second"], d, others=0),
    ]

    fires = "Scores are right for any chance that a trigger acts, from next to never to all but always"
    out[fires] = [
        case(fires, ALL, d, fix={"s": s}, **SMALL)
        for s in (d.small(-15, -9), d.small(-6, -3), 1 - d.small(-9, -5))
    ]
    far = "Scores are right for thresholds far out on either side"
    out[far] = [
        case(far, ALL, d, fix={"thr": x}, **SMALL)
        for x in (d.real(-65, -55), d.real(55, 65), d.real(5, 12))
    ]
    curve = "Scores are right for very narrow and very wide onset spreads"
    out[curve] = [
        case(curve, ["dishes", "challenges", "second"], d, onset_spread=x, **SMALL)
        for x in (d.real(0.015, 0.03), d.real(0.05, 0.1), d.real(4, 9))
    ]
    edge = "Scores are right with no background gas, a heavy one, and levels that never or always come"
    out[edge] = [
        case(edge, ["dishes", "second"], d, fix=fix, **SMALL)
        for fix in (
            {"bg": 0.0, "load": 0.0},
            {"bg": d.real(0.45, 0.4999), "am": d.real(4, 9), "load": d.real(0.5, 3)},
            {"g1": 0.0, "g0": 0.0, "h": 0.0},
            {"g1": 1.0, "g0": 1.0, "h": 1.0},
        )
    ]

    ties = "Between equal scores any of the leaders may win, by the present tie rule"
    out[ties] = [
        case(
            ties,
            [
                "for d in day.prices: day.prices[d] = 80000 if d.startswith('breakfast') else 20000",
                "morning",
                "for par in day.draws: par['s'] = 0.0",
                "morning",
                "meals",
            ],
            d,
            draws=n,
            chains=c,
            sides=6,
        )
        for n, c in ((d.whole(3, 6), 1), (11, 11))
    ]
    many = "Only the best 30 of a fifth of the draws are scored again on every draw"
    out[many] = [
        case(many, ["meals"], d, draws=15, chains=3, logged=20, menu=22),
        case(
            many,
            [
                "for d in day.prices: day.prices[d] = 70000 if d.startswith('breakfast') else 10000",
                "for d in day.log['dishes']: day.log['dishes'][d]['has'].setdefault('fat', [0.3, 1, 1 + len(d) % 3])",
                "morning",
            ],
            d,
            draws=11,
            chains=1,
            sides=8,
            breakfasts=1,
        ),
    ]
    rules = "The day's picks follow the settings: a pause, the end of the breakfasts, a floor no order reaches, the gluten days"
    out[rules] = [
        case(
            rules,
            [
                "day.settings['paused'] = [{'from': '2026-11-01', 'through': '2026-11-30', 'why': 'away'}]",
                "morning",
                "day.settings['paused'] = []",
                "day.settings['gluten_through'] = '2026-11-01'",
                "morning",
                "day.settings['breakfast_floor'] = 10**7",
                "morning",
                "day.settings.update(breakfast_floor=90000, cafe_breakfast_through='2026-11-01', gluten_through='2026-12-31')",
                "morning",
            ],
            d,
            **SMALL,
        )
    ]

    stale = "An answer depends on the values passed in this call alone, whatever was asked before"
    changes = [
        "for par in day.draws: par['post'] = par['post'][::-1].copy()",
        f"for par in day.draws: par['thr'][:] = {d.real(1.5, 2.5)}",
        f"for par in day.draws: par['s'] = {d.real(0.8, 0.95)}",
        f"for par in day.draws: par.update(bg={d.real(0.01, 0.1)}, am={d.real(3, 5)})",
        f"for par in day.draws: par.update(g0={d.real(0.6, 0.9)}, g1={d.real(0.1, 0.4)}, h={d.real(0.7, 0.9)}, load={d.real(0.1, 0.4)})",
        f"for par in day.draws: par['mu'] += {d.real(0.2, 0.6)}",
        "for par in day.draws: par['z'][:] = day.draws[-1]['z']",
        "for par in day.draws: par['z'][:] = 0",
    ]
    asked = ["dishes", "second", "meals", "challenges"]
    out[stale] = [
        case(
            stale,
            [*asked, *(s for c in changes for s in (c, "dishes", "second"))],
            d,
            **SMALL,
        ),
        case(
            stale,
            ["challenges", *(s for c in changes[:6] for s in (c, "challenges"))],
            d,
            **SMALL,
        ),
        case(
            stale,
            [
                "second",
                f"day.log['days'][0]['meals'] = [['08:00', 'breakfast-0'], ['{d.whole(9, 10):02d}:{d.whole(11, 59)}', 'dish-0']]",
                "second",
                f"day.log['days'].append({{**day.log['days'][-1], 'meals': [['07:00', 'dish-0'], ['{d.whole(11, 12)}:{d.whole(10, 59)}', 'dish-0']]}})",
                "second",
                "day.first = ('breakfast-0', 'side-1')",
                "second",
                "day.first = ('breakfast-1',)",
                "second",
                "garlic",
                "meals",
                f"day.seed += {d.whole(1, 99)}",
                "garlic",
                "meals",
                "second",
                "for c in day.cands.values(): c['dish']['has'] = {k: [p, 4, 4] for k, (p, _, _) in c['dish']['has'].items()}",
                "meals",
                "second",
                "garlic",
                f"day.config['challenge_servings'] = [{d.real(1, 6)}]",
                "challenges",
                f"day.config['challenge_servings'] = [{d.real(1, 6)}, {d.real(1, 6)}]",
                "challenges",
            ],
            d,
            **{**SMALL, "breakfasts": 2, "gaps": d.minutes(2, 40, 170)},
        ),
        case(
            stale,
            [
                "dishes",
                "second",
                f"day.config['carry_over']['window_h'] = {d.whole(4, 5)}",
                f"day.config['priors']['onset']['kernel_log_sd'] = {d.real(0.8, 1.4)}",
                f"day.config['priors']['load']['median_h'] = {d.real(1, 2)}",
                "import suspect_model",
                "day.model = suspect_model.Model(day.config, suspect_model.Data(day.config, day.log))",
                "dishes",
                "second",
            ],
            d,
            **{**SMALL, "gaps": [d.whole(185, 235), d.whole(20, 100)]},
        ),
        case(
            stale,
            [
                "second",
                "day.draws = day.draws[::-1]",
                "second",
                "del day.draws[1:]",
                "second",
                "dishes",
            ],
            d,
            draws=11,
            chains=11,
            **SMALL,
        ),
    ]
    return out


def mornings():
    """Whole mornings of every size, nearer the real thing."""
    out = []
    for n, (draws, chains) in enumerate(
        ((12, 12), (40, 2), (1, 1), (26, 13), (70, 3), (200, 4), (17, 1), (11, 11))
    ):
        d = Dice(100 + n)
        big = draws >= 70
        out.append(
            case(
                "The scores, their error estimates and the picks stay the same",
                ["morning", *([] if big else ALL)],
                d,
                gaps=[
                    *d.minutes(d.whole(1, 3), 12, 359),
                    *d.minutes(d.whole(0, 1), 360, 700),
                ],
                draws=draws,
                chains=chains,
                breakfasts=2 if big else d.whole(2, 5),
                sides=d.whole(2, 7),
                logged=d.whole(2, 3 if big else 6),
                menu=1 if big else d.whole(1, 6),
                others=d.whole(1, 5),
            )
        )
    return out
