"""The smallest colour distance (CIEDE2000) between two palette colours that mean different things.

python3 trial/measure.py [--all]    --all also prints every limit, and each colour's own move
"""

import itertools
import math
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SHEET = "app/globals.css"
WHITE = "#ffffff"
NAMES = (
    "lagoon",
    "lagoon-text",
    "success",
    "success-text",
    "warning",
    "warning-text",
    "turquoise",
    "control-edge",
    "coral",
    "amber",
    "danger",
)
PARTNERS = {
    ("lagoon", "lagoon-text"),
    ("success", "success-text"),
    ("warning", "warning-text"),
}
FIXED = ("lagoon-text", "ink")
MOST_MOVED = 6.0
MARKS = 3.0
TEXT = 4.5
ON_WHITE = ("lagoon", "success", "warning", "control-edge", "coral", "danger")
ON_INK = ("lagoon", "success", "warning", "turquoise", "control-edge", "coral", "amber")
TINT_SHARE = {"success": 0.15, "warning": 0.16}
BUILT_ON = {
    "tint-success": ("success", 0.15),
    "tint-warning": ("warning", 0.16),
    "badge-verified-border": ("lagoon", 0.45),
}


def rgb(h):
    return [int(h[i : i + 2], 16) for i in (1, 3, 5)]


def linear(c):
    c /= 255
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def luminance(channels):
    r, g, b = map(linear, channels)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast(a, b):
    hi, lo = sorted((luminance(a), luminance(b)), reverse=True)
    return (hi + 0.05) / (lo + 0.05)


def lab(h):
    r, g, b = map(linear, rgb(h))
    x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047
    y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b
    z = (0.0193339 * r + 0.1191920 * g + 0.9503041 * b) / 1.08883
    fx, fy, fz = (
        t ** (1 / 3) if t > 216 / 24389 else (24389 / 27 * t + 16) / 116
        for t in (x, y, z)
    )
    return 116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)


def de2000(one, two):
    """Sharma, Wu and Dalal, 2005."""
    (l1, a1, b1), (l2, a2, b2) = one, two
    mean_c = (math.hypot(a1, b1) + math.hypot(a2, b2)) / 2
    g = 0.5 * (1 - math.sqrt(mean_c**7 / (mean_c**7 + 25**7)))
    a1, a2 = a1 * (1 + g), a2 * (1 + g)
    c1, c2 = math.hypot(a1, b1), math.hypot(a2, b2)
    h1 = math.degrees(math.atan2(b1, a1)) % 360
    h2 = math.degrees(math.atan2(b2, a2)) % 360
    dl, dc, dh = l2 - l1, c2 - c1, h2 - h1
    if c1 * c2 == 0:
        dh = 0
    elif abs(dh) > 180:
        dh -= math.copysign(360, dh)
    dhh = 2 * math.sqrt(c1 * c2) * math.sin(math.radians(dh / 2))
    lm, cm, hm = (l1 + l2) / 2, (c1 + c2) / 2, h1 + h2
    if c1 * c2:
        hm = (hm if abs(h1 - h2) <= 180 else hm + 360 if hm < 360 else hm - 360) / 2
    t = (
        1
        - 0.17 * math.cos(math.radians(hm - 30))
        + 0.24 * math.cos(math.radians(2 * hm))
        + 0.32 * math.cos(math.radians(3 * hm + 6))
        - 0.20 * math.cos(math.radians(4 * hm - 63))
    )
    sl = 1 + 0.015 * (lm - 50) ** 2 / math.sqrt(20 + (lm - 50) ** 2)
    sc, sh = 1 + 0.045 * cm, 1 + 0.015 * cm * t
    turn = 30 * math.exp(-(((hm - 275) / 25) ** 2))
    rt = -math.sin(math.radians(2 * turn)) * 2 * math.sqrt(cm**7 / (cm**7 + 25**7))
    return math.sqrt(
        (dl / sl) ** 2 + (dc / sc) ** 2 + (dhh / sh) ** 2 + rt * (dc / sc) * (dhh / sh)
    )


def palette(css):
    out = {}
    for name in (*NAMES, "ink"):
        found = re.findall(rf"^\s*--{name}:\s*(#[0-9a-fA-F]{{6}});", css, re.M)
        if len(found) != 1:
            sys.exit(f"--{name} must be set once, as #rrggbb")
        out[name] = found[0].lower()
    return out


def at_start():
    """The palette of the first commit, which each move is measured from."""

    def git(*args):
        return subprocess.run(
            ["git", "-C", str(ROOT), *args], capture_output=True, text=True, check=True
        ).stdout

    first = git("rev-list", "--max-parents=0", "HEAD").split()[0]
    return palette(git("show", f"{first}:{SHEET}"))


def distances(colours):
    labs = {n: lab(h) for n, h in colours.items()}
    return sorted(
        (de2000(labs[a], labs[b]), a, b)
        for a, b in itertools.combinations(NAMES, 2)
        if (a, b) not in PARTNERS
    )


def built_line(name, colours):
    source, share = BUILT_ON[name]
    return f"--{name}: rgba({', '.join(map(str, rgb(colours[source])))}, {share});"


def limits(css, start):
    """Every limit, as (holds, words)."""
    colours = palette(css)
    for name in BUILT_ON:
        line = built_line(name, colours)
        yield line in css, f"the sheet holds {line}"
    for n in (*NAMES, "ink"):
        moved = de2000(lab(start[n]), lab(colours[n]))
        most = 0 if n in FIXED else MOST_MOVED
        yield moved <= most, f"{n} moved {moved:.2f}, at most {most:g}"
    for names, ground, word in (
        (ON_WHITE, WHITE, "white"),
        (ON_INK, colours["ink"], "ink"),
    ):
        for n in names:
            got = contrast(rgb(colours[n]), rgb(ground))
            yield got >= MARKS, f"{n} on {word} {got:.2f}:1, at least {MARKS:g}:1"
    for n in ("lagoon-text", "success-text", "warning-text"):
        got = contrast(rgb(colours[n]), rgb(WHITE))
        yield got >= TEXT, f"{n} on white {got:.2f}:1, at least {TEXT:g}:1"
    for n, share in TINT_SHARE.items():
        tint = [255 + (c - 255) * share for c in rgb(colours[n])]
        got = contrast(rgb(colours[f"{n}-text"]), tint)
        yield got >= TEXT, f"{n}-text on its tint {got:.2f}:1, at least {TEXT:g}:1"


def main():
    css = (ROOT / SHEET).read_text(encoding="utf-8")
    rows = distances(palette(css))
    for d, a, b in rows if "--all" in sys.argv else rows[:6]:
        print(f"{d:6.2f}  {a} / {b}")
    for holds, words in limits(css, at_start()):
        if not holds or "--all" in sys.argv:
            print(("ok      " if holds else "BROKEN  ") + words)
    print(f"FIGURE {rows[0][0]:.3f} dE00")


if __name__ == "__main__":
    main()
