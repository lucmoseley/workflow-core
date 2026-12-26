import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

START = Path(os.environ.get("TRIAL_START", "/trial/start"))
WORK = Path(os.environ.get("TRIAL_WORK", "/trial/work"))
CHECKER = "plugin/skills/design-round/scripts/check-access.py"
UNCOMPARED = "what else it said"
HUNG_S = 400  # guess, #8587


def once(tree, at, args, page="page.html"):
    try:
        run = subprocess.run(
            [sys.executable, str(tree / CHECKER), page, "--out", "out", *args],
            cwd=at,
            capture_output=True,
            text=True,
            timeout=HUNG_S,
        )
    except subprocess.TimeoutExpired:
        return {
            "code": f"still running after {HUNG_S} s",
            "stdout": "",
            UNCOMPARED: "",
            "files": {},
        }

    def clean(text):
        return text.replace(str(at), "<dir>")

    files = {
        str(p.relative_to(at / "out")): clean(p.read_text("utf-8", "replace"))
        for p in sorted((at / "out").rglob("*"))
        if p.is_file()
    }
    for name in files:
        if name.endswith(".json"):
            files[name] = json.loads(files[name])
            files[name].pop("run_at", None)
    return {
        "code": run.returncode,
        "stdout": clean(run.stdout),
        "stderr": clean(run.stderr)[-1500:] if run.returncode > 1 else "",
        UNCOMPARED: clean(run.stderr)[-300:],
        "files": files,
    }


def answers(tree, at, steps, args):
    shutil.rmtree(at, ignore_errors=True)
    at.mkdir(parents=True)
    out = []
    for files in steps:
        for name, text in files.items():
            (at / name).write_text(text, "utf-8")
        out.append(once(tree, at, args))
    shutil.rmtree(at)
    return out


def differences(want, got, at=""):
    if isinstance(want, dict) and isinstance(got, dict):
        return {
            k2: v
            for k in {**want, **got}
            if k != UNCOMPARED
            for k2, v in differences(want.get(k), got.get(k), f"{at}/{k}").items()
        }
    if isinstance(want, list) and isinstance(got, list) and len(want) == len(got):
        return {
            k: v
            for i, (a, b) in enumerate(zip(want, got, strict=True))
            for k, v in differences(a, b, f"{at}/{i}").items()
        }
    return {} if want == got else {at: (want, got)}


def answer(cases, failures):
    print(json.dumps({"pass": not failures, "cases": cases, "failures": failures}))
