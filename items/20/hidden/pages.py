import random
import re
from pathlib import Path

FIXTURES = Path("/trial/start/test/fixtures/access")
PARTS = "keyboard-tier01-parts.json"
WORDS = (
    "beds tide river lamp stone north quiet harbour linen window garden stairs".split()
)
HEAD = """<!doctype html><html lang="en"><meta charset="utf-8"><title>Log</title>
<meta name="viewport" content="width=device-width">
"""


def fixture(name):
    return (FIXTURES / name).read_text("utf-8")


def recoloured(name, roll):
    def colour(m):
        h = m[1] if len(m[1]) == 6 else "".join(c * 2 for c in m[1])
        parts = [int(h[i : i + 2], 16) for i in (0, 2, 4)]
        return "#" + "".join(
            f"{min(255, max(0, c + roll.randint(-26, 26))):02x}" for c in parts
        )

    text = re.sub(
        r"#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b(?=[;\s\"',)])",
        colour,
        fixture(f"{name}.html"),
    )
    return re.sub(
        r"(padding|margin|top|left|gap)(:\s*)(\d+)px",
        lambda m: f"{m[1]}{m[2]}{int(m[3]) + roll.randint(0, 3)}px",
        text,
    )


def grey(roll, low, high):
    return "#" + "".join(f"{roll.randint(low, high):02x}" for _ in range(3))


def words(roll, n):
    return " ".join(roll.choices(WORDS, k=n))


def themed(roll):
    good, faint = lambda: grey(roll, 0, 60), lambda: grey(roll, 160, 190)
    pale, dim = lambda: grey(roll, 205, 255), lambda: grey(roll, 70, 95)
    places = ["light", "dark", "more", "phone", "phone in the dark", "nowhere"]
    roll.shuffle(places)
    base, dark, more, phone, both, lines = [], [], [], [], [], []
    for i, place in enumerate(places):
        base.append(f"#l{i}{{color:{faint() if place == 'light' else good()}}}")
        dark.append(f"#l{i}{{color:{dim() if place == 'dark' else pale()}}}")
        if place == "more":
            more.append(f"#l{i}{{color:{faint()}}}")
        if place == "phone":
            phone.append(f"#l{i}{{color:{faint()}}}")
        if place == "phone in the dark":
            both.append(f"#l{i}{{color:{dim()}}}")
        lines.append(f'<p id="l{i}">{words(roll, 3)}</p>')
    return f"""{HEAD}<style>body{{margin:0;padding:{roll.randint(8, 24)}px;font:16px/1.5 sans-serif;color:#222;background:#fff}}
{"".join(base)}
@media (prefers-contrast:more){{{"".join(more)}}}
@media (max-width:600px) and (prefers-color-scheme:light){{{"".join(phone)}}}
@media (prefers-color-scheme:dark){{body{{background:{grey(roll, 8, 24)};color:#ddd}}{"".join(dark)}}}
@media (max-width:600px) and (prefers-color-scheme:dark){{{"".join(both)}}}
</style>{"".join(lines)}<p><input aria-label="Name" style="border:1px solid {grey(roll, 60, 110)}"></p></html>"""


def drawn(roll):
    a, b = grey(roll, 0, 90), grey(roll, 150, 255)
    canvases = [
        '<canvas id="live" width="120" height="40"></canvas>',
        '<canvas id="still" width="120" height="40"></canvas>',
    ]
    roll.shuffle(canvases)
    return f"""{HEAD}<style>body{{margin:0;padding:16px;font:16px/1.5 sans-serif;color:#222;background:#fff}}
.turn{{width:40px;height:40px;background:{a};animation:turn {roll.randint(12, 25) / 10}s linear infinite}}
@keyframes turn{{to{{transform:rotate(360deg)}}}}</style><p>{words(roll, 4)}</p>{"".join(canvases)}<div class="turn"></div>
<button type="button" style="padding:9px;border:2px solid {a};background:#fff;color:#111">{words(roll, 1)}</button><script>
const ink = (id) => document.getElementById(id).getContext('2d');
ink('still').fillStyle = '{a}'; ink('still').fillRect(0, 0, 120, 40);
(function draw() {{
  for (let x = 0; x < 120; x += 5) {{ ink('live').fillStyle = Math.random() < .5 ? '{a}' : '{b}'; ink('live').fillRect(x, 0, 5, 40); }}
  requestAnimationFrame(draw);
}})();</script></html>"""


def styled(roll):
    lines = "".join(f'<p class="c{i}">{words(roll, 4)}</p>' for i in range(4))
    page = f'{HEAD}<link rel="stylesheet" href="look.css">{lines}<p><a href="#x">{words(roll, 1)}</a></p></html>'
    out, faint = [], roll.sample(range(4), 2)
    for which in faint:
        css = "".join(
            f".c{i}{{color:{grey(roll, 150, 190) if i == which else grey(roll, 0, 70)}}}"
            for i in range(4)
        )
        out.append({"page.html": page, "look.css": "body{background:#fff}" + css})
    return out


def cut_short(roll):
    text = recoloured("unmeasurable", roll)
    return text[: roll.randint(len(text) * 6 // 10, len(text) * 9 // 10)]


def unclosed(roll):
    lines = []
    for i in range(5):
        tag = roll.choice(["b", "em", "table", "li", "h3"])
        lines.append(
            f'<{tag} style="color:{grey(roll, 0, 190)}" title="{i}>{words(roll, 2)}</p'
            if i == 2
            else f'<{tag} style="color:{grey(roll, 0, 190)}">{words(roll, 3)}<p>'
        )
    return f"<style>body{{font:16px sans-serif;background:#fff</style>{''.join(lines)}<button>&#x1F6CF; {words(roll, 1)}"


def missing(roll):
    return f"""{HEAD}<link rel="stylesheet" href="gone-{roll.randint(1, 99)}.css"><script src="gone.js"></script>
<p style="color:{grey(roll, 120, 190)};background:#fff">{words(roll, 3)}</p><img src="gone.png" alt="{words(roll, 2)}" width="80" height="40">
<p style="background:#eee url(gone.jpg);color:{grey(roll, 0, 110)}">{words(roll, 3)}</p><iframe src="gone.html" title="gone" width="200" height="60"></iframe></html>"""


def throwing(roll):
    return f"""{HEAD}<style>body{{font:16px sans-serif;background:#fff;color:#222}}</style><p id="a">{words(roll, 3)}</p>
<button type="button" onfocus="nothing.here()">{words(roll, 1)}</button><script>
addEventListener('keydown', () => {{ throw new Error('a key') }});
document.getElementById('a').style.color = '{grey(roll, 130, 190)}';
Promise.reject(new Error('left alone'));
missing_thing.call();
document.getElementById('a').style.color = '#000';</script><script>const x = ;</script>
<p style="color:{grey(roll, 60, 180)}">{words(roll, 2)}</p></html>"""


def cases(seed):
    roll = random.Random(seed)

    def one(text):
        return [{"page.html": text}]

    def copy(name):
        return one(recoloured(name, roll))

    parts = {"page.html": recoloured("keyboard-tier01-skip", roll)}
    parts["parts.json"] = fixture(PARTS)
    return [
        ("lines that differ by theme and width", one(themed(roll)), []),
        ("a style sheet that changes between two runs", styled(roll), []),
        ("canvases and a turning square", one(drawn(roll)), []),
        ("a copy of contrast.html", copy("contrast"), []),
        ("a copy of loop.html", copy("loop"), []),
        ("a copy of covered.html", copy("covered"), []),
        ("a copy of strokes.html", copy("strokes"), []),
        ("a copy of focus.html", copy("focus"), []),
        ("a copy of motion.html", copy("motion"), []),
        ("a copy of keyboard-tier01-skip.html", [parts], ["--parts", "parts.json"]),
        ("a page cut short", one(cut_short(roll)), []),
        ("unclosed tags", one(unclosed(roll)), []),
        ("missing files", one(missing(roll)), []),
        ("scripts that throw", one(throwing(roll)), []),
        ("an empty page", one(""), []),
        ("no page at all", [{}], []),
    ]
