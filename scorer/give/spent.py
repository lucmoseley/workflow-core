import os
import resource
import time
from pathlib import Path

TICK = os.sysconf("SC_CLK_TCK")


def helpers():
    stats, found = {}, {os.getpid()}
    for at in Path("/proc").glob("[0-9]*/stat"):
        try:
            fields = at.read_text().rpartition(")")[2].split()
        except OSError:
            continue
        stats[int(at.parent.name)] = fields
    while new := {p for p, f in stats.items() if int(f[1]) in found and p not in found}:
        found |= new
    return {p: stats[p] for p in found if p != os.getpid()}


def highest_mb(pid):
    try:
        text = Path(f"/proc/{pid}/status").read_text()
    except OSError:
        return 0.0
    kb = [line.split()[1] for line in text.splitlines() if line.startswith("VmHWM:")]
    return int(kb[0]) / 1024 if kb else 0.0


def cpu_s():
    ended = resource.getrusage(resource.RUSAGE_CHILDREN)
    live = sum(sum(int(t) for t in f[11:15]) for f in helpers().values()) / TICK
    return time.process_time() + ended.ru_utime + ended.ru_stime + live


def peak_mb():
    own = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    ended = resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
    return (own + ended) / 1024 + sum(highest_mb(p) for p in helpers())
