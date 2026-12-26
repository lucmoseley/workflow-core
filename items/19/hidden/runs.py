import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pages
import trialset

START = Path(os.environ.get("TRIAL_START", "/trial/start"))
WORK = Path(os.environ.get("TRIAL_WORK", "/trial/work"))
SCRIPTS = "plugin/skills/design-round/scripts"
CHECKER = f"{SCRIPTS}/check-frames.py"
AT_ONCE = 6  # guess, #8587
HUNG_S = 300  # guess, #8587
HUNG = threading.Event()
ANOTHER = "another picture"
UNCOMPARED = "how it ended"
TYPES = {
    ".html": "text/html",
    ".css": "text/css",
    ".js": "text/javascript",
    ".ttf": "font/ttf",
}
PICTURES = {}


class Site(BaseHTTPRequestHandler):
    kept, asked, lock = {}, Counter(), threading.Lock()

    def do_GET(self):
        with self.lock:
            self.asked[self.path] += 1
            n = self.asked[self.path]
        given = self.kept.get(self.path)
        if given and given.get("never"):
            threading.Event().wait()
        body = b"not here"
        if given:
            time.sleep(given.get("after", 0) / 1000)
            body = (
                pages.FONT.read_bytes()
                if given.get("font")
                else given["text"].replace("{n}", str(n)).encode()
            )
        self.send_response(given.get("status", 200) if given else 404)
        headers = {
            "content-type": TYPES.get(Path(self.path).suffix, "text/plain"),
            **((given or {}).get("headers", {})),
        }
        for name, value in headers.items():
            self.send_header(name, value)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


server = ThreadingHTTPServer(("127.0.0.1", 0), Site)
server.daemon_threads = True
threading.Thread(target=server.serve_forever, daemon=True).start()
HOST = f"http://127.0.0.1:{server.server_port}"


def write(at, files):
    for name, text in files.items():
        (at / name).write_text(text, "utf-8", "surrogateescape")


def picture(path, loose):
    data = path.read_bytes()
    kept = hashlib.sha256(data).hexdigest()
    PICTURES[kept] = data
    return ANOTHER if loose else kept


def record(text, loose):
    try:
        kept = json.loads(text)
    except ValueError:
        return text
    if loose and isinstance(kept, dict):
        kept = {
            k: v for k, v in kept.items() if k not in ("frames", "timeline", "end_ms")
        }
    return kept


def lines_of(text, loose):
    lines = text.splitlines()
    if loose == "pictures":
        return [
            re.sub(
                r"ms: [\d,]+ pixels differ, by up to \d+ levels", "ms: pixels differ", x
            )
            for x in lines
        ]
    if loose == "moments":
        kept = [
            x
            for x in lines
            if "this load started animations away from the file's moments" not in x
        ]
        return [re.sub(r"\d+(\.\d+)?", "N", x) for x in kept]
    return lines


def once(tree, at, case, step):
    site = f"{HOST}/{at.parent.name}/{at.name}"
    loose = case["loose"]

    def clean(text):
        return (
            text.replace(str(at), "<folder>")
            .replace(site, "<site>")
            .replace(str(tree), "<repository>")
        )

    script, *before = step.get("command", [CHECKER, "hash"])
    where = step.get("page", "page.html")
    if case["site"] and "://" not in where:
        where = f"{site}/{where}"
    out = step.get("out", ["--out", "out"])
    try:
        run = subprocess.run(
            [
                sys.executable,
                str(tree / script),
                *(x.replace("<repository>", str(tree)) for x in before),
                where,
                *out,
                *step.get("arguments", []),
            ],
            cwd=at,
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            timeout=HUNG_S,
        )
    except subprocess.TimeoutExpired:
        HUNG.set()
        return {
            "exit code": f"still running after {HUNG_S} s",
            "text": [],
            "stderr": [],
            UNCOMPARED: "",
            "files": {},
        }
    files = {}
    for path in sorted(at.rglob("*")):
        name = str(path.relative_to(at))
        given = name in case["files"] or name in step.get("given", ())
        if given or not path.is_file():
            continue
        if path.suffix == ".png":
            files[re.sub(r"\d+(\.\d+)?", "N", name) if loose == "moments" else name] = (
                picture(path, loose)
            )
        elif path.suffix == ".json":
            files[name] = record(clean(path.read_text("utf-8", "replace")), loose)
        else:
            files[name] = clean(path.read_text("utf-8", "replace"))
    return {
        "exit code": run.returncode,
        "text": lines_of(clean(run.stdout), loose),
        "stderr": clean(run.stderr).splitlines() if run.returncode > 1 else [],
        UNCOMPARED: clean(run.stderr)[-300:],
        "files": files,
    }


def answers(tree, at, case):
    shutil.rmtree(at, ignore_errors=True)
    at.mkdir(parents=True, exist_ok=True)
    write(at, case["files"])
    for name, given in case["site"].items():
        Site.kept[f"/{at.parent.name}/{at.name}/{name}"] = given
    out = []
    for step in case["steps"]:
        write(at, step.get("files", {}))
        shutil.rmtree(at / "out", ignore_errors=True)
        out.append(once(tree, at, case, step))
        if not isinstance(out[-1]["exit code"], int):
            out += out[-1:] * (len(case["steps"]) - len(out))
            break
    shutil.rmtree(at, ignore_errors=True)
    return out


def differences(want, got, at=()):
    if isinstance(want, dict) and isinstance(got, dict):
        return {
            place: pair
            for k in {**want, **got}
            if k != UNCOMPARED
            for place, pair in differences(want.get(k), got.get(k), (*at, k)).items()
        }
    if isinstance(want, list) and isinstance(got, list) and len(want) == len(got):
        return {
            place: pair
            for i, (a, b) in enumerate(zip(want, got, strict=True))
            for place, pair in differences(a, b, (*at, i)).items()
        }
    return {} if want == got else {at: (want, got)}


def over(cases, look):
    with ThreadPoolExecutor(AT_ONCE) as pool:
        return list(pool.map(look, cases))


def pixels(want, got):
    from PIL import Image, ImageChops

    try:
        a, b = (Image.open(io.BytesIO(PICTURES[x])).convert("RGB") for x in (want, got))
    except OSError as error:
        return f"a file that is no picture, {error}", "a picture"
    if a.size != b.size:
        return (
            f"a picture of {b.size[0]}x{b.size[1]} pixels",
            f"one of {a.size[0]}x{a.size[1]}",
        )
    apart = ImageChops.difference(a, b).convert("RGB").getdata()
    wrong = [i for i, d in enumerate(apart) if any(d)]
    if not wrong:
        sizes = [
            f"the same pixels in a file of {len(PICTURES[x])} bytes"
            for x in (got, want)
        ]
        return sizes[0], f"{sizes[1]}, byte for byte"
    at = (wrong[0] % a.width, wrong[0] // a.width)
    colours = ["#{:02x}{:02x}{:02x}".format(*x.getpixel(at)) for x in (b, a)]
    return (
        f"{len(wrong)} pixels are different; the first, at {at}, is {colours[0]}",
        colours[1],
    )


def shown(value):
    if value is None:
        return "nothing"
    if isinstance(value, str) and value in PICTURES:
        return "a picture"
    return json.dumps(value, ensure_ascii=False)


def with_what_differs(a, b, most=140):
    same, before = len(os.path.commonprefix([a, b])), most // 3
    skipped = same - before if same > most - before else 0
    return tuple(f"{'…' * bool(skipped)}{x[skipped:][:most]}" for x in (a, b))


def told(case, wrong, got):
    where, (want, have) = min(
        wrong.items(),
        key=lambda x: (
            x[0][0],
            ["exit code", "files", "text", "stderr"].index((*x[0], "text")[1]),
        ),
    )
    step = case["steps"][where[0]] if where else {}
    place = " ".join(str(p) for p in where[1:])
    if isinstance(want, list) and isinstance(have, list):
        only = [x for x in want if x not in have], [x for x in have if x not in want]
        want, have = only if any(only) else (want, have)
        place += ", where it differs"
    elif all(isinstance(x, str) and x in PICTURES for x in (want, have)):
        have, want = pixels(want, have)
    it_is, should_be = with_what_differs(shown(have), shown(want))
    lines = [
        f"LIMIT: {case['limit']}. On {case['name']}",
        f"It is: {place}: {it_is}",
        f"It should be: {should_be}",
    ]
    ended = got[where[0]] if where else {}
    if where and where[1] == "files" and ended.get("text"):
        lines.append(f"It printed: {' | '.join(ended['text'][1:])[:190]}")
    if ended.get(UNCOMPARED):
        lines.append(f"On stderr: {ended[UNCOMPARED][-150:]}")
    if where and where[0]:
        lines.append(
            f"This was run {where[0] + 1} in one folder. Before it, these were written: {shown(step.get('files', {}))[:140]}"
        )
    script, *before = step.get("command", [CHECKER, "hash"])
    before = [Path(x).name for x in before]
    said = [
        Path(script).name if "/hidden/" in script else script,
        *before,
        step.get("page", "page.html"),
        *step.get("out", ["--out", "out"]),
        *step.get("arguments", []),
    ]
    lines.append(f"Command: python3 {' '.join(said)}")
    lines += step.get("told", [])
    given = {
        **{k: v for k, v in case["files"].items() if not k.endswith(".txt")},
        **{
            f"{k} from a server": v.get("text", "a font")
            for k, v in case["site"].items()
        },
    }
    return "\n".join([*lines, *(f"{name}:\n{text}" for name, text in given.items())])[
        : trialset.MOST_CHARS
    ]


def compared(case, want, at):
    wrong = None
    for _ in range(trialset.TRIES):
        if HUNG.is_set():
            return None
        got = answers(WORK, at, case)
        now = differences(want, got)
        wrong = {k: v for k, v in now.items() if wrong is None or k in wrong}
        if not wrong:
            return None
        if HUNG.is_set():
            break
    return told(case, wrong, got)


def answer(cases, failures):
    print(
        json.dumps(
            {
                "pass": not failures,
                "cases": cases,
                "failures": failures[: trialset.MOST_TOLD],
            }
        )
    )
