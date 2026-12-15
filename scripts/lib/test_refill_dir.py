import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from refill_dir import refill_path


def test_the_refill_dir_wins_where_it_is_set():
    env = {"WFC_REFILL_DIR": "/store", "HOME": "/h"}
    assert refill_path("concurrency.jsonl", env) == "/store/concurrency.jsonl"


def test_the_machine_claude_dir_holds_it_otherwise():
    env = {"WFC_REFILL_DIR": "", "HOME": "/h"}
    assert refill_path("concurrency.jsonl", env) == "/h/.claude/concurrency.jsonl"


def test_a_relative_home_is_refused_naming_home():
    with pytest.raises(ValueError, match="HOME"):
        refill_path("concurrency.jsonl", {"HOME": "h"})
