#!/usr/bin/env python3

import argparse
import contextlib
import http.client
import importlib
import io
import logging
import mimetypes
import os
import struct
import subprocess
import sys
import unicodedata
import urllib.error
import urllib.request
import zlib
from pathlib import Path
from typing import NamedTuple

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "lib"))
from fail_open import fail_open

DEFAULT_UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"
)

INSTALL_HINT = (
    "On this machine Playwright is the Python package under miniforge,\n"
    "installed once per machine rather than per repo:\n"
    "    python3 -m pip install --only-binary :all: playwright\n"
    "    python3 -m playwright install chromium"
)

PYPDF_INSTALL_HINT = (
    "On this machine pypdf is the Python package under miniforge,\n"
    "installed once per machine rather than per repo:\n"
    "    python3 -m pip install pypdf"
)


REFUSED_HINT = (
    "Check the URL and that this machine is online; if both hold, the "
    "host refuses this route — the browser-ladder skill names the next route."
)

SHOT_TYPES = ("image/png", "image/jpeg")

# guess, #8234
SHOWN_CHARS = 120

# guess, #8768
DEFAULT_TIMEOUT_MS = 30000  # ruling:R8768-1
# guess, #8768
DEFAULT_VIEWPORT = "1280x800"  # ruling:R8768-1

PDF_LEAD = b"\xef\xbb\xbf \t\r\n\x00"

# Node runs a longer timer after 1 ms: https://nodejs.org/api/timers.html
LONGEST_WAIT_MS = 2**31 - 1


def first_line(exc):
    for line in str(exc).splitlines():
        if line.strip():
            return line.strip()
    return exc.__class__.__name__


def whole_number(text, least, most=None):
    span = f"{least} or more" if most is None else f"{least} to {most}"
    wanted = f"wants a whole number, {span} — got {text!r}"
    try:
        value = int(text)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(wanted) from exc
    if value < least or (most is not None and value > most):
        raise argparse.ArgumentTypeError(wanted)
    return value


def milliseconds_above_zero(text):
    return whole_number(text, 1, LONGEST_WAIT_MS)


def milliseconds(text):
    return whole_number(text, 0, LONGEST_WAIT_MS)


def viewport_size(text):
    try:
        width, height = (whole_number(n, 1) for n in text.lower().split("x", 1))
    except (ValueError, argparse.ArgumentTypeError):
        raise argparse.ArgumentTypeError(
            f"wants WxH, each side above 0, e.g. {DEFAULT_VIEWPORT} — got {text!r}"
        ) from None
    return {"width": width, "height": height}


def parse(argv):
    p = argparse.ArgumentParser(
        prog="browse.py",
        description="Render one URL with a real browser and print or capture it, "
        "or fetch a PDF and print its text page by page.",
        epilog="exits: 0 rendered, 2 bad arguments or an --out or --save that "
        "cannot be written, 3 Playwright, its browser or "
        "pypdf missing, 4 the page did not render in time, 5 the browser refused "
        "the page, 6 --tiles rendered but the page does not show at real size, "
        "7 `pdf` fetched something that is not a PDF, 8 `pdf` left pages unread, "
        "9 the page was printed or captured but answered an HTTP error status.",  # ruling:R8731-2
    )
    p.add_argument("mode", choices=("text", "html", "shot", "pdf"))
    p.add_argument("url")
    p.add_argument(
        "--wait",
        metavar="SELECTOR",
        help="CSS selector to wait for before capturing — the reliable signal "
        "that a fetch-rendered page has actually arrived.",
    )
    p.add_argument(
        "--settle",
        type=milliseconds,  # ruling:R8731-1
        default=0,
        metavar="MS",
        help="Extra milliseconds to wait after load. Use --wait where you can "
        "name a selector; this is the fallback when you cannot.",
    )
    p.add_argument(
        "--timeout",
        type=milliseconds_above_zero,  # ruling:R8731-1
        default=DEFAULT_TIMEOUT_MS,
        metavar="MS",
        help="Bounds each browser step, or for `pdf` each network wait; the "
        "wait for memory before the browser opens is not counted.",
    )
    p.add_argument("--ua", default=DEFAULT_UA, metavar="STRING")
    p.add_argument(
        "--out",
        metavar="PATH",
        help="Required for `shot`; for the others, where the text goes instead "
        "of stdout.",
    )
    p.add_argument(
        "--save",
        metavar="PATH",
        help="`pdf` only: also keep the fetched PDF there, for the Read tool's "
        "`pages` parameter to read any page left unread.",
    )
    shape = p.add_mutually_exclusive_group()
    shape.add_argument("--full-page", action="store_true")
    shape.add_argument(
        "--tiles",
        action="store_true",
        help="`shot` only: one PNG or JPEG per viewport height, typed by --out's "
        "extension, numbered <out>-1 onward.",
    )
    p.add_argument(
        "--viewport",
        dest="viewport_size",
        type=viewport_size,  # ruling:R8731-1
        default=DEFAULT_VIEWPORT,
        metavar="WxH",
    )
    at = p.parse_args(argv)

    if at.mode == "shot" and not at.out:
        p.error("shot needs --out PATH")
    if at.tiles and at.mode != "shot":
        p.error("--tiles is for shot only")
    if at.mode == "shot":
        first_written = tile_paths(at.out, 1)[0] if at.tiles else at.out
        if mimetypes.guess_type(first_written)[0] not in SHOT_TYPES:
            p.error(f"shot needs --out to end .png, .jpg or .jpeg — got {at.out!r}")
    if at.save and at.mode != "pdf":
        p.error("--save is for pdf only")
    return at


# #8329
LAUNCH_ARGS = ["--font-render-hinting=none"] if sys.platform == "linux" else []


class Rendered(NamedTuple):
    text: str | None = None
    paths: tuple | list = ()
    faults: tuple | list = ()
    error_status: int | None = None


SHRUNK_IMAGES_JS = """[...document.images]
  .filter((i) => i.naturalWidth && i.clientWidth < i.naturalWidth)
  .map((i) => [i.getAttribute("src"), i.clientWidth, i.naturalWidth])"""


def tile_clips(page_height, viewport):
    return [
        {
            "x": 0,
            "y": y,
            "width": viewport["width"],
            "height": min(viewport["height"], page_height - y),
        }
        for y in range(0, page_height, viewport["height"])
    ]


def tile_paths(out, count):
    path = Path(out)
    return [
        str(path.with_name(f"{path.stem}-{n}{path.suffix}"))
        for n in range(1, count + 1)
    ]


def real_size_faults(page_width, viewport_width, shrunk):
    faults = [
        f"{src} is drawn {drawn}px wide, below its own {natural}px."
        for src, drawn, natural in shrunk
    ]
    if page_width > viewport_width:
        faults.insert(
            0,
            f"the page is {page_width}px wide in a {viewport_width}px viewport, "
            "so it scrolls sideways.",
        )
    return faults


class PageTimeoutError(Exception):
    def __init__(self, reason, error_status=None):
        super().__init__(reason)
        self.error_status = error_status


class NoBrowserError(Exception):
    pass


class RefusedError(Exception):
    pass


class UnwritablePathError(Exception):
    pass


@contextlib.contextmanager
def writing(flag, path):
    try:
        yield
    except OSError as exc:
        raise UnwritablePathError(
            f"{flag} could not be written: {path}: {exc.strerror or exc}"
        ) from exc


def screenshot(page, path, **kwargs):
    with writing("--out", path):
        page.screenshot(path=path, **kwargs)


def last_error_status(statuses):
    return statuses[-1] if statuses and statuses[-1] >= 400 else None  # ruling:R8731-2


def capture(page, at):
    if at.mode == "html":
        return Rendered(page.content())
    if at.mode == "text":
        return Rendered(page.inner_text("body"))
    if not at.tiles:
        screenshot(page, at.out, full_page=at.full_page)
        return Rendered(paths=[at.out])
    page_height = page.evaluate("document.documentElement.scrollHeight")
    clips = tile_clips(page_height, at.viewport_size)
    paths = tile_paths(at.out, len(clips))
    for path, clip in zip(paths, clips, strict=True):
        screenshot(page, path, full_page=True, clip=clip)
    faults = real_size_faults(
        page.evaluate("document.documentElement.scrollWidth"),
        at.viewport_size["width"],
        page.evaluate(SHRUNK_IMAGES_JS),
    )
    return Rendered(paths=paths, faults=faults)


def render(at):
    from playwright.sync_api import Error as PlaywrightError
    from playwright.sync_api import TimeoutError as PlaywrightTimeout
    from playwright.sync_api import sync_playwright

    with sync_playwright() as play:
        try:
            browser = play.chromium.launch(args=LAUNCH_ARGS)
        except PlaywrightError as exc:
            raise NoBrowserError(first_line(exc)) from exc
        statuses = []
        try:
            context = browser.new_context(user_agent=at.ua, viewport=at.viewport_size)
            context.set_default_timeout(at.timeout)
            page = context.new_page()

            def note_status(response):
                if (
                    response.request.is_navigation_request()
                    and response.frame == page.main_frame
                ):
                    statuses.append(response.status)

            page.on("response", note_status)
            page.goto(at.url, wait_until="load")
            if at.wait:
                page.wait_for_selector(at.wait)
            if at.settle:
                page.wait_for_timeout(at.settle)
            rendered = capture(page, at)
            return rendered._replace(error_status=last_error_status(statuses))
        except PlaywrightTimeout as exc:
            raise PageTimeoutError(
                first_line(exc), last_error_status(statuses)
            ) from exc
        except PlaywrightError as exc:  # ruling:R8731-1
            raise RefusedError(first_line(exc)) from exc
        finally:
            browser.close()


ROOM_HELD = "WFC_BROWSE_ROOM_HELD"

FIND_CORE = """try {
  const { resolveCore } = require(process.argv[1]);
  process.stdout.write(resolveCore({ root: process.argv[2] }));
} catch (e) {
  process.stderr.write(e.message);
  process.exitCode = 1;
}"""


class NoLauncherError(Exception):
    pass


def find_core_launcher(scripts):
    resolver = scripts / "lib" / "resolve-core.js"
    found = subprocess.run(
        ["node", "-e", FIND_CORE, str(resolver), str(scripts.parent)],
        capture_output=True,
        text=True,
        check=False,
    )
    if found.returncode != 0:
        silent = f"the core lookup exited {found.returncode} and wrote nothing"
        raise NoLauncherError(
            first_line(found.stderr) if found.stderr.strip() else silent
        )
    sys.stderr.write(found.stderr)
    launcher = Path(found.stdout) / "scripts" / "queue-run.js"
    if not launcher.is_file():
        raise NoLauncherError(f"{launcher} is missing")
    return launcher


def find_launcher():
    scripts = Path(__file__).resolve().parent
    launcher = scripts / "queue-run.js"
    if not launcher.is_file():
        launcher = find_core_launcher(scripts)
    if "--browser" not in launcher.read_text(encoding="utf8"):
        raise NoLauncherError(f"{launcher} does not take --browser")
    return launcher


def is_cloud_session():
    # https://code.claude.com/docs/en/env-vars
    return os.environ.get("CLAUDE_CODE_REMOTE") == "true"


def rerun_when_room():
    if ROOM_HELD in os.environ or is_cloud_session():
        return
    try:
        command = ["node", str(find_launcher()), "--browser", "--"]
        os.execvpe(
            "node",
            [*command, sys.executable, *sys.orig_argv[1:]],
            {**os.environ, ROOM_HELD: "1"},
        )
    except (NoLauncherError, OSError) as exc:
        fail_open(exc, "the browser opens and no memory is held for it")


def render_when_room(at):
    importlib.import_module("playwright.sync_api")
    rerun_when_room()
    return render(at)


class NotPdfError(Exception):
    pass


class UnreadablePdfError(Exception):
    pass


class Pdf(NamedTuple):
    pages: list
    unread: list


def load_pypdf():
    import pypdf

    return pypdf


@contextlib.contextmanager
def mapped_fetch_failures():
    try:
        yield
    except TimeoutError as exc:
        raise PageTimeoutError(first_line(exc)) from exc
    except urllib.error.URLError as exc:
        if isinstance(exc.reason, TimeoutError):
            raise PageTimeoutError(first_line(exc.reason)) from exc
        raise RefusedError(first_line(exc.reason)) from exc
    except (OSError, http.client.HTTPException, ValueError) as exc:  # ruling:R8731-1
        raise RefusedError(first_line(exc)) from exc


def fetch(at):
    with mapped_fetch_failures():
        request = urllib.request.Request(at.url, headers={"User-Agent": at.ua})
        try:
            with urllib.request.urlopen(request, timeout=at.timeout / 1000) as resp:
                return resp.read(), resp.headers.get_content_type(), resp.status
        except urllib.error.HTTPError as exc:
            raise NotPdfError(
                describe(exc.read(), exc.headers.get_content_type(), exc.code)
            ) from exc


def describe(body, content_type, status):
    head = " ".join(body[: SHOWN_CHARS * 2].decode("utf8", "replace").split())
    shown = f"HTTP {status}, " if status else ""
    return f"{shown}{content_type}, {len(body)} bytes, beginning {head[:SHOWN_CHARS]!r}"


def is_pdf(body):
    return body.lstrip(PDF_LEAD).startswith(b"%PDF-")


class WarningLog(logging.Handler):
    def __init__(self):
        super().__init__(logging.WARNING)
        self.lines = []

    def emit(self, record):
        self.lines.append(record.getMessage())


def broken_pdf_errors(pypdf):
    return (
        pypdf.errors.PyPdfError,
        ValueError,
        KeyError,
        IndexError,
        TypeError,
        AttributeError,
        RecursionError,
        zlib.error,
        struct.error,
    )


def extract(body, pypdf):
    broken = broken_pdf_errors(pypdf)
    try:
        reader = pypdf.PdfReader(io.BytesIO(body))
        count = len(reader.pages)
    except broken as exc:
        raise UnreadablePdfError(first_line(exc)) from exc
    if count == 0:
        raise UnreadablePdfError("it holds no pages")
    log = logging.getLogger("pypdf")
    warnings = WarningLog()
    log.addHandler(warnings)
    log.propagate = False
    try:
        pages, unread = [], []
        for n in range(1, count + 1):
            warnings.lines.clear()
            why = None
            try:
                text = reader.pages[n - 1].extract_text() or ""
            except broken as exc:
                fail_open(exc, f"page {n} left unread")
                text, why = "", first_line(exc)
            text = unicodedata.normalize("NFKC", text)
            pages.append(text)
            if not text.strip():
                why = why or (warnings.lines[0] if warnings.lines else None)
                unread.append(f"page {n}: {why or 'no text layer, likely scanned'}")
        return Pdf(pages, unread)
    finally:
        log.removeHandler(warnings)
        log.propagate = True


def read_pdf(at, fetch, pypdf):
    body, content_type, status = fetch(at)
    if not is_pdf(body):
        raise NotPdfError(describe(body, content_type, status))
    if at.save:
        with writing("--save", at.save):
            Path(at.save).write_bytes(body)
        print(f"wrote {at.save}", file=sys.stderr)
    return extract(body, pypdf)


def page_text(pdf):
    return "\n".join(f"--- page {n} ---\n{text}" for n, text in enumerate(pdf.pages, 1))


def emit(text, out):
    if out:
        with writing("--out", out):
            Path(out).write_text(text, encoding="utf8")
        print(f"wrote {out}", file=sys.stderr)
    else:
        print(text)


def read_saved(at):
    if at.save:
        return f"Read {at.save}"
    return "Rerun with --save <path>.pdf, then read it"


def report_error_status(at, status):
    print(
        f"{at.url} answered HTTP {status}, so this may be the host's error "
        "page — the browser-ladder skill names the next route then.",
        file=sys.stderr,
    )


def main(argv, render=render, fetch=fetch, load_pypdf=load_pypdf):
    at = parse(argv)
    if at.mode == "pdf":
        return main_pdf(at, fetch, load_pypdf)
    try:
        page = render(at)
        if page.text is not None:
            emit(page.text, at.out)
    except ImportError:
        print(f"Playwright is not importable here.\n{INSTALL_HINT}", file=sys.stderr)
        return 3
    except NoBrowserError as exc:
        print(
            f"Playwright is installed but its browser is not: {exc}\n{INSTALL_HINT}",
            file=sys.stderr,
        )
        return 3
    except RefusedError as exc:
        print(
            f"the browser could not load {at.url}: {exc}\n{REFUSED_HINT}",
            file=sys.stderr,
        )
        return 5
    except PageTimeoutError as exc:
        print(
            f"timed out after {at.timeout}ms on {at.url}: {exc}\n"
            "Raise --timeout, or name the element you are waiting for with "
            "--wait SELECTOR.",
            file=sys.stderr,
        )
        if exc.error_status:
            report_error_status(at, exc.error_status)
        return 4
    except UnwritablePathError as exc:
        print(f"the page loaded but {exc}", file=sys.stderr)
        return 2

    for path in page.paths:
        print(f"wrote {path}", file=sys.stderr)
    if page.faults:
        print(
            "\n".join(page.faults) + "\nGive each image its natural width "
            "(`max-width: none`), and put anything wider than the viewport "
            "in its own `overflow-x: auto` box.",
            file=sys.stderr,
        )
    if page.error_status:
        report_error_status(at, page.error_status)
        return 9  # ruling:R8731-2
    return 6 if page.faults else 0


def main_pdf(at, fetch, load_pypdf):
    try:
        pypdf = load_pypdf()
    except ImportError:
        print(f"pypdf is not importable here.\n{PYPDF_INSTALL_HINT}", file=sys.stderr)
        return 3
    try:
        pdf = read_pdf(at, fetch, pypdf)
        emit(page_text(pdf), at.out)
    except UnwritablePathError as exc:
        print(f"the PDF was fetched but {exc}", file=sys.stderr)
        return 2
    except NotPdfError as exc:
        print(
            f"{at.url} is not a PDF: {exc}\n"
            "An HTML page here is usually a landing or sign-in page: find the "
            "PDF link on it, or read it with `browse.py text`. For an arXiv "
            "paper read arxiv.org/html/<id> instead.",
            file=sys.stderr,
        )
        return 7
    except UnreadablePdfError as exc:
        print(
            f"pypdf could not read {at.url}: {exc}\n"
            f"{read_saved(at)} with the Read tool's `pages` parameter.",
            file=sys.stderr,
        )
        return 8
    except RefusedError as exc:
        print(f"could not fetch {at.url}: {exc}\n{REFUSED_HINT}", file=sys.stderr)
        return 5
    except PageTimeoutError as exc:
        print(
            f"timed out after {at.timeout}ms on {at.url}: {exc}\nRaise --timeout.",
            file=sys.stderr,
        )
        return 4

    if pdf.unread:
        print(
            "pages left unread:\n  "
            + "\n  ".join(pdf.unread)
            + f"\n{read_saved(at)} with the Read tool's `pages` parameter "
            "for those pages.",
            file=sys.stderr,
        )
        return 8
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:], render=render_when_room))
