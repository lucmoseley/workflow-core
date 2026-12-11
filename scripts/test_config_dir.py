import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
from config_dir import config_dir


@pytest.mark.parametrize(
    ("environ", "want"),
    [
        ({"HOME": "/h", "CLAUDE_CONFIG_DIR": "/c"}, "/c"),
        ({"HOME": "/h"}, "/h/.claude"),
        ({"HOME": "/h", "CLAUDE_CONFIG_DIR": ""}, "/h/.claude"),
        ({"HOME": ""}, ".claude"),
    ],
    ids=["set", "unset", "empty-read-as-unset", "empty-home"],
)
def test_config_dir_reads_the_environ_it_is_given(environ, want):
    assert config_dir(environ) == want


def test_config_dir_reads_the_process_environ_by_default(monkeypatch):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", "/seat")
    assert config_dir() == "/seat"
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", "")
    monkeypatch.setenv("HOME", "/h")
    assert config_dir() == os.path.join("/h", ".claude")
