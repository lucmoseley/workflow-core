import argparse
import os
import sys
import tempfile
import time
from pathlib import Path

CHECKER = Path(__file__).resolve().parent.parent / (
    "plugin/skills/design-round/scripts/check-access.py"
)


def highest_mb(pid):
    text = Path(f"/proc/{pid}/status").read_text()
    kb = [line.split()[1] for line in text.splitlines() if line.startswith("VmHWM:")]
    return int(kb[0]) / 1024 if kb else 0.0


def page(sections):
    part = """<section style="background:{ground}"><h2>Room {i}</h2>
<p>Two beds, one desk and a window on the river side, let by the week from May.</p>
<p><label>Nights <input type="text" value="{i}"></label> <button>Book room {i}</button>
<a href="#r{i}">See the plan of room {i}</a></p></section>"""
    grounds = ("#ffffff", "#f3efe6", "#e4eef2", "linear-gradient(#ffffff, #dfe8ec)")
    return f"""<!doctype html><html lang="en"><meta charset="utf-8"><title>Rooms</title>
<meta name="viewport" content="width=device-width">
<style>body{{margin:0;font:17px/1.5 sans-serif;color:#22303a}}
section{{box-sizing:border-box;height:300px;padding:32px}}
input{{border:1px solid #566570;padding:12px}} button{{background:#0b4f6c;color:#fff;border:0;padding:14px}}
a{{color:#0b4f6c}} :focus-visible{{outline:3px solid #a33b00;outline-offset:2px}}</style>
<main><h1 style="margin:0">Rooms</h1>
{"".join(part.format(i=i + 1, ground=grounds[i % 4]) for i in range(sections))}</main></html>"""


p = argparse.ArgumentParser()
p.add_argument("--sections", type=int, default=70)
sections = p.parse_args().sections
with tempfile.TemporaryDirectory() as tmp:
    at = Path(tmp) / "page.html"
    at.write_text(page(sections), encoding="utf-8")
    said = os.open(Path(tmp) / "said.txt", os.O_CREAT | os.O_WRONLY)
    child = os.posix_spawn(
        sys.executable,
        [sys.executable, str(CHECKER), str(at), "--out", str(Path(tmp) / "out")],
        os.environ,
        file_actions=[(os.POSIX_SPAWN_DUP2, said, 1), (os.POSIX_SPAWN_DUP2, said, 2)],
    )
    peak = 0.0
    while True:
        peak = max(peak, highest_mb(child))
        if os.waitpid(child, os.WNOHANG)[0]:
            break
        time.sleep(0.005)
    if not (Path(tmp) / "out" / "access.json").exists():
        sys.exit((Path(tmp) / "said.txt").read_text()[-3000:])
print(f"FIGURE {peak:.1f} MB")
