import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(
    0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib")
)
import corpus
from blocked import COMMIT_CLASS, is_wait, test_kind
from corpus import NOTICE, epoch
from transcript_corpus import NOTIF_ID

ASSISTANT = '"role":"assistant"'
RESULT = '"tool_result"'
# guess, #2812
ROLE_WITHIN = 600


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


def scan_session(paths, repo, start, end, *, tally):
    declared = corpus.test_command(repo)
    launches = {}
    fgtests = {}
    open_waits = {}
    waits = []
    covered_to = ""
    last_asst = None
    rows = []
    for line, r in corpus.session_records(paths, tally, (ASSISTANT, RESULT, NOTICE)):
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
                    k = test_kind(cmd, declared)
                    if k == COMMIT_CLASS:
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
                    a = max(open_waits.pop(i), covered_to)
                    if a < r["timestamp"]:
                        waits.append((a, r["timestamp"]))
                elif i in fgtests:
                    k = fgtests.pop(i)
                    if moved:
                        launches[i] = (r["timestamp"], k, "autobg")
        if NOTICE in line and launches:
            mt = re.search(r'"timestamp":"([^"]+)"', line)
            for i in NOTIF_ID.findall(line):
                if i in launches and mt:
                    t0, k, how = launches.pop(i)
                    tn = mt.group(1)
                    inside = [w for w in waits if w[0] >= t0 and w[1] <= tn]
                    waits = [w for w in waits if w not in inside]
                    tail_from = (
                        max(last_asst, covered_to)
                        if last_asst and last_asst >= t0
                        else None
                    )
                    if tail_from:
                        covered_to = max(covered_to, tn)
                    if not (start <= t0 <= end):
                        continue
                    spans = [(epoch(a), epoch(b)) for a, b in inside]
                    if tail_from and tail_from < tn:
                        spans.append((epoch(tail_from), epoch(tn)))
                    rows.append(
                        {
                            "repo": repo,
                            "sub": corpus.is_subagent(paths[0]),
                            "at": t0,
                            "file": corpus.row_file(paths[0]),
                            "kind": k,
                            "how": how,
                            "run_s": epoch(tn) - epoch(t0),
                            "idle_s": union_s(spans),
                        }
                    )
    return rows


if __name__ == "__main__":
    corpus.run_scanner(
        "Idle wait for a background test run, from the transcripts.", scan_session
    )
