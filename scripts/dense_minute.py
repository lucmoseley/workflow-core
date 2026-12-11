#!/usr/bin/env python3

import argparse
import glob
import json
import os
import statistics
import sys
from collections import Counter, defaultdict
from datetime import UTC, datetime

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "lib"))
from fail_open import expected, fail_open
from transcript_corpus import counts_line, records_with_lines, seats
from window_arg import parse_window

HOOK_TIMEOUT = "timed out; blocking because onFailure"
LOAD_REFUSAL = "run-vitest: REFUSED — load1"


def transcripts(since):
    copies = {}
    seen = set()
    for seat in seats():
        projects = os.path.join(seat, "projects")
        for pattern in ("*/*.jsonl", "*/*/subagents/*.jsonl"):
            for f in glob.glob(os.path.join(projects, pattern)):
                real = os.path.realpath(f)
                if real in seen:
                    continue
                seen.add(real)
                try:
                    st = os.stat(f)
                except FileNotFoundError as e:
                    expected(e, f"{f} deleted since the glob")
                    continue
                except OSError as e:
                    fail_open(e, f"{f} skipped")
                    continue
                rel = os.path.relpath(f, projects)
                if st.st_mtime >= since and st.st_size > copies.get(rel, ("", -1))[1]:
                    copies[rel] = (f, st.st_size)
    return [f for f, _ in copies.values()]


def epoch(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


def _text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(c.get("text", "") for c in content if isinstance(c, dict))
    return ""


def minutes(files, since, until, tally):
    out = defaultdict(
        lambda: {"calls": 0, "active": set(), "bash": [], "hto": 0, "refused": 0}
    )
    for f in files:
        pending = {}
        for _line, r in records_with_lines(f, tally, ("tool_use", "tool_result")):
            t = r.get("timestamp")
            msg = r.get("message")
            content = msg.get("content") if isinstance(msg, dict) else None
            if not t or not isinstance(content, list):
                continue
            for c in content:
                if not isinstance(c, dict):
                    continue
                if c.get("type") == "tool_use":
                    pending[c.get("id")] = (epoch(t), c.get("name"))
                elif c.get("type") == "tool_result" and c.get("tool_use_id") in pending:
                    start, name = pending.pop(c["tool_use_id"])
                    end = epoch(t)
                    if not since <= end < until:
                        continue
                    m = out[int(end // 60) * 60]
                    m["calls"] += 1
                    m["active"].add(f)
                    body = _text(c.get("content"))
                    if name == "Bash":
                        m["bash"].append(end - start)
                        if LOAD_REFUSAL in body:
                            m["refused"] += 1
                    if HOOK_TIMEOUT in body:
                        m["hto"] += 1
    return {k: {**v, "active": len(v["active"])} for k, v in out.items()}


def median(xs):
    return statistics.median(xs) if xs else None


def main(argv=None):
    p = argparse.ArgumentParser(
        description="Per-minute work rate from every seat's Claude Code transcripts."
    )
    p.add_argument("--since", required=True)
    p.add_argument("--until")
    a = p.parse_args(argv)
    w = parse_window(a.since, a.until, datetime.now(UTC))
    if isinstance(w, str):
        p.error(w)
    since, until = w.since.timestamp(), w.until.timestamp()
    tally = Counter()
    rows = minutes(transcripts(since), since, until, tally)
    for k in sorted(rows):
        m = rows[k]
        b = m["bash"]
        print(
            json.dumps(
                {
                    "minute": datetime.fromtimestamp(k)
                    .astimezone()
                    .strftime("%Y-%m-%dT%H:%M%z"),
                    "calls": m["calls"],
                    "active": m["active"],
                    "bash_n": len(b),
                    "bash_s": [round(x, 2) for x in b],
                    "bash_p50": median(b) and round(median(b), 2),
                    "bash_p90": round(statistics.quantiles(b, n=10)[-1], 2)
                    if len(b) > 1
                    else None,
                    "hto": m["hto"],
                    "refused": m["refused"],
                }
            )
        )
    print(f"dense_minute: {counts_line(tally)}", file=sys.stderr)


if __name__ == "__main__":
    main()
