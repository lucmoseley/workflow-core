import os
from collections.abc import Mapping

from fail_open import expected


def config_dir(environ: Mapping[str, str] | None = None) -> str:
    env = os.environ if environ is None else environ
    configured = env.get("CLAUDE_CONFIG_DIR")
    if configured:
        return configured
    home = env.get("HOME")
    return os.path.join(os.path.expanduser("~") if home is None else home, ".claude")


def seat_config_jsons(seat: str, home: str | None = None) -> list[str]:
    # workflow-core#7717
    home = os.path.expanduser("~") if home is None else home
    fallback = os.path.join(home, ".claude")
    if os.path.realpath(seat) != os.path.realpath(fallback):
        return [os.path.join(seat, ".claude.json")]
    return [os.path.join(home, ".claude.json"), os.path.join(fallback, ".claude.json")]


def seat_config_jsons_newest_first(seat: str, home: str | None = None) -> list[str]:
    def mtime(f):
        try:
            return os.stat(f).st_mtime_ns
        except FileNotFoundError as error:
            expected(error, f"{f} unwritten: its launch mode never ran")
            return -1

    return sorted(seat_config_jsons(seat, home), key=mtime, reverse=True)
