import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(
    0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "lib")
)
import corpus
from corpus import epoch
from shell_words import commands, git_subcommand, script_args, short_flag_cluster

# guess, #2812
CMD_CHARS = 160

PACKAGE_TEST_SCRIPT = re.compile(r"test(?::[\w-]+)?")
PYTEST_LAUNCHES = ("npm-py", "pytest")
OTHER_LAUNCHES = ("unittest", "node-test", "other")
QUEUE_RUNNER = "queue-run.js"
WAITERS = ("in-flight-runs.js", "bg-run.sh")
HOOKS_PATH_PREFIX = "core.hooksPath="
TEST_FILE = re.compile(r"\.test\.[jt]s")
REFUSED = re.compile(r"^PreToolUse:\w+ hook error:")
COMMIT_CLASS = "commit"


def segments(cmd):
    return [words for words in commands(cmd) if words]


def is_package_test(words):
    return bool(PACKAGE_TEST_SCRIPT.fullmatch(words.package_script or ""))


def queue_flags(words):
    args = script_args(words, QUEUE_RUNNER) or []
    return args[: args.index("--")] if "--" in args else args


def is_typecheck(words):
    return words.package_script == "typecheck" or "--tsc" in queue_flags(words)


def is_test(words, declared=None):
    if is_typecheck(words) or {"--browser", "--large"} & set(queue_flags(words)):
        return False
    return (
        words.launch is not None
        or is_package_test(words)
        or script_args(words, QUEUE_RUNNER) is not None
        or bool(declared)
        and words[: len(declared)] == declared
    )


def commit_args(words):
    sub = git_subcommand(words)
    return sub[1:] if sub[:1] == ["commit"] else script_args(words, "commit-paths.js")


def is_gated_commit(words):
    args = commit_args(words)
    return not (
        args is None
        or any(w.startswith(HOOKS_PATH_PREFIX) for w in words)
        or any(w == "--no-verify" or short_flag_cluster(w, "n") for w in args)
    )


def is_wait(cmd):
    return any(
        (script_args(words, name) or [])[:1] == ["wait"]
        for words in segments(cmd)
        for name in WAITERS
    )


def test_segments(segs, declared=None):
    return [words for words in segs if is_test(words, declared)]


def is_direct_vitest(cmd):
    tests = test_segments(segments(cmd))
    return bool(tests) and all(words.launch == "vitest" for words in tests)


def kind_of(words):
    def has(*parts):
        return any(part in w for w in words for part in parts)

    if words.launch in PYTEST_LAUNCHES or has("test:py", "pytest"):
        return "pytest"
    if words.launch in OTHER_LAUNCHES:
        return "other"
    if has("--full"):
        return "full"
    if has("--changed", "test:changed"):
        return "changed"
    if has("--adopt"):
        return "adopt"
    if has("--retest") or any(TEST_FILE.search(w) for w in words) or "-t" in words:
        return "named"
    return "bare"


def test_kind(cmd, declared=None):
    segs = segments(cmd)
    tests = test_segments(segs, declared)
    if not tests:
        return None
    scratch = any(git_subcommand(words)[:1] == ["init"] for words in segs)
    if not scratch and any(is_gated_commit(words) for words in segs):
        return COMMIT_CLASS
    if any(is_typecheck(words) for words in segs):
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
    declared = corpus.test_command(repo)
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
                    k = test_kind(cmd, declared)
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
