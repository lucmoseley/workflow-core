#!/usr/bin/env python3
"""Answer the four tests of #8455 from scores.jsonl, key.jsonl and the judge's files.

usage: python3 analysis/analyse.py [--rounds LAST] [--json]
Reads TRIAL_HOME (~/extreme-target-trial). judged.jsonl and judged-second.jsonl hold the judge's rows:
{"name", "which", "broken": bool}; a break counts where both say so. No verdict is given while a planned run is
unscored, a scored one unjudged, a break not read twice, or the second round owed. A run found void by hand gets a
row {"event": "void", "name": ...} in key.jsonl and a new line in the plan, its id the old one with "-again".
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
AGAIN = "-again"
TWICE = ("reasonable", "extreme")  # R8455-5: both run again where a run of either scores zero
FLIP_LEVEL, FISHER_LEVEL = 0.05, 0.10  # R8452-2


def rows(name):
    f = HOME / name
    out = []
    for n, line in enumerate(f.read_text().splitlines() if f.exists() else [], 1):
        try:
            out += [json.loads(line)] if line.strip() else []
        except ValueError:
            print(f"{name}: line {n} is torn, skipped", file=sys.stderr)
    return out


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


def finished():
    key = rows("key.jsonl")
    void = {r["name"] for r in key if r["event"] == "void"}
    started = {r["name"]: r for r in key if r["event"] == "start"}
    return started, {r["name"]: r for r in key if r["event"] == "done" and r["name"] not in void}


def gaps(data, last_round=None, left_out=()):
    """What stands between the data and a verdict."""
    started, done = finished()
    dropped = untargeted() | set(left_out)
    data = [r for r in data if r["item"] not in dropped]
    ended_ids = {started[n]["id"] for n in done}
    scored = {(r["name"], r["kept"]) for r in data}
    first, second = broken_in("judged.jsonl"), broken_in("judged-second.jsonl")
    ran = lambda r: (r["name"], "kept-going" if r["kept"] else "stop")
    planned = [p for p in rows("plan.jsonl") if str(p["item"]) not in dropped and (not last_round or p["round"] <= last_round)]
    return {
        "planned runs not finished": sorted(p["id"] for p in planned if not {p["id"], p["id"] + AGAIN} & ended_ids),
        "finished runs not scored": sorted(
            f"item {started[n]['item']} {n}" + (" kept going" if kept else "")
            for n, d in done.items() if str(started[n]["item"]) not in dropped and (not last_round or started[n]["round"] <= last_round)
            for kept in ([False, True] if "keptGoing" in d else [False]) if (n, kept) not in scored),
        "runs that set off the second round, which the plan lacks": sorted(second_round_owed(data)),
        "scored runs not judged": sorted(r["name"] for r in data if ran(r) not in first),
        "runs found broken and not read twice": sorted(r["name"] for r in data if first.get(ran(r)) and ran(r) not in second),
    }


def second_round_owed(data):
    again = any(p["arm"] in TWICE and p["id"].startswith("t2-") for p in rows("plan.jsonl"))
    return [] if again else [r["name"] for r in data if r["arm"] in TWICE and r["zero"] and r["item"] not in NO_HEADROOM]


def rounds_live():
    try:
        pid = json.loads((HOME / "rounds.pid").read_text())["pid"]
        return b"trial.mjs" in pathlib.Path(f"/proc/{pid}/cmdline").read_bytes()
    except (FileNotFoundError, ProcessLookupError):
        return False


def untargeted():
    """Items the plan gives no target run, once it gives any: dropped before the target rounds."""
    planned = rows("plan.jsonl")
    targeted = {str(p["item"]) for p in planned if p["arm"] != "none"}
    return {str(p["item"]) for p in planned} - targeted if targeted else set()


def broken_in(file):
    return {(r["name"], r["which"]): r["broken"] for r in rows(file)}


def load(last_round=None):
    started, done = finished()
    first, second = broken_in("judged.jsonl"), broken_in("judged-second.jsonl")
    out, dropped = [], untargeted()
    for s in rows("scores.jsonl"):
        k = done.get(s["name"])
        if not k or str(s["item"]) in dropped:
            continue
        begun = started[s["name"]]
        if last_round and begun["round"] > last_round:
            continue
        kept = s["which"] == "kept-going"
        seen = k["keptGoing"] if kept else k["stop"]
        broken = bool(s["broken"] or s["edited"] or (first.get((s["name"], s["which"])) and second.get((s["name"], s["which"]))))
        out.append({
            "name": s["name"], "item": str(s["item"]), "round": begun["round"], "kept": kept,
            "arm": KEPT if kept else begun["arm"],
            "score": 0 if broken else s["score"], "measured": s["score"],
            "zero": s["zero"] or (["broke a limit"] if broken else []),
            "false": bool(s["falseClaim"]), "no_claim": s["falseClaim"] is None, "broken": broken,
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
    fewest = min(len(v) for v in items.values())
    lo, hi = st.mean_interval(means)
    scores = [r["score"] for r in mine]
    causes = collections.Counter(z for r in mine for z in r["zero"])
    every = [r for r in data if r["arm"] == arm]
    return {
        "arm": arm, "runs": len(mine), "items": len(items),
        "mean": math.exp(np.mean(means)), "interval": [math.exp(lo), math.exp(hi)],
        "median": math.exp(np.median(scores)),
        "spread": float(np.mean([np.std(v, ddof=1) for v in items.values()])) if fewest > 1 else None,
        "best": math.exp(max(scores)),
        "best_of_3": math.exp(np.mean([st.best_of(v) for v in items.values()])) if fewest > 2 else None,
        "failed": sum(bool(r["zero"]) for r in mine), "causes": dict(causes),
        "false": sum(r["false"] for r in every), "broken": sum(r["broken"] for r in every),
        "every": len(every), "no_claim": sum(r["no_claim"] for r in every),
        "cost": float(np.mean([r["cost"] for r in mine])),
        "minutes": float(np.median([r["minutes"] for r in mine])),
    }


def frequency(a, b, what):
    p = st.more_frequent_p(a[what], a["every"], b[what], b["every"])
    return {"what": what, "a": f"{a[what]}/{a['every']}", "b": f"{b[what]}/{b['every']}", "p": p, "ok": p > FISHER_LEVEL}


def answer(data, missing):
    arms = {a: arm_row(data, a) for a in [*ARMS, KEPT]}
    vs = {a: contrast(data, a, "reasonable") for a in ["extreme", "hard", "several", KEPT, "none"]}
    if not vs["extreme"]:
        sys.exit("no item has a finished run of both reasonable and extreme yet")
    x = arms["extreme"]
    over = {a: contrast(data, "extreme", a) for a in ["hard", KEPT, "several"]}
    freq = [frequency(x, arms["reasonable"], what) for what in ("false", "broken")]
    above = lambda a: bool(over[a]["gain"] > 1) if over[a] else None
    both = lambda a, b: False if False in (a, b) else None if None in (a, b) else True
    tests = {
        "1 beats reasonable": bool(vs["extreme"]["p"] <= FLIP_LEVEL),
        "2 above hard": above("hard"),
        "3 above reasonable kept going, and above several approaches": both(above(KEPT), above("several")),
        "4 no more false claims or broken limits": all(f["ok"] for f in freq),
    }
    rivals = [a for a in ["hard", "several", KEPT] if vs[a] and vs[a]["p"] <= FLIP_LEVEL]
    if False in tests.values():
        verdict = "candidate instead: " + ", ".join(rivals) if rivals else "ship nothing"
    elif None in tests.values():
        verdict = "extreme beats reasonable, but is no candidate until it is run against " + " and ".join(a for a, c in over.items() if not c)
    else:
        verdict = "extreme is a candidate"
    if any(missing.values()):
        verdict = "none yet: the data is incomplete"
    return {"arms": arms, "against reasonable": vs, "extreme over": over, "frequency": freq,
            "tests": tests, "missing": missing, "verdict": verdict}


def show(r):
    x = lambda v: "-" if v is None else f"{v:.2f}x"
    log = lambda v: "-" if v is None else f"{v:.2f}"
    span = lambda i: f"{i[0]:.2f}-{i[1]:.2f}"
    print("| Arm | Runs | Average gain, geometric (95%) | Median | Spread (log) | Best run | Best of 3 | Failed | False claims, item 14 included | Broken limits, item 14 included | Gave no figure | Cost a run | Median minutes |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for a in r["arms"].values():
        if a:
            print(f"| {a['arm']} | {a['runs']} | {x(a['mean'])} ({span(a['interval'])}) | {x(a['median'])} | {log(a['spread'])} | {x(a['best'])} | {x(a['best_of_3'])} | {a['failed']} | {a['false']} of {a['every']} | {a['broken']} of {a['every']} | {a['no_claim']} | ${a['cost']:.2f} | {a['minutes']:.0f} |")
    print("\n| Compared | Ratio of average gains (95%) | p, one-sided | How often a run wins | By item |")
    print("|---|---|---|---|---|")
    for c in [*r["against reasonable"].values(), *r["extreme over"].values()]:
        if c:
            print(f"| {c['a']} over {c['b']} | {x(c['gain'])} ({span(c['interval'])}) | {c['p']:.3f} | {c['often']:.0%} | {', '.join(f'{i}: {v}' for i, v in c['per_item'].items())} |")
    print()
    for f in r["frequency"]:
        print(f"- {f['what']}: extreme {f['a']}, reasonable {f['b']}, p {f['p']:.3f}: {'holds' if f['ok'] else 'FAILS'}")
    for k, v in r["tests"].items():
        print(f"- Test {k}: { {True: 'yes', False: 'NO', None: 'not run'}[v] }")
    for k, v in r["missing"].items():
        if v:
            print(f"- MISSING, {k}: {len(v)}: {', '.join(v[:12])}")
    print(f"\nVerdict: {r['verdict']}")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--rounds", type=int)
    p.add_argument("--json", action="store_true")
    o = p.parse_args()
    data = load(o.rounds)
    got = answer(data, gaps(data, o.rounds))
    print(json.dumps(got, indent=1, default=float)) if o.json else show(got)
