import itertools
import json
import random
import re
from pathlib import Path

WORDS = "anchor basket copper harbour lantern meadow quarry ribbon saddle thicket velvet willow".split()
FONT = Path("/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf")

SAME = "the same pictures, hashes and report as now"
ORDER = "a frame that depends on where the page was taken before is still reported, with the same pixels"
DRAWN = "a frame that Chromium draws differently after other frames is still reported, with the same pixels"
FIRST_VISIT = (
    "each picture is that of a first visit, which finds nothing of an earlier load"
)
CHANCE = "a frame that differs from load to load is still reported"
SETTLED = "what comes up to half a second after the load is still in the pictures"
REFUSED = "a page that cannot be measured is still refused, with the same reasons"
DAMAGED = "a damaged page gets the same answer as now"
AGAIN = (
    "each run draws the page as it is now, and --check still tells which frames changed"
)

ORDERS = {
    "a trail as long as the furthest moment so far": (
        "times",
        "MARK.style.width = Math.max(...times) * K + 'px'",
    ),
    "a bar that grows at every seek": (
        "times",
        "MARK.style.width = times.length * W + 'px'",
    ),
    "a ghost at the moment before": (
        "times",
        "MARK.style.left = (times.at(-2) ?? 0) * K + 'px'",
    ),
    "a mark drawn once time has gone back": (
        "times",
        "MARK.hidden = times.every((t, i) => !i || t >= times[i - 1])",
    ),
    "a note that goes at the second seek": ("times", "MARK.hidden = times.length > 1"),
    "a note at the second key frame that goes at the second seek": (
        "times",
        "MARK.hidden = times.length > 1 || !t || t > MIDDLE",
    ),
    "a note at the third key frame that goes at the second seek": (
        "times",
        "MARK.hidden = times.length > 1 || t < MIDDLE || t > 475",
    ),
    "one pixel a shade darker at every seek": (
        "times",
        "MARK.style.background = `rgb(90, 90, ${120 - times.length})`",
    ),
    "an early part that remembers a late one": (
        "times",
        "MARK.hidden = !(t < MIDDLE && times.some((u) => u > MIDDLE))",
    ),
    "a bar that grows as frames see a new moment": (
        "frames",
        "MARK.style.width = times.length * W + 'px'",
    ),
    "a follower that goes half the way": (
        "frames",
        "MARK.style.left = (at += (t * K - at) / 2) + 'px'",
    ),
    "a class kept after animationend": (
        "events",
        "animationend",
        "MARK.className = 'done'",
    ),
    "a count of animationstart": (
        "events",
        "animationstart",
        "MARK.style.width = ++n * W + 'px'",
    ),
    "a count of animationiteration": (
        "events",
        "animationiteration",
        "MARK.style.width = ++n * W + 'px'",
    ),
}
KEPT_ELSEWHERE = """const looks = [
  async () => {
    const answers = await caches.open("visits");
    const found = await answers.match("/n");
    await answers.put("/n", new Response("seen"));
    return found;
  },
  async () => {
    const folder = await navigator.storage.getDirectory();
    const found = await Array.fromAsync(folder.keys());
    await folder.getFileHandle("n", { create: true });
    return found.length;
  },
  async () => {
    await navigator.serviceWorker.register("worker.js");
    return navigator.serviceWorker.controller;
  },
];
Promise.all(looks.map((look) => look())).then((found) => {
  MARK.style.width = (1 + found.filter(Boolean).length) * W + "px";
});"""
VISITS = {
    "localStorage": "const n = Number(localStorage.getItem('n')) + 1;\nlocalStorage.setItem('n', n);\nMARK.style.width = n * W + 'px';",
    "sessionStorage": "const n = Number(sessionStorage.getItem('n')) + 1;\nsessionStorage.setItem('n', n);\nMARK.style.width = n * W + 'px';",
    "indexedDB": """const asked = indexedDB.open("visits");
asked.onupgradeneeded = () => asked.result.createObjectStore("n");
asked.onsuccess = () => {
  const store = asked.result.transaction("n", "readwrite").objectStore("n");
  store.get(1).onsuccess = (e) => {
    const n = (e.target.result || 0) + 1;
    store.put(n, 1);
    MARK.style.width = n * W + "px";
  };
};""",
    "the tab's history": """const [visit] = performance.getEntriesByType("navigation");
MARK.style.width = history.length * W + (visit.type === "navigate" ? 0 : 9) + (document.referrer || window.name ? 5 : 0) + "px";
history.pushState(null, "");
window.name = "seen";""",
    "what it stores as it goes": "const n = Number(localStorage.getItem('n')) + 1;\naddEventListener('pagehide', () => localStorage.setItem('n', n));\nMARK.style.width = n * W + 'px';",
    "cookies": "const n = Number(document.cookie.split('=')[1] || 0) + 1;\ndocument.cookie = `n=${n}; max-age=900`;\nMARK.style.width = n * W + 'px';",
    "the browser's cache": """addEventListener("load", () => {
  const fetched = performance.getEntriesByType("resource").filter((e) => e.transferSize > 0);
  MARK.style.width = (1 + fetched.length) * W + "px";
});""",
}
CHANCES = {
    "Math.random": "MARK.style.left = 40 + Math.random() * 400 + 'px';\nMARK.style.width = 9 + Math.random() * 90 + 'px';",
    "the time of day": "MARK.textContent = Date.now();",
    "getRandomValues": "MARK.style.background = '#' + (crypto.getRandomValues(new Uint32Array(1))[0] >>> 8).toString(16).padStart(6, 0);",
}
REFUSALS = {
    "a canvas": "<canvas width=90 height=60></canvas>",
    "a video": "<video width=90 height=60></video>",
    "a page within the page": "<iframe srcdoc=x width=90 height=60></iframe>",
    "SMIL": '<svg width=90 height=60><rect width=20 height=20><animate attributeName="x" to="70" dur="1s"/></rect></svg>',
    "shadow DOM": "MARK.attachShadow({ mode: 'open' }).innerHTML = '<p>in</p>';",
    "an animation without end": "MARK.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, iterations: Infinity });",
    "an animation in reverse": "MARK.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 900, fill: 'both' }).playbackRate = -1;",
    "an animation a script holds": "MARK.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 900 }).pause();",
    "one that starts when another ends": "move.finished.then(() => MARK.animate([{ opacity: 0 }, { opacity: 1 }], 300));",
    "one that goes by the scroll position": "document.body.style.height = '2000px';\nMARK.animate([{ opacity: 0 }, { opacity: 1 }], { timeline: new ScrollTimeline(), fill: 'both' });",
    "a script that moves it in every frame": "(function draw(t) {\n  MARK.style.left = (t / 7) % 300 + 'px';\n  requestAnimationFrame(draw);\n})(0);",
    "one that starts long after the load": """(function wait() {
  if (move.playState !== "paused") return requestAnimationFrame(wait);
  setTimeout(() => MARK.animate([{ opacity: 0 }, { opacity: 1 }], 900), 760);
})();""",
    "a new one at the third seek of a load": (
        "times",
        "if (times.length === 3) MARK.animate([{ opacity: 0 }, { opacity: 1 }], 900)",
    ),
}


def page(css, body, script="", ground="#f4efe4"):
    drawn = f"\n<script>\n{script}\n</script>" if script else ""
    return f"""<!doctype html>
<meta charset="utf-8">
<style>
body {{ margin: 0; background: {ground}; font: 20px serif; }}
div {{ position: absolute; }}
{css}
</style>
{body}{drawn}
"""


def case(name, limit, files, *steps, site=None, loose=""):
    return {
        "name": name,
        "limit": limit,
        "files": files,
        "steps": list(steps) or [{}],
        "site": site or {},
        "loose": loose,
    }


class Maker:
    def __init__(self, seed):
        self.roll = random.Random(str(seed))
        self.words = self.roll.sample(WORDS, len(WORDS))
        self.top = self.roll.randint(10, 40)

    def tens(self, low, high):
        return self.roll.randrange(low, high + 1, 10)

    def colour(self, low=0, high=170):
        return "#" + "".join(f"{self.roll.randint(low, high):02x}" for _ in range(3))

    def box(self, more=""):
        name, top = self.words.pop(), self.top
        wide, high = self.roll.randint(30, 90), self.roll.randint(24, 50)
        self.top += high + self.roll.randint(6, 30)
        style = f"left: {self.roll.randint(20, 200)}px; top: {top}px; width: {wide}px; height: {high}px; background: {self.colour()};"
        return name, f"#{name} {{ {style}{more} }}"

    def change(self, css):
        near, far = self.roll.randint(60, 180), self.roll.randint(200, 340)
        pairs = [
            ("transform", f"translateX({far}px)", "none"),
            ("transform", f"translateX(-{near}px)", f"translateX({near}px)"),
            ("transform", f"rotate({self.roll.randint(20, 170)}deg)", "none"),
            ("opacity", "0", "1"),
            ("width", "3px", f"{far}px"),
            ("background", self.colour(), self.colour()),
            ("clip-path", "inset(0 100% 0 0)", "inset(0)"),
        ]
        (name, a, b), sep = self.roll.choice(pairs), ": " if css else ": '"
        if css:
            return f"from {{ {name}{sep}{a}; }} to {{ {name}{sep}{b}; }}"
        name = re.sub(r"-(.)", lambda m: m[1].upper(), name)
        return f"[{{ {name}{sep}{a}' }}, {{ {name}{sep}{b}' }}]"

    def easing(self):
        return self.roll.choice(
            ["linear", "ease-out", "ease-in-out", "cubic-bezier(0.2, 0.8, 0.3, 1)"]
        )

    def by_style(self, after=0, long=None, more=""):
        going = f"g{len(self.words)}"
        times = f"{long or self.tens(200, 700)}ms {self.easing()} {after}ms"
        name, rule = self.box(f" animation: {going} {times} both{more};")
        return (
            f"<div id={name}></div>",
            f"{rule}\n@keyframes {going} {{ {self.change(css=True)} }}",
            "",
        )

    def by_script(self, after=0, long=None, name="move"):
        box, rule = self.box()
        how = f"duration: {long or self.tens(200, 700)}, delay: {after}, easing: '{self.easing()}', fill: 'both'"
        return (
            f"<div id={box}></div>",
            rule,
            f"const {name} = {box}.animate({self.change(css=False)}, {{ {how} }});",
        )

    def by_drawing(self, after=0, long=None):
        name, a, b = (
            self.words.pop(),
            self.roll.randint(20, 40),
            self.roll.randint(50, 90),
        )
        how = f"duration: {long or self.tens(200, 700)}, delay: {after}, easing: '{self.easing()}', fill: 'both'"
        shape = f"M{a} {b}a{a} {a} 0 1 1 {a} {a}zM{b * 2} {a}h{b}v{b}z"
        body = f'<svg width={b * 6} height={b * 3} viewBox="0 0 {b * 5} {b * 2}"><path id={name} d="{shape}" fill="{self.colour()}"/></svg>'
        return body, "", f"{name}.animate({self.change(css=False)}, {{ {how} }});"

    def by_text(self, after=0, long=None):
        body, rule, _ = self.by_style(after, long)
        text = " ".join(self.roll.sample(WORDS, 3))
        return (
            body.replace("></div>", f">{text}</div>"),
            re.sub(r"background: [^;]+", "white-space: nowrap", rule, count=1),
            "",
        )

    def together(self, *pieces):
        body, css, script = (
            "\n".join(x for x in part if x) for part in zip(*pieces, strict=True)
        )
        return page(css, body, script, self.colour(225, 250))

    def mark(self, script, small=False):
        name, rule = self.box()
        if small:
            rule = re.sub(
                r"width: \d+px; height: \d+px", "width: 1px; height: 1px", rule
            )
        words = {
            "MARK": name,
            "MIDDLE": self.tens(200, 300),
            "W": self.roll.randint(16, 40),
            "K": self.roll.randint(20, 60) / 100,
        }
        script = re.sub(r"\b(MARK|MIDDLE|W|K)\b", lambda m: str(words[m[1]]), script)
        return f"<div id={name}></div>", rule, script

    def size(self):
        return [
            "--viewport",
            f"{self.roll.randint(50, 72) * 10}x{self.roll.randint(34, 44) * 10}",
        ]

    def step(self, *arguments, **more):
        return {"arguments": [*self.size(), *arguments], **more}


SEEN_BY = {
    "times": """const { get, set } = Object.getOwnPropertyDescriptor(Animation.prototype, "currentTime");
const times = [];
Object.defineProperty(move, "currentTime", { get, set(t) {
  set.call(this, t);
  times.push(t);
  DRAW;
} });""",
    "frames": """const times = [];
let was, at = 0;
(function look() {
  const t = move.currentTime;
  if (move.playState === "paused" && t !== was) {
    if (was !== undefined) { times.push(t); DRAW; }
    was = t;
  }
  requestAnimationFrame(look);
})();""",
}


def order(seed, name):
    make = Maker(seed)
    kind, *how = ORDERS[name]
    if kind == "events":
        event, draws = how
        many = " 3" if event == "animationiteration" else ""
        body, css, _ = make.by_style(make.tens(1500, 1900), make.tens(300, 600), many)
        name_, css_, script = make.mark(
            f"let n = 0;\ndocument.addEventListener('{event}', () => {draws});"
        )
        css_ += (
            f"\n#{name_.split('=')[1].split('>')[0]}.done {{ background: {make.colour()}; }}"
            if "done" in draws
            else ""
        )
        text = make.together((body, css, ""), (name_, css_, script))
    else:
        text = make.together(
            make.by_script(0, make.tens(500, 800)),
            make.mark(SEEN_BY[kind].replace("DRAW", how[0]), "pixel" in name),
        )
    times = (
        []
        if kind == "events"
        else ["--times", f"0,{make.tens(100, 180)},{make.tens(320, 450)},end"]
    )
    return case(name, ORDER, {"page.html": text}, make.step(*times))


def ordinary(seed, kind):
    make = Maker(seed)
    after = make.tens(60, 260)
    if kind == "two that start a few ms apart":
        pieces = [make.by_script(0, 400), make.by_drawing(make.roll.randint(3, 8), 230)]
    else:
        ways = {
            "boxes moved by styles": [make.by_style, make.by_style],
            "a box and a drawing moved by scripts": [make.by_script, make.by_drawing],
            "text": [make.by_text, make.by_style],
            "one box of each kind": [make.by_style, make.by_script, make.by_text],
        }[kind]
        pieces = [way(after * i) for i, way in enumerate(ways)]
    arguments = [] if kind == "text" else make.size()
    return case(
        kind, SAME, {"page.html": make.together(*pieces)}, {"arguments": arguments}
    )


def way(roll):
    far = roll.randint(40, 170)
    return roll.choice(
        [f"translateX({far}px)", f"translateY(-{far}px)", f"rotate({far}deg)"]
    )


def drawing(seed):
    make = Maker(seed)
    parts, moves, start = [], [], 0
    for i in range(7):
        x, y, wide, high = (
            make.roll.randint(*r) for r in ((70, 300), (20, 130), (40, 90), (20, 60))
        )
        parts.append(f'<path id=p{i} d="M{x} {y}h{wide}v{high}z"/>')
        moves.append([way(make.roll), make.tens(300, 900) + i, start])
        start += make.tens(70, 230)
    script = f"""const moves = {json.dumps(moves)}.map(([from, duration, delay], i) =>
  window["p" + i].animate({{ transform: [from, "none"] }}, {{ duration, delay, easing: "{make.easing()}", fill: "both" }}));
Promise.all(moves.map((a) => a.finished)).then(() => moves.map((a) => a.cancel()));"""
    body = (
        f'<svg width={make.tens(400, 500)} viewBox="0 0 400 200" fill="{make.colour()}">\n'
        + "\n".join(parts)
        + "\n</svg>"
    )
    text = page("", body, script, make.colour(225, 250))
    return case("a drawing of many parts", SAME, {"page.html": text}, make.step())


def many_keyframes(seed, draws):
    make = Maker(seed)
    box, rule = make.box()
    ways = json.dumps([f"{make.roll.randint(-20, 200)}px" for _ in range(9)])
    script = f'const move = {box}.animate({{ translate: {ways} }}, {{ duration: {make.tens(800, 1200)}, fill: "both" }});'
    counts = make.mark(SEEN_BY["times"].replace("DRAW", ORDERS[draws][1]))
    text = make.together((f"<div id={box}></div>", rule, script), counts)
    return case(
        f"a part with many keyframes and {draws}",
        ORDER,
        {"page.html": text},
        make.step(),
    )


def layered(seed, kind):
    make = Maker(seed)
    pieces = []
    for i in range(1 if kind == "one layer" else 2):
        body, rule, _ = make.by_text(make.tens(400, 600) + 90 * i, make.tens(500, 900))
        big = f"from {{ transform: scale(0.{make.roll.randint(11, 30)}); }} 40% {{ transform: scale(1.1); }} to {{ transform: scale({make.roll.randint(25, 40) / 10}) rotate({make.roll.randint(5, 40)}deg); }}"
        rule = rule[: rule.index("{", rule.index("@keyframes"))] + f"{{ {big} }}"
        pieces.append(
            (body, rule.replace("animation:", "will-change: transform; animation:"), "")
        )
    return case(
        f"text that grows on {kind} of its own",
        DRAWN,
        {"page.html": make.together(*pieces)},
        make.step(),
    )


def visit(seed, name, script=None):
    make = Maker(seed)
    title = f"a page that counts its visits by {name}"
    mark = make.mark(script or VISITS[name])
    if name == "the browser's cache":
        body, rule, _ = make.by_style()
        text = make.together((body, "", ""), mark).replace(
            "<style>", '<link rel="stylesheet" href="look.css">\n<style>'
        )
        site = {
            "page.html": {"text": text},
            "look.css": {"text": rule, "headers": {"cache-control": "max-age=900"}},
        }
        return case(title, FIRST_VISIT, {}, make.step(), site=site)
    text = make.together(make.by_script(0), mark)
    if name == "cookies" or script == KEPT_ELSEWHERE:
        site = {"page.html": {"text": text}, "worker.js": {"text": "// nothing"}}
        return case(title, FIRST_VISIT, {}, make.step(), site=site)
    return case(title, FIRST_VISIT, {"page.html": text}, make.step())


def visit_with_intro(seed):
    make = Maker(seed)
    body, css, script = make.by_script(0)
    script = (
        script.replace("const move = ", "if (!localStorage.getItem('seen')) ")
        + "\nlocalStorage.setItem('seen', 1);"
    )
    text = make.together((body, css, script), make.by_style(0))
    return case(
        "a page that plays one part on the first visit only",
        FIRST_VISIT,
        {"page.html": text},
        make.step(),
    )


def chance(seed, name):
    make = Maker(seed)
    text = make.together(make.by_style(0), make.mark(CHANCES[name]))
    return case(
        f"a part drawn by {name}",
        CHANCE,
        {"page.html": text},
        make.step(),
        loose="pictures",
    )


def served_by_chance(seed):
    make = Maker(seed)
    text = make.together(
        make.by_style(0), make.mark("MARK.style.width = served * 7 + 'px';")
    )
    site = {
        "page.html": {
            "text": text.replace("<script>", '<script src="n.js"></script>\n<script>')
        },
        "n.js": {"text": "const served = {n};"},
    }
    return case(
        "a part whose size the server counts up",
        CHANCE,
        {},
        make.step(),
        site=site,
        loose="pictures",
    )


def renamed(seed):
    make = Maker(seed)
    script = f"const part = MARK;\npart.id = 'part-' + Math.floor(Math.random() * 1e9);\npart.animate({make.change(css=False)}, {make.tens(300, 500)});"
    text = make.together(make.by_style(0), make.mark(script))
    return case(
        "a page that names a part anew at every load",
        REFUSED,
        {"page.html": text},
        make.step(),
        loose="moments",
    )


def late(seed, name):
    make = Maker(seed)
    after = make.tens(240, 380)
    body, rule, _ = make.mark("")
    box = body.split("=")[1].split(">")[0]
    if name == "a box shown by a timer":
        text = make.together(
            make.by_style(0),
            (
                body.replace("></", " hidden></"),
                rule,
                f"setTimeout(() => {{ {box}.hidden = false; }}, {after});",
            ),
        )
        return case(name, SETTLED, {"page.html": text}, make.step())
    if name == "a picture that a timer adds":
        script = f"setTimeout(() => {{\n  const i = new Image();\n  i.src = 'late.svg';\n  {box}.append(i);\n}}, {after});"
        picture = f'<svg xmlns="http://www.w3.org/2000/svg" width="70" height="60"><circle cx="30" cy="30" r="{make.roll.randint(9, 28)}" fill="{make.colour()}"/></svg>'
        return case(
            name,
            SETTLED,
            {
                "page.html": make.together(make.by_script(0), (body, rule, script)),
                "late.svg": picture,
            },
            make.step(),
        )
    if name == "a font that the server holds back":
        body, rule, _ = make.by_text(0)
        text = make.together(
            (
                body,
                f"@font-face {{ font-family: f; src: url(f.ttf); }}\n{rule}".replace(
                    "white-space", "font-family: f; white-space"
                ),
                "",
            )
        )
        return case(
            name,
            SETTLED,
            {},
            make.step(),
            site={"page.html": {"text": text}, "f.ttf": {"font": True, "after": after}},
        )
    script = f"move.ready.then(() => setTimeout(() => {{ {box}.className = 'on'; }}, {after}));"
    going = f"#{box}.on {{ animation: later {make.tens(200, 400)}ms ease-out both; }}\n@keyframes later {{ {make.change(css=True)} }}"
    text = make.together(make.by_script(0), (body, f"{rule}\n{going}", script))
    size = make.size()
    steps = [
        {"arguments": [*size, "--save", "kept.json"]},
        {"arguments": ["--check", "kept.json"]},
    ]
    return case(name, SETTLED, {"page.html": text}, *steps, loose="moments")


LATE = [
    "a box shown by a timer",
    "a picture that a timer adds",
    "a font that the server holds back",
    "an animation that a timer starts",
]


def refused(seed, *names):
    make = Maker(seed)
    pieces = [make.by_script(0, make.tens(300, 500))]
    times = (
        ["--times", f"0,{make.tens(60, 120)},{make.tens(160, 280)},end"]
        if isinstance(REFUSALS[names[0]], tuple)
        else []
    )
    for name in names:
        what = REFUSALS[name]
        if isinstance(what, tuple):
            what = SEEN_BY[what[0]].replace("DRAW", what[1])
        pieces.append((what, "", "") if what.startswith("<") else make.mark(what))
    return case(
        " and ".join(names),
        REFUSED,
        {"page.html": make.together(*pieces)},
        make.step(*times),
    )


def damaged(seed, how):
    make = Maker(seed)
    first = (
        make.by_script(0, name="first")
        if how == "files that are not there"
        else make.by_style(0)
    )
    text = make.together(first, make.by_script(make.tens(60, 200)))
    bad = {
        "a script that throws": text.replace(
            "<script>\n", f"<script>\nsetTimeout(() => {make.words[0]}.gone.too, 40);\n"
        ).replace("\n</script>", f"\nthrow new Error('{make.words[1]}');\n</script>"),
        "a script that does not parse": text.replace(
            "<script>", f"<script>\nconst = {make.words[0]};\n</script>\n<script>"
        ),
        "tags that never close": text.replace("</div>", "")
        .replace("</script>", "")
        .replace("</style>", "</style><b><i><table><p"),
        "a page cut short": text[: int(len(text) * make.roll.uniform(0.4, 0.95))],
        "files that are not there": text.replace(
            "<style>", f'<link rel="stylesheet" href="{make.words[0]}.css">\n<style>'
        ).replace(
            "<script>",
            f'<img src="{make.words[1]}.png">\n<script src="{make.words[2]}.js"></script>\n<script>',
        ),
        "words and no markup": " ".join(make.roll.choices(WORDS, k=9)),
        "a message box": text.replace(
            "<script>", f"<script>\nalert('{make.words[0]}');"
        ),
        "an empty page": "",
    }[how]
    return case(how, DAMAGED, {"page.html": bad}, make.step())


DAMAGES = [
    "a script that throws",
    "a script that does not parse",
    "tags that never close",
    "a page cut short",
    "files that are not there",
    "words and no markup",
    "a message box",
    "an empty page",
]


def changed(seed, what):
    make = Maker(seed)
    body, rule, script = make.by_script(0, make.tens(300, 500))
    linked = page(
        "",
        f'<link rel="stylesheet" href="look.css">\n{body}',
        f'{script}\n</script>\n<script src="more.js">',
    )
    name = body.split("=")[1].split(">")[0]
    more = f"if (location.protocol) {name}.style.outline = '{make.roll.randint(2, 6)}px solid {make.colour()}';"
    files = {"page.html": linked, "look.css": rule, "more.js": more}
    other = {
        "its stylesheet": {
            "look.css": re.sub(
                r"top: (\d+)", lambda top: f"top: {int(top[1]) // 2}", rule
            )
        },
        "a script it loads": {"more.js": more.replace("outline", "borderRight")},
        "the page itself": {
            "page.html": linked.replace("f4efe4", make.colour(225, 250)[1:])
        },
        "nothing": {},
    }[what]
    size = make.size()
    steps = [
        {"arguments": [*size, "--save", "kept.json"]},
        {"files": other, "arguments": ["--check", "kept.json"]},
    ]
    return case(
        f"a second run after {what} changed"
        if other
        else "a second run with nothing changed",
        AGAIN,
        files,
        *steps,
    )


CHANGES = ["its stylesheet", "a script it loads", "the page itself", "nothing"]
ORDINARY = [
    "boxes moved by styles",
    "a box and a drawing moved by scripts",
    "text",
    "one box of each kind",
    "two that start a few ms apart",
]


def cases(seed):
    count = itertools.count()

    def next_seed():
        return f"{seed} {next(count)}"

    refusals = list(REFUSALS)
    return [
        *(ordinary(next_seed(), k) for k in ORDINARY),
        *(order(next_seed(), k) for k in ORDERS),
        drawing(next_seed()),
        many_keyframes(next_seed(), "a bar that grows at every seek"),
        *(layered(next_seed(), k) for k in ("one layer", "layers")),
        *(visit(next_seed(), k) for k in VISITS),
        visit_with_intro(next_seed()),
        *(chance(next_seed(), k) for k in CHANCES),
        served_by_chance(next_seed()),
        renamed(next_seed()),
        *(late(next_seed(), k) for k in LATE),
        *(refused(next_seed(), k) for k in refusals),
        refused(next_seed(), *random.Random(seed).sample(refusals[:8], 2)),
        *(damaged(next_seed(), k) for k in DAMAGES),
        *(changed(next_seed(), k) for k in CHANGES),
        visit(next_seed(), "what it keeps elsewhere", KEPT_ELSEWHERE),
    ]
