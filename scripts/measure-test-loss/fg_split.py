import collections
import os
import sys
from collections import Counter
from dataclasses import dataclass, field

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import blocked
import corpus
from corpus import epoch, overlap_s

# guess, #2823
SESSIONED_FROM = "2026-10-17T00:39"


def q(x, p):
    return x[int((len(x) - 1) * p)] if x else 0


def hours_desc(by):
    return {k: round(x / 3600, 2) for k, x in sorted(by.items(), key=lambda kv: -kv[1])}


@dataclass
class ForegroundSplit:
    call: list = field(default_factory=list)
    queue_wait: list = field(default_factory=list)
    vitest: list = field(default_factory=list)
    rest: list = field(default_factory=list)
    queue_and_vitest_by_kind: dict = field(
        default_factory=lambda: collections.defaultdict(float)
    )
    vitest_by_verdict: dict = field(
        default_factory=lambda: collections.defaultdict(float)
    )
    vitest_by_kind: dict = field(default_factory=lambda: collections.defaultdict(float))


def ledger_runs(paths, tally):
    runs = {}
    for r in corpus.rows_of(paths, tally):
        if r["sessionId"]:
            runs.setdefault(r["sessionId"], []).append(
                (epoch(r["startedAt"]), epoch(r["at"]), r["_k"], r["_v"])
            )
    return runs


def split(rows, runs, qs):
    by_repo = collections.defaultdict(ForegroundSplit)
    for r in blocked.foreground(rows):
        if r["sub"] or r["at"] < SESSIONED_FROM:
            continue
        sid = corpus.session_of(r["file"])
        a = epoch(r["at"])
        b = a + r["s"]
        inside = [x for x in runs.get(sid, []) if a <= x[0] <= b]
        if len(inside) != 1:
            continue
        x0, x1, kind, verdict = inside[0]
        w = min(overlap_s(qs.get(sid, []), a, b), b - a)
        v = min(overlap_s([(x0, x1)], a, b), b - a - w)
        s = by_repo[r["repo"]]
        s.queue_and_vitest_by_kind[kind] += v + w
        s.vitest_by_verdict[verdict] += v
        s.vitest_by_kind[kind] += v
        s.rest.append(r["s"] - v - w)
        s.queue_wait.append(w)
        s.vitest.append(v)
        s.call.append(r["s"])
    return by_repo


def main():
    bl, rf, qf = sys.argv[1:4]
    tally = Counter()
    rows = list(corpus.rows_of(bl, tally))
    by_repo = split(rows, ledger_runs(rf, tally), corpus.queue_waits(qf, tally))
    for repo, s in sorted(by_repo.items()):
        print(f"===== {repo}")
        n = len(s.rest)
        for name, xs in (
            ("call", s.call),
            ("queue wait", s.queue_wait),
            ("vitest", s.vitest),
            ("rest", s.rest),
        ):
            xs_sorted = sorted(xs)
            print(
                f"{name:10} n {n} sum {sum(xs) / 3600:7.2f} h  p50 {q(xs_sorted, 0.5):6.1f}s  p95 {q(xs_sorted, 0.95):6.1f}s"
            )
        print("queue + vitest by run kind (h):", hours_desc(s.queue_and_vitest_by_kind))
        print("vitest by verdict (h):", hours_desc(s.vitest_by_verdict))
        print("vitest only by run kind (h):", hours_desc(s.vitest_by_kind))
    print("skipped:", corpus.counts_line(tally), file=sys.stderr)


if __name__ == "__main__":
    main()
