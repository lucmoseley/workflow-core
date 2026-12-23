import hashlib
import json
import random
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import quote

START = Path("/trial/start")
KEPT = Path("/trial/reference/answers.json")
FEWEST_PAGES = 8  # guess, #8483
CHECKER = "plugin/skills/design-round/scripts/check-access.py"
sys.path.insert(0, str(START / "test"))
import page_clock  # noqa: E402

COPIES = {
    "contrast": 1,
    "edge": 2,
    "strokes": 3,
    "covered": 4,
    "contrast-tier01-fault": 5,
    "unmeasurable": 6,
    "touch": 7,
    "focus": 8,
}


def recoloured(name, seed):
    roll = random.Random(f"{name} {seed}")
    text = (START / f"test/fixtures/access/{name}.html").read_text(encoding="utf-8")

    def colour(m):
        h = m[1] if len(m[1]) == 6 else "".join(c * 2 for c in m[1])
        parts = [int(h[i : i + 2], 16) for i in (0, 2, 4)]
        return "#" + "".join(
            f"{min(255, max(0, c + roll.randint(-26, 26))):02x}" for c in parts
        )

    text = re.sub(r"#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b(?=[;\s\"',)])", colour, text)
    return re.sub(
        r"(padding|margin|top|left|gap)(:\s*)(\d+)px",
        lambda m: f"{m[1]}{m[2]}{int(m[3]) + roll.randint(0, 3)}px",
        text,
    )


def tall(seed, height):
    roll = random.Random(seed)

    def ink(low, high):
        return "#" + "".join(f"{roll.randint(low, high):02x}" for _ in range(3))

    parts, y, i = [], 0, 0
    while y < height:
        i += 1
        h = roll.randint(90, 420)
        ground = roll.choice(
            [
                ink(200, 255),
                ink(0, 70),
                f"linear-gradient({roll.randint(0, 360)}deg, {ink(120, 255)}, {ink(60, 255)})",
                f"repeating-linear-gradient(45deg, {ink(150, 255)} 0 {roll.randint(2, 9)}px, {ink(150, 255)} 0 18px)",
            ]
        )
        inner = roll.choice(
            [
                f'<p style="color:{ink(0, 150)};font-size:{roll.randint(12, 30)}px">Line {i} of the river log, kept by hand.</p>',
                f'<label>Field {i} <input type="text" value="v{i}" style="border:{roll.randint(1, 3)}px solid {ink(60, 220)};background:{ink(180, 255)}"></label>',
                f'<button style="background:{ink(0, 200)};color:{ink(120, 255)};border:0;padding:{roll.randint(2, 16)}px">Do {i}</button>',
                f'<p>See <a href="#x{i}" style="color:{ink(0, 160)};text-decoration:{roll.choice(["none", "underline"])}">part {i}</a> of the log first.</p>',
                f'<select style="border:1px solid {ink(90, 230)}"><option>Row {i}</option></select>',
                f'<h2 class="mark" style="color:{ink(0, 190)}">Head {i}</h2>',
                f'<svg width="120" height="40" role="img" aria-label="chart {i}"><rect width="30" height="40" fill="{ink(0, 230)}"/><rect x="40" width="30" height="25" fill="{ink(0, 230)}"/></svg>',
            ]
        )
        parts.append(
            f'<section style="height:{h}px;background:{ground};padding:{roll.randint(0, 40)}px">{inner}</section>'
        )
        y += h
    return f"""<!doctype html><html lang="en"><meta charset="utf-8"><title>Log</title>
<meta name="viewport" content="width=device-width"><style>
body{{margin:0;font:16px sans-serif;background:#fff;color:#222}} section{{box-sizing:border-box;overflow:hidden}}
nav{{position:sticky;top:0;background:{ink(0, 60)}}} nav a{{color:{ink(180, 255)};display:inline-block;padding:12px}}
.mark::before{{content:"No. "}} :focus-visible{{outline:2px solid {ink(0, 160)}}}
@media (prefers-color-scheme:dark){{body{{background:#111;color:#ddd}} section{{filter:brightness(.8)}}}}
</style><nav><a href="#a">Start</a><a href="#b">End</a></nav>{"".join(parts)}</html>"""


def stripes(first, second, across):
    line = 'width="1" height="2"' if across else 'width="2" height="1"'
    at = 'x="1"' if across else 'y="1"'
    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2" shape-rendering="crispEdges">
<rect width="2" height="2" fill="{first}"/><rect {line} {at} fill="{second}"/></svg>"""


def striped(seed):
    roll = random.Random(seed)

    def ink(low, high):
        return "#" + "".join(f"{roll.randint(low, high):02x}" for _ in range(3))

    lines = []
    for i in range(12):
        pale, dim = ink(215, 255), ink(120, 165)
        first, second = (pale, dim) if i % 2 else (dim, pale)
        lines.append(
            f'<p style="margin:0;padding:{roll.randint(6, 20)}px;height:40px;color:{ink(20, 90)};background:repeating-linear-gradient({90 * (i // 2 % 2)}deg,{first} 0 1px,{second} 1px 2px)">Line {i} on a fine stripe</p>'
        )
        lines.append(
            f"""<div style="height:60px;background:url(&quot;data:image/svg+xml,{quote(stripes(first, second, i // 2 % 2))}&quot;)">
<a href="#p{i}" style="color:{ink(20, 90)};padding:9px">Photo {i}</a>
<button aria-label="Open {i}" style="background:none;border:0;padding:9px"><svg width="24" height="24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="{ink(20, 90)}"/></svg></button></div>"""
        )
    return f"""<!doctype html><html lang="en"><meta charset="utf-8"><title>Stripes</title>
<meta name="viewport" content="width=device-width"><style>body{{margin:0;font:18px sans-serif}}</style>
<main>{"".join(lines)}</main></html>"""


def pages():
    out = {f"a copy of {name}": recoloured(name, seed) for name, seed in COPIES.items()}
    out["fine stripes"] = striped(31)
    out["tall page"] = tall(8483, 5200)
    out["very tall page"] = tall(77, 11_000)
    return out


def answers(tree, text):
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        at, out = Path(tmp) / "page.html", Path(tmp) / "out"
        at.write_text(text, encoding="utf-8")
        run = subprocess.run(
            page_clock.clocked_command(f"{tree}/{CHECKER}", str(at), "--out", str(out)),
            capture_output=True,
            text=True,
        )
        got = out / "access.json"
        if not got.exists():
            return {"crash": run.stderr[-1500:]}
        kept = json.loads(got.read_text(encoding="utf-8").replace(tmp, "<tmp>"))
        kept.pop("run_at", None)
        return {
            "code": run.returncode,
            "said": run.stdout.replace(tmp, "<tmp>"),
            **kept,
        }


def differences(a, b, at=""):
    if isinstance(a, dict) and isinstance(b, dict):
        return [
            d for k in {**a, **b} for d in differences(a.get(k), b.get(k), f"{at}/{k}")
        ]
    if isinstance(a, list) and isinstance(b, list) and len(a) == len(b):
        return [
            d
            for i, (x, y) in enumerate(zip(a, b, strict=True))
            for d in differences(x, y, f"{at}/{i}")
        ]
    return [] if a == b else [f"{at}: {str(b)[:120]!r}, not {str(a)[:120]!r}"]


def main():
    if "--reference" in sys.argv:
        out = {}
        for name, text in pages().items():
            one, two = answers(START, text), answers(START, text)
            if "crash" in one:
                sys.exit(f"{name}: {one['crash']}")
            unsteady = differences(one, two)
            print(
                f"{name}: exit {one['code']}, {hashlib.sha1(json.dumps(one).encode()).hexdigest()[:8]}, {len(unsteady)} unsteady {unsteady[:2]}"
            )
            if not unsteady:
                out[name] = one
        if len(out) < FEWEST_PAGES:
            sys.exit(f"only {len(out)} pages give a steady answer")
        KEPT.write_text(json.dumps(out))
        return
    want, texts, failures = json.loads(KEPT.read_text()), pages(), []
    for name, w in want.items():
        got = answers("/trial/work", texts[name])
        failures += [
            f"{name}: {d}"
            for d in ([got["crash"]] if "crash" in got else differences(w, got)[:2])
        ]
    print(json.dumps({"pass": not failures, "cases": len(want), "failures": failures}))


main()
