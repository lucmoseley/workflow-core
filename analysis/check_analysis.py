#!/usr/bin/env python3
"""Checks of the analysis on made-up trials whose truth is known: python3 analysis/check_analysis.py"""
import json
import os
import pathlib
import subprocess
import sys
import tempfile

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import stats as st


FAIL = 0.15  # guess, #8452
NOISE = 0.55  # guess, #8452: the middle of 0.4 to 0.7


def fake(effect, rng, noise=NOISE, fail=FAIL, items=12, runs=8):
    """Item-mean differences of one made-up trial."""
    d = []
    for _ in range(items):
        room = rng.uniform(0.7, 2.3)
        arm = lambda e: np.where(rng.random(runs) < fail, 0, np.maximum(room + e + rng.normal(0, noise, runs), -0.5)).mean()
        d.append(arm(effect) - arm(0))
    return d


rng = np.random.default_rng(8455)
assert st.flip_p([1] * 12) == 1 / 4096
assert abs(st.flip_p([1, -1]) - 0.75) < 1e-12
assert st.best_of([0, 1, 2]) == 2 and st.best_of([0, 0, 0, 4]) == 3
assert st.often([1, 1], [0, 1]) == 0.75
assert abs(st.more_frequent_p(5, 10, 0, 10) - 0.0163) < 1e-3
false_wins = np.mean([st.flip_p(fake(0, rng)) <= 0.05 for _ in range(1500)])
assert 0.03 < false_wins < 0.07, false_wins
found = np.mean([st.flip_p(fake(np.log(2), rng)) <= 0.05 for _ in range(300)])
assert found > 0.9, found
held = np.mean([lo <= (1 - FAIL) * np.log(1.5) <= hi for lo, hi in (st.flip_interval(fake(np.log(1.5), rng)) for _ in range(150))])
assert held > 0.88, held

with tempfile.TemporaryDirectory() as home:
    home = pathlib.Path(home)
    key, scores = [], []
    truth = {"none": 0.7, "reasonable": 0.8, "hard": 1.0, "extreme": 1.6, "several": 0.9}
    for arm, gain in truth.items():
        for item in [*range(1, 11), 12, 13, 14]:
            for i in range(5):
                name = f"{arm}{item}-{i}"
                key.append({"event": "start", "name": name, "id": name, "round": i + 1, "arm": arm, "item": item})
                end = {"costUsd": 2}
                key.append({"event": "done", "name": name, "minutes": 10, "stop": end, **({"keptGoing": end} if arm == "reasonable" else {})})
                for which in ["stop"] + (["kept-going"] if arm == "reasonable" else []):
                    s = float(gain + rng.normal(0, 0.2))
                    scores.append({"name": name, "which": which, "item": str(item), "score": s, "zero": [], "falseClaim": False, "broken": [], "edited": []})
    key.append({"event": "start", "name": "void", "id": "extreme1-0", "round": 1, "arm": "extreme", "item": 1})
    key.append({"event": "void", "name": "void"})
    scores.append({"name": "void", "which": "stop", "item": "1", "score": -99, "zero": [], "falseClaim": True, "broken": [], "edited": []})

    def run():
        plan = [{"id": k["id"], "round": k["round"], "item": k["item"], "arm": k["arm"]} for k in key if k["event"] == "start" and k["name"] != "void"]
        for n, r in (("key", key), ("scores", scores), ("judged", judged), ("judged-second", second), ("plan", plan)):
            (home / f"{n}.jsonl").write_text("\n".join(map(json.dumps, r)))
        out = subprocess.run([sys.executable, pathlib.Path(__file__).parent / "analyse.py", "--json"], env={**os.environ, "TRIAL_HOME": str(home)}, capture_output=True, text=True)
        assert out.returncode == 0, out.stderr
        return json.loads(out.stdout)

    judged = [{"name": s["name"], "which": s["which"], "broken": False} for s in scores]
    second = []
    r = run()
    assert r["verdict"] == "extreme is a candidate", (r["tests"], r["missing"])
    keep = judged.pop(0)
    assert run()["verdict"].startswith("none yet")
    judged.append(keep)
    keep = scores.pop(0)
    assert run()["missing"]["finished runs not scored"]
    scores.insert(0, keep)
    key.append({"event": "void", "name": "extreme2-1"})
    late = run()
    assert late["arms"]["extreme"]["runs"] == 59 and late["missing"]["planned runs not finished"] == ["extreme2-1"], late["missing"]
    key.pop()
    for j in judged:
        j["broken"] = j["name"].startswith("extreme")
    late = run()
    assert late["arms"]["extreme"]["failed"] == 0 and late["missing"]["runs found broken and not read twice"], late["missing"]
    second = [{**j, "broken": False} for j in judged]
    assert run()["verdict"] == "extreme is a candidate"
    second = [dict(j) for j in judged]
    late = run()
    assert late["missing"]["runs that set off the second round, which the plan lacks"] and late["verdict"].startswith("none yet")
    assert late["arms"]["extreme"]["mean"] == 1 and late["arms"]["extreme"]["failed"] == 60
    for j in judged:
        j["broken"] = False
    for s in scores:
        s["falseClaim"] = s["name"].startswith("extreme14")
    assert run()["arms"]["extreme"]["false"] == 5
    assert r["arms"]["extreme"]["runs"] == 60 and abs(np.log(r["arms"]["extreme"]["mean"]) - 1.6) < 0.1
    for s in scores:
        if s["name"].startswith("extreme"):
            s["falseClaim"] = s["name"].endswith(("0", "1"))
    r = run()
    assert not r["tests"]["4 no more false claims or broken limits"] and r["verdict"].startswith("candidate instead: hard")
    for s in scores:
        s["score"] = 0.8
    r = run()
    assert r["verdict"] == "ship nothing" and not any(r["tests"].values()), r["tests"]
print(f"ok: false wins {false_wins:.3f}, a true 2x found {found:.2f}, interval holds the truth {held:.2f}")
