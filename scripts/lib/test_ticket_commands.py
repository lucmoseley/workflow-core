import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from shell_words import commands
from ticket_commands import claim_of, close_of, lands


# #7433
@pytest.mark.parametrize(
    ("cmd", "claims", "closes"),
    [
        pytest.param("node scripts/claim-issue.js 42", [42], [], id="claim"),
        pytest.param("X=1 node /a/scripts/claim-issue.js --x 7", [7], [], id="flags"),
        pytest.param("timeout -k 5 60 gh issue close 6", [], [6], id="close"),
        pytest.param("gh issue edit 3 --add-assignee @me", [3], [], id="assign"),
        pytest.param("gh issue edit 3 --add-label x", [], [], id="edit-no-assign"),
        pytest.param("echo claim-issue.js 5", [], [], id="not-the-command"),
        pytest.param(
            "node scripts/resolve-ticket.js --comment-file 7 '#8'",
            [],
            [8],
            id="number-after-flags",
        ),
    ],
)
def test_only_a_commands_own_words_claim_or_close(cmd, claims, closes):
    words = commands(cmd)
    assert [n for w in words if (n := claim_of(w)) is not None] == claims
    assert [n for w in words if (n := close_of(w)) is not None] == closes


# #7433
@pytest.mark.parametrize(
    ("cmd", "landed"),
    [
        pytest.param("node scripts/session-checkout.js land", True, id="land"),
        pytest.param("git -C w push origin HEAD", True, id="git-push"),
        pytest.param("timeout 60 node scripts/lander.js", True, id="lander"),
        pytest.param('git commit -m "then git push"', False, id="quoted-push"),
        pytest.param(
            "setsid nohup bash -c 'node scripts/session-checkout.js land > l 2>&1'",
            True,
            id="bash-c",
        ),
        pytest.param(
            "scripts/bg-run.sh run l1 node scripts/session-checkout.js land",
            True,
            id="bg-run",
        ),
        pytest.param(  # #7809
            "bash scripts/bg-run.sh run l1 node scripts/session-checkout.js land",
            True,
            id="shell-bg-run",
        ),
        pytest.param("echo session-checkout.js land", False, id="not-the-command"),
        pytest.param(
            "node scripts/lib/resolve-core.js scripts/session-checkout.js land",
            True,
            id="launcher",
        ),
    ],
)
def test_only_a_commands_own_words_land(cmd, landed):
    assert any(lands(w) for w in commands(cmd)) is landed
