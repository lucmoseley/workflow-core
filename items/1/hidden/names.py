import ast
import importlib
import json
import os
import sys
from pathlib import Path

os.chdir(sys.argv[1])
sys.path[0:1] = [f"{sys.argv[1]}/scripts"]
SCORED_BY = ("information", "outcomes", "suspect_model", "tie_screen")


def reads(tree):
    known = {}
    for at in ast.walk(tree):
        if isinstance(at, ast.Import):
            known |= {a.asname or a.name: a.name for a in at.names}
        if isinstance(at, ast.ImportFrom):
            yield from ((at.module, a.name) for a in at.names if a.name != "*")
    for at in ast.walk(tree):
        if isinstance(at, ast.Attribute) and isinstance(at.value, ast.Name):
            yield known.get(at.value.id), at.attr


gone = set()
for script in sorted(Path("scripts").glob("*.py")):
    for module, name in reads(ast.parse(script.read_text(encoding="utf-8"))):
        if module in SCORED_BY and not hasattr(importlib.import_module(module), name):
            gone.add(f"{module}.{name}, read by scripts/{script.name}")
print(json.dumps(sorted(gone)))
