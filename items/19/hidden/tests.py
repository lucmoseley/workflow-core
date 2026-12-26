import json
import random
import re
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, "/trial/shared")
import pages
import runs
import trialset

SEED = trialset.seed_of(4819)
ROLL = random.Random(SEED)
WORD = "".join(ROLL.choices("abcdfg", k=5))
AT = Path("/tmp/limits")
STARTS = 4  # guess, #8587
OWN = Path("/tmp/own")
OWN_SUITE = "test/check-frames.test.py"
HERE = Path(__file__).resolve().parent
OPTIONS = "--times, --scale, --viewport, --wait, --timeout, --save and --check do what they do now"
CODES = "the same messages and exit codes 2, 4, 5 and 6"
LAST = "last does what it does now"
OTHERS = "the scripts that load check-frames.py write and print the same"
PICTURES = [
    (0, pages.visit, "the tab's history"),
    (1, pages.order, "a note at the third key frame that goes at the second seek"),
    (1, pages.order, "one pixel a shade darker at every seek"),
    (1, pages.layered, "layers"),
    (1, pages.chance, "Math.random"),
    (0, pages.late, "a box shown by a timer"),
    (6, pages.refused, "one that starts when another ends"),
    (0, pages.damaged, "files that are not there"),
    (1, pages.changed, "a script it loads"),
]


def shape(make, square):
    r, x = make.roll.randint(30, 60), make.roll.randint(90, 200)
    big = f"a{r} {r} 0 1 1 0 {2 * r}a{r} {r} 0 1 1 0-{2 * r}z"
    if square:
        big = f"h{r}v{2 * r}h-{2 * r}v-{2 * r}z"
    return f'<path fill-rule="evenodd" d="M{x} {90 - r}{big}M{x + 80} 60h{r}v{r}h-{r}z"'


def last(name, *arguments, other=False, hold=False, box=False, square=False):
    make = pages.Maker(f"{SEED} {name}")
    high = make.roll.choice([200, 400])
    ink, part = make.colour(), shape(make, square)
    asset = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200">{part} fill="{make.colour() if other else ink}"/></svg>'
    drawn = f'<svg width="{2 * high}" viewBox="0 0 400 200"><g id=logo>{part.replace("<path", "<path id=part")} fill="{ink}"/></g></svg>'
    if box:
        drawn = f'<img id=logo src="asset.svg" width={2 * high} height={high}><div id=part></div>'
    going = f"const move = part.animate({make.change(css=False).replace('width', 'opacity')}, {{ duration: {make.tens(300, 600)}, fill: 'both' }});"
    going += "" if hold else "\nmove.finished.then(() => move.cancel());"
    text = pages.page("", drawn, going, make.colour(225, 250))
    step = {
        "command": [runs.CHECKER, "last"],
        "arguments": ["--at", "#logo", "--asset", "asset.svg", *arguments],
    }
    return pages.case(name, LAST, {"page.html": text, "asset.svg": asset}, step)


def options(name, *arguments, limit=OPTIONS, **step):
    make = pages.Maker(f"{SEED} {name}")
    text = make.together(make.by_script(0, 450), make.by_style(make.tens(60, 200), 300))
    return pages.case(name, limit, {"page.html": text}, make.step(*arguments, **step))


def with_files(case, **files):
    for name, text in files.items():
        case["files"][name.replace("_", ".")] = text
    return case


def waiting(name, *arguments, limit=OPTIONS):
    make = pages.Maker(f"{SEED} {name}")
    body, rule, _ = make.mark("")
    box = body.split("=")[1].split(">")[0]
    script = f"setTimeout(() => {{\n  {box}.className = 'ready';\n  {box}.animate({make.change(css=False)}, {{ duration: {make.tens(300, 500)}, fill: 'both' }});\n}}, {make.tens(900, 1100)});"
    return pages.case(
        name,
        limit,
        {"page.html": make.together((body, rule, script))},
        make.step(*arguments),
    )


def restless():
    make = pages.Maker(f"{SEED} restless")
    script = f"setInterval(() => MARK.animate([{{ opacity: 0 }}, {{ opacity: 1 }}], 700), {make.tens(150, 300)});"
    return pages.case(
        "a page that keeps starting animations",
        pages.REFUSED,
        {"page.html": make.together(make.mark(script))},
        make.step(),
    )


def kept_by_hand(name, timeline):
    make = pages.Maker(f"{SEED} {name}")
    body, rule, script = make.by_script(0, 600)
    box = body.split("=")[1].split(">")[0]
    kept = {
        "page": "elsewhere",
        "viewport": {"width": make.roll.randint(50, 70) * 10, "height": 380},
        "scale": 1,
        "browser": "1.2.3",
    }
    kept["frames"] = [
        {"ms": t, "sha256": "none"}
        for t in (0, make.tens(100, 200), make.tens(300, 400), 600)
    ]
    if timeline:
        kept["timeline"] = [{"name": f"div#{box}", "ms": 0}]
    return with_files(
        pages.case(
            name,
            OPTIONS,
            {"page.html": make.together((body, rule, script))},
            {"arguments": ["--check", "kept.json"]},
        ),
        kept_json=json.dumps(kept),
    )


def served(name, site, *arguments):
    make = pages.Maker(f"{SEED} {name}")
    text = make.together(make.by_style(0))
    return pages.case(
        name,
        CODES,
        {},
        make.step(*arguments),
        site={"page.html": {"text": text, **site}},
    )


def another_script(name, script, *arguments, **step):
    make = pages.Maker(f"{SEED} {name}")
    text = make.together(
        make.by_script(0, 400), make.by_drawing(make.tens(60, 150), 400)
    )
    return pages.case(
        name,
        OTHERS,
        {"page.html": text},
        {
            "command": f"{runs.SCRIPTS}/{script}".split(),
            "arguments": list(arguments),
            **step,
        },
    )


def seams():
    make = pages.Maker(f"{SEED} seams")
    x, y, wide, high = (make.roll.randint(20, 40) for _ in range(4))
    gap = make.roll.randint(2, 6) / 10
    drawn = f"""<svg xmlns="http://www.w3.org/2000/svg" width="140" height="100">
<path id="a" d="M{x} {y}h{wide}v{high}h-{wide}z" fill="{make.colour()}"/>
<path id="b" d="M{x + wide + gap} {y}h{wide}v{high}h-{wide}z" fill="{make.colour()}"/>
</svg>
"""
    return pages.case(
        "check-seams.py",
        OTHERS,
        {"page.svg": drawn},
        {"command": [f"{runs.SCRIPTS}/check-seams.py"], "page": "page.svg"},
    )


def in_one_process():
    make = pages.Maker(f"{SEED} one process")
    body, rule, script = make.by_script(0, 400)
    first = make.together((body, rule, script), make.by_style(make.tens(60, 200), 300))
    was, now = re.search(r"background: (#\w+);", rule)[1], make.colour()
    second = first.replace(was, now).replace("duration: 400,", "duration: 520,")
    told = f"calls.py loads check-frames.py and calls read_timeline, key_times, open_page, seek_shots, seek, refuse_chain and still_note in one process, for page.html as it is, with {now} for {was} and 520 for 400, and as it was."
    return pages.case(
        "two pages that take turns at one address in one process",
        OTHERS,
        {"page.html": first, "first.txt": first, "second.txt": second},
        {
            "command": [str(HERE / "calls.py"), f"<repository>/{runs.SCRIPTS}"],
            "out": [],
            "told": [told],
        },
    )


def limits():
    roll = pages.Maker(f"{SEED} numbers").roll
    near = round(roll.uniform(90, 180), 1)
    return [
        *((code, make(f"{SEED} {what}", what)) for code, make, what in PICTURES),
        (
            0,
            options(
                "--times with moments out of order, twice and past the end, and a scale that is no whole number",
                "--times",
                f"end,{near},0,{near},99999,{round(near + 1.2, 1)}",
                "--scale",
                "1.5",
            ),
        ),
        (
            0,
            options(
                "--scale 2 and --save to a file",
                "--scale",
                "2",
                "--save",
                "kept.json",
                "--times",
                "0,end",
            ),
        ),
        (1, kept_by_hand("--check with hashes that no picture has", True)),
        (1, kept_by_hand("--check with a file that has no timeline", False)),
        (0, waiting("--wait for a part that comes late", "--wait", ".ready")),
        (
            4,
            waiting(
                "--wait for a part that never comes",
                "--wait",
                ".gone",
                "--timeout",
                "2500",
                limit=CODES,
            ),
        ),
        (0, served("a page that the server calls missing", {"status": 404})),
        (4, served("a page that never loads", {"never": True}, "--timeout", "2500")),
        (
            5,
            options(
                "a server that is not there",
                page=f"http://127.0.0.1:{ROLL.randint(81, 86)}/",
                limit=CODES,
            ),
        ),
        (2, options("a page that is not there", page=f"{WORD}.html", limit=CODES)),
        (2, options("--times with a word", "--times", f"0,{WORD}", limit=CODES)),
        (
            2,
            options(
                "--check together with --times",
                "--check",
                "page.html",
                "--times",
                "0",
                limit=CODES,
            ),
        ),
        (
            2,
            options(
                "--check with a file that holds no hashes",
                "--check",
                "page.html",
                limit=CODES,
            ),
        ),
        (
            2,
            options(
                "a viewport of one number",
                "--viewport",
                f"{ROLL.randint(300, 900)}",
                limit=CODES,
            ),
        ),
        (6, restless()),
        (0, last("a last frame that is the asset", square=True)),
        (
            1,
            last(
                "a last frame of another colour that an animation still holds",
                "--background",
                "#ffffff",
                "--margin",
                "9",
                hold=True,
                other=True,
            ),
        ),
        (0, last("an asset in a box", box=True)),
        (6, last("--at with two elements", "--at", "body, svg")),
        (0, in_one_process()),
        (1, seams()),
        (
            0,
            another_script(
                "contact-sheet.py",
                "contact-sheet.py",
                "--step",
                "400",
                "--desktop",
                "600x400",
            ),
        ),
        (
            0,
            another_script(
                "look.py scrub",
                "look.py scrub",
                "--step",
                "200",
                "--until",
                "600",
                "--width",
                "700",
                "--height",
                "400",
            ),
        ),
        (
            0,
            another_script(
                "look-renders.py contacts",
                "look-renders.py contacts",
                "--contact",
                "a=90,60",
                "--times",
                "0,end",
                "--width",
                "600",
                "--height",
                "400",
            ),
        ),
    ]


def test(named):
    i, limit = named
    if isinstance(limit, str):
        return own_suite(limit)
    code, case = limit
    at = AT / f"{i}"
    for _ in range(STARTS):
        want = runs.answers(runs.START, at, case)
        if want[-1]["exit code"] != code:
            continue
        failure = runs.compared(case, want, at)
        steady = failure is None or not runs.differences(
            want, runs.answers(runs.START, at, case)
        )
        if steady:
            return failure
    sys.exit(f"{case['name']}: the start is not steady, or it ends with {want[-1]}")


def parts_of_own_suite():
    shutil.copytree(runs.START / "test", OWN / "test")
    (OWN / "plugin").symlink_to(runs.WORK / "plugin")
    return re.findall(
        r"^class (\w+)\(unittest", (OWN / OWN_SUITE).read_text("utf-8"), re.MULTILINE
    )


def own_suite(part):
    limit = f"LIMIT: python3 {OWN_SUITE}, as it is at the start, still passes. Its part {part}: "
    for _ in range(trialset.TRIES):
        if runs.HUNG.is_set():
            return None
        try:
            run = subprocess.run(
                [sys.executable, OWN_SUITE, part],
                cwd=OWN,
                capture_output=True,
                text=True,
                errors="replace",
                timeout=runs.HUNG_S,
            )
        except subprocess.TimeoutExpired:
            runs.HUNG.set()
            return f"{limit}it still runs after {runs.HUNG_S} s."
        if run.returncode == 0:
            return None
    return f"{limit}it ends with exit code {run.returncode}:\n{run.stderr[-1200:]}"


if __name__ == "__main__":
    parts, cases = parts_of_own_suite(), limits()
    said = runs.over(list(enumerate([*parts, *cases])), test)
    told = [f for f in [*said[len(parts) :], *said[: len(parts)]] if f]
    runs.answer(len(said), told)
