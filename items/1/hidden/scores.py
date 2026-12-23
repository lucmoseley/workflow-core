"""Scores hidden draws and meals with the tree named on the command line, and prints them as JSON."""

import copy
import json
import os
import sys
from pathlib import Path

os.environ["OPENBLAS_NUM_THREADS"] = os.environ["OMP_NUM_THREADS"] = "1"
ROOT = Path(sys.argv[1])
os.chdir(ROOT)
sys.path[:0] = [str(ROOT / "scripts"), str(Path(__file__).resolve().parent)]
import information  # noqa: E402
import numpy as np  # noqa: E402
import suspect_model as sm  # noqa: E402

CONFIG = json.loads(Path("plan/suspects.json").read_text(encoding="utf-8"))
FIRST = {"cafe": "Cafe A", "source": "recipe"}
DISHES = {
    "pie": {"name": "Pie (Cafe A)", **FIRST, "has": {"fructose": [1, 2, 4]}},
    "stew": {
        "name": "Stew (Cafe A)",
        **FIRST,
        "has": {"onion": [1, 2, 3], "fat": [1, 1, 2]},
    },
    "tea": {"name": "Tea (Cafe A)", **FIRST, "has": {"lactose": [1, 1, 2]}},
}


def day(on, *meals):
    return {
        "id": on,
        "date": on,
        "watched": ["07:30", "21:00"],
        "meals": list(meals),
        "gas": [],
    }


LOG = {
    "dishes": DISHES,
    "days": [
        day("2026-10-11", ["09:15", "pie"], ["12:45", "stew"]),
        day("2026-10-12", ["10:00", "tea"], ["15:30", "pie"]),
        day("2026-10-14", ["11:00", "stew"]),
    ],
}


def draw(model, seed):
    rng = np.random.default_rng(seed)
    par = model.draw_prior(rng)
    par.update(
        s=float(rng.uniform(0.6, 0.98)),
        bg=float(rng.uniform(0.005, 0.08)),
        clock=float(rng.uniform(-0.2, 0.2)),
        ksd=float(rng.uniform(0.3, 0.7)),
        thr=rng.uniform(0.5, 2.5, model.d.n),
    )
    par.setdefault("chain", seed % 4)
    w = np.exp(model.d.log_prior_sets - model.d.log_prior_sets.max()) * rng.gamma(
        0.5, size=len(model.d.log_prior_sets)
    )
    par["post"] = w / w.sum()
    return par


def meals(model, seed, most, n):
    """One meal a draw: up to `most` suspects, the same ones for every draw, in amounts of its own."""
    rng = np.random.default_rng(seed)
    held = rng.choice(model.d.n, size=most, replace=False)
    out = []
    for _ in range(n):
        v = np.zeros(model.d.n)
        v[held] = rng.uniform(0.2, 4.0, most)
        out.append(v)
    return out


def split(n, k):
    return [np.arange(i, n, k) for i in range(k)]


def main():
    short = copy.deepcopy(CONFIG)
    short["onset_window"]["h"] = 3
    out = {}

    def keep(name, got):
        bits, rest = got
        out[name] = [float(bits), np.asarray(rest, float).tolist()]

    for tag, config in (("plan", CONFIG), ("short", short)):
        model = sm.Model(config, sm.Data(config, LOG))
        window = float(model.d.onset_window_h)
        n = 16
        draws = [draw(model, 9000 + s) for s in range(n)]
        none = [np.zeros(model.d.n)] * n
        near = [(0.6, 0.15), (1.1, 0.05), (2.45, 0.3), (window - 0.1, 0.1)]
        far = [(window, 0.25), (window + 2.2, 0.15)]
        for seed, a, b in ((1, 1, 1), (2, 2, 3), (3, 3, 2)):
            first, second = (
                meals(model, 100 + seed, a, n),
                meals(model, 200 + seed, b, n),
            )
            for gaps, spread in (("both", near + far), ("near", near), ("far", far)):
                keep(
                    f"{tag} gap {seed} {gaps}",
                    information.gap_bits(
                        model,
                        draws,
                        spread=spread,
                        first=first,
                        meals=second,
                        groups=split(n, 4),
                    ),
                )
        first, second = meals(model, 301, 2, n), meals(model, 302, 2, n)
        for name, x, y, groups in (
            ("nothing first", none, second, split(n, 4)),
            ("nothing second", first, none, split(n, 4)),
            (
                "uneven groups",
                first,
                second,
                [np.arange(3), np.arange(3, 11), np.arange(11, n)],
            ),
            ("one draw a group", first, second, [[k] for k in range(n)]),
        ):
            keep(
                f"{tag} {name}",
                information.gap_bits(
                    model, draws, spread=near + far, first=x, meals=y, groups=groups
                ),
            )
        for when in ("before", "after"):
            keep(
                f"{tag} {when} the draws change in place",
                information.gap_bits(
                    model,
                    draws,
                    spread=near + far,
                    first=first,
                    meals=second,
                    groups=split(n, 4),
                ),
            )
            for par in draws:
                par["bg"] *= 1.7
                par["post"] = par["post"][::-1].copy()
        keep(
            f"{tag} run",
            information.run_bits(
                model, draws, list(zip(first, second, strict=True)), split(n, 4)
            ),
        )
        keep(f"{tag} meal", information.meal_bits(model, draws, second, split(n, 4)))
        out[f"{tag} of meals"] = [
            float(
                information.of_meals(
                    model, draws, [[a, b] for a, b in zip(first, second, strict=True)]
                )
            ),
            [],
        ]
    print(json.dumps(out))


main()
