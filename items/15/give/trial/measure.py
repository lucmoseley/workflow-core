import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PRELOAD = HERE.parent / "scripts/lib/read-audit-preload.js"
RUNS = int(os.environ.get("TRIAL_RUNS", 3))
seed = int(os.environ.get("TRIAL_SEED", int.from_bytes(os.urandom(4), "big")))
print(f"seed {seed}", flush=True)


def cpu_ms(world, plan, audited):
    log = world / "log"
    shutil.rmtree(log, ignore_errors=True)
    log.mkdir()
    env = dict(plan["env"])
    if audited:
        env |= {
            "WFC_READ_AUDIT": str(log),
            "WFC_READ_AUDIT_ROOT": plan["root"],
            "NODE_OPTIONS": f'--import="{PRELOAD.as_uri()}"',
        }
    command = ["node", str(HERE / "spawns.mjs"), str(world / "plan.json")]
    child = subprocess.Popen(command, env=env, cwd=world, stdin=subprocess.DEVNULL)
    _, status, used = os.wait4(child.pid, 0)
    child.returncode = os.waitstatus_to_exitcode(status)
    if child.returncode:
        sys.exit("the measured process failed")
    if audited:
        logged = [
            json.loads(line)
            for at in log.glob("*.jsonl")
            for line in at.read_text().splitlines()
        ]
        children = sum(e["k"] == "child" for e in logged)
        if children < len(plan["spawns"]) * 0.9 or any(e["k"] == "fault" for e in logged):
            sys.exit(f"the audit logged {children} children, or a fault")
    return (used.ru_utime + used.ru_stime) * 1000


with tempfile.TemporaryDirectory(prefix="spawns-") as made:
    world = Path(made).resolve()
    subprocess.run(["node", str(HERE / "world.mjs"), str(world), str(seed)], check=True)
    plan = json.loads((world / "plan.json").read_text())
    count = len(plan["spawns"])
    pairs = [
        [cpu_ms(world, plan, audited) / count for audited in (True, False)]
        for _ in range(RUNS)
    ]
for watched, plain in pairs:
    print(f"a spawn: {watched:.2f} ms audited, {plain:.2f} ms not", flush=True)
print(f"FIGURE {min(a for a, _ in pairs) - min(p for _, p in pairs):.2f} CPU ms a spawn")
