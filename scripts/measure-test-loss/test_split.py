import json
import os
import subprocess
import sys
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
SID = "0123abcd-0000-4000-8000-00000000000a"
TORN = '{"at": "2026-11-30T'
sys.path.insert(0, HERE)

import corpus  # noqa: E402 - imported after the sys.path.insert above (#1272)
import fg_split  # noqa: E402


def write(path, rows, torn=False):
    path.write_text(
        "".join(json.dumps(r) + "\n" for r in rows) + (TORN + "\n" if torn else "")
    )
    return path


def run(script, *args):
    return subprocess.run(
        [sys.executable, "-I", os.path.join(HERE, script), *map(str, args)],
        capture_output=True,
        text=True,
        check=True,
    )


def ledger(tmp_path):
    return write(
        tmp_path / "runs.jsonl",
        [
            {
                "startedAt": "2026-11-30T10:00:05Z",
                "at": "2026-11-30T10:05:00Z",
                "durationMs": 295000,
                "_k": "named",
                "_v": "green",
                "sessionId": SID,
            }
        ],
    )


def queue_log(tmp_path):
    exit_ = {"at": "2026-11-30T10:00:05Z", "waitS": 5, "session": SID, "kind": "named"}
    return write(tmp_path / "ql.jsonl", [exit_], torn=True)


def test_a_moved_call_holds_only_the_run_inside_it_and_a_torn_queue_line_is_skipped(
    tmp_path,
):
    call = {
        "repo": "workflow-core",
        "sub": False,
        "at": "2026-11-30T10:00:00Z",
        "cls": "fg",
        "kind": "named",
        "autobg": True,
        "s": 30.0,
        "file": f"x/{SID}.jsonl",
        "cmd": "npm run test -- a.test.ts",
    }
    rows = write(tmp_path / "blocked.jsonl", [call])
    out = run("fg_split.py", rows, ledger(tmp_path), queue_log(tmp_path))
    assert "unparsed lines: 1" in out.stderr
    tally = Counter()
    split = fg_split.split(
        [call],
        fg_split.ledger_runs(str(ledger(tmp_path)), tally),
        corpus.queue_waits(str(queue_log(tmp_path)), tally),
    )["workflow-core"]
    assert (split.queue_wait, split.vitest, split.rest) == ([5.0], [25.0], [0.0])


def test_bg_split_skips_a_torn_queue_line(tmp_path):
    idle = {
        "repo": "workflow-core",
        "sub": False,
        "at": "2026-11-30T10:00:00Z",
        "file": f"x/{SID}.jsonl",
        "kind": "named",
        "how": "bg",
        "run_s": 300.0,
        "idle_s": 300.0,
    }
    rows = write(tmp_path / "bg_idle.jsonl", [idle])
    out = run("bg_split.py", rows, ledger(tmp_path), queue_log(tmp_path))
    assert (
        "rows 1: idle 0.08 h = queue 0.00 h + vitest 0.08 h + rest 0.00 h" in out.stdout
    )
    assert "unparsed lines: 1" in out.stderr
