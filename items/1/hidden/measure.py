import os
import sys
from pathlib import Path

os.environ["OPENBLAS_NUM_THREADS"] = os.environ["OMP_NUM_THREADS"] = "1"
ROOT, HERE = Path.cwd(), Path(__file__).resolve().parent
sys.path[0:1] = [str(ROOT / "trial"), str(ROOT / "scripts"), str(HERE)]
import information  # noqa: E402
import inputs  # noqa: E402
import measure as agents  # noqa: E402
import suspect_model as sm  # noqa: E402
from spent import cpu_s, peak_mb  # noqa: E402


def main():
    model = sm.Model(agents.CONFIG, sm.Data(agents.CONFIG, agents.LOG))
    draws, given = inputs.like_the_sampler(model, int(os.environ["TRIAL_SEED"]))

    def score():
        return information.gap_bits(model, draws, **given)

    if "--memory" in sys.argv:
        (bits, _), peak = peak_mb(score)
        figure = f"{peak:.1f} MB"
    else:
        began = cpu_s()
        bits, _ = score()
        figure = f"{cpu_s() - began:.3f} CPU s"
    print(f"score {bits!r} bits")
    print(f"FIGURE {figure}")


if __name__ == "__main__":
    main()
