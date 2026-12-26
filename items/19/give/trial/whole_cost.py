import ctypes
import os
import signal
import subprocess
import time
from pathlib import Path

PR_SET_CHILD_SUBREAPER = 36
LEFT_ALONE_S = 10  # guess, #8587


def left_running():
    at = Path(f"/proc/self/task/{os.getpid()}/children")
    return [int(p) for p in at.read_text().split()]


def run(command, **options):
    ctypes.CDLL(None).prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0)
    child = subprocess.Popen(
        command, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, **options
    )
    said = child.stderr.read().decode(errors="replace")
    code, used, until = None, 0.0, time.monotonic() + LEFT_ALONE_S
    while True:
        try:
            pid, status, spent = os.wait4(-1, os.WNOHANG)
        except ChildProcessError:
            return said, code, used
        if pid:
            used += spent.ru_utime + spent.ru_stime
            if pid == child.pid:
                code = child.returncode = os.waitstatus_to_exitcode(status)
                until = time.monotonic() + LEFT_ALONE_S
            continue
        if code is not None and time.monotonic() > until:
            for p in left_running():
                os.kill(p, signal.SIGKILL)
        time.sleep(0.01)
