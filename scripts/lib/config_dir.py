import os
from collections.abc import Mapping


def config_dir(environ: Mapping[str, str] | None = None) -> str:
    env = os.environ if environ is None else environ
    configured = env.get("CLAUDE_CONFIG_DIR")
    if configured:
        return configured
    home = env.get("HOME")
    return os.path.join(os.path.expanduser("~") if home is None else home, ".claude")
