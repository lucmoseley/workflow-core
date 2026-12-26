import ast
import inspect
import pickle
import sys
from pathlib import Path

sys.path.insert(0, f"{sys.argv[1]}/scripts")
import suspect_model as sm

CLASSES = {"Model": sm.Model, "Data": sm.Data, "Sampler": sm.Sampler}


def takes(x):
    try:
        given = inspect.signature(x).parameters.values()
    except (TypeError, ValueError):
        return None
    return [(p.name, p.kind.name, p.default is p.empty) for p in given]


def reads(tree):
    aliases = {
        a.asname or a.name
        for at in ast.walk(tree)
        if isinstance(at, ast.Import)
        for a in at.names
        if a.name == "suspect_model"
    }
    for at in ast.walk(tree):
        if isinstance(at, ast.ImportFrom) and at.module == "suspect_model":
            yield from (("suspect_model", a.name) for a in at.names)
        if isinstance(at, ast.Attribute):
            if isinstance(at.value, ast.Name) and at.value.id in aliases:
                yield "suspect_model", at.attr
            for name, owner in CLASSES.items():
                if at.attr in vars(owner):
                    yield name, at.attr


owners, read = {"suspect_model": sm, **CLASSES}, {}
for script in sorted([*Path("scripts").glob("*.py"), *Path("tests").glob("*.py")]):
    if script.name != "suspect_model.py":
        for owner, name in reads(ast.parse(script.read_text(encoding="utf-8"))):
            if not name.startswith("_"):
                read.setdefault(f"{owner}.{name}", str(script))
holds = {
    f"{owner}.{name}": takes(x) if callable(x) else None
    for owner, at in owners.items()
    for name, x in inspect.getmembers(at)
}
Path(sys.argv[3]).write_bytes(pickle.dumps({"holds": holds, "read": read}))
