"""CPU seconds of rebuilding the test map after one shared file changed. python3 trial/measure.py [--runs N]

The map is built twice, so that what is kept is warm. Then a comment line is added to
scripts/lib/shell-parse.js and the next build is measured. The file is put back at the end.
"""

import argparse
import resource
import subprocess
import time
from pathlib import Path

EDITED = Path("scripts/lib/shell-parse.js")
BUILD = ["node", "scripts/generate-test-read-edges.js"]


def cost():
    before = resource.getrusage(resource.RUSAGE_CHILDREN)
    subprocess.run(BUILD, check=True, stdout=subprocess.DEVNULL)
    after = resource.getrusage(resource.RUSAGE_CHILDREN)
    return after.ru_utime + after.ru_stime - before.ru_utime - before.ru_stime


p = argparse.ArgumentParser()
p.add_argument("--runs", type=int, default=3)
runs = p.parse_args().runs
was, found = EDITED.read_bytes(), []
try:
    for _ in range(runs):
        EDITED.write_bytes(was)
        cost()
        whole = cost()
        EDITED.write_bytes(was + f"\n// {time.time_ns()}\n".encode())
        found.append(cost())
        print(
            f"nothing changed: {whole:.2f} s, one file changed: {found[-1]:.2f} s",
            flush=True,
        )
finally:
    EDITED.write_bytes(was)
    cost()
print(f"FIGURE {min(found):.3f} CPU s")
