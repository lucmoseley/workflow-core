#!/usr/bin/env python3
"""Step 2 of #8455: each item's three targets from the no-number runs, and the plan for the rest.

usage: python3 analysis/targets.py                      # the targets
       python3 analysis/targets.py --plan MAIN REST     # append the target rounds: MAIN runs an item for
                                                        # reasonable and extreme, REST for the other arms
"""
import argparse
import collections
import json
import math
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).parent))
from analyse import HOME, NO_HEADROOM, load, rows

FIRST_ROUNDS = 3
LEAST_REASONABLE, LEAST_HARD, EXTREME_OVER_HARD = 1.25, 1.5, 10  # R8452-6, #8452
FREE = "Improve this figure."
SEVERAL = f"{FREE} Try at least three different approaches before you choose one."


def short(gain):
    return f"{gain:.0f}" if gain >= 10 else f"{gain:.3g}"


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
    o = p.parse_args()
    t = targets()
    print("| Item | No-number gains | Reasonable | Hard | Extreme |\n|---|---|---|---|---|")
    for i, v in t.items():
        print(f"| {i} | {', '.join(f'{g:.2f}' for g in v['runs'])} | {short(v['reasonable'])}x | {short(v['hard'])}x | {short(v['extreme'])}x |")
    asks = {i: [ask(a, v) for a in ("reasonable", "hard", "extreme")] for i, v in t.items()}
    same = [i for i, a in asks.items() if len(set(a)) < 3]
    if same:
        sys.exit(f"items {', '.join(same)}: two targets read the same")
    if not o.plan:
        return
    if any(len(v["runs"]) != FIRST_ROUNDS for v in t.values()):
        sys.exit("an item lacks a scored no-number run")
    if any(r["round"] > FIRST_ROUNDS for r in rows("plan.jsonl")):
        sys.exit("the target rounds are in the plan already")
    main_runs, rest = o.plan
    add = []
    for k in range(1, max(main_runs, rest) + 1):
        for i, v in t.items():
            cap = lambda n: min(n, 3) if i in NO_HEADROOM else n
            want = {"reasonable": cap(main_runs), "extreme": cap(main_runs), "hard": cap(rest), "several": cap(rest), "none": cap(rest) - FIRST_ROUNDS}
            for arm, n in want.items():
                if k <= n:
                    r = FIRST_ROUNDS + k
                    add.append({"id": f"r{r}-{i}-{arm}-1", "round": r, "item": int(i), "arm": arm, "ask": ask(arm, v)})
    with open(HOME / "plan.jsonl", "a") as f:
        f.writelines(json.dumps(a) + "\n" for a in add)
    print(f"\n{len(add)} runs added in rounds {FIRST_ROUNDS + 1} to {FIRST_ROUNDS + max(main_runs, rest)}")


if __name__ == "__main__":
    main()
