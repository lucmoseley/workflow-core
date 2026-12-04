import os
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import corpus
from corpus import epoch, overlap_s
from fg_split import SESSIONED_FROM


@dataclass
class IdleSplit:
    rows: int = 0
    idle: float = 0.0
    queue: float = 0.0
    vitest: float = 0.0
    rest: float = 0.0


def run_spans(paths, tally):
    runs = {}
    for r in corpus.rows_of(paths, tally):
        if r["sessionId"]:
            runs.setdefault(r["sessionId"], []).append(
                (epoch(r["startedAt"]), epoch(r["at"]))
            )
    return runs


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
    bi, rf, qf = sys.argv[1:4]
    start = sys.argv[4] if len(sys.argv) > 4 else SESSIONED_FROM
    tally = Counter()
    by_repo = split(
        corpus.rows_of(bi, tally),
        run_spans(rf, tally),
        corpus.queue_waits(qf, tally),
        start,
    )
    for repo, s in sorted(by_repo.items()):
        print(
            f"{repo} main-session bg idle rows {s.rows}: idle {s.idle / 3600:.2f} h = queue {s.queue / 3600:.2f} h + vitest {s.vitest / 3600:.2f} h + rest {s.rest / 3600:.2f} h"
        )
    print("skipped:", corpus.counts_line(tally), file=sys.stderr)


if __name__ == "__main__":
    main()
