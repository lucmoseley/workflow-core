import contextlib
import io
import json
import os
import subprocess

import pytest

import claim_to_close as c
from window_arg import form_refusal


def stamp(second):
    return f"2026-11-20T10:{second // 60:02d}:{second % 60:02d}Z"


def assistant(second, mid, *calls, stop="tool_use"):
    content = [
        {"type": "tool_use", "id": cid, "name": name, "input": inp}
        for cid, name, inp in calls
    ]
    return {
        "type": "assistant",
        "timestamp": stamp(second),
        "cwd": "CWD",
        "sessionId": "s1",
        "message": {
            "id": mid,
            "model": "claude-opus-5-5",
            "stop_reason": stop,
            "usage": {"output_tokens": 10},
            "content": content,
        },
    }


def result(second, cid, text="ok", *, error=False):
    return {
        "type": "user",
        "timestamp": stamp(second),
        "message": {
            "content": [
                {
                    "type": "tool_result",
                    "tool_use_id": cid,
                    "content": text,
                    "is_error": error,
                }
            ]
        },
    }


def notification(second, tool_id):
    text = f"<task-notification>\n<tool-use-id>{tool_id}</tool-use-id>\n</task-notification>"
    return {"type": "user", "timestamp": stamp(second), "message": {"content": text}}


def agent_launched(second, cid, agent_id):
    return result(
        second, cid, f"Async agent launched\nagentId: {agent_id} (internal ID)"
    )


def peer(second, sender):
    text = f'<agent-message from="{sender}">\nreport'
    return {
        "type": "attachment",
        "timestamp": stamp(second),
        "attachment": {
            "type": "queued_command",
            "origin": {"kind": "peer"},
            "prompt": text,
        },
    }


def human(second):
    return {
        "type": "user",
        "timestamp": stamp(second),
        "origin": {"kind": "human"},
        "message": {"content": "go on"},
    }


def bash(cmd):
    return "Bash", {"command": cmd}


def ticket_session():
    return [
        assistant(0, "m1", ("c1", *bash("node scripts/claim-issue.js 42"))),
        result(2, "c1"),
        assistant(
            10, "m2", ("c2", *bash("npm run test")), ("c3", "Read", {"file_path": "x"})
        ),
        result(20, "c3"),
        result(70, "c2"),
        assistant(80, "m3", stop="end_turn"),
        human(200),
        assistant(210, "m4", ("c4", "Skill", {"skill": "code-review"})),
        result(212, "c4"),
        assistant(
            220,
            "m5",
            (
                "c5",
                "Agent",
                {"subagent_type": "code-reviewer", "description": "Standards"},
            ),
        ),
        result(400, "c5", "review done"),
        assistant(410, "m6", ("c6", *bash("echo hi > $CLAUDE_JOB_DIR/tmp/a.txt"))),
        result(
            411,
            "c6",
            "PreToolUse:Bash hook error: Refused: this writes a file straight into the job directory's own tmp folder",
            error=True,
        ),
        assistant(
            420,
            "m7",
            ("c7", *bash("node scripts/resolve-ticket.js 42 --comment-file f")),
        ),
        result(600, "c7"),
    ]


def write_seat(tmp_path, records, cwd, *, name="s1.jsonl"):
    proj = tmp_path / "seat" / "projects" / "-demo"
    proj.mkdir(parents=True, exist_ok=True)
    text = "\n".join(json.dumps(r).replace('"CWD"', json.dumps(cwd)) for r in records)
    (proj / name).write_text(text + "\n")
    return str(tmp_path / "seat")


DEMO_CONFIG = json.dumps({"tracker": "o/demo-tracker"})


def run_extract(
    tmp_path,
    records,
    *,
    until="2026-11-21T00:00:00Z",
    labels=None,
    config=DEMO_CONFIG,
    remote=None,
):
    repo = tmp_path / "demo"
    (repo / ".claude").mkdir(parents=True)
    if config is not None:
        (repo / ".claude" / "workflow-core.json").write_text(config)
    if remote:
        subprocess.run(["git", "init", "-q", str(repo)], check=True)
        subprocess.run(
            ["git", "-C", str(repo), "remote", "add", "origin", remote], check=True
        )
    cache = {"o/demo-tracker#42": {"labels": ["takes:implement"]}}
    labels_file = tmp_path / "labels.json"
    labels_file.write_text(json.dumps(cache if labels is None else labels))
    seat = write_seat(tmp_path, records, str(repo / ".claude" / "worktrees" / "w"))
    out = tmp_path / "rows.jsonl"
    c.main(
        [
            "--since",
            "2026-11-17T00:00:00Z",
            "--until",
            until,
            "--seat",
            seat,
            "--labels",
            str(labels_file),
            "--out",
            str(out),
        ]
    )
    return [json.loads(line) for line in out.read_text().splitlines()]


def extract(tmp_path, monkeypatch, records, **kw):
    monkeypatch.setenv("HOME", str(tmp_path))
    return run_extract(tmp_path, records, **kw)


@pytest.fixture(scope="module")
def ticket(tmp_path_factory):
    tmp_path = tmp_path_factory.mktemp("ticket")
    stdout = io.StringIO()
    with pytest.MonkeyPatch.context() as mp, contextlib.redirect_stdout(stdout):
        mp.setenv("HOME", str(tmp_path))
        (row,) = run_extract(tmp_path, ticket_session())
    return row, stdout.getvalue()


def test_one_row_per_closed_window_with_its_fields(ticket):
    row, _ = ticket
    assert set(row) == set(c.FIELDS)
    assert (row["repo"], row["tracker"], row["issue"], row["kind"]) == (
        "demo",
        "o/demo-tracker",
        42,
        "implement",
    )
    assert row["labels"] == ["takes:implement"]
    assert (row["claim"], row["close"], row["close_kind"]) == (
        stamp(0),
        stamp(600),
        "resolve",
    )


def test_founder_wait_is_apart_from_processing(ticket):
    row, _ = ticket
    assert row["founder_wait_min"] == 2.0
    assert row["processing_min"] == 8.0
    assert row["classes"]["tests"] == 1.0
    assert round(sum(row["classes"].values()), 1) == row["processing_min"]


def test_counts_responses_and_tool_calls(ticket):
    row, _ = ticket
    assert (row["tool_calls"], row["tool_responses"], row["multi_call_responses"]) == (
        7,
        6,
        1,
    )


def test_review_round_runs_from_the_skill_call_to_the_last_reviewer(ticket):
    row, _ = ticket
    assert (row["review_rounds"], row["review_span_min"]) == (1, 3.17)


def test_a_foreground_reviewer_is_review_blocked_time(ticket):
    row, _ = ticket
    assert row["review_blocked_min"] == 3.0


def background_review_session(after_tests):
    axis = (
        "c5",
        "Agent",
        {
            "subagent_type": "code-reviewer",
            "description": "Standards",
            "run_in_background": True,
        },
    )
    return [
        *ticket_session()[:2],
        assistant(210, "m4", ("c4", "Skill", {"skill": "code-review"})),
        result(212, "c4"),
        assistant(220, "m5", axis),
        agent_launched(222, "c5", "a5"),
        assistant(230, "m6", ("c6", *bash("npm run test"))),
        result(400, "c6"),
        *after_tests,
        notification(600, "c5"),
        assistant(610, "m9", ("c9", *bash("node scripts/resolve-ticket.js 42"))),
        result(620, "c9"),
    ]


def test_tests_run_while_the_axes_read_are_not_review_blocked(tmp_path, monkeypatch):
    records = background_review_session(
        [
            assistant(410, "m7", ("c7", *bash("git commit -m x"))),
            result(440, "c7"),
            assistant(450, "m8", stop="end_turn"),
        ]
    )
    (row,) = extract(tmp_path, monkeypatch, records)
    assert (row["review_span_min"], row["review_blocked_min"]) == (6.5, 2.5)


# #7571
def test_an_idle_wait_is_review_blocked_on_a_reviewer_not_on_another_subagent(
    tmp_path, monkeypatch
):
    reader = (
        "c7",
        "Agent",
        {
            "subagent_type": "concision-reader",
            "description": "Concision",
            "run_in_background": True,
        },
    )
    records = background_review_session(
        [
            assistant(410, "m7", reader),
            agent_launched(412, "c7", "a7"),
            assistant(420, "m8", stop="end_turn"),
            peer(450, "a7"),
            notification(500, "c7"),
            assistant(510, "m10", stop="end_turn"),
            peer(530, "teammate"),
            assistant(540, "m11", stop="end_turn"),
        ]
    )
    (row,) = extract(tmp_path, monkeypatch, records)
    assert row["review_blocked_min"] == 1.0


# #7571
def test_an_idle_wait_ended_by_a_reviewers_agent_message_is_review_blocked(
    tmp_path, monkeypatch
):
    records = background_review_session(
        [
            assistant(410, "m7", stop="end_turn"),
            peer(590, "a5"),
        ]
    )
    (row,) = extract(tmp_path, monkeypatch, records)
    assert row["review_blocked_min"] == 3.17


# #7571
def test_a_quoted_agent_id_leaves_the_reviewers_agent_message_review_blocked(
    tmp_path, monkeypatch
):
    records = background_review_session(
        [
            assistant(402, "m7", ("c7", *bash("cat transcript.jsonl"))),
            result(405, "c7", "agentId: a5 (quoted)"),
            assistant(410, "m8", stop="end_turn"),
            peer(590, "a5"),
        ]
    )
    (row,) = extract(tmp_path, monkeypatch, records)
    assert row["review_blocked_min"] == 3.17


# #7571
@pytest.mark.parametrize(
    ("command", "blocked"),
    [
        ("node scripts/watch-artefact.js .claude/tmp/review-standards-s1.md", 2.83),
        ("node '/a b/watch-artefact.js' '/a b/.claude/tmp/review-spec-s1.md'", 2.83),
        ("timeout 540 node scripts/watch-artefact.js /x/review-spec-s1.md 120", 2.83),
        ("node scripts/watch-artefact.js .claude/tmp/concision-s1.md", 0.0),
        ("node scripts/watch-artefact.js .claude/tmp/concision-review-hold-s1.md", 0.0),
        ("node scripts/watch-artefact.js /x/review-dir/concision-s1.md", 0.0),
        ('pkill -f "watch-artefact.js .*review-spec-s1"', 0.0),
    ],
)
def test_an_idle_wait_on_a_background_watch_is_review_blocked_on_a_review_artefact(
    tmp_path, monkeypatch, command, blocked
):
    watch = (
        "c7",
        "Bash",
        {
            "command": command,
            "run_in_background": True,
        },
    )
    records = background_review_session(
        [
            assistant(410, "m7", watch),
            result(412, "c7", "Command running in the background"),
            assistant(420, "m8", stop="end_turn"),
            notification(590, "c7"),
            assistant(600, "m10", stop="end_turn"),
        ]
    )
    (row,) = extract(tmp_path, monkeypatch, records)
    assert row["review_blocked_min"] == blocked


def test_tests_sent_beside_a_foreground_reviewer_are_not_review_blocked(
    tmp_path, monkeypatch
):
    axis = ("c5", "Agent", {"subagent_type": "code-reviewer", "description": "S"})
    records = ticket_session()[:2] + [
        assistant(210, "m4", ("c4", "Skill", {"skill": "code-review"})),
        result(212, "c4"),
        assistant(220, "m5", axis, ("c6", *bash("npm run test"))),
        result(400, "c6"),
        result(410, "c5", "review done"),
        assistant(420, "m9", ("c9", *bash("node scripts/resolve-ticket.js 42"))),
        result(430, "c9"),
    ]
    (row,) = extract(tmp_path, monkeypatch, records)
    assert (row["review_span_min"], row["review_blocked_min"]) == (3.33, 0.17)


def test_a_foreground_watch_on_a_review_artefact_is_review_blocked(
    tmp_path, monkeypatch
):
    watch = bash("node scripts/watch-artefact.js .claude/tmp/review-standards-s1.md")
    records = background_review_session(
        [assistant(410, "m7", ("c7", *watch)), result(590, "c7")]
    )
    (row,) = extract(tmp_path, monkeypatch, records)
    assert (row["review_span_min"], row["review_blocked_min"]) == (6.5, 3.0)


def test_counts_job_dir_scratch_denies(ticket):
    row, _ = ticket
    assert row["job_dir_scratch_denies"] == 1


def test_the_summary_line_names_the_count_and_the_mean(ticket):
    _, out = ticket
    assert out.splitlines()[1].startswith("1 closed windows, mean processing 8.0 min")


def test_the_summary_opens_on_the_resolved_window_as_utc_instants(ticket):
    _, out = ticket
    assert out.splitlines()[0] == (
        "Window: from 2026-11-17T00:00:00.000Z to 2026-11-21T00:00:00.000Z, half-open"
    )


def test_records_after_until_are_not_read(tmp_path, monkeypatch):
    assert extract(tmp_path, monkeypatch, ticket_session(), until=stamp(500)) == []


def tracker_reply(tmp_path, monkeypatch, reply):
    gh_stub(tmp_path, monkeypatch, f"echo '{json.dumps(reply)}'\n")


def closed_at(tmp_path, monkeypatch, when):
    tracker_reply(
        tmp_path, monkeypatch, {"data": {"repository": {"i42": {"closedAt": when}}}}
    )


def open_doc(tmp_path):
    return json.loads((tmp_path / "rows.open.json").read_text())


OPEN_42 = {"repo": "demo", "tracker": "o/demo-tracker", "issue": 42, "claim": stamp(0)}


def test_a_claim_open_on_the_tracker_at_until_is_written_beside_the_rows(
    tmp_path, monkeypatch
):
    closed_at(tmp_path, monkeypatch, None)
    extract(tmp_path, monkeypatch, ticket_session(), until=stamp(500))
    assert open_doc(tmp_path) == {"until": stamp(500), "open": [OPEN_42]}


def test_a_claim_closed_on_the_tracker_after_until_is_open(tmp_path, monkeypatch):
    closed_at(tmp_path, monkeypatch, stamp(501))
    extract(tmp_path, monkeypatch, ticket_session(), until=stamp(500))
    assert open_doc(tmp_path)["open"] == [OPEN_42]


def test_a_claim_closed_on_the_tracker_by_until_is_not_open(tmp_path, monkeypatch):
    closed_at(tmp_path, monkeypatch, stamp(400))
    extract(tmp_path, monkeypatch, ticket_session(), until=stamp(500))
    assert open_doc(tmp_path)["open"] == []


def test_a_claim_closed_on_the_tracker_at_until_is_open(tmp_path, monkeypatch):
    closed_at(tmp_path, monkeypatch, stamp(500))
    extract(tmp_path, monkeypatch, ticket_session(), until=stamp(500))
    assert open_doc(tmp_path)["open"] == [OPEN_42]


def test_a_record_stamped_at_until_is_not_read(tmp_path, monkeypatch):
    closed_at(tmp_path, monkeypatch, None)
    extract(tmp_path, monkeypatch, ticket_session(), until=stamp(0))
    assert open_doc(tmp_path)["open"] == []


def test_an_offset_until_is_converted_to_utc(tmp_path, monkeypatch):
    closed_at(tmp_path, monkeypatch, None)
    extract(tmp_path, monkeypatch, ticket_session(), until="2026-11-20T18:08:20+08:00")
    assert open_doc(tmp_path) == {"until": stamp(500), "open": [OPEN_42]}


def test_a_claim_of_no_issue_on_the_tracker_is_not_open(tmp_path, monkeypatch, capsys):
    not_found = {"type": "NOT_FOUND", "path": ["repository", "i42"]}
    reply = {"data": {"repository": {"i42": None}}, "errors": [not_found]}
    tracker_reply(tmp_path, monkeypatch, reply)
    extract(tmp_path, monkeypatch, ticket_session(), until=stamp(500))
    assert open_doc(tmp_path)["open"] == []
    assert "fail-open" not in capsys.readouterr().err


def test_a_claim_nulled_by_another_error_is_kept_open_and_reported(
    tmp_path, monkeypatch, capsys
):
    forbidden = {"type": "FORBIDDEN", "path": ["repository", "i42"]}
    reply = {"data": {"repository": {"i42": None}}, "errors": [forbidden]}
    tracker_reply(tmp_path, monkeypatch, reply)
    extract(tmp_path, monkeypatch, ticket_session(), until=stamp(500))
    assert open_doc(tmp_path)["open"] == [OPEN_42]
    assert "kept open for issues it did not return" in capsys.readouterr().err


def test_a_failed_tracker_read_keeps_the_claim_open_and_reports_it(
    tmp_path, monkeypatch, capsys
):
    gh_stub(tmp_path, monkeypatch, "echo 'HTTP 502' >&2\nexit 1\n")
    extract(tmp_path, monkeypatch, ticket_session(), until=stamp(500))
    assert open_doc(tmp_path)["open"] == [OPEN_42]
    assert "o/demo-tracker from #42: nothing read, kept open" in capsys.readouterr().err


def test_a_ticket_claimed_open_in_two_sessions_is_written_once(tmp_path, monkeypatch):
    closed_at(tmp_path, monkeypatch, None)
    cwd = str(tmp_path / "demo" / ".claude" / "worktrees" / "w")
    write_seat(tmp_path, ticket_session()[:-2], cwd, name="s0.jsonl")
    extract(tmp_path, monkeypatch, ticket_session(), until=stamp(500))
    assert open_doc(tmp_path)["open"] == [OPEN_42]


def test_a_ticket_closed_in_its_session_is_not_read_on_the_tracker(
    tmp_path, monkeypatch
):
    gh_stub(tmp_path, monkeypatch, "exit 1\n")
    extract(tmp_path, monkeypatch, ticket_session())
    assert open_doc(tmp_path)["open"] == []


def test_no_close_falls_back_to_the_last_landing_call(tmp_path, monkeypatch):
    records = ticket_session()[:-2] + [
        assistant(420, "m7", ("c7", *bash("git push origin HEAD"))),
        result(500, "c7"),
    ]
    (row,) = extract(tmp_path, monkeypatch, records)
    assert (row["close"], row["close_kind"]) == (stamp(500), "landing")


def test_a_bash_call_past_its_cap_is_stall_not_processing(tmp_path, monkeypatch):
    records = ticket_session()[:2] + [
        assistant(10, "m2", ("c2", *bash("npm run test"))),
        result(1010, "c2"),
        assistant(1020, "m7", ("c7", *bash("node scripts/resolve-ticket.js 42"))),
        result(1030, "c7"),
    ]
    (row,) = extract(tmp_path, monkeypatch, records)
    assert (row["classes"]["tests"], row["stall_min"]) == (10.17, 6.5)


# #7433
def test_a_wait_on_a_background_call_is_bgwait_not_processing(tmp_path, monkeypatch):
    launch = ("c2", "Bash", {"command": "npm run test", "run_in_background": True})
    records = ticket_session()[:2] + [
        assistant(10, "m2", launch),
        result(12, "c2", "Command running in the background"),
        assistant(20, "m3", stop="end_turn"),
        notification(320, "c2"),
        assistant(330, "m7", ("c7", *bash("node scripts/resolve-ticket.js 42"))),
        result(340, "c7"),
    ]
    (row,) = extract(tmp_path, monkeypatch, records)
    assert (row["bgwait_min"], row["processing_min"]) == (5.0, 0.67)
    assert row["classes"]["tests"] == 0.03


def gh_stub(tmp_path, monkeypatch, script):
    gh = tmp_path / "gh"
    gh.write_text("#!/bin/sh\n" + script)
    gh.chmod(0o755)
    monkeypatch.setenv("WFC_GH", str(gh))


def test_a_failed_label_fetch_leaves_the_ticket_unlabelled(
    tmp_path, monkeypatch, capsys
):
    gh_stub(tmp_path, monkeypatch, "echo 'HTTP 502' >&2\nexit 1\n")
    (row,) = extract(tmp_path, monkeypatch, ticket_session(), labels={})
    assert row["kind"] == "unlabelled"
    assert "fail-open: o/demo-tracker from #42" in capsys.readouterr().err


def test_a_partial_label_reply_is_reported(tmp_path, monkeypatch, capsys):
    gh_stub(
        tmp_path,
        monkeypatch,
        """echo '{"data":{"repository":{"i42":null}}}'\necho 'HTTP 502' >&2\nexit 1\n""",
    )
    (row,) = extract(tmp_path, monkeypatch, ticket_session(), labels={})
    assert row["kind"] == "unlabelled"
    assert "kind 'unlabelled' for issues it did not return" in capsys.readouterr().err


def test_no_workflow_core_json_reads_the_tracker_from_origin_quietly(
    tmp_path, monkeypatch, capsys
):
    labels = {"o/from-remote#42": ["takes:implement"]}
    (row,) = extract(
        tmp_path,
        monkeypatch,
        ticket_session(),
        config=None,
        remote="https://github.com/o/from-remote.git",
        labels=labels,
    )
    assert (row["tracker"], row["kind"]) == ("o/from-remote", "implement")
    assert "fail-open" not in capsys.readouterr().err


def test_an_unparsable_workflow_core_json_is_reported(tmp_path, monkeypatch, capsys):
    labels = {"o/from-remote#42": ["takes:implement"]}
    (row,) = extract(
        tmp_path,
        monkeypatch,
        ticket_session(),
        config="{",
        remote="git@github.com:o/from-remote.git",
        labels=labels,
    )
    assert row["tracker"] == "o/from-remote"
    assert "fail-open: demo: tracker read from its origin remote" in (
        capsys.readouterr().err
    )


def test_a_repo_with_no_tracker_leaves_its_tickets_unlabelled(
    tmp_path, monkeypatch, capsys
):
    (row,) = extract(tmp_path, monkeypatch, ticket_session(), config=None)
    assert (row["tracker"], row["kind"]) == (None, "unlabelled")
    assert "fail-open: demo: no tracker, kind 'unlabelled'" in capsys.readouterr().err


@pytest.mark.parametrize(
    ("claim", "tracker"),
    [
        pytest.param(
            "node scripts/claim-issue.js 42 && grep -R docs/design-system x",
            "o/demo-tracker",
            id="grep-after-6233",
        ),
        pytest.param(
            "grep -R photos/footprints x; node scripts/claim-issue.js 42",
            "o/demo-tracker",
            id="grep-before-6233",
        ),
        pytest.param(
            "grep -R docs/x y & node scripts/claim-issue.js 42",
            "o/demo-tracker",
            id="grep-backgrounded-6233",
        ),
        pytest.param(
            "gh issue edit 42 -R o/other --add-assignee @me",
            "o/other",
            id="own-segment-flag",
        ),
        pytest.param(
            "gh issue edit 42 --add-assignee @me \\\n  -R o/other",
            "o/other",
            id="continued-line-flag",
        ),
    ],
)
def test_only_the_claims_own_segment_names_its_tracker(
    tmp_path, monkeypatch, claim, tracker
):
    records = ticket_session()
    records[0] = assistant(0, "m1", ("c1", *bash(claim)))
    labels = {f"{tracker}#42": {"labels": ["takes:implement"]}}
    (row,) = extract(tmp_path, monkeypatch, records, labels=labels)
    assert (row["tracker"], row["kind"]) == (tracker, "implement")


# #7433
def test_a_notification_mid_reply_is_processing_unlike_a_wait_on_a_background_call(
    tmp_path, monkeypatch
):
    records = ticket_session()[:2] + [
        assistant(10, "m2", ("c2", "Read", {"file_path": "x"})),
        result(12, "c2"),
        notification(200, "gone"),
        assistant(210, "m7", ("c7", *bash("node scripts/resolve-ticket.js 42"))),
        result(220, "c7"),
    ]
    (row,) = extract(tmp_path, monkeypatch, records)
    assert (row["bgwait_min"], row["processing_min"]) == (0.0, 3.67)


# #7433
def test_fixture_text_claims_nothing_beside_the_real_claim(
    tmp_path, monkeypatch, capsys
):
    gh_stub(tmp_path, monkeypatch, "exit 1\n")
    fixture = "cat > t.test.js <<'EOF'\nrun('gh issue close 2')\nEOF\n"
    records = ticket_session()
    records[2] = assistant(
        10,
        "m2",
        ("c2", *bash(fixture + "node -e \"run('claim-issue.js 5 -R o/r')\"")),
        ("c3", "Read", {"file_path": "x"}),
    )
    (row,) = extract(tmp_path, monkeypatch, records)
    assert row["issue"] == 42
    assert open_doc(tmp_path)["open"] == []
    assert "o/r" not in capsys.readouterr().err


def test_a_transcript_gone_since_listing_is_skipped_quietly(
    tmp_path, monkeypatch, capsys
):
    proj = tmp_path / "seat" / "projects" / "-demo"
    proj.mkdir(parents=True)
    os.symlink(tmp_path / "gone.jsonl", proj / "gone.jsonl")
    extract(tmp_path, monkeypatch, ticket_session())
    assert "gone.jsonl" not in capsys.readouterr().err


def test_a_transcript_stat_cannot_read_is_reported(tmp_path, monkeypatch, capsys):
    proj = tmp_path / "seat" / "projects" / "-demo"
    proj.mkdir(parents=True)
    os.symlink(proj / "loop.jsonl", proj / "loop.jsonl")
    extract(tmp_path, monkeypatch, ticket_session())
    assert "loop.jsonl skipped" in capsys.readouterr().err


def test_a_transcript_that_fails_to_parse_is_skipped_and_reported(
    tmp_path, monkeypatch, capsys
):
    records = ticket_session()
    records[1]["timestamp"] = "not a time"
    assert extract(tmp_path, monkeypatch, records) == []
    assert "s1.jsonl skipped" in capsys.readouterr().err


def test_an_unreadable_transcript_is_skipped_and_reported(
    tmp_path, monkeypatch, capsys
):
    seat = write_seat(tmp_path, ticket_session(), "/nowhere")
    (tmp_path / "seat" / "projects" / "-demo" / "s1.jsonl").chmod(0)
    out = tmp_path / "rows.jsonl"
    c.main(
        [
            "--since",
            "2026-11-17T00:00:00Z",
            "--until",
            "2026-11-21T00:00:00Z",
            "--seat",
            seat,
            "--out",
            str(out),
        ]
    )
    captured = capsys.readouterr()
    assert out.read_text() == ""
    assert "s1.jsonl skipped" in captured.err
    assert captured.out.splitlines()[1].startswith(
        "0 closed windows, mean processing 0.0 min"
    )


def test_extract_without_its_window_is_a_usage_error(capsys):
    with pytest.raises(SystemExit) as stop:
        c.main(["--until", "2026-11-17T00:00:00Z", "--out", "rows.jsonl"])
    assert stop.value.code == 2
    assert "extract needs --since and --out" in capsys.readouterr().err


@pytest.mark.parametrize(
    ("flag", "value"),
    [("--since", "2026-11-17T00:00"), ("--until", "2026-11-21T00:00:00")],
)
def test_a_zoneless_bound_is_refused_with_the_shared_text(capsys, flag, value):
    argv = ["--since", "2026-11-17T00:00:00Z", "--out", "rows.jsonl"]
    with pytest.raises(SystemExit) as stop:
        c.main([*argv, flag, value])
    assert stop.value.code == 2
    assert form_refusal(flag, value) in capsys.readouterr().err


def row(**kw):
    base = {
        "repo": "r",
        "kind": "implement",
        "claim": "2026-11-17T00:00:00Z",
        "close": "2026-11-17T00:10:00Z",
        "processing_min": 10.0,
        "tool_calls": 10,
        "tool_responses": 10,
        "multi_call_responses": 0,
        "review_rounds": 1,
        "review_span_min": 5.0,
        "review_blocked_min": 5.0,
        "job_dir_scratch_denies": 1,
    }
    return {**base, **kw}


def write_rows(path, rows):
    path.write_text("".join(json.dumps(r) + "\n" for r in rows))
    return str(path)


def live_from(repo="r", when="2026-11-17T00:00:00Z", levers="ABE"):
    return [arg for lv in levers for arg in ("--live-from", f"{lv}:{repo}={when}")]


BASE = [row(tool_calls=10 + i % 2) for i in range(200)]


def compare(
    tmp_path, capsys, after, *extra, base=BASE, live=None, until=None, opened=()
):
    end = until or max(r["close"] for r in after)
    (tmp_path / "a.open.json").write_text(
        json.dumps({"until": end, "open": list(opened)})
    )
    c.main(
        [
            "--compare",
            write_rows(tmp_path / "b.jsonl", base),
            write_rows(tmp_path / "a.jsonl", after),
            *(live_from() if live is None else live),
            *extra,
        ]
    )
    lines = capsys.readouterr().out.splitlines()
    heads = [i for i, ln in enumerate(lines) if ln[:2] in ("A:", "B:", "E:", "To")]
    return {
        "head": lines[: heads[0]],
        **{
            lines[i][0]: lines[i : (heads + [len(lines)])[j + 1]]
            for j, i in enumerate(heads)
        },
    }


def verdict(block):
    return next(x for x in block if "->" in x)


def after_row(**kw):
    return row(
        **{
            "tool_calls": 14,
            "review_blocked_min": 1.0,
            "job_dir_scratch_denies": 0,
            "close": "2026-11-25T00:00:00Z",
            **kw,
        }
    )


def test_compare_passes_the_levers_whose_figures_moved(tmp_path, capsys):
    out = compare(tmp_path, capsys, [after_row() for _ in range(100)])
    assert verdict(out["A"]).endswith("PASS")
    assert verdict(out["B"]).endswith("PASS")
    assert verdict(out["E"]).endswith("PASS")


def test_lever_b_reads_review_blocked_time_with_the_span_as_context(tmp_path, capsys):
    after = [after_row(review_span_min=9.0) for _ in range(100)]
    out = compare(tmp_path, capsys, after)
    assert verdict(out["B"]).endswith("PASS")
    assert any("context: review-span minutes" in ln for ln in out["B"])


def test_compare_refuses_rows_without_review_blocked_time(tmp_path):
    old = {k: v for k, v in row().items() if k != "review_blocked_min"}
    (tmp_path / "a.open.json").write_text(json.dumps({"until": "x", "open": []}))
    with pytest.raises(
        SystemExit, match="b.jsonl has no review_blocked_min; re-extract it"
    ):
        c.main(
            [
                "--compare",
                write_rows(tmp_path / "b.jsonl", [old]),
                write_rows(tmp_path / "a.jsonl", [after_row()]),
            ]
        )


def test_compare_withholds_review_blocked_time_under_80_reviewed_tickets(
    tmp_path, capsys
):
    out = compare(tmp_path, capsys, [after_row() for _ in range(50)])
    assert "NO VERDICT: 50 rows < 80" in verdict(out["B"])


def test_zero_scratch_denies_bound_the_rate_by_the_exact_poisson_limit(
    tmp_path, capsys
):
    out = compare(tmp_path, capsys, [after_row() for _ in range(50)])
    assert any("one-sided 95% upper bound 0.060" in x for x in out["E"])


def test_each_lever_reads_its_own_live_date(tmp_path, capsys):
    live = [
        *live_from(levers="AB"),
        *live_from(levers="E", when="2026-11-24T12:00:00Z"),
    ]
    rows = [after_row() for _ in range(100)] + [
        after_row(claim="2026-11-24T13:00:00Z") for _ in range(100)
    ]
    out = compare(tmp_path, capsys, rows, live=live)
    assert verdict(out["A"]).endswith("PASS")
    assert "NO VERDICT: 1 d after-window still open in r" in verdict(out["E"])


def test_a_repo_with_no_live_date_is_left_out_and_named(tmp_path, capsys):
    base = BASE + [row(repo="q") for _ in range(200)]
    rows = [after_row() for _ in range(100)] + [
        after_row(repo="q", tool_calls=10) for _ in range(100)
    ]
    out = compare(tmp_path, capsys, rows, base=base)
    assert any("(n=100," in x for x in out["A"])
    assert "  no live date for A, left out: q" in out["A"]
    assert verdict(out["T"]).endswith(
        "NO READING until every base repo has A, B and E live dates; missing: q (A, B, E)"
    )


def test_the_after_window_is_fixed_not_a_floor(tmp_path, capsys):
    late = {"claim": "2026-11-26T00:00:00Z", "close": "2026-11-26T01:00:00Z"}
    rows = [after_row() for _ in range(100)] + [
        after_row(tool_calls=10, **late) for _ in range(100)
    ]
    out = compare(tmp_path, capsys, rows)
    assert any("(n=100," in x for x in out["A"])


def test_a_window_not_over_by_the_extract_end_gives_no_verdict(tmp_path, capsys):
    out = compare(
        tmp_path,
        capsys,
        [after_row(claim="2026-11-22T12:00:00Z") for _ in range(100)],
        live=live_from(when="2026-11-22T00:00:00Z"),
    )
    assert verdict(out["A"]).endswith("NO VERDICT: 7 d after-window still open in r")
    assert (
        "  7 d window not over by the extract's end 2026-11-25T00:00:00Z: r" in out["A"]
    )
    assert verdict(out["E"]).endswith("PASS")


def test_one_repo_still_open_withholds_the_verdict_from_all(tmp_path, capsys):
    base = BASE + [row(repo="q") for _ in range(200)]
    live = [*live_from(), *live_from(repo="q", when="2026-11-22T00:00:00Z")]
    rows = [after_row() for _ in range(100)] + [
        after_row(repo="q", claim="2026-11-22T12:00:00Z") for _ in range(100)
    ]
    out = compare(tmp_path, capsys, rows, base=base, live=live)
    assert verdict(out["A"]).endswith("NO VERDICT: 7 d after-window still open in q")
    assert not any("CI" in x for x in out["A"])


def test_processing_under_its_window_prints_the_floor_note_only(tmp_path, capsys):
    out = compare(tmp_path, capsys, [after_row() for _ in range(100)])
    assert out["T"][0].endswith("NO VERDICT: 14 d after-window still open in r")
    assert not any("CI" in x for x in out["T"])


def test_processing_over_a_complete_window_is_context(tmp_path, capsys):
    rows = [after_row(close="2026-12-02T00:00:00Z") for _ in range(100)]
    out = compare(tmp_path, capsys, rows)
    assert any(x.endswith("context, no gate") for x in out["T"])


def test_minutes_per_ticket_count_only_kept_strata(tmp_path, capsys):
    rows = [after_row() for _ in range(100)] + [
        after_row(repo="new", tool_calls=1000, tool_responses=1000) for _ in range(100)
    ]
    out = compare(tmp_path, capsys, rows, live=[*live_from(), *live_from(repo="new")])
    saved = 14 * (1 / 1.05 - 1 / 1.4) * c.PER_RESPONSE_S / 60
    assert f"  minutes per ticket: {saved:.2f} (responses avoided x 3.2 s)" in out["A"]


def test_scratch_denies_are_post_stratified(tmp_path, capsys):
    base = [row() for _ in range(100)] + [
        row(kind="other", job_dir_scratch_denies=0) for _ in range(100)
    ]
    rows = [after_row(job_dir_scratch_denies=1) for _ in range(10)] + [
        after_row(kind="other") for _ in range(90)
    ]
    out = compare(tmp_path, capsys, rows, base=base)
    assert verdict(out["E"]).endswith("FAIL")
    assert any(
        x.startswith("  base  0.500  exact 95% CI 0.407-0.608") for x in out["E"]
    )


LATE_CLAIM = "2026-11-23T23:55:00Z"
END = "2026-11-24T00:04:00Z"
EARLY_ROWS = [after_row(close="2026-11-24T00:00:00Z") for _ in range(99)]


def open_claim(claim=LATE_CLAIM):
    return {"repo": "r", "tracker": "o/r", "issue": 7, "claim": claim}


def test_a_long_ticket_closed_after_the_window_by_the_extract_end_counts(
    tmp_path, capsys
):
    rows = [*EARLY_ROWS, after_row(claim=LATE_CLAIM, close="2026-11-24T00:02:00Z")]
    out = compare(tmp_path, capsys, rows, until=END)
    assert verdict(out["A"]).endswith("PASS")
    assert any("(n=100," in x for x in out["A"])
    assert (
        "  claims in the window still open at the extract's end: 0 of 100 (0.0%)"
        in out["A"]
    )


def test_a_long_ticket_still_open_at_the_extract_end_gives_no_verdict(tmp_path, capsys):
    out = compare(tmp_path, capsys, EARLY_ROWS, until=END, opened=[open_claim()])
    assert verdict(out["A"]).endswith("NO VERDICT: 7 d after-window still open in r")
    assert not any("CI" in x for x in out["A"])
    assert (
        "  a claim in the window open under the closing allowance holds it open: r"
        in out["A"]
    )
    assert (
        "  claims in the window still open at the extract's end: 1 of 100 (1.0%)"
        in out["A"]
    )


def test_a_claim_open_past_the_allowance_is_counted_but_holds_nothing(tmp_path, capsys):
    claim = "2026-11-23T23:50:00Z"
    out = compare(tmp_path, capsys, EARLY_ROWS, until=END, opened=[open_claim(claim)])
    assert verdict(out["A"]).endswith("PASS")
    assert any("0.2 h, the base's 99th-percentile" in x for x in out["head"])
    assert (
        "  claims in the window still open at the extract's end: 1 of 100 (1.0%)"
        in out["A"]
    )


@pytest.mark.parametrize(
    ("long_spans", "hours"), [(1, "0.2"), (2, "24.0")], ids=["1 in 100", "2 in 100"]
)
def test_the_closing_allowance_is_the_bases_99th_percentile_span(
    tmp_path, capsys, long_spans, hours
):
    long = row(close="2026-11-18T00:00:00Z")
    base = [row()] * (100 - long_spans) + [long] * long_spans
    out = compare(tmp_path, capsys, EARLY_ROWS, base=base, until=END)
    assert any(f"{hours} h, the base's 99th-percentile" in x for x in out["head"])


def test_a_claim_open_outside_the_window_holds_nothing(tmp_path, capsys):
    out = compare(
        tmp_path,
        capsys,
        EARLY_ROWS,
        until=END,
        opened=[open_claim("2026-11-24T00:01:00Z")],
    )
    assert verdict(out["A"]).endswith("PASS")


def test_compare_refuses_without_the_open_claims_naming_the_re_extract(tmp_path):
    rows = write_rows(tmp_path / "a.jsonl", [after_row()])
    with pytest.raises(SystemExit) as stop:
        c.main(["--compare", rows, rows])
    assert "re-extract the after rows to write it" in stop.value.code


def test_compare_needs_rows_on_both_sides(tmp_path):
    empty = write_rows(tmp_path / "e.jsonl", [])
    with pytest.raises(SystemExit) as stop:
        c.main(["--compare", empty, empty])
    assert stop.value.code == "compare: both row files must hold rows"


def test_a_live_date_names_its_lever(tmp_path, capsys):
    with pytest.raises(SystemExit) as stop:
        compare(tmp_path, capsys, [after_row()], live=["--live-from", "r=2026-11-17"])
    assert stop.value.code == 2
    assert "--live-from takes LEVER:REPO=TIME" in capsys.readouterr().err


# #7584
def test_a_zoneless_live_time_is_refused(tmp_path, capsys):
    with pytest.raises(SystemExit) as stop:
        compare(
            tmp_path, capsys, [after_row()], live=live_from(when="2026-11-17T00:00")
        )
    assert stop.value.code == 2
    assert (
        "an RFC 3339 time with its offset or a date read as 00:00 UTC"
        in capsys.readouterr().err
    )
