import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from scan_bookkeeping import classify

DOCMAP = re.compile(r"doc-map\.md(?!\.\w)")


def route(cmd):
    return classify(cmd, DOCMAP)[0]


def test_quoted_grep_alternation_is_a_read():
    assert (
        route(
            r"""grep -n -i "redemption\|node-unit\|reviewer-id-join" docs/doc-map.md | head -40"""
        )
        == "read"
    )
    assert (
        route(
            r"""cd /home/lucmo/mantahostels; grep -n 'shed\|always-loaded' docs/doc-map.md | head -20"""
        )
        == "read"
    )


def test_read_verb_behind_a_shell_keyword_is_a_read():
    assert (
        route(
            """for id in B95 B101; do awk -v s="^### $id" 'p' docs/doc-map.md; echo; done"""
        )
        == "read"
    )
    assert route("""if true; then sed -n '10,20p' docs/doc-map.md; fi""") == "read"


def test_pipeline_stage_reading_a_script_is_not_a_file_read():
    assert (
        route("node scripts/check-doc-map.js docs/doc-map.md | tail -10")
        == "script_read"
    )
    assert classify("npm run check:docs -- docs/doc-map.md", DOCMAP) == (
        "script_read",
        "run check:docs",
    )


def test_bookkeeping_routes_stay_separated():
    assert route("git commit -m 'x' -- docs/doc-map.md") == "git_plumbing"
    assert route("git diff -- docs/doc-map.md") == "git_history"
    assert route("node scripts/session-arbiter.js claim docs/doc-map.md") == "arbiter"
    assert route("wc -l docs/doc-map.md") == "size"


# #7449
def test_git_with_a_dir_option_routes_as_plain_git_diff_does():
    assert classify("git -C /w log -- docs/doc-map.md", DOCMAP) == (
        "git_history",
        "log",
    )


def test_path_only_inside_a_heredoc_body_is_not_a_read():
    cmd = (
        "gh issue comment 5 --body \"$(cat <<'EOF'\nSee docs/doc-map.md §B7.\nEOF\n)\""
    )
    assert route(cmd) == "other"
    assert classify(cmd, DOCMAP)[1] == "heredoc"
    inline = "bash -c 'python3 - <<P\nopen(\"docs/doc-map.md\")\nP'"
    assert classify(inline, DOCMAP) == ("other", "heredoc")


# #7449
def test_wrappers_redirections_and_inline_scripts_reach_the_reading_verb_as_bare_grep_does():
    assert route("timeout 9 nice -n 5 cat docs/doc-map.md 2>&1 | head") == "read"
    assert route("bash -lc 'grep -n x docs/doc-map.md'") == "read"
    assert route("echo $(wc -l < docs/doc-map.md)") == "size"
    assert route("sudo -u x cat docs/doc-map.md") == "read"


# #7449
def test_a_heredoc_body_is_cut_only_at_its_heredoc():
    cmd = "cat <<EOF\ndocs/doc-map.md\nEOF\nwc -l \\\ndocs/doc-map.md"
    assert route(cmd) == "size"


def test_main_transcripts_span_both_seat_roots(seat_roots):
    import scan_bookkeeping as sbk

    roots = seat_roots(2)
    (roots[0] / "a.jsonl").write_text("")
    (roots[1] / "b.jsonl").write_text("")
    (roots[1] / "b" / "subagents").mkdir(parents=True)
    (roots[1] / "b" / "subagents" / "agent-x.jsonl").write_text("")
    assert sbk.tc.main_transcripts() == [
        str(roots[0] / "a.jsonl"),
        str(roots[1] / "b.jsonl"),
    ]
