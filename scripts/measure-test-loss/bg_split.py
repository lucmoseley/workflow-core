import argparse
import os
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import UTC, datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import corpus
from corpus import SESSIONED_FROM, overlap_s
from window_arg import parse_instant, parse_window


@dataclass
class IdleSplit:
    rows: int = 0
    idle: float = 0.0
    queue: float = 0.0
    vitest: float = 0.0
    rest: float = 0.0
    unsplit: float = 0.0


def split(rows, runs, qs, window, *, tally):
    by_repo = defaultdict(IdleSplit)
    ledger_from = parse_instant(SESSIONED_FROM)
    for r in rows:
        t = parse_instant(r["at"])
        if t is None:
            tally[corpus.tc.UNPARSED] += 1
            continue
        if r["sub"] or not window.holds(t):
            continue
        f = r["idle_s"]
        s = by_repo[r["repo"]]
        s.rows += 1
        s.idle += f
        sid = corpus.session_of(r["file"])
        a = t.timestamp()
        b = a + r["run_s"]
        if not sid or b <= a or t < ledger_from:
            s.unsplit += f
            continue
        w = min(overlap_s(qs.get(sid, []), a, b), b - a)
        v = min(overlap_s(runs.get(sid, []), a, b), b - a - w)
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
    corpus.add_split_args(ap)
    ap.add_argument(
        "--since",
        help=f"window start, an RFC 3339 time, a date or <N>d (default: {SESSIONED_FROM})",
    )
    args = ap.parse_args()
    window = parse_window(
        args.since, None, datetime.now(UTC), default_since=SESSIONED_FROM
    )
    if isinstance(window, str):
        ap.error(window)
    tally = Counter()
    by_repo = split(
        corpus.repo_rows(ap, args.repo, args.idle, tally),
        {
            s: [x[:2] for x in xs]
            for s, xs in corpus.ledger_runs(args.runs, tally).items()
        },
        corpus.queue_waits(args.queue, tally),
        window,
        tally=tally,
    )
    for repo, s in sorted(by_repo.items()):
        print(
            f"{repo} main-session bg idle rows {s.rows}: idle {s.idle / 3600:.2f} h = queue {s.queue / 3600:.2f} h + vitest {s.vitest / 3600:.2f} h + rest {s.rest / 3600:.2f} h + unsplit {s.unsplit / 3600:.2f} h"
        )
    print("skipped:", corpus.counts_line(tally), file=sys.stderr)


if __name__ == "__main__":
    main()
