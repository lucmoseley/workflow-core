import os
from collections.abc import Mapping


def refill_path(name: str, environ: Mapping[str, str] | None = None) -> str:
    env = os.environ if environ is None else environ
    store = env.get("WFC_REFILL_DIR")
    if store:
        return os.path.join(store, name)
    home = env.get("HOME") or ""
    if not os.path.isabs(home):
        raise ValueError("HOME unset or not absolute")
    return os.path.join(home, ".claude", name)
