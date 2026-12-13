import argparse
import os
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import corpus
from corpus import SESSIONED_FROM, epoch, overlap_s


@dataclass
class IdleSplit:
    rows: int = 0
    idle: float = 0.0
    queue: float = 0.0
    vitest: float = 0.0
    rest: float = 0.0


def split(rows, runs, qs, start):
    by_repo = defaultdict(IdleSplit)
    for r in rows:
        if r["sub"] or r["at"] < start:
            continue
        sid = corpus.session_of(r["file"])
        if not sid:
            continue
        a = epoch(r["at"])
        b = a + r["run_s"]
        if b <= a:
            continue
        w = min(overlap_s(qs.get(sid, []), a, b), b - a)
        v = min(overlap_s(runs.get(sid, []), a, b), b - a - w)
        f = r["idle_s"]
        s = by_repo[r["repo"]]
        s.rows += 1
        s.idle += f
        s.queue += f * w / (b - a)
        s.vitest += f * v / (b - a)
        s.rest += f * (b - a - w - v) / (b - a)
    return by_repo


def main():
    ap = argparse.ArgumentParser(
        description="Split main sessions' background idle time into queue wait, vitest and the rest, per repo.",
        allow_abbrev=False,
    )
    ap.add_argument("idle", help="bg_idle.py rows, comma-separated paths")
    ap.add_argument("runs", help="test-run ledgers, comma-separated paths")
    ap.add_argument(
        "queue", help=".suite-queue-exits.jsonl logs, comma-separated paths"
    )
    ap.add_argument(
        "start",
        nargs="?",
        default=SESSIONED_FROM,
        help=f"UTC ISO start (default: {SESSIONED_FROM})",
    )
    ap.add_argument(
        "--repo",
        action="append",
        help="a repo to report, repeatable (default: every repo)",
    )
    a = ap.parse_args()
    tally = Counter()
    by_repo = split(
        (r for r in corpus.rows_of(a.idle, tally) if not a.repo or r["repo"] in a.repo),
        {s: [x[:2] for x in xs] for s, xs in corpus.ledger_runs(a.runs, tally).items()},
        corpus.queue_waits(a.queue, tally),
        a.start,
    )
    for repo, s in sorted(by_repo.items()):
        print(
            f"{repo} main-session bg idle rows {s.rows}: idle {s.idle / 3600:.2f} h = queue {s.queue / 3600:.2f} h + vitest {s.vitest / 3600:.2f} h + rest {s.rest / 3600:.2f} h"
        )
    print("skipped:", corpus.counts_line(tally), file=sys.stderr)


if __name__ == "__main__":
    main()
