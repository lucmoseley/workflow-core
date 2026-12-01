import json

import claim_to_close as c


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


def write_seat(tmp_path, records, cwd):
    proj = tmp_path / "seat" / "projects" / "-demo"
    proj.mkdir(parents=True)
    text = "\n".join(json.dumps(r).replace('"CWD"', json.dumps(cwd)) for r in records)
    (proj / "s1.jsonl").write_text(text + "\n")
    return str(tmp_path / "seat")


def extract(
    tmp_path, monkeypatch, records, *, until="2026-11-21T00:00:00Z", labels=None
):
    monkeypatch.setenv("HOME", str(tmp_path))
    repo = tmp_path / "demo"
    (repo / ".claude").mkdir(parents=True)
    (repo / ".claude" / "workflow-core.json").write_text(
        json.dumps({"tracker": "o/demo-tracker"})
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


def test_one_row_per_closed_window_with_its_fields(tmp_path, monkeypatch):
    (row,) = extract(tmp_path, monkeypatch, ticket_session())
    assert set(row) == set(c.FIELDS)
    assert (row["repo"], row["tracker"], row["issue"], row["kind"]) == (
        "demo",
        "o/demo-tracker",
        42,
        "implement",
    )
    assert (row["claim"], row["close"], row["close_kind"]) == (
        stamp(0),
        stamp(600),
        "resolve",
    )


def test_founder_wait_is_apart_from_processing(tmp_path, monkeypatch):
    (row,) = extract(tmp_path, monkeypatch, ticket_session())
    assert row["founder_wait_min"] == 2.0
    assert row["processing_min"] == 8.0
    assert row["classes"]["tests"] == 1.0
    assert round(sum(row["classes"].values()), 1) == row["processing_min"]


def test_counts_responses_and_tool_calls(tmp_path, monkeypatch):
    (row,) = extract(tmp_path, monkeypatch, ticket_session())
    assert (row["tool_calls"], row["tool_responses"], row["multi_call_responses"]) == (
        7,
        6,
        1,
    )


def test_review_round_runs_from_the_skill_call_to_the_last_reviewer(
    tmp_path, monkeypatch
):
    (row,) = extract(tmp_path, monkeypatch, ticket_session())
    assert (row["review_rounds"], row["review_wait_min"]) == (1, 3.17)


def test_counts_job_dir_scratch_denies(tmp_path, monkeypatch):
    (row,) = extract(tmp_path, monkeypatch, ticket_session())
    assert row["job_dir_scratch_denies"] == 1


def test_records_after_until_are_not_read(tmp_path, monkeypatch):
    assert extract(tmp_path, monkeypatch, ticket_session(), until=stamp(500)) == []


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


def test_a_failed_label_fetch_leaves_the_ticket_unlabelled(
    tmp_path, monkeypatch, capsys
):
    gh = tmp_path / "gh"
    gh.write_text("#!/bin/sh\necho 'HTTP 502' >&2\nexit 1\n")
    gh.chmod(0o755)
    monkeypatch.setenv("WFC_GH", str(gh))
    (row,) = extract(tmp_path, monkeypatch, ticket_session(), labels={})
    assert row["kind"] == "unlabelled"
    assert "fail-open: o/demo-tracker from #42" in capsys.readouterr().err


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
    assert captured.out.startswith("0 closed windows, mean processing 0.0 min")


def test_the_summary_line_names_the_count_and_the_mean(tmp_path, monkeypatch, capsys):
    extract(tmp_path, monkeypatch, ticket_session())
    assert capsys.readouterr().out.startswith(
        "1 closed windows, mean processing 8.0 min"
    )


def test_extract_without_its_window_is_a_usage_error(capsys):
    try:
        c.main(["--since", "2026-11-17T00:00:00Z"])
    except SystemExit as stop:
        assert stop.code == 2
    assert "extract needs --since, --until and --out" in capsys.readouterr().err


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
        "review_wait_min": 5.0,
        "job_dir_scratch_denies": 1,
    }
    return {**base, **kw}


def write_rows(path, rows):
    path.write_text("".join(json.dumps(r) + "\n" for r in rows))
    return str(path)


def compare(tmp_path, capsys, after, *extra):
    base = [row(tool_calls=10 + i % 2) for i in range(200)]
    c.main(
        [
            "--compare",
            write_rows(tmp_path / "b.jsonl", base),
            write_rows(tmp_path / "a.jsonl", after),
            *extra,
        ]
    )
    lines = capsys.readouterr().out.splitlines()
    return {
        ln[0]: lines[i : i + 8]
        for i, ln in enumerate(lines)
        if ln[:2] in ("A:", "B:", "E:")
    }


def verdict(block):
    return next(x for x in block if "->" in x)


def after_row(**kw):
    return row(
        tool_calls=14,
        review_wait_min=1.0,
        job_dir_scratch_denies=0,
        close="2026-11-25T00:00:00Z",
        **kw,
    )


def test_compare_passes_the_levers_whose_figures_moved(tmp_path, capsys):
    out = compare(tmp_path, capsys, [after_row() for _ in range(100)])
    assert verdict(out["A"]).endswith("PASS")
    assert verdict(out["B"]).endswith("PASS")
    assert verdict(out["E"]).endswith("PASS")


def test_compare_withholds_review_wait_under_80_reviewed_tickets(tmp_path, capsys):
    out = compare(tmp_path, capsys, [after_row() for _ in range(50)])
    assert "NO VERDICT: 50 rows < 80" in verdict(out["B"])


def test_zero_scratch_denies_bound_the_rate_by_the_exact_poisson_limit(
    tmp_path, capsys
):
    out = compare(tmp_path, capsys, [after_row() for _ in range(50)])
    assert any("one-sided 95% upper bound 0.060" in x for x in out["E"])


def test_a_repo_live_too_recently_is_left_out_of_a_lever(tmp_path, capsys):
    out = compare(
        tmp_path,
        capsys,
        [after_row(claim="2026-11-22T12:00:00Z") for _ in range(100)],
        "--live-from",
        "r=2026-11-22T00:00:00Z",
    )
    assert "NO VERDICT: no repo has 7 d of after rows" in verdict(out["A"])
    assert verdict(out["E"]).endswith("PASS")


def test_compare_needs_rows_on_both_sides(tmp_path):
    empty = write_rows(tmp_path / "e.jsonl", [])
    try:
        c.main(["--compare", empty, empty])
    except SystemExit as stop:
        assert stop.code == "compare: both row files must hold rows"
