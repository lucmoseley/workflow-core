import argparse
import functools
import heapq
import json
import os
import re
import sys
from collections import Counter
from datetime import datetime

sys.path.insert(
    0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib")
)
import transcript_corpus as tc
from fail_open import fail_open, tallied
from shell_words import commands

NOTICE = "<task-notification>"
START = "2026-10-10T04:10:00Z"
END = "2026-10-24T04:10:59Z"
# guess: a longer row is a held prompt or a suspended session, #2812
CAP_S = 1800
# guess: holds the session id and the slug's tail, #2812
FILE_KEY_CHARS = 60
CMD_KEY_CHARS = 60
# guess, #2823
SESSIONED_FROM = "2026-10-17T00:39Z"


def epoch(iso):
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp()


def is_subagent(path):
    return "subagents" in path


def row_file(path):
    return path[-FILE_KEY_CHARS:]


def default_roots():
    return [os.path.join(d, "projects") for d in tc.seats()]


def adopter_checkouts(home=None):
    home = home or os.path.expanduser("~")
    found = {}
    for name in sorted(os.listdir(home)):
        root = os.path.join(home, name)
        if os.path.isfile(os.path.join(root, ".claude", "workflow-core.json")):
            found[name] = root
    return found


def config_commands(cfg, unread):
    try:
        with open(cfg) as f:
            raw = json.load(f)
    except (OSError, ValueError) as e:
        fail_open(e, f"unread {cfg}: {unread}")
        return {}
    cmds = raw.get("commands") if isinstance(raw, dict) else None
    return cmds if isinstance(cmds, dict) else {}


@functools.cache
def test_command(repo, home=None):
    root = adopter_checkouts(home).get(repo)
    if not root:
        return None
    cfg = os.path.join(root, ".claude", "workflow-core.json")
    test = config_commands(cfg, "its own test command not counted").get("test")
    segs = commands(test) if isinstance(test, str) else []
    return list(segs[0]) if len(segs) == 1 and segs[0] else None


def repo_matcher(names):
    alts = "|".join(re.escape(n) for n in sorted(names, key=len, reverse=True))
    return re.compile(rf"(?<=-)({alts})(?=-|$)")


def repo_of(proj, matcher):
    m = matcher.search(proj)
    return m.group(1) if m else None


records_with_lines = tc.records_with_lines
counts_line = tc.counts_line


def rows_of(paths, tally):
    for path in paths.split(","):
        for _line, r in records_with_lines(path, tally):
            yield r


def ledger_runs(paths, tally):
    runs = {}
    for r in rows_of(paths, tally):
        if r["sessionId"]:
            runs.setdefault(r["sessionId"], []).append(
                (epoch(r["startedAt"]), epoch(r["at"]), r["_k"], r["_v"])
            )
    return runs


def queue_waits(paths, tally):
    by_session = {}
    for r in rows_of(paths, tally):
        if not r.get("skipped"):
            b = epoch(r["at"])
            by_session.setdefault(r["session"], []).append((b - r["waitS"], b))
    return by_session


def overlap_s(spans, a, b):
    return sum(max(0, min(b, y) - max(a, x)) for x, y in spans)


def add_split_args(ap):
    ap.add_argument("runs", help="test-run ledgers, comma-separated paths")
    ap.add_argument(
        "queue", help=".suite-queue-exits.jsonl logs, comma-separated paths"
    )
    ap.add_argument(
        "--repo",
        action="append",
        help="a repo to report, repeatable (default: every repo)",
    )


def repo_rows(ap, repos, paths, tally):
    rows = list(rows_of(paths, tally))
    if not repos:
        return rows
    seen = {r["repo"] for r in rows}
    unknown = sorted(set(repos) - seen)
    if unknown:
        ap.error(
            f"no row carries repo {', '.join(unknown)}; seen: {', '.join(sorted(seen))}"
        )
    return [r for r in rows if r["repo"] in repos]


def session_of(file):
    m = re.search(r"([0-9a-f-]{36})\.jsonl$", file)
    return m.group(1) if m else None


def transcripts(roots, t_start, tally, *, subagents=True, repos=None):
    matcher = repo_matcher(repos or adopter_checkouts())
    for root in roots:
        try:
            projects = sorted(os.listdir(root))
        except OSError as e:
            tallied(e, tally, tc.UNREADABLE)
            continue
        for proj in projects:
            repo = repo_of(proj, matcher)
            if not repo:
                continue
            for dp, _dn, fn in os.walk(os.path.join(root, proj)):
                if not subagents and is_subagent(dp):
                    continue
                for f in fn:
                    if not f.endswith(".jsonl"):
                        continue
                    p = os.path.join(dp, f)
                    try:
                        if os.path.getmtime(p) < t_start:
                            continue
                    except OSError as e:
                        tallied(e, tally, tc.UNREADABLE)
                        continue
                    yield repo, p


def sessions(roots, t_start, tally, *, subagents=True, repos=None):
    copies = {}
    for root in roots:
        for repo, p in transcripts(
            [root], t_start, tally, subagents=subagents, repos=repos
        ):
            copies.setdefault(os.path.relpath(p, root), (repo, []))[1].append(p)
    for key, (repo, paths) in copies.items():
        yield repo, key, paths


def _stamped(path, tally, needle):
    t = ""
    for line, r in records_with_lines(path, tally, needle):
        if isinstance(r.get("timestamp"), str):
            t = r["timestamp"]
        yield t, line, r


def session_records(paths, tally, needle=None):
    seen = set()
    for _t, line, r in heapq.merge(
        *(_stamped(p, tally, needle) for p in paths), key=lambda x: x[0]
    ):
        k = r.get("uuid") or line
        if k not in seen:
            seen.add(k)
            yield line, r


def run_scanner(description, scan_session, subagents=True):
    ap = argparse.ArgumentParser(description=description.splitlines()[0])
    ap.add_argument("out", help="JSONL file the rows are written to")
    ap.add_argument("roots", nargs="*", help="projects dirs (default: every seat's)")
    ap.add_argument(
        "--start", default=START, help=f"UTC ISO window start (default {START})"
    )
    ap.add_argument("--end", default=END, help=f"UTC ISO window end (default {END})")
    a = ap.parse_args()
    tally = Counter()
    nfiles = 0
    with open(a.out, "w") as out:
        for repo, _key, paths in sessions(
            a.roots or default_roots(), epoch(a.start), tally, subagents=subagents
        ):
            nfiles += len(paths)
            for row in scan_session(paths, repo, a.start, a.end, tally=tally):
                out.write(json.dumps(row) + "\n")
    print("files read", nfiles, counts_line(tally), file=sys.stderr)
