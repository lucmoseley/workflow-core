"""Names that a script in the tree reads from the picker's modules and that are no longer there."""

import ast
import importlib
import json
import os
import sys
from pathlib import Path

os.chdir(sys.argv[1])
sys.path.insert(0, f"{sys.argv[1]}/scripts")
MODULES = ("picker", "suspect_model", "tie_screen")

gone = set()
for script in sorted(Path("scripts").glob("*.py")):
    tree = ast.parse(script.read_text(encoding="utf-8"))
    known = {}
    for at in ast.walk(tree):
        if isinstance(at, ast.Import):
            known |= {a.asname or a.name: a.name for a in at.names if a.name in MODULES}
        if isinstance(at, ast.ImportFrom) and at.module in MODULES:
            there = dir(importlib.import_module(at.module))
            gone |= {
                f"{at.module}.{a.name}, read by {script.name}"
                for a in at.names
                if a.name not in (*there, "*")
            }
    for at in ast.walk(tree):
        if (
            isinstance(at, ast.Attribute)
            and isinstance(at.value, ast.Name)
            and at.value.id in known
        ):
            module = known[at.value.id]
            if not hasattr(importlib.import_module(module), at.attr):
                gone.add(f"{module}.{at.attr}, read by {script.name}")
print(json.dumps(sorted(gone)))
