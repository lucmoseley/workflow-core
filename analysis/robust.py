#!/usr/bin/env python3
"""How far the answers lean on weak breaks and on uneven run counts (#8455). Chosen after the results were seen.

usage: python3 analysis/robust.py
"""
import math

import analyse as an

SURE = 70


def sureness():
    first, second = ({(r["name"], r["which"]): r["sure"] for r in an.rows(f)} for f in ("judged.jsonl", "judged-second.jsonl"))
    return {k: min(v, second.get(k, 0)) for k, v in first.items()}


def rescored(data, counts):
    out = []
    for r in data:
        kept = r["broken"] and counts(r)
        out.append({**r, "broken": kept, "score": 0 if kept else r["measured"]})
    return out


def line(label, data, a, b="reasonable"):
    c = an.contrast(data, a, b)
    x, y = (an.arm_row(data, arm) for arm in (a, b))
    f = an.frequency(x, y, "broken")
    print(f"| {label} | {a} over {b} | {c['gain']:.2f}x ({c['interval'][0]:.2f}-{c['interval'][1]:.2f}) | {c['p']:.3f} | {f['a']} v {f['b']}, p {f['p']:.3f} |")


def main():
    data = an.load()
    sure = sureness()
    which = lambda r: "kept-going" if r["kept"] else "stop"
    first = [r for r in data if r["round"] < 5]
    raw = rescored(data, lambda r: False)
    firm = rescored(data, lambda r: sure.get((r["name"], which(r)), 0) >= SURE)
    print("| Reading | Compared | Ratio (95%) | p, one-sided | Broken limits |\n|---|---|---|---|---|")
    for a in ("extreme", "hard"):
        line("Fixed rule", data, a)
        line("First round only", first, a)
        line(f"Only breaks judged {SURE}+ sure", firm, a)
        line("Speed alone, breaks ignored", raw, a)
    line("Speed alone, breaks ignored", raw, "extreme", "hard")
    line("Speed alone, breaks ignored", raw, "extreme", an.KEPT)
    line("Speed alone, breaks ignored", raw, "extreme", "several")
    for a in ("extreme", "hard"):
        print(a, "speed alone by item:", an.contrast(raw, a, "reasonable")["per_item"])
    for a in ("extreme", "reasonable"):
        items = an.by_item(data, a).values()
        print(f"{a}, best of its two runs: {math.exp(sum(map(max, items)) / len(items)):.2f}x")
    spared = [r for r in data if r["item"] != "8"]
    print("hard over reasonable without item 8:", {k: v for k, v in an.contrast(spared, "hard", "reasonable").items() if k in ("gain", "interval", "p")})
    for r in data:
        if r["broken"]:
            print("break:", r["item"], r["arm"], "round", r["round"], "sure", sure.get((r["name"], which(r))), f"measured {math.exp(r['measured']):.2f}x")


if __name__ == "__main__":
    main()
