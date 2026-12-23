import os
import resource
import select
import subprocess
import sys
import time
from pathlib import Path

TICK = os.sysconf("SC_CLK_TCK")
LOOK_EVERY_S = 0.005


def helpers(of):
    stats, found = {}, {of}
    for at in Path("/proc").glob("[0-9]*/stat"):
        try:
            fields = at.read_text().rpartition(")")[2].split()
        except OSError:
            continue
        stats[int(at.parent.name)] = fields
    while new := {p for p, f in stats.items() if int(f[1]) in found and p not in found}:
        found |= new
    return {p: stats[p] for p in found if p in stats and p != of}


def memory_mb(pid, file, field):
    try:
        text = Path(f"/proc/{pid}/{file}").read_text()
    except OSError:
        return 0.0
    kb = [line.split()[1] for line in text.splitlines() if line.startswith(field)]
    return int(kb[0]) / 1024 if kb else 0.0


def program(pid):
    try:
        return os.readlink(f"/proc/{pid}/exe")
    except OSError:
        return None


def held_mb(pid, counts):
    own = memory_mb(pid, "status", "VmHWM:")
    others = [p for p in helpers(pid) if counts(p)]
    if not others:
        return own
    shares = (memory_mb(p, "smaps_rollup", "Pss:") for p in (pid, *others))
    return max(own, sum(shares))


def cpu_s():
    ended = resource.getrusage(resource.RUSAGE_CHILDREN)
    live = sum(sum(int(t) for t in f[11:15]) for f in helpers(os.getpid()).values())
    return time.process_time() + ended.ru_utime + ended.ru_stime + live / TICK


def peak_mb(call):
    watcher = subprocess.Popen(
        [sys.executable, __file__, str(os.getpid())],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    )
    watcher.stdout.readline()
    given = call()
    return given, float(watcher.communicate()[0])


def watch(pid):
    print("watching", flush=True)
    peak = 0.0
    while True:
        peak = max(peak, held_mb(pid, lambda p: p != os.getpid()))
        if select.select([sys.stdin], [], [], LOOK_EVERY_S)[0]:
            break
    print(peak)


if __name__ == "__main__":
    watch(int(sys.argv[1]))
