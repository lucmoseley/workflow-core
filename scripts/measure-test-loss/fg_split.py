import argparse
import collections
import os
import sys
from collections import Counter
from dataclasses import dataclass, field

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import blocked
import corpus
from corpus import SESSIONED_FROM, epoch, overlap_s


NO_SESSIONED_RUN = ("tsc", "pytest")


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
    moved: list = field(default_factory=list)
    moved_queue_wait: list = field(default_factory=list)
    direct: list = field(default_factory=list)
    no_run: list = field(default_factory=list)
    many_runs: list = field(default_factory=list)


def held_past(spans, end):
    return any(x <= end < y for x, y in spans)


def split(rows, runs, qs):
    by_repo = collections.defaultdict(ForegroundSplit)
    for r in blocked.foreground(rows):
        if r["sub"] or r["at"] < SESSIONED_FROM:
            continue
        sid = corpus.session_of(r["file"])
        a = epoch(r["at"])
        b = a + r["s"]
        if r.get("direct"):
            by_repo[r["repo"]].direct.append(r["s"])
            continue
        inside = [x for x in runs.get(sid, []) if a <= x[0] <= b]
        w = min(overlap_s(qs.get(sid, []), a, b), b - a)
        if (
            not inside
            and r.get("autobg")
            and r["kind"] not in NO_SESSIONED_RUN
            and held_past(qs.get(sid, []), b)
        ):
            s = by_repo[r["repo"]]
            s.moved.append(r["s"])
            s.moved_queue_wait.append(w)
            continue
        if len(inside) != 1:
            s = by_repo[r["repo"]]
            (s.many_runs if inside else s.no_run).append(r["s"])
            continue
        x0, x1, kind, verdict = inside[0]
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
    ap = argparse.ArgumentParser(
        description="Split main sessions' foreground test calls into queue wait, vitest and the rest, per repo.",
        allow_abbrev=False,
    )
    ap.add_argument("blocked", help="blocked.py rows, comma-separated paths")
    ap.add_argument("runs", help="test-run ledgers, comma-separated paths")
    ap.add_argument(
        "queue", help=".suite-queue-exits.jsonl logs, comma-separated paths"
    )
    ap.add_argument(
        "--repo",
        action="append",
        help="a repo to report, repeatable (default: every repo)",
    )
    a = ap.parse_args()
    tally = Counter()
    rows = [
        r for r in corpus.rows_of(a.blocked, tally) if not a.repo or r["repo"] in a.repo
    ]
    by_repo = split(
        rows, corpus.ledger_runs(a.runs, tally), corpus.queue_waits(a.queue, tally)
    )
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
        print(
            f"moved before its run n {len(s.moved)} sum {sum(s.moved) / 3600:7.2f} h  queue wait {sum(s.moved_queue_wait) / 3600:.2f} h"
        )
        print(f"direct vitest n {len(s.direct)} sum {sum(s.direct) / 3600:7.2f} h")
        unjoined = s.no_run + s.many_runs
        print(
            f"unjoined n {len(unjoined)} sum {sum(unjoined) / 3600:7.2f} h  no run {len(s.no_run)} {sum(s.no_run) / 3600:.2f} h  2+ runs {len(s.many_runs)} {sum(s.many_runs) / 3600:.2f} h"
        )
        every = s.call + s.moved + s.direct + unjoined
        print(f"foreground n {len(every)} sum {sum(every) / 3600:7.2f} h")
    print("skipped:", corpus.counts_line(tally), file=sys.stderr)


if __name__ == "__main__":
    main()
