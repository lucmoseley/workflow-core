import json
import os
import re
import shlex
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(
    0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib")
)
import corpus
from corpus import epoch
from shell_words import commands, from_program

# guess, #2812
CMD_CHARS = 160

END_WORD = r"(?![\w./-])"
VITEST = rf"(?:npx\s+)?(?:\S*/)?vitest{END_WORD}"
HEAD = re.compile(
    rf"^(?:npm\s+(?:run\s+)?test(?::[\w-]+)?{END_WORD}|npm\s+t{END_WORD}|(?:node\s+)?\S*run-vitest\.js{END_WORD}|{VITEST}|(?:python3?\s+(?:-\S+\s+)*-m\s+)?pytest{END_WORD}|(?:node\s+)?\S*run-pytest\.js{END_WORD}|(?:node\s+)?\S*queue-run\.js{END_WORD})"
)
DIRECT_VITEST = re.compile(rf"^{VITEST}")
TYPECHECK = re.compile(
    rf"^npm\s+run\s+typecheck{END_WORD}|^(?:node\s+)?\S*queue-run\.js(?:\s+(?!--(?:\s|$))\S+)*?\s+--tsc{END_WORD}"
)
COMMIT = re.compile(
    rf"^(?:git\s+(?:-[Cc]\s+\S+\s+|-\S+\s+)*commit{END_WORD}|(?:node\s+)?\S*commit-paths\.js{END_WORD})"
)
WAIT = re.compile(
    rf"^(?:(?:node\s+)?\S*in-flight-runs\.js|(?:bash\s+)?\S*bg-run\.sh)\s+wait{END_WORD}"
)
REFUSED = re.compile(r"^PreToolUse:\w+ hook error:")
COMMIT_CLASS = "commit"
SCRATCH_REPO = re.compile(rf"^git\s+init{END_WORD}")
NO_GATE = re.compile(r"\s(?:--no-verify|-[a-zA-Z]*n[a-zA-Z]*)(?!\S)|core\.hooksPath=")
QUOTED = re.compile(r"'[^']*'|\"(?:\\.|[^\"\\])*\"")


def segments(cmd):
    return [shlex.join(run) for words in commands(cmd) if (run := from_program(words))]


def is_wait(cmd):
    return any(WAIT.match(s) for s in segments(cmd))


def test_segments(segs):
    return [seg for seg in segs if HEAD.match(seg) and not TYPECHECK.match(seg)]


def is_direct_vitest(cmd):
    tests = test_segments(segments(cmd))
    return bool(tests) and all(DIRECT_VITEST.match(seg) for seg in tests)


def kind_of(s):
    if re.search(r"test:py|pytest", s):
        return "pytest"
    if "--full" in s:
        return "full"
    if "--changed" in s or "test:changed" in s:
        return "changed"
    if "--adopt" in s:
        return "adopt"
    if "--retest" in s or re.search(r"\.test\.[jt]s|\s-t\s", s):
        return "named"
    return "bare"


def test_kind(cmd):
    segs = segments(cmd)
    tests = test_segments(segs)
    if not tests:
        return None
    gated = not any(SCRATCH_REPO.match(seg) for seg in segs)
    if gated and any(
        COMMIT.match(seg) and not NO_GATE.search(QUOTED.sub("", seg)) for seg in segs
    ):
        return COMMIT_CLASS
    if any(TYPECHECK.match(seg) for seg in segs):
        return "tsc"
    return kind_of(tests[0])


def refused(result):
    content = result.get("content")
    if isinstance(content, list):
        content = next(
            (c.get("text") for c in content if isinstance(c, dict) and "text" in c),
            "",
        )
    return bool(result.get("is_error")) and bool(REFUSED.match(str(content or "")))


def scan_session(paths, repo, start, end, *, tally):
    sub = corpus.is_subagent(paths[0])
    pend = {}
    rows = []
    for _line, r in corpus.session_records(
        paths, tally, ('"tool_use"', '"tool_result"')
    ):
        t = r.get("timestamp")
        msg = r.get("message")
        if (
            not t
            or not isinstance(msg, dict)
            or not isinstance(msg.get("content"), list)
        ):
            continue
        for c in msg["content"]:
            if not isinstance(c, dict):
                continue
            if c.get("type") == "tool_use":
                name = c.get("name")
                inp = c.get("input") or {}
                if name == "Bash":
                    cmd = str(inp.get("command", ""))
                    k = test_kind(cmd)
                    if not k:
                        continue
                    if inp.get("run_in_background"):
                        if start <= t <= end:
                            rows.append(
                                {
                                    "repo": repo,
                                    "sub": sub,
                                    "at": t,
                                    "cls": "bg",
                                    "kind": k,
                                    "s": 0,
                                    "file": corpus.row_file(paths[0]),
                                    "cmd": cmd[:CMD_CHARS],
                                }
                            )
                    else:
                        pend[c["id"]] = (t, "fg", k, cmd)
                elif name == "Monitor":
                    cmd = (
                        str(inp.get("command", ""))
                        + " "
                        + str(inp.get("description", ""))
                    )
                    if re.search(r"test|suite|vitest|pytest", cmd, re.I):
                        pend[c["id"]] = (t, "wait", "monitor", cmd[:CMD_CHARS])
                elif name in ("TaskOutput", "BashOutput") and inp.get("block", True):
                    pend[c["id"]] = (t, "wait", name, str(inp)[:CMD_CHARS])
            elif c.get("type") == "tool_result":
                i = c.get("tool_use_id")
                if i not in pend:
                    continue
                t0, cls, k, cmd = pend.pop(i)
                if not (start <= t0 <= end) or refused(c):
                    continue
                tur = r.get("toolUseResult")
                autobg = isinstance(tur, dict) and bool(tur.get("backgroundTaskId"))
                if cls == "wait" and k in ("TaskOutput", "BashOutput"):
                    txt = json.dumps(c.get("content"))[:4000]
                    if not re.search(
                        r"vitest|Test Files|pytest|run-vitest|TEST LOG|passed|failed",
                        txt,
                    ):
                        continue
                rows.append(
                    {
                        "repo": repo,
                        "sub": sub,
                        "at": t0,
                        "cls": cls,
                        "kind": k,
                        "autobg": autobg,
                        "direct": cls == "fg" and is_direct_vitest(cmd),
                        "s": max(0.0, epoch(t) - epoch(t0)),
                        "file": corpus.row_file(paths[0]),
                        "cmd": cmd[:CMD_CHARS],
                    }
                )
    return rows


def foreground(rows):
    seen = {}
    for r in rows:
        if r["cls"] == "fg":
            seen[(r["file"], r["at"], r["cls"], r["cmd"][: corpus.CMD_KEY_CHARS])] = r
    return [
        r for r in seen.values() if r["s"] <= corpus.CAP_S and r["kind"] != COMMIT_CLASS
    ]


if __name__ == "__main__":
    corpus.run_scanner(
        "Time sessions sit blocked in a test run, from the Claude Code session transcripts.",
        scan_session,
    )
