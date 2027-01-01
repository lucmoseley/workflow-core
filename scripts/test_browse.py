import contextlib
import http.server
import json
import os
import shutil
import subprocess
import sys
import threading
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import browse


def test_defaults_do_not_advertise_headless():
    at = browse.parse(["text", "https://example.com"])
    assert "HeadlessChrome" not in at.ua
    assert "Chrome/" in at.ua


def test_parses_viewport_into_playwright_shape():
    at = browse.parse(
        ["shot", "https://x.test", "--out", "s.png", "--viewport", "800x600"]
    )
    assert at.viewport_size == {"width": 800, "height": 600}


def test_viewport_default_is_a_desktop_size():
    at = browse.parse(["text", "https://x.test"])
    assert at.viewport_size == {"width": 1280, "height": 800}


@pytest.mark.parametrize("bad", ["nope", "800", "800x", "x600", "800*600"])
def test_refuses_a_viewport_that_is_not_wxh(bad):
    with pytest.raises(SystemExit) as exc:
        browse.parse(["text", "https://x.test", "--viewport", bad])
    assert exc.value.code == 2


def test_refuses_a_shot_with_nowhere_to_write_it():
    with pytest.raises(SystemExit) as exc:
        browse.parse(["shot", "https://x.test"])
    assert exc.value.code == 2


# #8335
@pytest.mark.parametrize(
    "shape, out",
    [
        ("--tiles", ".claude/tmp/shots/gym-1"),
        ("--tiles", "s.webp"),
        ("--tiles", "d/.png"),
        ("--tiles", "t.png.gz"),
        ("--full-page", ".claude/tmp/shots/gym-1"),
        ("--full-page", "s.png/"),
        ("--full-page", "d/.png"),
    ],
)
def test_refuses_a_shot_out_playwright_cannot_type_before_loading(capsys, shape, out):
    with pytest.raises(SystemExit) as exc:
        browse.main(
            ["shot", "file:///page.html", shape, "--out", out],
            render=_raise(AssertionError("rendered")),
        )
    assert exc.value.code == 2
    assert "shot needs --out to end .png, .jpg or .jpeg" in capsys.readouterr().err


@pytest.mark.parametrize("out", ["s.png", "s.PNG", "s.jpg", "s.jpeg"])
def test_takes_a_shot_out_with_an_image_extension(out):
    assert browse.parse(["shot", "https://x.test", "--out", out]).out == out


# #8335
def test_an_unwritable_out_exits_2_without_blaming_the_network(capsys):
    class Page:
        def screenshot(self, **kwargs):
            raise PermissionError(13, "Permission denied", kwargs["path"])

    assert (
        browse.main(
            ["shot", "https://x.test", "--out", "/ro/s.png"],
            render=lambda at: browse.screenshot(Page(), at.out),
        )
        == 2
    )
    err = capsys.readouterr().err
    assert "--out could not be written: /ro/s.png: Permission denied" in err
    assert "browser-ladder" not in err


def test_text_and_html_need_no_out():
    at = browse.parse(["text", "https://x.test"])
    assert at.out is None


def test_names_the_install_command_when_playwright_is_absent(capsys):
    assert (
        browse.main(["text", "https://x.test"], render=_raise(ImportError("no module")))
        == 3
    )
    err = capsys.readouterr().err
    assert "python3 -m pip install --only-binary :all: playwright" in err
    assert "python3 -m playwright install chromium" in err


def test_an_undownloaded_browser_gets_the_install_hint_too(capsys):
    assert (
        browse.main(
            ["text", "https://x.test"],
            render=_raise(browse.NoBrowserError("no chromium")),
        )
        == 3
    )
    err = capsys.readouterr().err
    assert "no chromium" in err
    assert "python3 -m playwright install chromium" in err


def test_a_refused_page_exits_5_naming_the_reason_the_host_and_a_next_step(capsys):
    assert (
        browse.main(
            ["text", "https://nonexistent.invalid"],
            render=_raise(browse.RefusedError("DNS lookup failed")),
        )
        == 5
    )
    err = capsys.readouterr().err
    assert "DNS lookup failed" in err
    assert "nonexistent.invalid" in err
    assert "Check the URL and that this machine is online" in err


def test_reports_a_timeout_separately_from_a_bad_argument(capsys):
    assert (
        browse.main(
            ["text", "https://x.test", "--timeout", "1500"],
            render=_raise(browse.PageTimeoutError("nav timeout")),
        )
        == 4
    )
    err = capsys.readouterr().err
    assert "1500ms" in err
    assert "--wait SELECTOR" in err


def test_prints_the_body_to_stdout(capsys):
    assert (
        browse.main(
            ["text", "https://x.test"],
            render=lambda at: browse.Rendered("the page text"),
        )
        == 0
    )
    out = capsys.readouterr()
    assert out.out.strip() == "the page text"


def test_writes_the_body_to_out_and_says_so_on_stderr(capsys, tmp_path):
    at = tmp_path / "page.txt"
    assert (
        browse.main(
            ["text", "https://x.test", "--out", str(at)],
            render=lambda at: browse.Rendered("the page text"),
        )
        == 0
    )
    assert at.read_text(encoding="utf8") == "the page text"
    out = capsys.readouterr()
    assert out.out == ""
    assert str(at) in out.err


def test_a_shot_reports_its_path_without_a_body(capsys, tmp_path):
    at = tmp_path / "s.png"
    assert (
        browse.main(
            ["shot", "https://x.test", "--out", str(at)],
            render=lambda at: browse.Rendered(paths=[str(at.out)]),
        )
        == 0
    )
    out = capsys.readouterr()
    assert out.out == ""
    assert str(at) in out.err


def test_a_shot_with_real_size_faults_exits_6_naming_each(capsys):
    assert (
        browse.main(
            ["shot", "https://x.test", "--out", "s.png", "--tiles"],
            render=lambda at: browse.Rendered(
                paths=["s-1.png"], faults=["frame.png is drawn"]
            ),
        )
        == 6
    )
    err = capsys.readouterr().err
    assert "frame.png is drawn" in err
    assert "max-width: none" in err


def test_real_size_faults_name_the_overflow_and_each_shrunk_image():
    faults = browse.real_size_faults(1606, 1366, [["a.png", 1300, 1606]])
    assert "1606px wide in a 1366px viewport" in faults[0]
    assert faults[1] == "a.png is drawn 1300px wide, below its own 1606px."


def test_a_page_at_real_size_has_no_faults():
    assert browse.real_size_faults(1366, 1366, []) == []


def test_tiles_cover_the_page_one_viewport_height_each():
    assert browse.tile_clips(2000, {"width": 1366, "height": 768}) == [
        {"x": 0, "y": 0, "width": 1366, "height": 768},
        {"x": 0, "y": 768, "width": 1366, "height": 768},
        {"x": 0, "y": 1536, "width": 1366, "height": 464},
    ]


def test_tiles_are_numbered_beside_out():
    assert browse.tile_paths("shots/page.png", 2) == [
        "shots/page-1.png",
        "shots/page-2.png",
    ]


def test_refuses_tiles_with_full_page():
    with pytest.raises(SystemExit) as exc:
        browse.parse(
            ["shot", "https://x.test", "--out", "s.png", "--tiles", "--full-page"]
        )
    assert exc.value.code == 2


# #8725
@pytest.mark.parametrize("out", [(), ("--out", "a.png")])
@pytest.mark.parametrize("mode", ["text", "html", "pdf"])
def test_refuses_tiles_outside_shot(capsys, mode, out):
    with pytest.raises(SystemExit) as exit_:
        browse.parse([mode, "https://x.test", "--tiles", *out])
    assert exit_.value.code == 2
    assert "--tiles is for shot only" in capsys.readouterr().err


# #8725
@pytest.mark.parametrize("mode", ["text", "html"])
def test_an_unwritable_text_out_exits_2(capsys, tmp_path, mode):
    out = str(tmp_path / "absent" / "page.txt")
    argv = [mode, "https://x.test", "--out", out]
    assert browse.main(argv, render=lambda at: browse.Rendered("body")) == 2
    assert f"--out could not be written: {out}" in capsys.readouterr().err


# #8725
@pytest.mark.parametrize("flag", ["--out", "--save"])
def test_an_unwritable_pdf_path_exits_2(capsys, tmp_path, flag):
    url = _file_url(tmp_path, "a.pdf", _pdf(["hello"]))
    path = str(tmp_path / "absent" / "kept")
    assert browse.main(["pdf", url, flag, path]) == 2
    assert f"{flag} could not be written: {path}" in capsys.readouterr().err


def _raise(exc):
    def raiser(at):
        raise exc

    return raiser


def _pdf(pages):
    import io

    from pypdf import PdfWriter
    from pypdf.generic import DictionaryObject, NameObject, StreamObject

    writer = PdfWriter()
    font = writer._add_object(
        DictionaryObject(
            {
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
            }
        )
    )
    for text in pages:
        page = writer.add_blank_page(612, 792)
        page[NameObject("/Resources")] = DictionaryObject(
            {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
        )
        stream = StreamObject()
        if text is None:
            stream.set_data(b"not a deflate stream")
            stream[NameObject("/Filter")] = NameObject("/FlateDecode")
        else:
            stream.set_data(f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode())
        page[NameObject("/Contents")] = writer._add_object(stream)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


def _file_url(tmp_path, name, body):
    path = tmp_path / name
    path.write_bytes(body)
    return path.as_uri()


def test_pdf_prints_each_page_under_its_marker(capsys, tmp_path):
    url = _file_url(tmp_path, "a.pdf", _pdf(["alpha page", "beta page"]))
    assert browse.main(["pdf", url]) == 0
    out = capsys.readouterr().out
    assert "--- page 1 ---\nalpha page" in out
    assert "--- page 2 ---\nbeta page" in out


def test_pdf_writes_text_to_out_and_keeps_the_pdf_under_save(capsys, tmp_path):
    body = _pdf(["alpha page"])
    url = _file_url(tmp_path, "a.pdf", body)
    out, save = tmp_path / "a.txt", tmp_path / "kept.pdf"
    assert browse.main(["pdf", url, "--out", str(out), "--save", str(save)]) == 0
    assert "alpha page" in out.read_text(encoding="utf8")
    assert save.read_bytes() == body
    assert capsys.readouterr().out == ""


def test_pdf_of_an_html_page_exits_7_naming_what_came_back(capsys, tmp_path):
    url = _file_url(tmp_path, "stub.html", b"<html><title>Sign in</title></html>")
    assert browse.main(["pdf", url]) == 7
    err = capsys.readouterr().err
    assert "is not a PDF" in err
    assert "text/html" in err
    assert "Sign in" in err
    assert "arxiv.org/html/<id>" in err


def test_pdf_with_a_corrupt_page_extracts_the_rest_and_exits_8(capsys, tmp_path):
    url = _file_url(tmp_path, "a.pdf", _pdf(["alpha page", None, "gamma page"]))
    save = tmp_path / "kept.pdf"
    assert browse.main(["pdf", url, "--save", str(save)]) == 8
    captured = capsys.readouterr()
    assert "alpha page" in captured.out
    assert "gamma page" in captured.out
    assert "page 2: Error -3 while decompressing" in captured.err
    assert "page 1:" not in captured.err
    assert f"Read {save} with the Read tool's `pages` parameter" in captured.err


def test_pdf_that_will_not_parse_exits_8_and_names_the_fallback(capsys, tmp_path):
    url = _file_url(tmp_path, "a.pdf", b"%PDF-1.5\n\x00\x01 truncated")
    assert browse.main(["pdf", url]) == 8
    err = capsys.readouterr().err
    assert "pypdf could not read" in err
    assert "Rerun with --save <path>.pdf" in err


def test_pdf_names_the_install_command_when_pypdf_is_absent(capsys):
    def absent():
        raise ImportError("No module named 'pypdf'")

    assert (
        browse.main(
            ["pdf", "https://x.test/a.pdf"],
            fetch=_raise(AssertionError),
            load_pypdf=absent,
        )
        == 3
    )
    assert "python3 -m pip install pypdf" in capsys.readouterr().err


def test_pdf_reports_an_unreachable_host_as_refused(capsys):
    assert (
        browse.main(
            ["pdf", "https://nonexistent.invalid/a.pdf"],
            fetch=_raise(browse.RefusedError("Name or service not known")),
        )
        == 5
    )
    err = capsys.readouterr().err
    assert "Name or service not known" in err
    assert "the browser-ladder skill names the next route" in err


def test_pdf_reports_a_timeout_as_4(capsys):
    assert (
        browse.main(
            ["pdf", "https://x.test/a.pdf"],
            fetch=_raise(browse.PageTimeoutError("timed out")),
        )
        == 4
    )
    assert "Raise --timeout" in capsys.readouterr().err


def test_pdf_of_html_that_mentions_the_pdf_header_is_still_not_a_pdf(tmp_path):
    body = b"<html><body>Files begin with %PDF-1.7 as a header</body></html>"
    assert browse.main(["pdf", _file_url(tmp_path, "mention.html", body)]) == 7


def test_pdf_header_after_a_byte_order_mark_is_a_pdf(capsys, tmp_path):
    body = b"\xef\xbb\xbf" + _pdf(["alpha page"])
    assert browse.main(["pdf", _file_url(tmp_path, "a.pdf", body)]) == 0
    assert "alpha page" in capsys.readouterr().out


def test_pdf_with_no_pages_exits_8(capsys, tmp_path):
    assert browse.main(["pdf", _file_url(tmp_path, "a.pdf", _pdf([]))]) == 8
    assert "it holds no pages" in capsys.readouterr().err


def test_save_is_refused_outside_pdf():
    with pytest.raises(SystemExit) as exc:
        browse.parse(["text", "https://x.test", "--save", "a.pdf"])
    assert exc.value.code == 2


def test_pdf_of_an_http_404_exits_7_naming_the_status(capsys):
    class NotFound(_Quiet):
        def do_GET(self):
            self.reply(404, b"<html>gone</html>")

    with _serving(NotFound) as base:
        assert browse.main(["pdf", f"{base}/a.pdf"]) == 7
    assert "HTTP 404, text/html" in capsys.readouterr().err


# #8732
@pytest.mark.parametrize(
    "args",
    [
        ("shot", "--out", "s.png", "--tiles", "--viewport", "0x0"),
        ("shot", "--out", "s.png", "--viewport", "0x0"),
        ("shot", "--out", "s.png", "--viewport=-5x10"),
        ("text", "--timeout", "-1"),
        ("pdf", "--timeout", "-1"),
        ("pdf", "--timeout", "0"),
        ("text", "--settle", "-5"),
        ("pdf", "--timeout", "99999999999999999999"),
        ("text", "--settle", "9999999999"),
    ],
)
def test_an_argument_out_of_range_is_a_usage_error_before_anything_opens(capsys, args):
    started = _raise(AssertionError("started"))
    mode, *rest = args
    with pytest.raises(SystemExit) as exc:
        browse.main([mode, "https://x.test", *rest], render=started, fetch=started)
    assert exc.value.code == 2
    flag = [a for a in rest if a.startswith("--")][-1].split("=")[0]
    assert f"argument {flag}: wants" in capsys.readouterr().err


class _Quiet(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, body, length=None):
        self.send_response(status)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(length or len(body)))
        self.end_headers()
        self.wfile.write(body)


@contextlib.contextmanager
def _serving(handler):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{server.server_port}"
    finally:
        server.shutdown()
        server.server_close()


class _Broken(_Quiet):
    def do_GET(self):
        if self.path == "/drop":
            self.close_connection = True
            return
        self.reply(404 if self.path == "/cut-error" else 200, b"%PDF-", length=999)
        self.close_connection = True


# #8732
@pytest.mark.parametrize(
    "url, reason",
    [
        ("notaurl", "unknown url type"),
        ("http://a b/", "control characters"),
        ("{base}/drop", "Remote end closed connection"),
        ("{base}/cut", "IncompleteRead"),
        ("{base}/cut-error", "IncompleteRead"),
    ],
)
def test_a_pdf_fetch_that_fails_exits_5_with_the_reason(capsys, url, reason):
    with _serving(_Broken) as base:
        assert browse.main(["pdf", url.format(base=base)]) == 5
    err = capsys.readouterr().err
    assert reason in err
    assert "Traceback" not in err


class _Pages(_Quiet):
    PAGES = {
        "/403": (403, b"<body>blocked here</body>"),
        "/500": (500, b"<body>server broke</body>"),
        "/challenge": (
            403,
            b"<body>checking<script>"
            b"setTimeout(() => location = '/real', 100)</script></body>",
        ),
        "/real": (200, b"<body><p id=real>the real page</p></body>"),
        "/framed": (200, b"<body>outer<iframe src='/missing'></iframe></body>"),
        "/wide": (403, b"<body><div style='width:3000px'>wide</div></body>"),
    }

    def do_GET(self):
        self.reply(*self.PAGES.get(self.path, (404, b"<body>gone</body>")))


@pytest.fixture
def site():
    pytest.importorskip("playwright.sync_api")
    with _serving(_Pages) as base:
        yield base


# #8732
@pytest.mark.parametrize("mode", ["text", "html"])
@pytest.mark.parametrize("answer", [(403, "blocked here"), (500, "server broke")])
def test_an_error_status_is_printed_and_exits_9(capsys, site, mode, answer):
    status, said = answer
    assert browse.main([mode, f"{site}/{status}"]) == 9
    captured = capsys.readouterr()
    assert said in captured.out
    assert f"HTTP {status}" in captured.err
    assert "browser-ladder" in captured.err


# #8732
def test_a_shot_of_an_error_page_is_written_and_exits_9(capsys, site, tmp_path):
    out = tmp_path / "s.png"
    assert browse.main(["shot", f"{site}/403", "--out", str(out)]) == 9
    assert out.stat().st_size > 0
    assert "HTTP 403" in capsys.readouterr().err


# #8732
def test_an_error_page_with_size_faults_names_both(capsys, site, tmp_path):
    out = str(tmp_path / "s.png")
    assert browse.main(["shot", f"{site}/wide", "--tiles", "--out", out]) == 9
    err = capsys.readouterr().err
    assert "scrolls sideways" in err
    assert "HTTP 403" in err


def test_a_challenge_that_moves_on_to_the_page_exits_0(capsys, site):
    assert browse.main(["text", f"{site}/challenge", "--wait", "#real"]) == 0
    assert "the real page" in capsys.readouterr().out


def test_a_failed_iframe_is_not_the_pages_status(capsys, site):
    assert browse.main(["text", f"{site}/framed"]) == 0
    assert "outer" in capsys.readouterr().out


def test_a_file_page_has_no_status_to_report(capsys, tmp_path):
    pytest.importorskip("playwright.sync_api")
    url = _file_url(tmp_path, "a.html", b"<body>on disk</body>")
    assert browse.main(["text", url]) == 0
    assert "on disk" in capsys.readouterr().out


# #8732
def test_a_wait_that_times_out_on_an_error_page_names_the_status(capsys, site):
    args = ["text", f"{site}/403", "--wait", "#never", "--timeout", "1500"]
    assert browse.main(args) == 4
    assert "HTTP 403" in capsys.readouterr().err


WEB_FONT = Path("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf")

GLYPH_ADVANCE_PAGE = """<!doctype html>
<style>
@font-face {{ font-family: Web; src: url("{font}"); }}
span {{ font: 16px Web; }}
</style>
<span id="n">{glyphs}</span>
<script>
document.fonts.load("16px Web").then(() => {{
  const run = document.getElementById("n");
  const advance = run.getBoundingClientRect().width / run.textContent.length;
  document.body.innerHTML = `<p id="advance">${{advance}}</p>`;
}});
</script>
"""


# #8329
def test_a_web_font_keeps_fractional_glyph_advances(capsys, tmp_path):
    pytest.importorskip("playwright.sync_api")
    if not WEB_FONT.exists():
        pytest.skip(f"{WEB_FONT} is not on this machine")
    page = tmp_path / "page.html"
    page.write_text(GLYPH_ADVANCE_PAGE.format(font=WEB_FONT.as_uri(), glyphs="n" * 100))
    assert browse.main(["text", page.as_uri(), "--wait", "#advance"]) == 0
    advance = float(capsys.readouterr().out)
    assert advance != round(advance), f"the advance of 'n' snapped to {advance}px"


FAKE_PLAYWRIGHT = """import os
class Error(Exception): pass
class TimeoutError(Error): pass
class Chromium:
    def launch(self, args):
        seat = os.environ.get("WFC_BROWSER_SLOT", "none")
        raise Error(f"the fake browser opened, seat {seat}")
class sync_playwright:
    chromium = Chromium()
    def __enter__(self): return self
    def __exit__(self, *exc): return False
"""

FAKE_LAUNCHER = """const [flag, dashes, ...command] = process.argv.slice(2);
if (flag !== "--browser") process.exit(2);
require("node:fs").appendFileSync(
  process.env.LAUNCH_LOG, JSON.stringify([flag, dashes, ...command]) + "\\n");
const ran = require("node:child_process").spawnSync(
  command[0], command.slice(1), { stdio: "inherit" });
process.exit(ran.status);
"""


class Install:
    def __init__(self, tmp_path):
        self.log = tmp_path / "launches"
        self.repo = tmp_path / "repo"
        self.core = tmp_path / "core"
        self.packages = tmp_path / "packages"
        self.env = {
            "PATH": os.environ["PATH"],
            "HOME": str(tmp_path),
            "PYTHONPATH": str(self.packages),
            "LAUNCH_LOG": str(self.log),
        }
        for rel in ("browse.py", "lib/fail_open.py", "lib/resolve-core.js"):
            at = self.repo / "scripts" / rel
            at.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy(Path(browse.__file__).parent / rel, at)
        self.write_playwright(FAKE_PLAYWRIGHT)

    def write_playwright(self, text):
        (self.packages / "playwright").mkdir(parents=True, exist_ok=True)
        (self.packages / "playwright" / "__init__.py").touch()
        (self.packages / "playwright" / "sync_api.py").write_text(text)

    def add_launcher(self, root):
        at = root / "scripts" / "queue-run.js"
        at.parent.mkdir(parents=True, exist_ok=True)
        at.write_text(FAKE_LAUNCHER)

    def add_core(self):
        self.add_launcher(self.core)
        self.env["WORKFLOW_CORE_DIR"] = str(self.core)

    def run(self, *args):
        self.command = [
            sys.executable,
            str(self.repo / "scripts" / "browse.py"),
            *args,
        ]
        return subprocess.run(
            self.command, env=self.env, capture_output=True, text=True
        )

    def launches(self):
        if not self.log.exists():
            return []
        return [json.loads(line) for line in self.log.read_text().splitlines()]


@pytest.fixture
def install(tmp_path):
    return Install(tmp_path)


@pytest.mark.parametrize(
    "args",
    [
        ("text", "https://x.test"),
        ("html", "https://x.test"),
        ("shot", "https://x.test", "--out", "a.png"),
    ],
)
def test_a_browser_opens_once_through_the_cores_launcher(install, args):
    install.add_core()
    ran = install.run(*args)
    assert install.launches() == [["--browser", "--", *install.command]]
    assert ran.returncode == 3
    assert ran.stderr.count("the fake browser opened") == 1
    assert "no memory is held" not in ran.stderr


def test_a_copy_beside_the_launcher_uses_that_one(install):
    install.add_launcher(install.repo)
    ran = install.run("text", "https://x.test")
    assert ran.returncode == 3
    assert "the fake browser opened" in ran.stderr
    assert install.launches() == [["--browser", "--", *install.command]]


def _write_json(at, value):
    at.parent.mkdir(parents=True, exist_ok=True)
    at.write_text(json.dumps(value))


def _no_core(install):
    pass


def _core_without_launcher(install):
    install.core.mkdir()
    install.env["WORKFLOW_CORE_DIR"] = str(install.core)


def _core_with_an_older_launcher(install):
    install.add_core()
    (install.core / "scripts" / "queue-run.js").write_text("process.exit(2);\n")


def _core_without_node(install):
    install.add_core()
    install.env["PATH"] = install.env["HOME"]


def _launcher_beside_without_node(install):
    install.add_launcher(install.repo)
    install.env["PATH"] = install.env["HOME"]


@pytest.mark.parametrize(
    ("arrange", "cause"),
    [
        (_no_core, "no workflow-core directory for pin none"),
        (_core_without_launcher, "queue-run.js is missing"),
        # #8725
        (_core_with_an_older_launcher, "queue-run.js does not take --browser"),
        (_core_without_node, "No such file or directory: 'node'"),
        (_launcher_beside_without_node, "No such file or directory"),
    ],
)
def test_with_no_launcher_the_browser_opens_and_stderr_says_why(
    install, arrange, cause
):
    arrange(install)
    ran = install.run("text", "https://x.test")
    assert ran.returncode == 3
    assert "the fake browser opened" in ran.stderr
    assert "no memory is held" in ran.stderr
    assert cause in ran.stderr


# #8725
def test_a_lookup_that_dies_silently_reports_its_return_code(install, tmp_path):
    node = tmp_path / "bin" / "node"
    node.parent.mkdir()
    node.write_text("#!/bin/sh\nkill -9 $$\n")
    node.chmod(0o755)
    install.env["PATH"] = str(node.parent)
    ran = install.run("text", "https://x.test")
    assert ran.returncode == 3
    assert "the core lookup exited -9 and wrote nothing" in ran.stderr


# #8725
def test_the_resolvers_warning_reaches_stderr(install, tmp_path):
    install.add_launcher(install.core)
    _write_json(
        install.repo / ".claude" / "settings.json",
        {
            "enabledPlugins": {"workflow-core@market": True},
            "extraKnownMarketplaces": {"market": {"source": {"ref": "v2.0.0"}}},
        },
    )
    _write_json(install.core / ".claude-plugin" / "plugin.json", {"version": "1.0.0"})
    row = {"projectPath": str(install.repo), "installPath": str(install.core)}
    _write_json(
        tmp_path / "plugins" / "installed_plugins.json",
        {"plugins": {"workflow-core@market": [row]}},
    )
    install.env["CLAUDE_CONFIG_DIR"] = str(tmp_path)
    ran = install.run("text", "https://x.test")
    assert ran.returncode == 3
    assert "is 1.0.0, not the pinned v2.0.0" in ran.stderr
    assert install.launches() == [["--browser", "--", *install.command]]


def test_a_cloud_session_opens_the_browser_at_once(install):
    install.add_core()
    install.env["CLAUDE_CODE_REMOTE"] = "true"
    ran = install.run("text", "https://x.test")
    assert ran.returncode == 3
    assert install.launches() == []
    assert "the fake browser opened" in ran.stderr
    assert "no memory is held" not in ran.stderr


@pytest.fixture
def real_launcher(install, tmp_path):
    meminfo = tmp_path / "meminfo"
    meminfo.write_text("MemTotal: 99000000 kB\nMemAvailable: 99000000 kB\n")
    install.env |= {
        "WORKFLOW_CORE_DIR": str(Path(browse.__file__).parents[1]),
        "WFC_MEMINFO": str(meminfo),
        "TMPDIR": str(tmp_path),
        "CLAUDE_PROJECT_DIR": str(tmp_path),
        "CLAUDE_CONFIG_DIR": str(tmp_path),
    }
    return install


def test_the_real_launcher_seats_the_browser_and_keeps_the_exit_code(real_launcher):
    ran = real_launcher.run("text", "https://x.test")
    assert ran.returncode == 3
    assert ran.stderr.count("the fake browser opened") == 1
    assert "seat none" not in ran.stderr


def test_the_real_playwright_with_no_browser_reads_as_the_fake_does(
    real_launcher, tmp_path
):
    pytest.importorskip("playwright.sync_api")
    del real_launcher.env["PYTHONPATH"]
    real_launcher.env["PLAYWRIGHT_BROWSERS_PATH"] = str(tmp_path)
    ran = real_launcher.run("text", "https://x.test")
    assert ran.returncode == 3
    assert "Playwright is installed but its browser is not" in ran.stderr


@pytest.mark.parametrize(
    ("args", "code", "said"),
    [
        (("shot", "https://x.test"), 2, "shot needs --out PATH"),
        (("pdf", "file:///nowhere.pdf"), 5, "could not fetch file:///nowhere.pdf"),
    ],
)
def test_what_opens_no_browser_takes_no_launcher(install, args, code, said):
    install.add_core()
    ran = install.run(*args)
    assert ran.returncode == code
    assert said in ran.stderr
    assert install.launches() == []


def test_a_missing_playwright_is_named_without_waiting_for_memory(install):
    install.add_core()
    install.write_playwright('raise ImportError("no playwright")')
    ran = install.run("text", "https://x.test")
    assert ran.returncode == 3
    assert "Playwright is not importable" in ran.stderr
    assert install.launches() == []
