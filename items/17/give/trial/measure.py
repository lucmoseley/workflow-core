import json
import os
import random
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
TIMES = int(os.environ.get("TRIAL_RUNS", 3))
SEED = int(os.environ.get("TRIAL_SEED") or random.SystemRandom().randrange(2**31))


def dispatch(run):
    with tempfile.TemporaryFile() as said:
        child = subprocess.Popen(
            run["argv"],
            cwd=run["cwd"],
            env=run["env"],
            stdin=subprocess.DEVNULL,
            stdout=said,
            stderr=said,
        )
        _, status, used = os.wait4(child.pid, 0)
        child.returncode = os.waitstatus_to_exitcode(status)
        log = Path(run["root"]) / "log"
        launched = len(list(log.glob("launch-*")))
        if (
            child.returncode
            or launched != run["launches"]
            or (log / "reached").exists()
        ):
            said.seek(0)
            sys.exit(
                f"the dispatch ended {child.returncode} after {launched} launches, "
                f"not 0 after {run['launches']}:\n{said.read().decode(errors='replace')[-3000:]}"
            )
    return used.ru_utime + used.ru_stime


def one_round():
    to = tempfile.mkdtemp(prefix="dispatches-")
    try:
        built = subprocess.run(
            ["node", str(HERE / "build.mjs"), to, str(SEED)],
            env={**os.environ, "NODE_DISABLE_COMPILE_CACHE": "1"},
            capture_output=True,
            text=True,
        )
        if built.returncode:
            sys.exit(built.stderr[-3000:])
        return [(run["launches"], dispatch(run)) for run in json.loads(built.stdout)]
    finally:
        shutil.rmtree(to, ignore_errors=True)


print(f"seed {SEED}", flush=True)
rounds = [one_round() for _ in range(TIMES)]
least = [(runs[0][0], min(cpu for _, cpu in runs)) for runs in zip(*rounds, strict=True)]
for launches, cpu in least:
    print(f"a set that launches {launches}: {cpu:.3f} CPU s")
print(f"FIGURE {sum(cpu for _, cpu in least) / len(least):.3f} CPU s")
