import os
import re
import sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import corpus
from corpus import epoch
from blocked import COMMIT_CLASS, test_kind
from fail_open import fail_open

BAD_TIMESTAMP = "bad timestamps"
NOTIF_ID = re.compile(r"<tool-use-id>([^<]+)</tool-use-id>")
MARKER_HEAD = 400  # #7433 guess: a message names its kind in its first 400 characters


def user_text(r):
    if r.get("type") != "user" or r.get("isMeta"):
        return None
    c = (r.get("message") or {}).get("content")
    if isinstance(c, list):
        if any(isinstance(x, dict) and x.get("type") == "tool_result" for x in c):
            return None
        c = " ".join(x.get("text", "") for x in c if isinstance(x, dict))
    return str(c)


def human_prompt(r):
    text = user_text(r)
    return text is not None and not re.search(
        r"<task-notification>|<local-command|<command-name>|<system-reminder>",
        text[:MARKER_HEAD],
    )


def notified_ids(r):
    if r.get("type") == "queue-operation":
        text = str(r.get("content") or "") if r.get("operation") == "enqueue" else ""
    else:
        text = user_text(r) or ""
    if "<task-notification>" not in text[:MARKER_HEAD]:
        return None
    return NOTIF_ID.findall(text)


def tool_uses(r):
    content = (r.get("message") or {}).get("content")
    return [
        b
        for b in (content if isinstance(content, list) else [])
        if isinstance(b, dict) and b.get("type") == "tool_use"
    ]


def test_run(b):
    k = b.get("name") == "Bash" and test_kind(
        str((b.get("input") or {}).get("command", ""))
    )
    return bool(k) and k != COMMIT_CLASS


def idle_wait(r, tests):
    ids = notified_ids(r)
    return ids is not None and not tests.intersection(ids)


def scan_session(paths, repo, start, end, *, tally):
    t_start, t_end = epoch(start), epoch(end)
    prev = None
    ended = False
    tests = set()
    buckets = defaultdict(float)
    for _line, r in corpus.session_records(paths, tally, '"timestamp"'):
        t = r.get("timestamp")
        if not isinstance(t, str):
            continue
        try:
            t = epoch(t)
        except ValueError as e:
            fail_open(e, f"timestamp in {', '.join(paths)} skipped")
            tally[BAD_TIMESTAMP] += 1
            continue
        if (
            prev is not None
            and t > prev
            and not human_prompt(r)
            and not (ended and idle_wait(r, tests))
            and t_start <= t <= t_end
        ):
            buckets[int(t // 3600)] += min(t - prev, corpus.CAP_S)
        if prev is None or t > prev:
            prev = t
        if r.get("type") == "assistant":
            uses = tool_uses(r)
            tests.update(b.get("id") for b in uses if test_run(b))
            ended = not uses
        elif r.get("type") == "user":
            ended = False
    return [
        {"repo": repo, "file": corpus.row_file(paths[0]), "hour": h, "s": round(s, 1)}
        for h, s in buckets.items()
    ]


if __name__ == "__main__":
    corpus.run_scanner(
        "Active session time, the denominator for blocked time, from the Claude Code transcripts.",
        scan_session,
        subagents=False,
    )
