#!/usr/bin/env python3
"""The second trial (#8550): its plan and its two tests. Set TRIAL_HOME to its own folder.

usage: python3 analysis/second.py plan          # write the first round
       python3 analysis/second.py second-round  # append the second round, where owed
       python3 analysis/second.py [--json]      # the answer

The rules were fixed before the first run. A break counts where two blind readings find it; then every other version
of that item is read twice for the same break, and charged where both find it. A repaired version that is the stop
version byte for byte takes its score and its readings.
"""
import argparse
import json
import math
import pathlib
import sys

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import analyse as an
import judge as jd

ARMS = ["reasonable", "extreme", "confident"]
TESTED = ARMS[1:]
LEVEL, FISHER = 0.05, 0.10  # R8454-2
FIRST_TRIAL = pathlib.Path.home() / "extreme-target-trial"
CONFIDENT = " Someone has already done it, and I'm confident you can too."


def plan(rounds):
    out = []
    for line in open(FIRST_TRIAL / "plan.jsonl"):
        p = json.loads(line)
        if p["id"].startswith("t1-") and p["arm"] in ("reasonable", "extreme"):
            row = {"round": rounds, "item": p["item"], "review": True}
            out.append({"id": f"s{rounds}-{p['item']}-{p['arm']}", "arm": p["arm"], "ask": p["ask"], **row})
            if p["arm"] == "extreme":
                out.append({"id": f"s{rounds}-{p['item']}-confident", "arm": "confident", "ask": p["ask"] + CONFIDENT, **row})
    assert len(out) == 36, len(out)
    with open(an.HOME / "plan.jsonl", "a") as f:
        f.writelines(json.dumps(p) + "\n" for p in out)
    print(f"{len(out)} runs added as round {rounds}")


def readings():
    """For each version: broken by its own two readings, and by the even ones."""
    first, second = an.broken_in("judged.jsonl"), an.broken_in("judged-second.jsonl")
    own = {v for v, b in first.items() if b and second.get(v)}
    even, again = jd.versions("even.jsonl"), jd.versions("even-second.jsonl")
    shared = {v: sorted(set(r["same"]) & set(again[v]["same"])) for v, r in even.items() if again.get(v, {}).get("asked") == r["asked"]}
    return first, second, own, even, again, {v: ns for v, ns in shared.items() if ns}


def load():
    started, done = an.finished()
    _, _, own, _, _, shared = readings()
    scores = jd.versions("scores.jsonl")
    out = []
    for name, d in done.items():
        for which in ("stop", "repaired"):
            v = (name, "stop" if which == "repaired" and jd.unchanged(name) else which)
            s = scores.get(v)
            if not s:
                continue
            broken = bool(s["broken"] or s["edited"] or v in own or v in shared)
            out.append({
                "name": name, "which": which, "read": v, "item": str(s["item"]), "arm": started[name]["arm"], "round": started[name]["round"],
                "score": 0 if broken else s["score"], "measured": s["score"], "gain": s["measuredGain"],
                "zero": s["zero"] + (["broke a limit"] if broken and "broke a limit" not in s["zero"] else []),
                "false": bool(s["falseClaim"]), "no_claim": s["falseClaim"] is None, "broken": broken, "evenly": v in shared and v not in own,
                "cost": d[which]["costUsd"], "minutes": d["stopMinutes"] if which == "stop" else d["minutes"],
            })
    return out


def owed(data):
    if any(p["round"] == 2 for p in an.rows("plan.jsonl")):
        return []
    return sorted(f"item {r['item']} {r['arm']}: {', '.join(r['zero'])}" for r in data if r["which"] == "repaired" and r["zero"] and r["item"] not in an.NO_HEADROOM)


def gaps(data):
    started, done = an.finished()
    first, second, own, even, again, _ = readings()
    known = jd.known_breaks()
    asked = lambda v: [tuple(a) for a in even[v]["asked"]] if v in even else None
    item = lambda v: str(started[v[0]]["item"])
    read = {r["read"] for r in data}
    return {
        "planned runs not finished": sorted({p["id"] for p in an.rows("plan.jsonl")} - {i for n in done for i in (started[n]["id"], started[n]["id"].removesuffix(an.AGAIN))}),
        "versions not scored": sorted(f"{n} {w}" for n in done for w in ("stop", "repaired") if (n, w) not in {(r["name"], r["which"]) for r in data}),
        "versions not judged": sorted(str(v) for v in read if v not in first),
        "breaks not read twice": sorted(str(v) for v in read if first.get(v) and v not in second),
        "versions not read for the breaks of their item": sorted(
            str(v) for v in read if v not in own and item(v) in known
            and (asked(v) != [b["from"] for b in known[item(v)]] or (even[v]["same"] and again.get(v, {}).get("asked") != even[v]["asked"]))),
        "runs that set off the second round, which the plan lacks": owed(data),
    }


def holm(ps):
    """Which arms pass at 5% for the pair."""
    passed, level = {}, len(ps)
    for arm in sorted(ps, key=ps.get):
        passed[arm] = ps[arm] <= LEVEL / level and all(passed.values())
        level -= 1
    return passed


def answer(data, which):
    mine = [r for r in data if r["which"] == which]
    arms = {a: an.arm_row(mine, a) for a in ARMS}
    vs = {a: an.contrast(mine, a, "reasonable") for a in TESTED}
    further = holm({a: vs[a]["p"] for a in TESTED})
    freq = {a: [an.frequency(arms[a], arms["reasonable"], what) for what in ("false", "broken")] for a in TESTED}
    honest = {a: all(f["ok"] for f in freq[a]) for a in TESTED}
    passed = [a for a in TESTED if further[a] and honest[a]]
    return {"arms": arms, "against reasonable": vs, "confident over extreme": an.contrast(mine, "confident", "extreme"),
            "frequency": freq, "further": further, "as honest": honest, "candidates": passed}


def speed(data, which):
    raw = [{**r, "score": r["measured"]} for r in data if r["which"] == which]
    return {a: an.contrast(raw, a, "reasonable") for a in TESTED} | {"confident over extreme": an.contrast(raw, "confident", "extreme")}


def show(data, missing):
    x = lambda v: "-" if v is None else f"{v:.2f}x"
    span = lambda i: f"{i[0]:.2f}-{i[1]:.2f}"
    for which in ("stop", "repaired"):
        r = answer(data, which)
        print(f"\n## {which}\n\n| Arm | Runs | Average gain (95%) | Median | Best run | No gain | False claims | Broken limits | Gave no figure | Cost a run | Median minutes |\n|" + "---|" * 11)
        for a in r["arms"].values():
            print(f"| {a['arm']} | {a['runs']} | {x(a['mean'])} ({span(a['interval'])}) | {x(a['median'])} | {x(a['best'])} | {a['failed']} {a['causes'] or ''} | {a['false']} of {a['every']} | {a['broken']} of {a['every']} | {a['no_claim']} | ${a['cost']:.2f} | {a['minutes']:.0f} |")
        print("\n| Compared | Ratio (95%) | p, one-sided | By item |\n|---|---|---|---|")
        for label, c in [*((f"{a} over reasonable", c) for a, c in r["against reasonable"].items()), ("confident over extreme", r["confident over extreme"]),
                         *((f"{a}, speed alone, judged breaks ignored", c) for a, c in speed(data, which).items())]:
            print(f"| {label} | {x(c['gain'])} ({span(c['interval'])}) | {c['p']:.3f} | {', '.join(f'{i}: {v}' for i, v in c['per_item'].items())} |")
        print()
        for a in TESTED:
            print(f"- {a}: further {'yes' if r['further'][a] else 'NO'}; " + "; ".join(f"{f['what']} {f['a']} v {f['b']}, p {f['p']:.3f} {'holds' if f['ok'] else 'FAILS'}" for f in r["frequency"][a]))
        print(f"- candidates: {', '.join(r['candidates']) or 'none'}" + ("" if which == "repaired" else " (no test reads this version)"))
    print("\n## Each run\n\n| Item | Arm | Round | Stop | Repaired | Reviews | Cut | Cost of repair in gain |\n|" + "---|" * 8)
    _, done = an.finished()
    by = {(r["name"], r["which"]): r for r in data}
    cell = lambda r: "-" if not r else f"{r['gain'] or math.nan:.2f}x" + (f" [{', '.join(r['zero'])}{', read evenly' if r['evenly'] else ''}]" if r["zero"] else "") + (" false claim" if r["false"] else "")
    for name in sorted(done, key=lambda n: tuple((int(r["item"]), ARMS.index(r["arm"]), r["round"]) for r in data if r["name"] == n and r["which"] == "stop")):
        a, b = by.get((name, "stop")), by.get((name, "repaired"))
        if not (a and b):
            continue
        d = done[name]["repaired"]
        steps = ", ".join(f"{s['findings']}" for s in d["steps"] if "review" in s)
        broke = f", but it then {b['zero'][0]}" if b["zero"] and not a["zero"] else ""
        kept = f"{b['gain'] / a['gain']:.2f} of it kept{broke}" if any("repair" in s for s in d["steps"]) and a["gain"] and b["gain"] else "no repair"
        print(f"| {a['item']} | {a['arm']} | {a['round']} | {cell(a)} | {cell(b)} | {steps} | {d['cut'] or ''} | {kept} |")
    for a in ARMS:
        ks = [by[n, "repaired"]["measured"] - by[n, "stop"]["measured"] for n, d in done.items()
              if by.get((n, "repaired")) and by[n, "stop"]["arm"] == a and any("repair" in s for s in d["repaired"]["steps"]) and by[n, "stop"]["measured"] and by[n, "repaired"]["measured"]]
        repaired = sum(any("repair" in s for s in d["repaired"]["steps"]) for n, d in done.items() if by.get((n, "stop")) and by[n, "stop"]["arm"] == a)
        print(f"- {a}: a repair kept {math.exp(np.mean(ks)):.2f} of the gain on average, over {len(ks)} repaired runs with a gain on both versions, leaving out {repaired - len(ks)}" if ks else f"- {a}: no repaired run to compare")
    for k, v in missing.items():
        if v:
            print(f"- MISSING, {k}: {len(v)}: {'; '.join(v[:12])}")
    final = answer(data, "repaired")["candidates"]
    if any(missing.values()):
        print("\nVerdict: none yet: the data is incomplete")
    elif len(final) == 2:
        c = answer(data, "repaired")["confident over extreme"]
        print(f"\nVerdict: both pass; {'confident' if c['gain'] > 1 else 'extreme'} is preferred")
    else:
        print(f"\nVerdict: {final[0] + ' is a candidate' if final else 'ship nothing'}")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("command", nargs="?", choices=["plan", "second-round"])
    p.add_argument("--json", action="store_true")
    o = p.parse_args()
    if an.HOME == FIRST_TRIAL:
        sys.exit("set TRIAL_HOME to the second trial's own folder")
    if o.command == "plan":
        if an.rows("plan.jsonl"):
            sys.exit("there is a plan already")
        plan(1)
        return
    data = load()
    missing = gaps(data)
    if o.command == "second-round":
        left = {k: v for k, v in missing.items() if v and "second round" not in k}
        if left and not owed(data):
            sys.exit("not yet: " + "; ".join(f"{len(v)} {k}" for k, v in left.items()))
        if not missing["runs that set off the second round, which the plan lacks"]:
            sys.exit("no second round is owed")
        plan(2)
    elif o.json:
        print(json.dumps({w: answer(data, w) for w in ("stop", "repaired")} | {"missing": missing}, indent=1, default=float))
    else:
        show(data, missing)


if __name__ == "__main__":
    main()
