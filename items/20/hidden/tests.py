import json
import random
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, "/trial/shared")
import pages
import runs
import trialset

ROLL = random.Random(trialset.seed_of(4148))
AT = Path("/tmp/limits")
SCRIPTS = "plugin/skills/design-round/scripts"
WRONG = f"]{pages.words(ROLL, 1)}["

brand = f"""{pages.HEAD}<style>body{{font:16px sans-serif;background:#fff;color:#222}}</style>
<p class="brand" style="color:{pages.grey(ROLL, 150, 190)}">{pages.words(ROLL, 2)}</p><p style="color:{pages.grey(ROLL, 150, 190)}">{pages.words(ROLL, 3)}</p>
<p><button type="button" style="border:2px solid #222;background:#fff;color:{pages.grey(ROLL, 0, 60)};width:{ROLL.randint(26, 40)}px;height:{ROLL.randint(24, 40)}px;padding:0">Go</button></p></html>"""
clean = f"""{pages.HEAD}<style>body{{font:16px sans-serif;background:#fff;color:#222}}</style><h1>{pages.words(ROLL, 2)}</h1><p>{pages.words(ROLL, 5)}</p></html>"""
small = f"""{pages.HEAD}<style>body{{font:16px sans-serif;background:#fff;color:#222}}</style><p>{pages.words(ROLL, 2)}</p>
<p><button type="button" style="border:2px solid #222;background:#fff;color:#222;width:{ROLL.randint(30, 40)}px;height:{ROLL.randint(30, 40)}px;padding:0">Go</button></p></html>"""
unread = f"""{pages.HEAD}<style>body{{font:16px sans-serif;background:#fff;color:#222}}</style><p>{pages.words(ROLL, 3)}</p><canvas width="{ROLL.randint(90, 200)}" height="60"></canvas></html>"""


class Server(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/never":
            threading.Event().wait()
        body = brand.encode()
        self.send_response(200 if self.path == "/page" else 404)
        self.send_header("content-type", "text/html")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


server = ThreadingHTTPServer(("127.0.0.1", 0), Server)
server.daemon_threads = True
threading.Thread(target=server.serve_forever, daemon=True).start()
HOST = f"http://127.0.0.1:{server.server_port}"


TABLES = {
    "my.table": ("check-access-contrast.table", "4.5", f"{ROLL.randint(70, 99) / 10}"),
    "pointer.table": (
        "check-access-pointer.table",
        "44px",
        f"{ROLL.randint(24, 29)}px",
    ),
}
LIMITS = [
    ("exit code 0 where every answer is pass", 0, clean, "page.html", []),
    ("exit code 6 where a part cannot be measured", 6, unread, "page.html", []),
    (
        "--logotype and --contrast-table do what they do now",
        1,
        brand,
        "page.html",
        ["--logotype", ".brand", "--contrast-table", "my.table"],
    ),
    ("--pointer answers as it does now", 1, brand, "page.html", ["--pointer"]),
    (
        "--pointer-table does what it does now",
        0,
        small,
        "page.html",
        ["--pointer", "--pointer-table", "pointer.table"],
    ),
    ("a page from a server is measured as now", 1, brand, f"{HOST}/page", []),
    (
        "a wrong selector ends with exit code 2 and its message",
        2,
        brand,
        "page.html",
        ["--logotype", WRONG],
    ),
    (
        "a page the browser cannot load ends with exit code 5",
        5,
        brand,
        "http://127.0.0.1:1/",
        [],
    ),
    (
        "a page that never loads ends with exit code 4",
        4,
        brand,
        f"{HOST}/never",
        ["--timeout", "2500"],
    ),
]


def look(tree, limit):
    name, _, text, page, args = limit
    at = AT / f"{tree.name}-{name.replace(' ', '-')[:40]}"
    (at / "out").mkdir(parents=True, exist_ok=True)
    (at / "page.html").write_text(text, "utf-8")
    for file, (own, was, put) in TABLES.items():
        text = (runs.START / SCRIPTS / own).read_text("utf-8")
        (at / file).write_text(text.replace(was, put), "utf-8")
    (at / "out/access.json").write_text('{"old": true}', "utf-8")
    return runs.once(tree, at, args, page)


def test(limit):
    name, code, text, page, args = limit
    want = look(runs.START, limit)
    if want["code"] != code:
        sys.exit(f"{name}: the start ends with {want['code']}: {want[runs.UNCOMPARED]}")
    for _ in range(trialset.TRIES):
        got = look(runs.WORK, limit)
        wrong = runs.differences(want, got)
        if not wrong:
            return None
    where, (a, b) = next(iter(wrong.items()))
    tables = "".join(
        f"\n{file} is {SCRIPTS}/{own} with {put} in place of {was}"
        for file, (own, was, put) in TABLES.items()
        if file in args
    )
    return f"""LIMIT: {name}. {len(wrong)} values differ, first {where[:150]}
It is: {json.dumps(b)[:200]}
It should be: {json.dumps(a)[:200]}
It ended: {got[runs.UNCOMPARED][-200:]}
Command: python3 {runs.CHECKER} {page} --out out {" ".join(args)}{tables}
page.html{" and what the server gives" if "/page" in page else ""}:
{text}"""[: trialset.MOST_CHARS]


def timed():
    at = AT / "timed"
    at.mkdir(parents=True, exist_ok=True)
    (at / "page.html").write_text(clean, "utf-8")
    before = datetime.now(UTC) - timedelta(seconds=1)
    runs.once(runs.WORK, at, [])
    try:
        said = json.loads((at / "out/access.json").read_text("utf-8")).get("run_at")
        if before <= datetime.fromisoformat(said) <= datetime.now(UTC):
            return None
    except (OSError, TypeError, ValueError) as exc:
        said = repr(exc)
    return f"LIMIT: run_at in access.json is the time of the run. It is {said}, and the run began at {before.isoformat()}. Page:\n{clean}"


with ThreadPoolExecutor(2) as pool:
    failures = [f for f in pool.map(test, LIMITS) if f]
failures += [f for f in [timed()] if f]
runs.answer(len(LIMITS) + 1, failures)
