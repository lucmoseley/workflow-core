import json
import os
import sys
from collections import Counter

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import active  # noqa: E402 - imported after HERE, which the sys.path.insert above reads (#1272)

NOTIF = "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>"


def test_a_malformed_timestamp_is_skipped_and_reported(tmp_path, capsys):
    p = tmp_path / "s1.jsonl"
    p.write_text(json.dumps({"type": "assistant", "timestamp": "not a time"}) + "\n")
    tally = Counter()
    rows = active.scan_session(
        [str(p)],
        "workflow-core",
        "2026-10-10T00:00:00Z",
        "2026-10-12T00:00:00Z",
        tally=tally,
    )
    assert rows == []
    assert tally[active.BAD_TIMESTAMP] == 1
    err = capsys.readouterr().err
    assert f"fail-open: timestamp in {p} skipped: ValueError" in err


def stamped(minute, **r):
    return {"timestamp": f"2026-10-11T10:{minute:02d}:00Z", **r}


def turn(minute, *, tool):
    blocks = [{"type": "tool_use", "id": "t1", "name": "Bash"}] if tool else []
    return stamped(minute, type="assistant", message={"content": blocks})


NOTIFICATIONS = [
    pytest.param(
        {"type": "queue-operation", "operation": "enqueue", "content": NOTIF},
        id="queued",
    ),
    pytest.param({"type": "user", "message": {"content": NOTIF}}, id="user-record"),
]


def active_minutes(tmp_path, records):
    p = tmp_path / "s1.jsonl"
    p.write_text("".join(json.dumps(r) + "\n" for r in records))
    rows = active.scan_session(
        [str(p)],
        "workflow-core",
        "2026-10-10T00:00:00Z",
        "2026-10-12T00:00:00Z",
        tally=Counter(),
    )
    return sum(r["s"] for r in rows) / 60


# #7433
@pytest.mark.parametrize("notif", NOTIFICATIONS)
def test_a_notification_after_the_turn_ended_closes_a_wait_not_work(tmp_path, notif):
    records = [turn(0, tool=False), stamped(10, **notif), turn(11, tool=False)]
    assert active_minutes(tmp_path, records) == 1


# #7433
@pytest.mark.parametrize("notif", NOTIFICATIONS)
def test_a_notification_while_a_tool_runs_closes_work(tmp_path, notif):
    records = [turn(0, tool=True), stamped(10, **notif), turn(11, tool=False)]
    assert active_minutes(tmp_path, records) == 11


# #7433
def test_a_wait_for_a_background_test_run_stays_active_as_report_py_blocks_it(
    tmp_path,
):
    launch = {"type": "tool_use", "id": "t9", "name": "Bash"}
    launch["input"] = {"command": "npm run test", "run_in_background": True}
    notif = NOTIF + "\n<tool-use-id>t9</tool-use-id>"
    records = [
        stamped(0, type="assistant", message={"content": [launch]}),
        turn(1, tool=False),
        stamped(10, type="user", message={"content": notif}),
        turn(11, tool=False),
    ]
    assert active_minutes(tmp_path, records) == 11
