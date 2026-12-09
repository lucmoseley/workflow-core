import json
import os
import sys
from collections import Counter

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import active  # noqa: E402 - imported after HERE, which the sys.path.insert above reads (#1272)

NOTIF = "<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>"
TEST_NOTIF = NOTIF + "\n<tool-use-id>t9</tool-use-id>"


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


AWAY_SUMMARY = {"type": "system", "subtype": "away_summary"}
RESUME_HOOK = {
    "type": "attachment",
    "attachment": {"type": "hook_success", "hookName": "SessionStart:resume"},
}
IDLE_MARKS = [
    pytest.param(AWAY_SUMMARY, id="away-summary"),
    pytest.param(RESUME_HOOK, id="resume-hook"),
]


def launch_test(minute, *, background):
    run = {"type": "tool_use", "id": "t9", "name": "Bash"}
    run["input"] = {"command": "npm run test", "run_in_background": background}
    return stamped(minute, type="assistant", message={"content": [run]})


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
def test_a_wait_for_a_background_test_run_stays_active_unlike_a_notification_after_the_turn_ended(
    tmp_path,
):
    records = [
        launch_test(0, background=True),
        turn(1, tool=False),
        stamped(10, type="user", message={"content": TEST_NOTIF}),
        turn(11, tool=False),
    ]
    assert active_minutes(tmp_path, records) == 11


# #7444
@pytest.mark.parametrize("mark", IDLE_MARKS)
def test_an_away_or_resume_record_after_the_turn_ended_closes_a_wait_not_work(
    tmp_path, mark
):
    records = [turn(0, tool=False), stamped(10, **mark), turn(11, tool=False)]
    assert active_minutes(tmp_path, records) == 1


# #7444
@pytest.mark.parametrize("mark", IDLE_MARKS)
def test_an_away_or_resume_record_while_a_tool_runs_closes_work(tmp_path, mark):
    records = [turn(0, tool=True), stamped(10, **mark), turn(11, tool=False)]
    assert active_minutes(tmp_path, records) == 11


def background_test(minute):
    moved = {"type": "tool_result", "tool_use_id": "t9"}
    return [
        launch_test(minute, background=True),
        stamped(
            minute,
            type="user",
            message={"content": [moved]},
            toolUseResult={"backgroundTaskId": "b1"},
        ),
    ]


# #7444
@pytest.mark.parametrize(
    ("mark", "minutes"),
    [
        pytest.param(AWAY_SUMMARY, 16, id="away-summary-stays-active"),
        pytest.param(RESUME_HOOK, 7, id="resume-closes-the-gap"),
    ],
)
def test_inside_a_background_test_wait_an_away_summary_stays_active_a_resume_not(
    tmp_path, mark, minutes
):
    records = [
        *background_test(0),
        turn(1, tool=False),
        stamped(10, **mark),
        stamped(15, type="user", message={"content": TEST_NOTIF}),
        turn(16, tool=False),
    ]
    assert active_minutes(tmp_path, records) == minutes


# #7444
def test_a_background_test_never_notified_holds_no_wait_open(tmp_path):
    records = [
        *background_test(0),
        turn(1, tool=False),
        stamped(10, **AWAY_SUMMARY),
        turn(11, tool=False),
    ]
    assert active_minutes(tmp_path, records) == 2


# #7444
@pytest.mark.parametrize("mark", IDLE_MARKS)
def test_a_finished_foreground_test_leaves_no_wait_open(tmp_path, mark):
    done = {"type": "tool_result", "tool_use_id": "t9"}
    records = [
        launch_test(0, background=False),
        stamped(1, type="user", message={"content": [done]}),
        turn(2, tool=False),
        stamped(10, **mark),
        turn(11, tool=False),
    ]
    assert active_minutes(tmp_path, records) == 3
