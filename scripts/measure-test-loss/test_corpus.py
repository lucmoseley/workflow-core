import json
import os
import sys
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import corpus  # noqa: E402 - imported after HERE, which the sys.path.insert above reads (#1272)


def test_a_root_that_will_not_list_is_skipped_and_counted(tmp_path, capsys):
    gone = str(tmp_path / "gone")
    tally = Counter()
    assert list(corpus.transcripts([gone], 0, tally, repos=["workflow-core"])) == []
    assert tally[corpus.tc.UNREADABLE] == 1
    assert capsys.readouterr().err == ""


def test_a_file_that_will_not_stat_is_skipped_and_counted(tmp_path, capsys):
    proj = tmp_path / "-home-x-workflow-core"
    proj.mkdir()
    (proj / "s1.jsonl").symlink_to(tmp_path / "missing")
    tally = Counter()
    assert (
        list(corpus.transcripts([str(tmp_path)], 0, tally, repos=["workflow-core"]))
        == []
    )
    assert tally[corpus.tc.UNREADABLE] == 1
    assert capsys.readouterr().err == ""


# #7415
def test_an_unreadable_copy_is_counted_and_the_readable_one_still_read(tmp_path):
    real = tmp_path / "s1.jsonl"
    real.write_text('{"uuid": "u1", "timestamp": "2026-10-10T10:00:00Z"}\n')
    tally = Counter()
    got = [
        r["uuid"]
        for _line, r in corpus.session_records(
            [str(tmp_path / "missing.jsonl"), str(real)], tally
        )
    ]
    assert got == ["u1"]
    assert tally[corpus.tc.UNREADABLE] == 1


def test_a_record_with_no_uuid_is_kept_once_per_distinct_line(tmp_path):
    copies = []
    for seat in ("a", "b"):
        p = tmp_path / f"{seat}.jsonl"
        p.write_text('{"type": "summary"}\n{"type": "summary", "n": 2}\n')
        copies.append(str(p))
    got = [r for _line, r in corpus.session_records(copies, Counter())]
    assert got == [{"type": "summary"}, {"type": "summary", "n": 2}]


NAMES = ["workflow-core", "design-vault", "design-vault-proto-26", "health-and-fitness"]


def test_a_project_is_tagged_with_its_checkout_by_the_longest_name():
    m = corpus.repo_matcher(NAMES)
    assert corpus.repo_of("-home-x-health-and-fitness", m) == "health-and-fitness"
    assert corpus.repo_of("-home-x-design-vault", m) == "design-vault"
    assert corpus.repo_of("-home-x-design-vault-proto-26", m) == "design-vault-proto-26"


def test_a_worktree_slug_naming_another_repo_keeps_its_checkout():
    m = corpus.repo_matcher(NAMES)
    proj = "-home-x-workflow-core--claude-worktrees-design-vault-fix"
    assert corpus.repo_of(proj, m) == "workflow-core"


def test_a_name_inside_a_longer_word_is_no_match():
    m = corpus.repo_matcher(NAMES)
    assert corpus.repo_of("-home-x-workflow-core2", m) is None


def test_every_checkout_with_a_config_is_an_adopter(tmp_path):
    for name, cfg in (("a", True), ("b", False), ("c", True)):
        (tmp_path / name / ".claude").mkdir(parents=True)
        if cfg:
            (tmp_path / name / ".claude" / "workflow-core.json").write_text("{}")
    assert corpus.adopter_checkouts(str(tmp_path)) == {
        "a": str(tmp_path / "a"),
        "c": str(tmp_path / "c"),
    }


# #7965
def test_an_adopters_test_command_is_read_from_its_config_as_words(tmp_path, capsys):
    for name, cfg in [
        ("a", {"commands": {"test": "bash test/all.sh"}}),
        ("b", {"commands": {}}),
        ("c", {"test": "bash top.sh"}),
        ("f", {"commands": {"test": "cd sub && bash run.sh"}}),
        ("g", ["commands"]),
        ("h", {"commands": "bash test/all.sh"}),
    ]:
        (tmp_path / name / ".claude").mkdir(parents=True)
        (tmp_path / name / ".claude" / "workflow-core.json").write_text(json.dumps(cfg))
    (tmp_path / "d" / ".claude").mkdir(parents=True)
    (tmp_path / "d" / ".claude" / "workflow-core.json").write_text("{")
    home = str(tmp_path)
    assert corpus.test_command("a", home) == ["bash", "test/all.sh"]
    assert corpus.test_command("b", home) is None
    assert corpus.test_command("c", home) is None
    assert corpus.test_command("d", home) is None
    assert corpus.test_command("e", home) is None
    assert corpus.test_command("f", home) is None
    assert corpus.test_command("g", home) is None
    assert corpus.test_command("h", home) is None
    assert (
        "its own test command not counted: JSONDecodeError" in capsys.readouterr().err
    )
