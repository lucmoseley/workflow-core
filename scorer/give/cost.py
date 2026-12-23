"""Runs a command several times and prints what it cost: python3 trial/cost.py [--runs N] [--memory] [--stdin FILE] -- command ...

CPU is user plus system time of the command and every process it waits for; the lowest run counts.
Peak memory is the largest single process of the command; the highest run counts.
"""

import argparse
import os
import resource
import subprocess
import sys

p = argparse.ArgumentParser()
p.add_argument("--runs", type=int, default=3)
p.add_argument("--memory", action="store_true")
p.add_argument("--stdin")
p.add_argument("command", nargs=argparse.REMAINDER)
a = p.parse_args()
runs = int(os.environ.get("TRIAL_RUNS", a.runs))
command = a.command[1:] if a.command[:1] == ["--"] else a.command


def one():
    pid = os.fork()
    if pid == 0:
        with open(a.stdin or os.devnull) as given:
            code = subprocess.run(
                command, stdin=given, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE
            )
        if code.returncode not in (0, 1, 2):
            sys.stderr.write(code.stderr.decode(errors="replace")[-2000:])
            os._exit(1)
        used = resource.getrusage(resource.RUSAGE_CHILDREN)
        print(
            f"cpu {used.ru_utime + used.ru_stime:.3f} s, peak {used.ru_maxrss / 1024:.0f} MB",
            flush=True,
        )
        os.write(
            out, f"{used.ru_utime + used.ru_stime} {used.ru_maxrss / 1024}".encode()
        )
        os._exit(0)
    if os.waitpid(pid, 0)[1]:
        sys.exit("the command crashed")
    return [float(x) for x in os.read(back, 200).split()]


back, out = os.pipe()
runs = [one() for _ in range(runs)]
if a.memory:
    print(f"FIGURE {max(m for _, m in runs):.1f} MB")
else:
    print(f"FIGURE {min(c for c, _ in runs):.3f} CPU s")
