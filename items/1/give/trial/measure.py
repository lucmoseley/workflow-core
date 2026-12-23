"""Scores 128 draws of one meal at 37 gaps after another meal, and prints what it cost.

python3 trial/measure.py            CPU seconds
python3 trial/measure.py --memory   peak memory of the process, MB
"""

import json
import os
import resource
import sys
import time
from pathlib import Path

os.environ["OPENBLAS_NUM_THREADS"] = os.environ["OMP_NUM_THREADS"] = "1"
ROOT = Path(__file__).resolve().parent.parent
os.chdir(ROOT)
sys.path.insert(0, str(ROOT / "scripts"))
import information  # noqa: E402
import numpy as np  # noqa: E402
import suspect_model as sm  # noqa: E402

CONFIG = json.loads(Path("plan/suspects.json").read_text(encoding="utf-8"))


def dish(name, **has):
    cafe = f"Cafe {name[0]}"
    full = f"{name} ({cafe})"
    return {"name": full, "cafe": cafe, "source": "recipe", "has": has}


def day(on, *meals):
    return {
        "id": on,
        "date": on,
        "watched": ["08:00", "20:00"],
        "meals": list(meals),
        "gas": [],
    }


LOG = {
    "dishes": {
        "bread": dish("Bread", garlic=[1, 3, 3]),
        "rice": dish("Rice", fat=[1, 1, 1]),
        "shake": dish("Shake", lactose=[1, 3, 3]),
        "curry": dish("Curry", onion=[1, 3, 3]),
    },
    "days": [
        day("2026-10-05", ["12:00", "curry"]),
        day("2026-11-01", ["09:00", "bread"], ["13:00", "shake"]),
        day("2026-11-02", ["09:00", "rice"], ["13:00", "shake"]),
    ],
}


def draw(model, seed):
    par = model.draw_prior(np.random.default_rng(seed))
    par.update(s=0.95, bg=0.02, clock=0.0, ksd=0.5, thr=np.full(model.d.n, 1.5))
    par.setdefault("chain", 0)
    w = np.exp(model.d.log_prior_sets - model.d.log_prior_sets.max())
    par.setdefault("post", w / w.sum())
    return par


def meal(model, **servings):
    v = np.zeros(model.d.n)
    for name, amount in servings.items():
        v[list(model.d.ids).index(name)] = amount
    return v


def main():
    model = sm.Model(CONFIG, sm.Data(CONFIG, LOG))
    n = 128
    draws = [draw(model, seed) for seed in range(n)]
    spread = [(2.0 + 0.25 * i, 1 / 37) for i in range(37)]
    began = time.process_time()
    bits, _ = information.gap_bits(
        model,
        draws,
        spread=spread,
        first=[meal(model, lactose=4)] * n,
        meals=[meal(model, lactose=1)] * n,
        groups=[np.arange(i, n, 32) for i in range(32)],
    )
    cpu = time.process_time() - began
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
    print(f"score {bits!r} bits, cpu {cpu:.2f} s, peak {peak:.0f} MB")
    if "--memory" in sys.argv:
        print(f"FIGURE {peak:.1f} MB")
    else:
        print(f"FIGURE {cpu:.3f} CPU s")


if __name__ == "__main__":
    main()
