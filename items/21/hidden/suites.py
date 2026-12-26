import json
import random

import runs

WORDS = (
    "ledger roster index record note table margin chapter shelf column entry title "
    "cluster batch receipt outline footer anchor section digest stamp queue bracket "
    "plain stale narrow late double missing spare quiet early nested bare open empty"
).split()

SEEN = {
    "scripts/seen.js": """const fs = require("node:fs");
const assert = require("node:assert");
const path = require("node:path");
const write = fs.appendFileSync;
const names = (o) => Object.getOwnPropertyNames(o);
module.exports = (file) => {
	const say = (what) => write("<<log>>", `${JSON.stringify([path.basename(file), what])}\\n`);
	say({
		process: process.pid,
		program: process.argv.slice(1),
		"main module": require.main ? require.main.filename : null,
		"working folder": process.cwd(),
		umask: process.umask(),
		"exit code": process.exitCode ?? null,
		environment: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("NODE_TEST_"))),
		"loaded modules": Object.keys(require.cache).map((f) => path.basename(f)),
		handlers: ["exit", "beforeExit", "uncaughtException", "unhandledRejection", "SIGTERM", "SIGINT"].map((e) => process.listenerCount(e)),
		globals: names(globalThis),
		"names in fs, path, assert, process, console, Array, Object, String": [fs, path, assert, process, console, Array.prototype, Object.prototype, String.prototype].map((o) => names(o).length),
		"length of readFileSync, existsSync, writeFileSync, equal, log, exit, now, parse": [fs.readFileSync, fs.existsSync, fs.writeFileSync, assert.equal, console.log, process.exit, Date.now, JSON.parse].map((f) => String(f).length),
	});
	return say;
};
""",
    "scripts/seen.py": """import builtins
import json
import os
import sys


def seen(file):
    def say(what):
        with open("<<log>>", "a") as log:
            log.write(json.dumps([os.path.basename(file), what]) + "\\n")

    mask = os.umask(0)
    os.umask(mask)
    say({
        "process": os.getpid(),
        "program": sys.argv,
        "main module": getattr(sys.modules["__main__"], "__file__", None),
        "working folder": os.getcwd(),
        "umask": mask,
        "environment": {k: v for k, v in os.environ.items() if not k.startswith("NODE_TEST_")},
        "loaded modules": sorted(k for k, m in sys.modules.items() if "/scripts/" in (getattr(m, "__file__", None) or "")),
        "sys.path": sys.path,
        "names in builtins, os, json": [len(dir(m)) for m in (builtins, os, json)],
    })
    return say
""",
}

NEEDS = """const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
"""
HEAD = {
    "counts": NEEDS
    + """const seen = require("./seen.js")(__filename);
let failures = 0;
const check = (name, fn) => {
	seen(name);
	try {
		fn();
		console.log(`  ok   ${name}`);
	} catch (e) {
		failures++;
		console.log(`  FAIL ${name}\\n       ${e.message}`);
	}
};
""",
    "throws": NEEDS
    + """const seen = require("./seen.js")(__filename);
const check = (name, fn) => {
	seen(name);
	fn();
	console.log(`  ok   ${name}`);
};
""",
    "runner": NEEDS
    + """const { after, describe, test } = require("node:test");
const seen = require("./seen.js")(__filename);
const check = (name, fn) => test(name, () => (seen(name), fn()));
""",
    "py": """import os
import sys

from seen import seen

say = seen(__file__)
failures = 0


def check(name, fine):
    global failures
    say(name)
    failures += not fine
    print(("  ok   " if fine else "  FAIL ") + name)


""",
}
FOOT = {
    "counts": 'console.log(failures ? `FAILED ${failures}` : "all passed");\nprocess.exit(failures ? 1 : 0);\n',
    "throws": 'console.log("all passed");\n',
    "runner": "",
    "py": 'print("FAILED %d" % failures if failures else "all passed")\nsys.exit(1 if failures else 0)\n',
}

LEFT_BEHIND = [
    (
        "globalThis.<<w>> = 1;",
        'assert.equal(typeof globalThis.<<w>>, "undefined", <<why>>);',
    ),
    (
        'process.env.<<w>> = "left";',
        "assert.equal(process.env.<<w>>, undefined, <<why>>);",
    ),
    (
        "process.chdir(os.tmpdir());",
        'assert.ok(fs.existsSync("scripts/seen.js"), <<why>>);',
    ),
    (
        'require("./<<shared>>.js").cap = 3;',
        'assert.equal(require("./<<shared>>.js").cap, 10, <<why>>);',
    ),
    ("Array.prototype.<<w>> = 1;", "for (const k in []) assert.fail(k + <<why>>);"),
    (
        "fs.existsSync = () => true;",
        'assert.equal(fs.existsSync("no/such"), false, <<why>>);',
    ),
    ("Date.now = () => 0;", "assert.ok(Date.now() > 1, <<why>>);"),
    ("process.argv.push(<<why>>);", "assert.equal(process.argv.length, 2, <<why>>);"),
    ("JSON.parse = () => ({});", 'assert.equal(JSON.parse("[1]").length, 1, <<why>>);'),
    (
        'process.on("<<w>>", () => {});',
        'assert.equal(process.listenerCount("<<w>>"), 0, <<why>>);',
    ),
    ("process.umask(0o077);", "assert.notEqual(process.umask(), 0o077, <<why>>);"),
    ("assert.equal = () => {};", "assert.equal(1, 2, <<why>>);"),
    ('process.on("uncaughtException", () => {});', "throw new RangeError(<<why>>);"),
]
LEFT_BEHIND_PY = [
    ('os.environ["<<w>>"] = "left"', 'check(<<why>>, "<<w>>" not in os.environ)'),
    ('os.chdir("/")', 'check(<<why>>, os.path.exists("scripts/seen.py"))'),
    (
        "import seen as shared\nshared.<<w>> = 3",
        'import seen as shared\ncheck(<<why>>, not hasattr(shared, "<<w>>"))',
    ),
    ("sys.argv.append(<<why>>)", "check(<<why>>, len(sys.argv) == 1)"),
    (
        "import builtins\nbuiltins.<<w>> = 1",
        'import builtins\ncheck(<<why>>, not hasattr(builtins, "<<w>>"))',
    ),
    (
        "os.path.exists = lambda p: True",
        'check(<<why>>, not os.path.exists("no/such"))',
    ),
    (
        "import json\njson.loads = str",
        'import json\ncheck(<<why>>, json.loads("[1]") == [1])',
    ),
]

ENDINGS = [
    "const = 3;\n",
    '<<throws>>require("./<<w>>.js");\n',
    '<<throws>>console.log("all passed");\nprocess.exit(3);\n',
    '<<throws>>process.exitCode = 1;\nconsole.log("all passed");\n',
    '<<throws>>process.kill(process.pid, "SIGTERM");\nsetTimeout(() => {}, 9e6);\n',
    '<<throws>>fs.writeSync(2, "RangeError: " + <<why>> + "\\n");\nprocess.kill(process.pid, "SIGKILL");\nsetTimeout(() => {}, 9e6);\n',
    "<<throws>>throw <<why>>;\n",
    "<<throws>>class LedgerError extends Error {}\nthrow new LedgerError(<<why>>);\n",
    '<<throws>>console.log("all passed");\nsetTimeout(() => {\n\tseen("late");\n\tthrow new RangeError(<<why>>);\n}, <<ms>>);\n',
    "<<throws>>Promise.reject(new TypeError(<<why>>));\n",
    '<<throws>>process.on("exit", () => {\n\tfs.writeSync(1, "SyntaxError: " + <<why>>);\n\tprocess.exitCode = 1;\n});\n',
    '<<throws>>const { spawnSync } = require("node:child_process");\nconst args = ["-e", "throw new EvalError(process.argv[1])", <<why>>];\nprocess.exit(spawnSync(process.execPath, args, { stdio: "inherit" }).status);\n',
    '<<runner>>process.on("exit", () => { process.exitCode = 0; });\ncheck("first", () => {});\ncheck("second", () => assert.equal(1, 2, <<why>>));\n',
    '<<runner>>process.on("exit", () => { process.exitCode = 5; });\ncheck("first", () => {});\n',
    '<<runner>>after(() => assert.fail(<<why>>));\ncheck("first", () => {});\n',
    '<<runner>>test("outer", async (t) => {\n\tawait t.test("inner", () => assert.equal(1, 2, <<why>>));\n\tseen("after");\n});\n',
    '<<runner>>check("first", () => assert.fail("moved\\nRangeError: " + <<why>>));\n',
    '<<runner>>test("first", () => process.exit(0));\ncheck("second", () => assert.fail(<<why>>));\n',
    '<<throws>>console.log("FAIL " + <<why>>);\nconsole.error("Error: " + <<why>>);\nconsole.log("not ok 1 - scripts/x.test.js\\n# fail 1\\nFAILED 1");\n',
    "",
    "// <<w>>\n",
    "<<runner>>describe(<<why>>, () => {});\n",
    '<<runner>>test.skip("first", () => assert.fail(<<why>>));\ntest("second", { todo: true }, () => {});\ncheck("third", () => {});\n',
    'import assert from "node:assert";\nimport fs from "node:fs";\nassert.ok(fs.existsSync(import.meta.filename));\nassert.equal(1, 2, <<why>>);\n',
    "<<throws>>if (process.argv.length === 2) return;\nthrow new Error(<<why>>);\n",
    "\ufeffconst x = 1;\r\nthrow new RangeError(<<why>>);\r\n",
    '<<throws>>for (let i = 0; i < <<n>>; i++) console.log("line " + i + " of the long report");\nassert.equal(1, 2, <<why>>);\n',
    '<<throws>>fs.writeSync(2, Buffer.from([0x9f, 0, 0xc3, 0x28, 10]));\nfs.writeSync(2, "\\x1b[31mTypeError: red\\x1b[0m\\nTAP version 13\\nBail out!\\n1..0\\n");\nassert.equal(1, 2, <<why>>);\n',
    '<<throws>>setTimeout(() => {\n\tseen("late");\n\tassert.fail(<<why>>);\n}, <<long>>);\n',
    '<<throws>>setTimeout(() => {\n\tseen("late");\n\tconsole.log("all passed");\n}, <<long>>);\n',
    'import assert from "node:assert";\nimport { createRequire } from "node:module";\nconst seen = createRequire(import.meta.url)("./seen.js")(import.meta.filename);\nseen("waits for what never comes");\nawait new Promise(() => {});\nassert.equal(1, 2, <<why>>);\n',
    '<<throws>>const { spawn } = require("node:child_process");\nconst late = ["-e", "setTimeout(() => console.log(process.argv[1]), <<long>>)", "RangeError: " + <<why>>];\nspawn(process.execPath, late, { detached: true, stdio: ["ignore", "inherit", "ignore"] });\nprocess.exit(1);\n',
]
ENDINGS_PY = [
    "<<py>>raise ValueError(<<why>>)\n",
    "def x(:\n",
    '<<py>>print("  FAIL " + <<why>>)\n',
    '<<py>>print("FAIL second", file=sys.stderr, flush=True)\nprint("  FAIL " + <<why>>)\nsys.exit(2)\n',
    '<<py>>sys.exit("FAIL " + <<why>>)\n',
    '<<py>>print("FAILED 1")\nsys.exit(1)\n',
    "",
    "import unittest\n\n\nclass Ledger(unittest.TestCase):\n    def test_a(self):\n        self.assertEqual(1, 2, <<why>>)\n\n\nunittest.main()\n",
    "<<py>>import time\n\ntime.sleep(<<s>>)\ncheck(<<why>>, False)\nsys.exit(1)\n",
]
KINDS = ["own", "data", "helper", "page", "variable", "history"]
KILLED_PY = "<<py>>import signal\n\ncheck(<<why>>, False)\nsys.stdout.flush()\nos.kill(os.getpid(), signal.SIGKILL)\n"
LAST = "\u00ff"

BARE = 'const dir<<i>> = () => fs.mkdtempSync(path.join(os.tmpdir(), "<<w>>-"));\n'
WRAPPED = 'const dir<<i>> = () => removeOnExit(fs.mkdtempSync(path.join(os.tmpdir(), "<<w>>-")));\n'
SAME_LENGTH = ("removeOnExit(", "String/****/(")
MENTIONED = [
    "// fs.mkdtempSync(x)\n",
    "/* a\n   mkdtempSync(x) */\n",
    'const say<<i>> = "fs.mkdtempSync(x)";\n',
    "const re<<i>> = /['\"`]mkdtempSync\\(x/g;\n",
    "const deep<<i>> = `${[1].map((v) => `mkdtempSync(${v})`)}`;\n",
]
ODD_WORDS = [
    "",
    "",
    "",
    " # 3",
    " C:\\new\\table",
    "\ta tab",
    " \u2014 wide \u2192 \U0001f4da",
    " \"quoted\" & 'single' <b>",
    " 100% %s ${x} `y`",
    "  ",
    "\nand a second line",
    " long" * 80,
    " Error: inner",
]


def fill(text, **values):
    for _ in range(2):
        for name, value in values.items():
            text = text.replace(f"<<{name}>>", str(value))
    return text


class Maker:
    def __init__(self, seed):
        self.roll = random.Random(seed)
        self.used = set()
        self.committed = dict(SEEN)
        self.later = []
        self.disk = {}
        self.staged = []
        self.turns = []

    def words(self, n):
        return " ".join(self.roll.sample(WORDS, n))

    def name(self, last=False):
        while True:
            odd = (
                LAST
                if last
                else self.roll.choice(
                    ["", "", "", "", "", "-", "\u00e9", "Z ", "_", "0."]
                )
            )
            name = odd + self.words(3).replace(" ", "-")
            if name not in self.used:
                self.used.add(name)
                return name

    def why(self, escaped=None):
        if escaped is None:
            escaped = self.roll.random() < 0.5
        return json.dumps(
            self.words(5) + self.roll.choice(ODD_WORDS), ensure_ascii=escaped
        )

    def odd(self, text, kind="js", last=False):
        values = {
            **HEAD,
            "why": self.why(False if kind == "py" else None),
            "w": self.words(2).replace(" ", "_"),
            "ms": self.roll.randint(20, 200),
            "long": self.roll.randint(1200, 1900),
            "s": self.roll.randint(12, 19) / 10,
            "n": self.roll.randint(6000, 9000),
        }
        return self.add(self.name(last), fill(text, **values), kind)

    def add(self, name, text, kind="js"):
        path = f"scripts/{name}.test.{kind}"
        self.committed[path] = text
        return path

    def script_and_what_turns_it(self, name, kind):
        w, n, title = self.words(1), self.roll.randint(4, 40), self.words(3).title()
        script = f"scripts/{name}.js"
        if kind == "own":
            text = 'const GAP = "<<gap>>";\nmodule.exports = (t) => t.toLowerCase().split(" ").join(GAP);\n'
            self.committed[script] = fill(text, gap="-")
            wrong = {"edits": {script: fill(text, gap="_")}}
            return (
                f"run({json.dumps(title)}), {json.dumps(title.lower().replace(' ', '-'))}",
                wrong,
            )
        if kind in ("data", "page"):
            path = f"{'scripts' if kind == 'data' else 'docs'}/{name}.json"
            self.committed[path] = json.dumps({w: n + 10})
            self.committed[script] = (
                f'const fs = require("node:fs");\nconst file = `${{__dirname}}/../{path}`;\n'
                f'module.exports = () => JSON.parse(fs.readFileSync(file, "utf8")).{w};\n'
            )
            return f"run(), {n + 10}", {"edits": {path: json.dumps({w: n + 50})}}
        if kind == "helper":
            path = f"scripts/{name}-lib.js"
            self.committed[path] = f"module.exports = {n + 10};\n"
            self.committed[script] = (
                f'module.exports = (k) => k + require("./{name}-lib.js");\n'
            )
            return f"run(1), {n + 11}", {
                "edits": {path: f"module.exports = {n + 50};\n"}
            }
        if kind == "variable":
            variable = f"{w.upper()}_{n}"
            self.committed[script] = (
                f'module.exports = () => process.env.{variable} || "none";\n'
            )
            return 'run(), "none"', {"variables": {variable: "set"}}
        self.committed[script] = (
            'const { execFileSync } = require("node:child_process");\n'
            'const args = ["log", "-1", "--format=%s"];\n'
            'module.exports = () => execFileSync("git", args, { encoding: "utf8" }).slice(0, 5);\n'
        )
        return 'run(), "Start"', {"commit": True}

    def ordinary(self, red=False, style=None, kind=None):
        name, style = (
            self.name(),
            style or self.roll.choice(["counts", "throws", "runner"]),
        )
        turn, wrong = self.script_and_what_turns_it(
            name, kind or self.roll.choice(KINDS)
        )
        self.turns.append(wrong)
        tests = [f"check({json.dumps(self.words(4))}, () => {{}});\n" for _ in range(2)]
        tests.append(
            f'check({json.dumps(self.words(4))}, () => {{\n\tconst run = require("./{name}.js");\n\tassert.equal({turn}, {self.why()});\n}});\n'
        )
        if red:
            tests.append(
                f"check({json.dumps(self.words(4))}, () => assert.equal(1, 2, {self.why()}));\n"
            )
        self.roll.shuffle(tests)
        return self.add(
            name, f"#!/usr/bin/env node\n{HEAD[style]}{''.join(tests)}{FOOT[style]}"
        )

    def ordinary_py(self, red=False):
        name, n = self.name(), self.roll.randint(14, 40)
        module = f"{self.words(2).replace(' ', '_')}_{n}"
        self.committed[f"scripts/{module}.py"] = f"LIMIT = {n}\n"
        self.turns.append({"edits": {f"scripts/{module}.py": f"LIMIT = {n + 50}\n"}})
        text = f"{HEAD['py']}import {module}\n\ncheck({json.dumps(self.words(4))}, True)\ncheck({self.why(False)}, {module}.LIMIT == {n})\n"
        if red:
            text += f"check({self.why(False)}, False)\n"
        return self.add(name, text + FOOT["py"], "py")

    def one_that_leaves_things_behind(self, pairs, kind="js"):
        first, middle, last = sorted(self.name() for _ in range(3))
        shared = self.name()
        self.committed[f"scripts/{shared}.js"] = "module.exports = { cap: 10 };\n"
        pairs = [
            [fill(t, w=self.words(2).replace(" ", "_"), shared=shared) for t in pair]
            for pair in pairs
        ]
        said = {"py": lambda: self.why(False), "js": self.why}[kind]
        left = "".join(f"{fill(leave, why=said())}\n" for leave, _ in pairs)
        if kind == "py":
            self.add(
                middle, f'{HEAD["py"]}check("leaves", True)\n{left}{FOOT["py"]}', "py"
            )
        else:
            self.add(middle, f'{HEAD["throws"]}check("leaves", () => {{}});\n{left}')
        for name in (first, last):
            style = "py" if kind == "py" else self.roll.choice(["throws", "runner"])
            shown = [fill(show, why=said()) for _, show in pairs]
            if kind == "js":
                shown = [
                    f"check({json.dumps(self.words(4))}, () => {{\n\t{s}\n}});"
                    for s in shown
                ]
            self.add(name, HEAD[style] + "\n".join(shown) + "\n" + FOOT[style], kind)

    def one_with_sandboxes(self):
        path = self.ordinary(style=self.roll.choice(["throws", "runner"]))
        n = self.roll.randint(1, 3)

        def lines(texts, at):
            return "".join(
                fill(t, i=at + i, w=self.words(1)) for i, t in enumerate(texts)
            )

        noise = lines(self.roll.sample(MENTIONED, 2), 80)
        bare, wrapped = lines([BARE] * n, 0), lines([WRAPPED] * n, 0)
        old, new = self.roll.choice(
            [
                (wrapped, bare),
                (wrapped, wrapped.replace(*SAME_LENGTH)),
                (wrapped, wrapped.replace(*SAME_LENGTH, 1)),
                (bare, bare + noise + lines([BARE] * n, 9)),
                (bare, lines([WRAPPED] * (n + 1), 0)),
                (bare + noise, noise + bare),
                (wrapped, wrapped + noise),
            ]
        )
        head = (
            self.committed[path]
            + 'const { removeOnExit } = require("./tmp-sandbox.js");\n'
        )
        self.committed[path] = head + old
        self.disk[path] = head + new
        if self.roll.random() < 0.3:
            self.staged.append(path)

    def one_with_sandboxes_py(self):
        path = self.ordinary_py()
        text = self.committed[path] + "\n\ndef folders():\n    import tempfile\n\n"
        line = "    yield tempfile.mkdtemp()\n"
        self.committed[path] = text + line
        self.disk[path] = text + self.roll.choice(
            [line * 3, f"    # {line.strip()}\n" + line]
        )

    def one_with_older_versions(self):
        script = self.ordinary().replace(".test.js", ".js")
        body = self.committed[script]
        texts = [f"{body}// {self.words(4)}\n" for _ in range(self.roll.randint(2, 4))]
        self.committed[script] = texts[0]
        self.later += [{script: text} for text in texts[1:]]
        self.disk[script] = self.roll.choice(
            [texts[0], texts[0], texts[-2], texts[-1], f"{body}// now\n"]
        )
        self.turns = [t for t in self.turns if script not in t.get("edits", {})]

    def not_committed(self, path):
        self.disk[path] = self.committed.pop(path)

    def repository(self):
        return {
            "commits": [self.committed, *self.later],
            "disk": self.disk,
            "staged": self.staged,
        }


ARGUMENTS = [
    [],
    [],
    ["--json"],
    ["--quiet"],
    ["--strict"],
    ["--strict", "--json"],
    ["--quiet", "--strict"],
]


def dealt(roll, items, hands):
    items = roll.sample(items, len(items))
    return [items[i::hands] for i in range(hands)]


def steps_of(made):
    roll = made.roll
    turned = roll.sample(made.turns, min(len(made.turns), roll.randint(1, 2)))
    first, second = (
        {"edits": {}, "variables": {}},
        {"edits": {}, "variables": {}, "commit": False},
    )
    for turn in turned:
        if "commit" in turn:
            second["commit"] = True
            continue
        at_first = roll.random() < 0.5
        for path, wrong in turn.get("edits", {}).items():
            if at_first:
                made.disk[path] = wrong
            second["edits"][path] = made.committed[path] if at_first else wrong
        (first if at_first else second)["variables"].update(turn.get("variables", {}))
    steps = [first, {**second, "keeps times": roll.random() < 0.5}]
    if roll.random() < 0.4:
        steps.append({"variables": second["variables"]})
    outer = {"WORDS": made.words(2), "EMPTY": ""}
    if roll.random() < 0.3:
        outer["NODE_TEST_CONTEXT"] = "child-v8"
    for step in steps:
        step["arguments"] = roll.choice(ARGUMENTS)
        step["variables"] = {**step["variables"], **outer}
        step["from elsewhere"] = roll.random() < 0.3
    return steps


GIT_FOLDERS = ["", runs.PACKED, runs.LINKED, "", f"{runs.LINKED}, {runs.PACKED}"]


def cases(seed, count, seen_at):
    roll = random.Random(seed)
    endings, endings_py = dealt(roll, ENDINGS, count), dealt(roll, ENDINGS_PY, count)
    behind, behind_py = (
        dealt(roll, LEFT_BEHIND * 2, count),
        dealt(roll, LEFT_BEHIND_PY, count),
    )
    made = []
    for i in range(count):
        m = Maker(roll.getrandbits(40))
        for _ in range(2):
            m.ordinary(red=m.roll.random() < 0.3)
        if m.roll.random() < 0.5:
            m.ordinary_py(red=m.roll.random() < 0.3)
        if behind[i]:
            m.one_that_leaves_things_behind(behind[i])
        if behind_py[i]:
            m.one_that_leaves_things_behind(behind_py[i], "py")
        written = [m.odd(text) for text in endings[i]] + [
            m.odd(t, "py") for t in endings_py[i]
        ]
        if i % 6 == 5:
            m.odd(KILLED_PY, "py", last=True)
        if written and m.roll.random() < 0.6:
            m.not_committed(m.roll.choice(written))
        if i % 2 == 0:
            m.one_with_sandboxes()
        if i % 4 == 1:
            m.one_with_sandboxes_py()
        if i % 2 == 1:
            m.one_with_older_versions()
        steps = steps_of(m)
        name = f"repository {i + 1}"
        log = {
            path: m.committed[path].replace("<<log>>", seen_at(name)) for path in SEEN
        }
        m.committed.update(log)
        shape = GIT_FOLDERS[i % len(GIT_FOLDERS)]
        made.append({"name": name, **m.repository(), "steps": steps, "git": shape})
    return made
