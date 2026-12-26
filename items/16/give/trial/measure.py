import os
import secrets
import sys
from pathlib import Path

from spent import cpu_s

os.environ["OPENBLAS_NUM_THREADS"] = os.environ["OMP_NUM_THREADS"] = "1"
ROOT = Path(__file__).resolve().parent.parent
os.chdir(ROOT)
sys.path.insert(0, str(ROOT / "scripts"))
import made_up  # noqa: E402
import numpy as np  # noqa: E402
import picker  # noqa: E402

RUNS = int(os.environ.get("TRIAL_RUNS", 2))
SEED = int(os.environ.get("TRIAL_SEED") or secrets.randbits(31))
NEAR, FAR = 6, 2  # guess, #8587


def morning(day):
    """What scripts/suspects.py asks of the picker once a morning."""
    model, log, draws = day.model, day.log, day.draws
    scores = picker.dish_scores(model, log, draws)
    bare = picker.no_garlic(model, log, draws, day.seed)
    plan = picker.todays_picks(
        model,
        log,
        day.cands,
        draws,
        settings=day.settings,
        scores=scores,
        prices=day.prices,
        seed=day.seed,
        no_garlic_ids={did for did, *_ in bare},
    )
    return plan, picker.challenge_order(model, day.config, draws)


def main():
    print(f"seed {SEED}")
    spent = []
    for run in range(RUNS):
        rng = np.random.default_rng([SEED, run])
        gaps = (
            5
            * np.r_[
                rng.choice(np.arange(6, 72), NEAR, replace=False),
                rng.integers(72, 110, FAR),
            ]
        )
        day = made_up.make(
            int(rng.integers(2**31)), gaps=[int(g) for g in rng.permutation(gaps)]
        )
        began = cpu_s()
        plan, _ = morning(day)
        spent.append(cpu_s() - began)
        picks = "; ".join(f"{did} {bits:.6f} bits" for _, did, bits, _ in plan["picks"])
        print(f"morning {run + 1}: {picks}; {spent[-1]:.3f} CPU s", flush=True)
    print(f"FIGURE {sum(spent) / RUNS:.3f} CPU s")


if __name__ == "__main__":
    main()
