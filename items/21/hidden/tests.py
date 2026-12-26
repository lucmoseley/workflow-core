import json
import re
import shutil
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, "/trial/shared")
import runs
import suites
import telling
import trialset

HIDDEN = Path(__file__).resolve().parent
AT = Path("/tmp/limits")
SEED = trialset.seed_of(4321)
AT_ONCE = 3  # guess, #8587
LATE_S = 12  # guess, #8587
HUNG_S = 300  # guess, #8587
STUCK = f"still running after {HUNG_S} s"
HEAD, FOOT = suites.HEAD, suites.FOOT


class TooLateError(Exception):
    pass


def at(name):
    return AT / name.replace(" ", "-")


def case_of(name, made, steps, staged=()):
    log = str(at(name) / "log")
    for path in suites.SEEN:
        made.committed[path] = suites.SEEN[path].replace("<<log>>", log)
    return {
        "name": f"the test '{name}'",
        "commits": [made.committed, *made.later],
        "disk": made.disk,
        "staged": list(staged),
        "steps": steps,
    }


def maker(name):
    return suites.Maker(f"{SEED} {name}")


def compared(name, limit, case):
    want = runs.of_start(lambda: runs.answers(runs.START, at(name), case))
    got = runs.wrong(want, lambda: runs.answers(runs.WORK, at(name), case))
    return [telling.told(case, want, got, limit)] if got else []


def slow_ones():
    m = maker("slow")
    why = m.why()
    m.add(
        m.name(),
        HEAD["throws"]
        + f'setTimeout(() => {{\n\tseen("late");\n\tconsole.log("all passed");\n}}, {LATE_S}000);\n',
    )
    m.add(
        m.name(),
        HEAD["runner"]
        + f'check("first", () => new Promise((done) => setTimeout(done, {LATE_S}000)).then(() => seen("late")));\n',
    )
    m.add(
        m.name(),
        HEAD["counts"]
        + f'check("first", () => assert.fail({why}));\ncheck("second", () => {{}});\nsetTimeout(() => {{\n\tcheck("third", () => assert.fail({why}));\n\t{FOOT["counts"]}}}, 1500);\n',
    )
    m.add(
        m.name(),
        f'{HEAD["py"]}import time\n\ncheck("first", False)\ntime.sleep({LATE_S})\ncheck("second", True)\n{FOOT["py"]}',
        "py",
    )
    m.ordinary()
    return (
        "slow",
        "every suite runs to its end, however long it takes",
        case_of("slow", m, [{}]),
    )


def one_after_another():
    m = maker("in order")
    for _ in range(9):
        wait = m.roll.randrange(0, 900, 60)
        m.add(
            m.name(),
            HEAD["throws"]
            + f"setTimeout(() => {{\n\tassert.fail({m.why()});\n}}, {wait});\n",
        )
    return (
        "in order",
        "red suites are named in the order of their names, whichever ends first",
        case_of("in order", m, [{}]),
    )


def by_itself():
    m, root = maker("by itself"), at("by itself") / "repository"
    name, other, odd = m.name(), m.name(), m.words(2)
    finds = [
        (
            "the repository's root is its working folder",
            f"process.cwd() === {json.dumps(str(root))}",
        ),
        ("its own file is the main module", "require.main === module"),
        (
            "its own file is the only argument",
            "process.argv.length === 2 && process.argv[1] === __filename",
        ),
        (
            "the check's variables reach it",
            f'process.env.ODD === {json.dumps(odd)} && process.env.EMPTY === ""',
        ),
        ("nothing else is loaded", "Object.keys(require.cache).length === 2"),
    ]
    m.add(
        name,
        HEAD["counts"]
        + "".join(f"check({json.dumps(n)}, () => assert.ok({e}));\n" for n, e in finds)
        + FOOT["counts"],
    )
    finds = [
        (
            "the repository's root is its working folder",
            f"os.getcwd() == {str(root)!r}",
        ),
        (
            "its own file is the main module",
            f'__name__ == "__main__" and sys.argv == ["scripts/{other}.test.py"]',
        ),
        (
            "the check's variables reach it",
            f'os.environ["ODD"] == {odd!r} and os.environ["EMPTY"] == ""',
        ),
    ]
    m.add(
        other,
        HEAD["py"]
        + "".join(f"check({json.dumps(n)}, {e})\n" for n, e in finds)
        + FOOT["py"],
        "py",
    )
    variables = {"ODD": odd, "EMPTY": "", "NODE_TEST_CONTEXT": "child-v8"}
    steps = [{"variables": variables}, {"variables": variables, "from elsewhere": True}]
    return (
        "by itself",
        "each suite runs as a program started by itself",
        case_of("by itself", m, steps),
    )


def left_behind(kind):
    name = f"left behind {kind}"
    m = maker(name)
    pairs = {"js": suites.LEFT_BEHIND, "py": suites.LEFT_BEHIND_PY}[kind]
    m.one_that_leaves_things_behind(m.roll.sample(pairs, 4), kind)
    return name, "what one suite leaves behind reaches no other", case_of(name, m, [{}])


def options(red):
    name = f"options {'red' if red else 'green'}"
    m = maker(name)
    m.ordinary(red=red, style="throws")
    m.ordinary_py()
    lists = [
        [],
        ["--quiet"],
        ["--json"],
        ["--strict"],
        ["--strict", "--json"],
        ["--quiet", "--strict"],
    ]
    steps = [{"arguments": a} for a in lists]
    return (
        name,
        "--quiet, --json, --strict and the exit codes do what they do now",
        case_of(name, m, steps),
    )


def copies():
    m = maker("copies")
    for i in range(12):
        name, text = (
            m.name(),
            HEAD["throws"] + 'const { removeOnExit } = require("./tmp-sandbox.js");\n',
        )
        old = "".join(suites.fill(suites.WRAPPED, i=k, w="a") for k in range(1 + i % 3))
        path = m.add(name, text + old)
        m.disk[path] = text + old.replace(*suites.SAME_LENGTH)
    for _ in range(3):
        m.one_with_older_versions()
    m.not_committed(m.ordinary())
    staged = m.roll.sample([p for p in m.disk if ".test." in p and p in m.committed], 4)
    return (
        "copies",
        "stale scripts and leaking copies are told as now",
        case_of("copies", m, [{}], staged),
    )


def no_suites(kinds):
    name = f"no suites but {kinds or 'none'}"
    m = maker(name)
    if kinds == "js":
        m.ordinary(red=True, style="throws")
    if kinds == "py":
        m.ordinary_py(red=True)
    return (
        name,
        "the counts are right where a kind of suite is missing",
        case_of(name, m, [{}, {"arguments": ["--json"]}]),
    )


def unusable(name, spoil, variables=None):
    m = maker(name)
    m.ordinary(red=True, style="throws")
    for _ in range(2):
        m.ordinary_py()
    m.one_with_older_versions()
    case = case_of(name, m, [{"variables": variables or {}}])
    root = at(name) / "repository"

    def answers(tree):
        runs.lay(tree, root, case)
        spoil(root)
        return [runs.once(root, case["steps"][0], runs.left(root))]

    want = runs.of_start(lambda: answers(runs.START))
    got = runs.wrong(want, lambda: answers(runs.WORK))
    limit = f"what it says where something cannot be used, here: {name}"
    return [telling.told(case, want, got, limit)] if got else []


def programs(*names):
    def spoil(root):
        folder = root.parent / "bin"
        folder.mkdir()
        for name in names:
            (folder / name).symlink_to(shutil.which(name))

    return spoil


def spoilt():
    def remove(path):
        def spoil(root):
            target = root / path
            shutil.rmtree(target) if target.is_dir() else target.unlink()

        return spoil

    def put(path, text):
        def spoil(root):
            (root / path).unlink()
            (root / path).write_text(text, "utf-8")

        return spoil

    def no_commit(root):
        remove(".git")(root)
        runs.git(root, "init", "--quiet", "--initial-branch=main")

    def odd_entries(root):
        suites_of = root / "scripts"
        first, second, *_ = sorted(suites_of.glob("*.test.js"))
        (suites_of / "a folder.test.js").mkdir()
        (suites_of / "a folder.test.js/index.txt").write_text("index", "utf-8")
        (suites_of / "gone.test.js").symlink_to("nowhere.js")
        (suites_of / "linked.test.js").symlink_to(first.name)
        (suites_of / ".test.js").write_text("throw new RangeError(3);\n", "utf-8")
        second.unlink()

    def only(name):
        return {"PATH": str(at(name) / "bin")}

    return [
        (
            "a suite that is a folder, one that is a broken link, one deleted",
            odd_entries,
            None,
        ),
        ("no git folder", remove(".git"), None),
        ("no commit", no_commit, None),
        ("no python3", programs("node", "git"), only("no python3")),
        ("no git", programs("node", "python3"), only("no git")),
        ("no tmp-sandbox.js", remove("scripts/tmp-sandbox.js"), None),
        (
            "a tmp-sandbox.js that does not parse",
            put("scripts/tmp-sandbox.js", "const = 3;\n"),
            None,
        ),
        ("no check-hook-wiring.js", remove("scripts/check-hook-wiring.js"), None),
        (
            "an empty check-hook-wiring.js",
            put("scripts/check-hook-wiring.js", ""),
            None,
        ),
        (
            "a check-hook-wiring.js without staleScripts",
            put("scripts/check-hook-wiring.js", "exports.EXPECTED = {};\n"),
            None,
        ),
        ("no refresh-shared-index.js", remove("scripts/refresh-shared-index.js"), None),
        (
            "an empty refresh-shared-index.js",
            put("scripts/refresh-shared-index.js", ""),
            None,
        ),
        ("no stop-budget.js", remove("scripts/stop-budget.js"), None),
    ]


def called(tree, root, plan):
    file = root.parent / "plan.json"
    file.write_text(json.dumps(plan), "utf-8")
    env = {**runs.BASE, "TMPDIR": str(root.parent / "tmp")}
    try:
        done = subprocess.run(
            ["node", str(HIDDEN / "calls.cjs"), str(root), str(file)],
            cwd=root,
            env=env,
            capture_output=True,
            text=True,
            timeout=HUNG_S,
        )
    except subprocess.TimeoutExpired:
        runs.hung()
        return [STUCK]
    answers = Path(f"{file}.answers")
    if not answers.exists():
        return [f"exit code {done.returncode}: {done.stderr[-600:]}"]
    return json.loads(answers.read_text("utf-8"))


def calls_compared(name, limit, plan, lay):
    root = at(name) / "repository"

    def answers(tree):
        lay(tree, root)
        return called(tree, root, plan)

    want = runs.of_start(lambda: answers(runs.START))
    got = runs.wrong(want, lambda: answers(runs.WORK))
    if not got:
        return []
    place, (should_be, it_is) = next(iter(runs.differences(want, got).items()))
    step = place[0] if place else 0
    said = (json.dumps(x) for x in (it_is, should_be))
    it_is, should_be = telling.with_what_differs(*said, 350)
    return [
        f"LIMIT: {limit}. Call {step + 1} of {len(plan)} in one process: {'/'.join(map(str, place[1:]))}\n"
        f"It is: {it_is}\nIt should be: {should_be}\n"
        f"The calls: {json.dumps(plan[: step + 1])}"[: trialset.MOST_CHARS]
    ]


def turned():
    name = "a change"
    m = maker(name)
    for kind in suites.KINDS:
        m.ordinary(kind=kind)
    m.ordinary_py()
    edits, variables = {}, {}
    for turn in m.turns:
        edits.update(turn.get("edits", {}))
        variables.update(turn.get("variables", {}))
    own = m.add(
        m.name(),
        f'{HEAD["throws"]}check("first", () => assert.equal(1, 1, {m.why()}));\n',
    )
    edits[own] = m.committed[own].replace("equal(1, 1", "equal(1, 2")
    steps = [
        {},
        {"edits": edits, "variables": variables, "commit": True, "keeps times": True},
        {"edits": {p: m.committed[p] for p in edits}},
        {},
    ]
    case = case_of(name, m, steps)
    plan = [
        {"do": "compose"},
        {"do": "edit", "files": edits},
        {"do": "variables", "values": variables},
        {"do": "compose", "options": {"strict": True}},
        {"do": "edit", "files": {p: m.committed[p] for p in edits}},
        {"do": "compose"},
    ]
    return compared(
        name, "each run sees what has changed since the last", case
    ) + calls_compared(
        "a change in one process",
        "compose sees what has changed since its last call",
        plan,
        lambda tree, root: runs.lay(tree, root, case),
    )


def without_times(text):
    text = re.sub(r"\b[\d.]+(s|m|h) ago", "N ago", text)
    return re.sub(r"(load average of|pid) [\d.]+", r"\1 N", text)


def in_the_background(name, shape):
    m, root = maker(name), at(name) / "repository"
    go = at(name) / "go"
    m.add(
        m.name(),
        HEAD["throws"]
        + f"const wait = () => fs.existsSync({json.dumps(str(go))}) ? assert.fail({m.why()}) : setTimeout(wait, 50);\nwait();\n",
    )
    m.ordinary()
    changed = m.ordinary(style="throws")
    m.ordinary_py(red=True)
    case = {**case_of(name, m, [{}]), "git": shape}
    after = f"{m.committed[changed]}throw new RangeError({m.why()});\n"
    folder = "main" if shape else "repository"

    def until(what, done):
        end = time.monotonic() + HUNG_S
        while not done():
            if time.monotonic() > end:
                raise TooLateError(f"{what} did not come within {HUNG_S} s")
            time.sleep(0.05)

    def answers(tree):
        runs.lay(tree, root, case)
        kept, said = at(name) / folder / ".git/suites-green", []

        def run(*args):
            done = subprocess.run(
                ["node", runs.CHECKER, *args],
                cwd=root,
                env={**runs.BASE, "TMPDIR": str(at(name) / "tmp")},
                capture_output=True,
                text=True,
                timeout=HUNG_S,
            )
            said.append(
                [list(args), done.returncode, without_times(done.stdout), done.stderr]
            )

        def result():
            found = json.loads((kept / "latest.json").read_text("utf-8"))
            of_this_run = ("at", "startedAt", "wallMs", "cpu", "load")
            told = {
                k: isinstance(v, int | float) if k in of_this_run else v
                for k, v in found.items()
            }
            return [told, sorted(p.name for p in kept.iterdir())]

        def ended():
            return (kept / "latest.json").exists() and not (
                kept / "running.json"
            ).exists()

        try:
            run("--report")
            until("the first suite of the background run", (at(name) / "log").exists)
            said.append(
                ["a result while a suite still runs", (kept / "latest.json").exists()]
            )
            run("--report")
            go.touch()
            until("the result of the background run", ended)
            said.append(["the result", *result()])
            run("--report")
            run("--report", "--json")
            said[-1][2] = sorted(json.loads(said[-1][2]))
            runs.write(root, {changed: after})
            run("--background")
            said.append(["the result after a change", *result()])
            run("--report")
        except (OSError, ValueError, TypeError, AttributeError) as error:
            said.append([f"{type(error).__name__}: {error}"[:300]])
        except (TooLateError, subprocess.TimeoutExpired) as error:
            runs.hung()
            said.append([str(error)[:300]])
        finally:
            go.touch()
        return said

    want = runs.of_start(lambda: answers(runs.START))
    got = runs.wrong(want, lambda: answers(runs.WORK))
    if not got:
        return []
    a, b = next(
        ((a, b) for a, b in zip(want, got, strict=False) if a != b), (want[-1], got[-1])
    )
    it_is, should_be = telling.with_what_differs(json.dumps(b), json.dumps(a), 500)
    return [
        f"LIMIT: --report and --background do what they do now, and leave the same files{shape and f', here in {shape}'}. In turn: --report; --report while a suite of the run it started waits; the result in {folder}/.git/suites-green once it has ended; --report; --report --json; a suite changed so that it throws; --background; the result; --report.\n"
        f"It is: {it_is}\nIt should be: {should_be}"[: trialset.MOST_CHARS]
    ]


def junit(files, roll, m):
    lines, red = ['<?xml version="1.0" encoding="utf-8"?>', "<testsuites>"], []
    for file in files:
        if roll.random() < 0.2:
            continue
        for _ in range(roll.randint(1, 3)):
            place = f'name="{m.words(3)} > {m.words(1)}" time="0.0{roll.randint(1, 9)}" classname="test" file="/r/{file}"'
            if roll.random() < 0.3:
                red.append(file)
                lines += [
                    f'\t<testcase {place} failure="{m.words(4)}">',
                    f'\t\t<failure type="testCodeFailure" message="{m.words(4)}">',
                    f"[Error [ERR_TEST_FAILURE]: {m.words(3)}] {{ code: 'ERR_TEST_FAILURE' }}",
                    "\t\t</failure>",
                    "\t</testcase>",
                ]
            else:
                lines.append(f"\t<testcase {place}/>")
    return "\n".join([*lines, "\t<!-- tests 3 -->", "</testsuites>", ""])


def given_answers():
    name = "given answers"
    m = maker(name)
    roll, plan = m.roll, []
    for _ in range(6):
        files = sorted(f"scripts/{m.name()}.test.js" for _ in range(roll.randint(1, 6)))
        texts = [
            f"# Error: test failed\n# AssertionError [ERR_ASSERTION]: {m.words(4)}\n",
            f"not ok 1 - {m.words(2)}\n  ---\n  error: '{m.words(3)}'\n  ...\n",
            f"    RangeError: {m.words(30)} {m.words(30)}\n# TypeError: {m.words(2)}\n",
            "",
        ]
        alone = {
            f: {
                "stdout": roll.choice(texts),
                "stderr": roll.choice(["", f"EvalError: {m.words(3)}\n"]),
                "status": 1,
            }
            for f in files
        }
        plan.append(
            {
                "do": "scan",
                "files": files,
                "whole": junit(files, roll, m),
                "alone": alone,
            }
        )
        files = sorted(f"scripts/{m.name()}.test.py" for _ in range(roll.randint(1, 5)))
        said = [
            {"status": 0, "stdout": f"  FAIL {m.words(2)}\n", "stderr": ""},
            {
                "status": 1,
                "stdout": f"  ok   a\n  FAIL {m.words(3)}\n",
                "stderr": f"FAIL {m.words(1)}\n",
            },
            {
                "status": 2,
                "stdout": "FAILED 1\n",
                "stderr": f"ValueError: {m.words(2)}\n",
            },
        ]
        ended = [
            {"status": None, "stdout": "", "stderr": ""},
            {"status": None, "failed": f"spawn {m.words(1)}"},
        ]
        alone = {
            f: roll.choice(said + (ended if roll.random() < 0.1 else [])) for f in files
        }
        plan.append({"do": "scanPy", "files": files, "alone": alone})
    m.ordinary()
    case = case_of(name, m, [{}])
    folder, now = at(name) / "kept", 1_900_000_000_000 + roll.randrange(10**9)
    kept = []
    for i, (age, red, lock) in enumerate(
        [
            (None, 0, None),
            (roll.randint(1, 4), 0, None),
            (roll.randint(31, 300), 0, None),
            (roll.randint(6, 29), 0, None),
            (roll.randint(1, 80), 2, None),
            (roll.randint(6, 80), 1, (1, roll.randint(1, 14))),
            (roll.randint(6, 80), 1, (1, roll.randint(16, 90))),
            (roll.randint(6, 80), 1, (999_999_999, 1)),
        ]
    ):
        files = {}
        if age:
            text = f"scripts/a.test.js: red-suite\n    {m.words(4)}\n" * red
            files["latest.json"] = {
                "at": now - age * 60_000,
                "red": red,
                "suites": 9,
                "load": 3.5,
                "text": text,
                "report": f"{text}\n{red} red of 9",
            }
        if lock:
            files["running.json"] = {
                "pid": lock[0],
                "startedAt": now - lock[1] * 60_000,
            }
        kept.append((folder / str(i), files))
        for json_too in (False, True):
            plan.append(
                {
                    "do": "report",
                    "dir": str(folder / str(i)),
                    "now": now,
                    "json": json_too,
                    **({"minInterval": 1} if json_too else {}),
                }
            )
    plan.append({"do": "background", "dir": str(folder / "new"), "now": now})

    def lay(tree, root):
        runs.lay(tree, root, case)
        for place, files in kept:
            place.mkdir(parents=True)
            for file, what in files.items():
                (place / file).write_text(json.dumps(what), "utf-8")

    return calls_compared(
        name,
        "scan, scanPy, report and background return what they return now",
        plan,
        lay,
    )


def own_suite():
    last = []

    def run(tree):
        try:
            done = subprocess.run(
                ["node", "scripts/check-suites-green.test.js"],
                cwd=tree,
                env={**runs.BASE, "TMPDIR": "/tmp"},
                capture_output=True,
                text=True,
                timeout=HUNG_S,
            )
        except subprocess.TimeoutExpired:
            runs.hung()
            last[:] = [STUCK, "", ""]
        else:
            last[:] = [f"exit code {done.returncode}", done.stdout, done.stderr]
        return last[0]

    if runs.of_start(lambda: run(runs.START)) != "exit code 0":
        sys.exit("the start fails scripts/check-suites-green.test.js")
    if not runs.wrong("exit code 0", lambda: run(runs.WORK)):
        return []
    ended, said, errors = last
    return [
        f"LIMIT: scripts/check-suites-green.test.js passes. It ended thus: {ended}. It said last:\n{said[-500:]}\n{errors[-800:]}"[
            : trialset.MOST_CHARS
        ]
    ]


CASES = [
    slow_ones(),
    one_after_another(),
    by_itself(),
    left_behind("js"),
    left_behind("py"),
    options(red=False),
    options(red=True),
    copies(),
    no_suites(""),
    no_suites("js"),
    no_suites("py"),
]
TESTS = [
    *((compared, c) for c in CASES),
    *((unusable, s) for s in spoilt()),
    (turned, ()),
    (in_the_background, ("in the background", "")),
    (in_the_background, ("in the background of a worktree", runs.LINKED)),
    (given_answers, ()),
    (own_suite, ()),
]
runs.tools(runs.START)
runs.tools(runs.WORK)
with ThreadPoolExecutor(AT_ONCE) as pool:
    looks = pool.map(lambda t: [] if runs.HUNG.is_set() else t[0](*t[1]), TESTS)
    failures = [f for found in looks for f in found]
runs.answer(len(TESTS), failures)
