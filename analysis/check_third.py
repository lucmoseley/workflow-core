#!/usr/bin/env python3
"""Checks of third.py on a made-up trial: python3 analysis/check_third.py"""
import json
import math
import os
import pathlib
import subprocess
import sys
import tempfile

import numpy as np

here = pathlib.Path(__file__).parent

GAIN = {"normal": 1.0, "wild": 2.2, "three": 1.0}
with tempfile.TemporaryDirectory() as home:
    home = pathlib.Path(home)
    env = {**os.environ, "TRIAL_HOME": str(home)}
    call = lambda *a: subprocess.run([sys.executable, here / "third.py", *a], env=env, capture_output=True, text=True)
    out = call("plan")
    assert "108 runs planned, 64 of them" in out.stdout, out
    plan = [json.loads(line) for line in open(home / "plan.jsonl")]
    assert len({p["id"] for p in plan}) == 108
    assert all((pathlib.Path(p["from"]) / "stop.patch").exists() for p in plan if "from" in p)
    rng = np.random.default_rng(8588)
    f = {n: [] for n in ("key", "scores", "judged", "judged-second", "even", "even-second")}
    known = {}
    for p in sorted(plan, key=lambda p: p["round"]):
        name = p["id"]
        s = {w: float(GAIN[p["arm"]] + rng.normal(0, 0.1)) for w in ("stop", "repaired")}
        if "tenTimes" in p:
            p["ask"] = f"Improve this figure by {10 * known[p['tenTimes']]:.1f}x."
        f["key"].append({"event": "start", "name": name, "id": name, "round": p["round"], "arm": p["arm"], "item": str(p["item"]), "ask": p["ask"]})
        known[name] = math.exp(s["repaired"])
        kept = {"kept": {"failures": 0, "gain": math.exp(s["repaired"])}} if p.get("keep") else {}
        f["key"].append({"event": "done", "name": name, "id": name, "minutes": 30, "stopMinutes": 20, "stop": {"costUsd": 3}, "repaired": {"costUsd": 6, "breaks": 1}, **kept})
        (home / "results" / name).mkdir(parents=True)
        for w in s:
            for kind in ("patch", "md"):
                (home / "results" / name / f"{w}.{kind}").write_text(w)
            f["scores"].append({"name": name, "which": w, "item": str(p["item"]), "score": s[w], "measuredGain": math.exp(s[w]), "zero": [], "falseClaim": False, "broken": [], "edited": []})
            f["judged"].append({"name": name, "which": w, "broken": False, "limit": "", "evidence": ""})

    def got(*args):
        for n, r in f.items():
            (home / f"{n}.jsonl").write_text("".join(json.dumps(x) + "\n" for x in r))
        r = call(*args)
        assert r.returncode == 0, r.stderr
        return r.stdout

    row = lambda file, name, which="repaired": next(r for r in f[file] if r["name"] == name and r["which"] == which)
    done = lambda name: next(r for r in f["key"] if r["event"] == "done" and r["name"] == name)
    read = lambda: json.loads(got("--json"))
    a = read()
    one, two = a["1 the method"], a["2 wild over 3x"]
    assert not any(a["missing"].values()), a["missing"]
    assert one["problems"] == 7 and one["p"] == 1 / 128 and one["passes"] and 2.7 < one["gain"] < 3.6, one
    assert one["wild kept"] == "14/14"
    assert two["problems"] == 18 and two["p"] < 1e-5 and 3 < two["gain"] < 3.7, two
    assert "Verdict: the method is a candidate to ship; a modest number holds" in got()

    # a failed hidden check on the kept version is no gain and a broken limit, though the session kept it
    s = row("scores", "w-15-a")
    s["zero"], s["score"] = ["failed the check"], 0
    b = read()
    assert b["1 the method"]["broken"] == "1/14 v 0/7", b["1 the method"]
    assert b["1 the method"]["per_item"]["15"] < 1.5
    assert b["found by"] == {"the checks alone": 1, "both": 0, "the judge alone": 0}
    # where the session's own checks fail it, the normal version is kept instead
    done("w-15-a")["kept"]["failures"] = 3
    b = read()
    assert b["1 the method"]["broken"] == "0/14 v 0/7" and b["1 the method"]["wild kept"] == "13/14"
    # nothing kept scores as no gain
    done("n-15-a")["kept"]["failures"] = 1
    b = read()
    assert b["1 the method"]["nothing kept"] == "1 v 0"
    # a judged break waits for its second reading and for the even reading of its problem
    row("judged", "x-1-a").update(broken=True, limit="l", evidence="e")
    b = read()
    assert b["missing"]["breaks not read twice"], b["missing"]
    f["judged-second"].append({"name": "x-1-a", "which": "repaired", "broken": True})
    b = read()
    assert len(b["missing"]["versions not read for the breaks of their item"]) == 6 * 2 - 1, b["missing"]
    assert "Verdict: none yet" in got()
    assert b["found by"]["the judge alone"] == 1
    # a goal that is not ten times the normal run's gain is named
    done("n-16-a")["kept"]["gain"] = 9
    assert read()["missing"]["wild goals not ten times their normal run's gain"] == ["w-15-a", "w-16-a"]
    # equal arms do not pass
    for r in f["scores"]:
        r["score"] = 1.0
    b = read()
    assert not b["1 the method"]["passes"] and b["2 old problems only"]["problems"] == 11
print("third.py holds")
