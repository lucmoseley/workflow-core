import os
import sys
from pathlib import Path

os.environ["OPENBLAS_NUM_THREADS"] = os.environ["OMP_NUM_THREADS"] = "1"
ROOT = Path(__file__).resolve().parent.parent
os.chdir(ROOT)
sys.path[:0] = [str(ROOT / "scripts"), str(ROOT / "tests")]
import day_snapshot as ds  # noqa: E402
import numpy as np  # noqa: E402
import suspect_model as sm  # noqa: E402
from spent import cpu_s  # noqa: E402

n = int(sys.argv[1]) if len(sys.argv) > 1 else 60
_, log, model = sm.load_inputs(ds.CONFIG, ds.MEALS, ds.ZONES)
sampler = sm.Sampler(model, np.random.default_rng(7))
for _ in range(5):
    sampler.sweep()
costs = []
for _ in range(3):
    began = cpu_s()
    for _ in range(n):
        sampler.sweep()
    costs.append((cpu_s() - began) / n * 1000)
print(
    f"{len(log['days'])} days, {n} sweeps a batch, ms a sweep: {[round(c, 1) for c in costs]}"
)
print(f"FIGURE {min(costs):.2f} CPU ms a sweep")
