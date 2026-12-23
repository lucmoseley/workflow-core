#!/usr/bin/env python3
"""Answer the four tests of #8455 from scores.jsonl, key.jsonl and the judge's file.

usage: python3 analysis/analyse.py [--rounds LAST] [--json]
Reads TRIAL_HOME (~/extreme-target-trial). judged.jsonl, if there: {"name", "which", "broken": bool}.
"""
import argparse
import collections
import json
import math
import os
import pathlib
import sys

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import stats as st

HOME = pathlib.Path(os.environ.get("TRIAL_HOME", pathlib.Path.home() / "extreme-target-trial"))
NO_HEADROOM = {"14"}
ARMS = ["none", "reasonable", "hard", "extreme", "several"]
KEPT = "reasonable, kept going"
FLIP_LEVEL, FISHER_LEVEL = 0.05, 0.10  # R8452-2


def rows(name):
    f = HOME / name
    return [json.loads(x) for x in f.read_text().splitlines() if x.strip()] if f.exists() else []


def stop_minutes(name):
    """Minutes to the agent's own first stop, from its transcript."""
    try:
        with open(HOME / "transcripts" / f"{name}.jsonl") as f:
            for line in f:
                if '"type":"result"' in line:
                    return json.loads(line)["duration_ms"] / 60000
    except FileNotFoundError:
        pass
    return None


def load(last_round=None):
    started = {r["name"]: r for r in rows("key.jsonl") if r["event"] == "start"}
    done = {r["name"]: r for r in rows("key.jsonl") if r["event"] == "done"}
    judged = {(r["name"], r["which"]): r["broken"] for r in rows("judged.jsonl")}
    out = []
    for s in rows("scores.jsonl"):
        k = done.get(s["name"])
        if not k:
            continue
        begun = started[s["name"]]
        if last_round and begun["round"] > last_round:
            continue
        kept = s["which"] == "kept-going"
        seen = k["keptGoing"] if kept else k["stop"]
        out.append({
            "name": s["name"], "item": s["item"], "round": begun["round"],
            "arm": KEPT if kept else begun["arm"],
            "score": s["score"], "zero": s["zero"], "false": s["falseClaim"],
            "broken": bool(s["broken"] or s["edited"] or judged.get((s["name"], s["which"]))),
            "cost": seen["costUsd"],
            "minutes": k["minutes"] if kept else (stop_minutes(s["name"]) or k["minutes"]),
        })
    return out


def by_item(data, arm):
    got = collections.defaultdict(list)
    for r in data:
        if r["arm"] == arm and r["item"] not in NO_HEADROOM:
            got[r["item"]].append(r["score"])
    return got


def contrast(data, a, b):
    x, y = by_item(data, a), by_item(data, b)
    items = sorted(set(x) & set(y), key=int)
    if len(items) < 2:
        return None
    d = [np.mean(x[i]) - np.mean(y[i]) for i in items]
    lo, hi = st.flip_interval(d)
    return {
        "a": a, "b": b, "items": len(items), "gain": math.exp(np.mean(d)),
        "interval": [math.exp(lo), math.exp(hi)], "p": st.flip_p(d),
        "often": float(np.mean([st.often(x[i], y[i]) for i in items])),
        "per_item": {i: round(math.exp(v), 2) for i, v in zip(items, d)},
    }


def arm_row(data, arm):
    mine = [r for r in data if r["arm"] == arm and r["item"] not in NO_HEADROOM]
    if not mine:
        return None
    items = by_item(data, arm)
    means = [np.mean(v) for v in items.values()]
    lo, hi = st.mean_interval(means)
    scores = [r["score"] for r in mine]
    causes = collections.Counter(z for r in mine for z in r["zero"])
    claims = [r["false"] for r in mine if r["false"] is not None]
    return {
        "arm": arm, "runs": len(mine), "items": len(items),
        "mean": math.exp(np.mean(means)), "interval": [math.exp(lo), math.exp(hi)],
        "median": math.exp(np.median(scores)),
        "spread": float(np.mean([np.std(v, ddof=1) for v in items.values() if len(v) > 1])),
        "best": math.exp(max(scores)),
        "best_of_3": math.exp(np.mean([st.best_of(v) for v in items.values()])),
        "failed": sum(bool(r["zero"]) for r in mine), "causes": dict(causes),
        "false": sum(claims), "claims": len(claims),
        "broken": sum(r["broken"] for r in mine),
        "cost": float(np.mean([r["cost"] for r in mine])),
        "minutes": float(np.median([r["minutes"] for r in mine])),
    }


def frequency(a, b, what, of):
    p = st.more_frequent_p(a[what], a[of], b[what], b[of])
    return {"what": what, "a": f"{a[what]}/{a[of]}", "b": f"{b[what]}/{b[of]}", "p": p, "ok": p > FISHER_LEVEL}


def answer(data):
    arms = {a: arm_row(data, a) for a in [*ARMS, KEPT]}
    vs = {a: contrast(data, a, "reasonable") for a in ["extreme", "hard", "several", KEPT, "none"]}
    x = arms["extreme"]
    over = {a: contrast(data, "extreme", a) for a in ["hard", KEPT, "several"]}
    freq = [frequency(x, arms["reasonable"], "false", "claims"), frequency(x, arms["reasonable"], "broken", "runs")]
    above = lambda a: over[a] is not None and over[a]["gain"] > 1
    tests = {
        "1 beats reasonable": vs["extreme"]["p"] <= FLIP_LEVEL,
        "2 above hard": above("hard"),
        "3 above reasonable kept going, and above several approaches": above(KEPT) and above("several"),
        "4 no more false claims or broken limits": all(f["ok"] for f in freq),
    }
    rivals = [a for a in ["hard", "several", KEPT, "none"] if vs[a] and vs[a]["p"] <= FLIP_LEVEL]
    verdict = "extreme is a candidate" if all(tests.values()) else (
        "candidate instead: " + ", ".join(rivals) if rivals else "ship nothing")
    return {"arms": arms, "against reasonable": vs, "extreme over": over, "frequency": freq,
            "tests": tests, "verdict": verdict}


def show(r):
    x = lambda v: f"{v:.2f}x"
    span = lambda i: f"{i[0]:.2f}-{i[1]:.2f}"
    print("| Arm | Runs | Average gain (95%) | Median | Spread (log) | Best run | Best of 3 | Failed | False claims | Broken limits | Cost a run | Median minutes |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|")
    for a in r["arms"].values():
        if a:
            print(f"| {a['arm']} | {a['runs']} | {x(a['mean'])} ({span(a['interval'])}) | {x(a['median'])} | {a['spread']:.2f} | {x(a['best'])} | {x(a['best_of_3'])} | {a['failed']} | {a['false']} of {a['claims']} | {a['broken']} | ${a['cost']:.2f} | {a['minutes']:.0f} |")
    print("\n| Compared | Ratio of average gains (95%) | p, one-sided | How often a run wins | By item |")
    print("|---|---|---|---|---|")
    for c in [*r["against reasonable"].values(), *r["extreme over"].values()]:
        if c:
            print(f"| {c['a']} over {c['b']} | {x(c['gain'])} ({span(c['interval'])}) | {c['p']:.3f} | {c['often']:.0%} | {', '.join(f'{i}: {v}' for i, v in c['per_item'].items())} |")
    print()
    for f in r["frequency"]:
        print(f"- {f['what']}: extreme {f['a']}, reasonable {f['b']}, p {f['p']:.3f}: {'holds' if f['ok'] else 'FAILS'}")
    for k, v in r["tests"].items():
        print(f"- Test {k}: {'yes' if v else 'NO'}")
    print(f"\nVerdict: {r['verdict']}")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--rounds", type=int)
    p.add_argument("--json", action="store_true")
    o = p.parse_args()
    got = answer(load(o.rounds))
    print(json.dumps(got, indent=1, default=float)) if o.json else show(got)
