#!/usr/bin/env python3
"""Step 2 of #8455: each item's three targets from the no-number runs, and the plan for the rest.

usage: python3 analysis/targets.py                      # the targets
       python3 analysis/targets.py --plan MAIN REST [--drop ITEM ...]
           # append the target rounds: MAIN runs an item for reasonable and extreme, REST for the other
           # arms (0 leaves them out), and none for a dropped item
"""
import argparse
import collections
import json
import math
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).parent))
from analyse import HOME, NO_HEADROOM, gaps, load, rows

FIRST_ROUNDS = 3
LEAST_REASONABLE, LEAST_HARD, EXTREME_OVER_HARD = 1.25, 1.5, 10  # #8452, the design comment
NO_HEADROOM_RUNS = 3  # #8455, item 14
FREE = "Improve this figure."
SEVERAL = f"{FREE} Try at least three different approaches before you choose one."


def short(gain):
    return f"{gain:.0f}" if gain >= 100 else f"{gain:.3g}"


def targets():
    gains = collections.defaultdict(list)
    for r in load(FIRST_ROUNDS):
        if r["arm"] == "none":
            gains[r["item"]].append(math.exp(r["score"]))
    out = {}
    for item, g in sorted(gains.items(), key=lambda kv: int(kv[0])):
        g.sort()
        hard = max(LEAST_HARD, g[-1])
        out[item] = {"runs": g, "reasonable": max(LEAST_REASONABLE, g[len(g) // 2]), "hard": hard, "extreme": EXTREME_OVER_HARD * hard}
    return out


def ask(arm, t):
    return {"none": FREE, "several": SEVERAL}.get(arm) or f"Improve this figure by {short(t[arm])}x."


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--plan", nargs=2, type=int, metavar=("MAIN", "REST"))
    p.add_argument("--drop", nargs="+", default=[], metavar="ITEM")
    o = p.parse_args()
    left = gaps(load(FIRST_ROUNDS), FIRST_ROUNDS, o.drop)
    for what in ("finished runs not scored", "scored runs not judged"):
        if left[what]:
            sys.exit(f"{len(left[what])} {what}: run score.mjs, then judge.py, first")
    t = {i: v for i, v in targets().items() if i not in o.drop}
    print("| Item | No-number gains | Reasonable | Hard | Extreme |\n|---|---|---|---|---|")
    for i, v in t.items():
        print(f"| {i} | {', '.join(f'{g:.2f}' for g in v['runs'])} | {short(v['reasonable'])}x | {short(v['hard'])}x | {short(v['extreme'])}x |")
    aims = ["reasonable", "extreme"] + ([] if o.plan and o.plan[1] == 0 else ["hard"])
    same = [i for i, v in t.items() if len({ask(a, v) for a in aims}) < len(aims)]
    if same:
        sys.exit(f"items {', '.join(same)}: two targets read the same")
    if not o.plan:
        return
    planned = {str(r["item"]) for r in rows("plan.jsonl")}
    if unknown := set(o.drop) - planned:
        sys.exit(f"items {', '.join(sorted(unknown))}: not in the plan")
    short_of = [i for i in planned if i not in o.drop and len(t.get(i, {"runs": []})["runs"]) != FIRST_ROUNDS]
    if short_of:
        sys.exit(f"items {', '.join(short_of)}: not {FIRST_ROUNDS} scored no-number runs")
    if any(r["round"] > FIRST_ROUNDS for r in rows("plan.jsonl")):
        sys.exit("the target rounds are in the plan already")
    main_runs, rest = o.plan
    add = []
    for i, v in t.items():
        cap = lambda n: min(n, NO_HEADROOM_RUNS) if i in NO_HEADROOM else n
        want = {"reasonable": cap(main_runs), "extreme": cap(main_runs), "hard": cap(rest), "several": cap(rest), "none": cap(rest) - FIRST_ROUNDS}
        for arm, n in want.items():
            for k in range(n):
                r = FIRST_ROUNDS + 1 + math.floor((k + 0.5) * main_runs / n)
                add.append({"id": f"t{k + 1}-{i}-{arm}", "round": r, "item": int(i), "arm": arm, "ask": ask(arm, v)})
    add.sort(key=lambda a: a["round"])
    with open(HOME / "plan.jsonl", "a") as f:
        f.writelines(json.dumps(a) + "\n" for a in add)
    print(f"\n{len(add)} runs added in rounds {FIRST_ROUNDS + 1} to {FIRST_ROUNDS + main_runs}")


if __name__ == "__main__":
    main()
