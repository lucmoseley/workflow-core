import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import corpus
from blocked import NOT_SESSION_TEST, is_wait, test_kind
from corpus import epoch

ASSISTANT = '"role":"assistant"'
RESULT = '"tool_result"'
# guess, #2812
ROLE_WITHIN = 600
NOTICE = "<task-notification>"


def union_s(spans):
    total, reach = 0.0, None
    for a, b in sorted(spans):
        if reach is None or a > reach:
            total += b - a
            reach = b
        elif b > reach:
            total += b - reach
            reach = b
    return total


def scan_file(path, repo, start, end, *, tally):
    launches = {}
    fgtests = {}
    open_waits = {}
    waits = []
    last_asst = None
    rows = []
    for line, r in corpus.records_with_lines(path, tally, (ASSISTANT, RESULT, NOTICE)):
        if ASSISTANT in line[:ROLE_WITHIN]:
            if not r.get("timestamp"):
                continue
            last_asst = r["timestamp"]
            content = (r.get("message") or {}).get("content")
            if '"tool_use"' in line and isinstance(content, list):
                for c in content:
                    if not (
                        isinstance(c, dict)
                        and c.get("type") == "tool_use"
                        and c.get("name") == "Bash"
                    ):
                        continue
                    inp = c.get("input") or {}
                    cmd = str(inp.get("command", ""))
                    k = test_kind(cmd)
                    if k in NOT_SESSION_TEST:
                        continue
                    if k and inp.get("run_in_background"):
                        launches[c["id"]] = (r["timestamp"], k, "bg")
                    elif k:
                        fgtests[c["id"]] = k
                    elif is_wait(cmd) and not inp.get("run_in_background"):
                        open_waits[c["id"]] = r["timestamp"]
            continue
        if RESULT in line and (fgtests or open_waits) and r.get("timestamp"):
            tur = r.get("toolUseResult")
            moved = isinstance(tur, dict) and bool(tur.get("backgroundTaskId"))
            content = (r.get("message") or {}).get("content")
            for c in content if isinstance(content, list) else []:
                if not (isinstance(c, dict) and c.get("type") == "tool_result"):
                    continue
                i = c.get("tool_use_id")
                if i in open_waits:
                    waits.append((open_waits.pop(i), r["timestamp"]))
                elif i in fgtests:
                    k = fgtests.pop(i)
                    if moved:
                        launches[i] = (r["timestamp"], k, "autobg")
        if NOTICE in line and launches:
            mt = re.search(r'"timestamp":"([^"]+)"', line)
            for i in re.findall(r"<tool-use-id>([^<]+)</tool-use-id>", line):
                if i in launches and mt:
                    t0, k, how = launches.pop(i)
                    tn = mt.group(1)
                    inside = [w for w in waits if w[0] >= t0 and w[1] <= tn]
                    waits = [w for w in waits if w not in inside]
                    if not (start <= t0 <= end):
                        continue
                    spans = [(epoch(a), epoch(b)) for a, b in inside]
                    if last_asst and last_asst >= t0:
                        spans.append((epoch(last_asst), epoch(tn)))
                    rows.append(
                        {
                            "repo": repo,
                            "sub": corpus.is_subagent(path),
                            "at": t0,
                            "file": corpus.row_file(path),
                            "kind": k,
                            "how": how,
                            "run_s": epoch(tn) - epoch(t0),
                            "idle_s": union_s(spans),
                        }
                    )
    return rows


if __name__ == "__main__":
    corpus.run_scanner(
        "Idle wait for a background test run, from the transcripts.", scan_file
    )
