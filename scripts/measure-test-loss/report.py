import argparse
import csv
import math
import os
import statistics
import sys
from collections import Counter, defaultdict
from typing import NamedTuple
from datetime import UTC, datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(
    0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib")
)
import active
import bg_idle
import blocked
import corpus
import queue_wait
from corpus import epoch


def queue_log_of(checkout):
    return os.path.join(
        checkout, ".claude", "tmp", "markers", ".suite-queue-exits.jsonl"
    )


def day_of_hour(h):
    return datetime.fromtimestamp(h * 3600, UTC).strftime("%Y-%m-%d")


# measured: day SE plateaus at 2.0% from 50 sessions, 3.5% under, #6621
FLOOR_SESSIONS = 50
# ruled, #7920 Q1
BAR = 0.02


def daily_by_repo(roots, start, end, repos, *, checkouts, tally):
    cells = {r: defaultdict(lambda: defaultdict(lambda: [0.0, 0.0])) for r in repos}
    fg_rows = []
    for r, key, paths in corpus.sessions(
        roots, epoch(start), tally, subagents=False, repos=checkouts
    ):
        if r not in repos:
            continue
        fg_rows += [
            {**row, "file": key}
            for row in blocked.scan_session(paths, r, start, end, tally=tally)
        ]
        for row in bg_idle.scan_session(paths, r, start, end, tally=tally):
            cells[r][row["at"][:10]][key][0] += row["idle_s"]
        for row in active.scan_session(paths, r, start, end, tally=tally):
            cells[r][day_of_hour(row["hour"])][key][1] += row["s"]
    for row in blocked.foreground(fg_rows):
        cells[row["repo"]][row["at"][:10]][row["file"]][0] += row["s"]
    return cells


def pooled(by_repo):
    out = defaultdict(dict)
    for r, days in by_repo.items():
        for d, sessions in days.items():
            for f, cell in sessions.items():
                out[d][(r, f)] = cell
    return out


def day_se(cells):
    a_tot = sum(a for _, a in cells)
    n = len(cells)
    if not a_tot or n < 2:
        return None
    share = sum(b for b, _ in cells) / a_tot
    return math.sqrt(n / (n - 1) * sum((b - share * a) ** 2 for b, a in cells)) / a_tot


class DayRow(NamedTuple):
    day: str
    blocked_h: float
    active_h: float
    share: float | None
    sessions: int
    se: float | None


def floor(sessions):
    return "pass" if sessions >= FLOOR_SESSIONS else "fail"


def day_rows(days):
    rows = []
    for d in sorted(days):
        cells = [c for c in days[d].values() if c[0] or c[1]]
        b = sum(x for x, _ in cells) / 3600
        act = sum(x for _, x in cells) / 3600
        rows.append(
            DayRow(d, b, act, b / act if act else None, len(cells), day_se(cells))
        )
    return rows


class Verdict(NamedTuple):
    repo: str
    basis: str | None
    share: float | None
    periods: int


def full_weeks(start, end):
    t0 = datetime.fromtimestamp(epoch(start), UTC)
    monday = datetime(t0.year, t0.month, t0.day, tzinfo=UTC)
    if monday < t0:
        monday += timedelta(days=1)
    monday += timedelta(days=-monday.weekday() % 7)
    while (monday + timedelta(days=7)).timestamp() <= epoch(end):
        yield [(monday + timedelta(days=i)).strftime("%Y-%m-%d") for i in range(7)]
        monday += timedelta(days=7)


def week_share(days, week):
    cells = defaultdict(lambda: [0.0, 0.0])
    for d in week:
        for f, (b, act) in days.get(d, {}).items():
            cells[f][0] += b
            cells[f][1] += act
    live = [c for c in cells.values() if c[0] or c[1]]
    act = sum(x for _, x in live)
    if len(live) < FLOOR_SESSIONS or not act:
        return None
    return sum(x for x, _ in live) / act


def verdict(repo, days, start, end):
    daily = [
        r.share
        for r in day_rows(days)
        if r.sessions >= FLOOR_SESSIONS and r.share is not None
    ]
    if daily:
        return Verdict(repo, "daily", statistics.median(daily), len(daily))
    weekly = [
        s
        for s in (week_share(days, w) for w in full_weeks(start, end))
        if s is not None
    ]
    if weekly:
        return Verdict(repo, "weekly", statistics.median(weekly), len(weekly))
    return Verdict(repo, None, None, 0)


def verdict_line(v):
    if v.basis is None:
        return f"  {v.repo:22}  no verdict: no day or full UTC week with {FLOOR_SESSIONS} main sessions"
    unit = "day" if v.basis == "daily" else "week"
    mark = "pass" if v.share <= BAR else "fail"
    return f"  {v.repo:22}  {v.basis:>6} median {pct_or_dash(v.share)} over {v.periods} {unit}{'s' * (v.periods != 1)}  {mark}"


def overall(verdicts):
    judged = [v for v in verdicts if v.share is not None]
    if not judged:
        return "overall: no verdict, no adopter has a day or full UTC week to read"
    failing = [v.repo for v in judged if v.share > BAR]
    if failing:
        return f"overall: fail, above {BAR:.1%}: {', '.join(failing)}"
    return f"overall: pass, every adopter with a verdict at or below {BAR:.1%}"


def header(repos, start, end, scanned):
    return f"{' + '.join(repos)} main sessions, {start} to {end}, scanned {scanned}"


def queue_p95(logs, start, end, tally):
    w = [r["waitS"] for g in logs for r in queue_wait.exits(g, start, end, tally)]
    return queue_wait.pct(w, 0.95), len(w)


def pct_or_dash(share):
    return f"{share:6.1%}" if share is not None else "     -"


def main():
    ap = argparse.ArgumentParser(
        description="The test-loss verification figure for any UTC window."
    )
    ap.add_argument("roots", nargs="*", help="projects dirs (default: every seat's)")
    ap.add_argument(
        "--start", required=True, help="UTC ISO window start, e.g. 2026-10-10T04:10:00Z"
    )
    ap.add_argument(
        "--end", required=True, help="UTC ISO window end, e.g. 2026-10-20T00:00:00Z"
    )
    ap.add_argument(
        "--repo",
        action="append",
        help="a checkout name to pool, repeatable, or 'all' for every adopter (default: workflow-core)",
    )
    ap.add_argument(
        "--queue-log",
        action="append",
        help="a .suite-queue-exits.jsonl to read, repeatable (default: each repo's checkout's)",
    )
    ap.add_argument("--csv", help="write the daily rows here")
    a = ap.parse_args()
    checkouts = corpus.adopter_checkouts()
    repos = sorted(checkouts) if a.repo == ["all"] else a.repo or ["workflow-core"]
    unknown = [r for r in repos if r not in checkouts]
    if unknown:
        ap.error(
            f"no adopter checkout named {', '.join(unknown)}; known: {', '.join(sorted(checkouts))}"
        )
    os.nice(19)

    tally = Counter()
    by_repo = daily_by_repo(
        a.roots or corpus.default_roots(),
        a.start,
        a.end,
        set(checkouts),
        checkouts=checkouts,
        tally=tally,
    )
    days = pooled({r: by_repo[r] for r in repos})
    rows = day_rows(days)
    shares = [r.share for r in rows if r.share is not None]

    print(
        header(repos, a.start, a.end, datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"))
    )
    print(
        f"  day         blocked h  active h  share  sessions  day SE  {FLOOR_SESSIONS}-session floor"
    )
    for d, b, act, share, n, se in rows:
        print(
            f"  {d}  {b:9.2f}  {act:8.2f}  {pct_or_dash(share)}  {n:8d}  {pct_or_dash(se)}  {floor(n)}"
        )
    b_tot = sum(r.blocked_h for r in rows)
    a_tot = sum(r.active_h for r in rows)
    print(
        f"blocked {b_tot:.2f} h; active {a_tot:.2f} h; window share {pct_or_dash(b_tot / a_tot if a_tot else None).strip()}"
    )
    print(
        f"median daily blocked share: {statistics.median(shares):.1%} over {len(shares)} days"
        if shares
        else "median daily blocked share: no active days"
    )

    tried = a.queue_log or [queue_log_of(checkouts[r]) for r in repos]
    logs = [g for g in tried if os.path.exists(g)]
    if logs:
        p95, n = queue_p95(logs, a.start, a.end, tally)
        print(f"per-run queue wait p95: {p95:.0f} s over {n} exits ({', '.join(logs)})")
    else:
        print(f"per-run queue wait p95: no queue log at {', '.join(tried)}")

    if len(repos) > 1:
        print(f"  {'by repo':22}  blocked h  active h   share  median  queue p95")
        for r in repos:
            r_rows = day_rows(by_repo[r])
            b = sum(x.blocked_h for x in r_rows)
            act = sum(x.active_h for x in r_rows)
            r_shares = [x.share for x in r_rows if x.share is not None]
            med = statistics.median(r_shares) if r_shares else None
            log = queue_log_of(checkouts[r])
            q = (
                f"{queue_p95([log], a.start, a.end, tally)[0]:.0f} s"
                if os.path.exists(log)
                else "no log"
            )
            print(
                f"  {r:22}  {b:9.2f}  {act:8.2f}  {pct_or_dash(b / act if act else None)}  {pct_or_dash(med)}  {q:>9}"
            )
    verdicts = [verdict(r, by_repo[r], a.start, a.end) for r in sorted(checkouts)]
    print(f"verdict by adopter, {BAR:.1%} bar:")
    for v in verdicts:
        print(verdict_line(v))
    print(overall(verdicts))
    print("skipped:", corpus.counts_line(tally), file=sys.stderr)

    if a.csv:
        with open(a.csv, "w", newline="") as f:
            out = csv.writer(f)
            out.writerow(
                ["day", "blocked_h", "active_h", "share", "sessions", "day_se"]
            )
            for d, b, act, share, n, se in rows:
                out.writerow(
                    [
                        d,
                        f"{b:.4f}",
                        f"{act:.4f}",
                        "" if share is None else f"{share:.4f}",
                        n,
                        "" if se is None else f"{se:.4f}",
                    ]
                )


if __name__ == "__main__":
    main()
