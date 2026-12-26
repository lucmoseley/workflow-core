import math
import pickle
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, "/trial/shared")
import judge
import numpy as np
import recipes
from trialset import SET, seed_of

AT = Path("/trial/reference")
SWEEPS, A_PROCESS, AT_ONCE = 12, 250, 4  # guess, #8587
SMALL, LARGE, WHOLE = (2, 5, 5), (10, 16, 5), (2, 5, 14)  # guess, #8587
LOOKS = {  # guess, #8587
    "first": ((2000, SMALL), (500, LARGE), (300, WHOLE)),
    "second": ((4000, SMALL), (1000, LARGE), (600, WHOLE)),
}
ASKED_AGAIN, FAILED = 2.8, 3.6  # measured, #8587: one false alarm in 3,900 to 5,800 runs
FEWEST_LOGS = 1 / 20  # guess, #8587
LOG_LIKELIHOOD = "the log-likelihood"


def many(tree, what, given):
    size = min(A_PROCESS, math.ceil(len(given) / AT_ONCE)) or 1
    parts = [given[i : i + size] for i in range(0, len(given), size)]
    with ThreadPoolExecutor(AT_ONCE) as pool:
        done = list(
            pool.map(lambda p: judge.run("walks.py", tree, what, given=p), parts)
        )
    err = next((err for _, err in done if err), "")
    return [x for got, _ in done for x in got or []], err


def by_the_start(what, given):
    got, err = many(judge.START, what, given)
    if err:
        sys.exit(err)
    return got


def table(rows, what):
    return {k: np.array([r[what][k] for r in rows]) for k in rows[0][what]}


def walked_by_the_start(worlds, chain):
    walks = by_the_start("walk", [(w, SWEEPS, chain) for w in worlds])
    told = by_the_start("score", list(zip(worlds, walks, strict=True)))
    bad = [t["raised"] for t in told if "raised" in t]
    if bad:
        sys.exit(bad[0])
    return told


def foretold(a, b):
    both, each = (a * b).mean(), (a * a + b * b).mean() / 2
    share = max(0.0, 2 * both / (both + each)) if both + each > 0 else 0.0
    return share * (a + b) / 2


def in_many_logs(a, b):
    return [q for q in a if ((a[q] != 0) | (b[q] != 0)).mean() >= FEWEST_LOGS]


def beyond(line):
    return math.erfc(line / math.sqrt(2)) / 2


def runs_to_one_false_alarm(groups):
    ways = sum(2 * len(g["steady"]) + len(g["moves"]) for g in groups)
    return ways, 1 / (ways * beyond(ASKED_AGAIN) * beyond(FAILED))


def two_walks_of(worlds):
    told = [walked_by_the_start(worlds, chain) for chain in (4, 5)]
    for world, one in zip(worlds, told[0], strict=True):
        if abs(one["began"][LOG_LIKELIHOOD] - world["score"]) > 1e-8:
            sys.exit(f"the gas of {world} was not drawn by the model's chances")
    return ([table(rows, what) for rows in told] for what in ("still", "moves"))


def make_reference():
    AT.mkdir(parents=True, exist_ok=True)
    watched = {}
    for n, (name, sizes) in enumerate(LOOKS.items()):
        groups = []
        for k, (wanted, size) in enumerate(sizes):
            first = seed_of(1_000_000 * (1 + n * len(sizes) + k))
            [worlds] = by_the_start("make", [(first, wanted, *size)])
            still, moves = two_walks_of(worlds)
            watched.setdefault(k, (in_many_logs(*still), in_many_logs(*moves)))
            steady = {q: foretold(*(x[q] for x in still)) for q in watched[k][0]}
            usual = {q: sum(x[q] for x in moves) / 2 for q in watched[k][1]}
            groups.append({"worlds": worlds, "steady": steady, "moves": usual})
        (AT / f"{SET}-{name}.pkl").write_bytes(pickle.dumps(groups))
    ways, runs = runs_to_one_false_alarm(groups)
    print(f"{ways} ways to drift: a sound version fails one run in {runs:.0f}")


def recipe(world):
    return {
        "limit": recipes.POSTERIOR,
        "kind": f"a made-up log, begun at an exact draw of its own posterior and swept {SWEEPS} times",
        "setup": recipes.of(world),
        "steps": recipes.a_walk(world["seed"], SWEEPS),
        "true": None,
    }


def impossible(told):
    first, *later = told["density"]
    fell = [j for j, x in enumerate(later) if not first - x <= recipes.FALL]
    return (fell[0], first, later[fell[0]]) if fell else None


def wrong_with(world, walk, told):
    if "raised" in told:
        return "a crash", judge.tell(recipe(world), told["raised"] + ".")
    fell = impossible(told)
    if fell:
        j, first, x = fell
        said = f"D[{j}] is a state that its own log rules out: its log-likelihood and log prior add up to {x:.6g}, and those of the state the walk began at to {first:.6g}. The start's largest fall in 10,900 walks is 15; the line is {recipes.FALL}."
        ends = f"\nprint(*(m.slot_scores(x).sum() + m.log_prior(x) for x in (par, D[{j}])))"
        return "an impossible state", judge.tell(recipe(world), said, ends)
    for j, (x, y) in enumerate(zip(walk["ll"], told["ll"], strict=True)):
        wrong = judge.off(x, y)
        if wrong:
            said = f"D[{j}]['ll'] is {x!r}, not {y!r}, the log-likelihood of its own state."
            ends = f'\nprint(D[{j}]["ll"], m.slot_scores(D[{j}]).sum())'
            return "own scores", judge.tell(recipe(world), said, ends)
    for k, y in told["draw"].items():
        wrong = judge.off(walk["draw"][k], y)
        if wrong:
            at, got, want = wrong
            said = f"D[-1][{k!r}]{at} is {got}, not {want}, which the code you began with gives for the same state."
            return "own scores", judge.tell(
                recipe(world), said, f"\nprint(D[-1][{k!r}])"
            )
    return None


def walked(worlds):
    walks, err = many(judge.WORK, "walk", [(w, SWEEPS) for w in worlds])
    if err:
        sys.exit(
            judge.show(1, [("a crash", f"The sampler does not load or run: {err}")])
        )
    told = by_the_start("score", list(zip(worlds, walks, strict=True)))
    found = zip(worlds, map(wrong_with, worlds, walks, told), strict=True)
    return told, sorted(
        ((w, *wrong) for w, wrong in found if wrong), key=lambda x: len(x[2])
    )


def with_the_fewest_days(world, kind, text):
    if len(text) <= judge.MOST_CHARS:
        return kind, text
    log = world["log"]
    cut = [
        {**world, "log": {**log, "days": log["days"][:n]}}
        for n in range(1, len(log["days"]))
    ]
    by_start = by_the_start("walk", [(w, 1) for w in cut])
    cut = [w for w, x in zip(cut, by_start, strict=True) if "raised" not in x]
    return next(((k, t) for _, k, t in walked(cut)[1]), (kind, text))


def errors_off(x):
    error = x.std(ddof=1) / math.sqrt(len(x))
    if not math.isfinite(error):
        return math.inf
    if error:
        return x.mean() / error
    return math.copysign(math.inf, x.mean()) if x.any() else 0.0


def compared(name, wanted=None):
    count, found, failures = 0, {}, []
    groups = pickle.loads((AT / f"{SET}-{name}.pkl").read_bytes())
    for k, group in enumerate(groups):
        if wanted is not None and k not in {k for k, *_ in wanted}:
            continue
        count += len(group["worlds"])
        told, wrong = walked(group["worlds"])
        for kind in ("a crash", "an impossible state", "own scores"):
            alike = [x for x in wrong if x[1] == kind][: judge.MOST_OF_A_KIND]
            failures += [with_the_fewest_days(*x) for x in alike]
        kept = [
            i for i, t in enumerate(told) if "raised" not in t and not impossible(t)
        ]
        if len(kept) < 2:
            continue
        rows = [told[i] for i in kept]
        still, began, moves = (table(rows, x) for x in ("still", "began", "moves"))
        for q, steady in group["steady"].items():
            x = still[q]
            z = errors_off(x - steady[kept])
            if not abs(z) <= ASKED_AGAIN:
                found[k, "still", q] = z, began[q].mean(), (began[q] + x).mean()
        for q, usual in group["moves"].items():
            x, was = moves[q], usual[kept]
            z = errors_off(x - was)
            if not z >= -ASKED_AGAIN:
                found[k, "moves", q] = z, was.mean(), x.mean()
    return count, found, failures


def drift(key, first, second):
    k, what, q = key
    wanted, (least, most, suspects) = LOOKS["second"][k]
    groups = pickle.loads((AT / f"{SET}-second.pkl").read_bytes())
    example = min(
        (w for g in groups for w in g["worlds"]), key=lambda w: len(recipes.of(w))
    )
    z, was, now = second
    apart = f"{z:+.1f} standard errors, and {first[0]:+.1f} on other logs"
    if what == "still":
        limit = recipes.POSTERIOR
        wrong = f"The average of {q} must stay at {was:.4g}, and went to {now:.4g} ({apart})."
    else:
        limit = f"{recipes.OFTEN}. {recipes.SLOWER}"
        wrong = f"From one sweep to the next {q} moves less: its mean squared jump is {now:.4g}, {now / was:.2f} times the {was:.4g} of the code you began with ({apart})."
    of = (
        "with all 14 suspects"
        if suspects == recipes.ALL
        else f"with up to {suspects} suspects"
    )
    return what, judge.tell(
        {
            **recipe(example),
            "limit": limit,
            "kind": f"{wanted} made-up logs of {least} to {most} days {of}, each begun at an exact draw of its own posterior (state from `Model.draw_prior`, then gas by the model's chances in that state) and swept {SWEEPS} times",
        },
        f"{wrong} One such log is below.",
    )


def main():
    count, first, failures = compared("first")
    if first:
        _, second, more = compared("second", first)
        failures += more
        for key, (z, was, now) in second.items():
            if key in first and not (abs(z) <= FAILED or z * first[key][0] < 0):
                failures.append(drift(key, first[key], (z, was, now)))
    judge.show(count, failures)


if __name__ == "__main__":
    make_reference() if "--reference" in sys.argv else main()
