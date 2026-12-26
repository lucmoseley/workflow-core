import json
import re
import shutil
import subprocess
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent.parent / "scripts"
NOUNS = (
    "ledger roster index record note table margin chapter shelf column entry title "
    "cluster batch receipt outline footer anchor section digest stamp queue bracket"
).split()
VERBS = "counts lists folds trims joins splits marks sorts keeps drops finds reads names wraps".split()
KINDS = "empty late double plain stale open narrow long missing spare quiet early nested bare".split()
JOINS = "and but so because where while after before".split()
SHAPES = ["counts", "throws", "throws", "counts", "throws", "runner"]
FOLDERS = [
    0,
    1,
    0,
    2,
    0,
    1,
    4,
    0,
    1,
    0,
    3,
    0,
    1,
    7,
    0,
    1,
    0,
    2,
    0,
    1,
    11,
    0,
    1,
    0,
    5,
    0,
    1,
    0,
    3,
    1,
]

SLUG = """function {f}(title) {{
	return title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}}
"""
CELLS = """function {f}(row) {{
	if (!/^\\|.*\\|$/.test(row)) return [];
	return row
		.slice(1, -1)
		.split("|")
		.map((cell) => cell.trim());
}}
"""
TALLY = """function {f}(text) {{
	const seen = {{}};
	for (const word of text.split(/\\s+/).filter(Boolean)) seen[word] = (seen[word] || 0) + 1;
	return seen;
}}
"""
HEADINGS = """function {f}(text) {{
	const found = [];
	for (const line of text.split("\\n")) {{
		const m = /^(#{{1,6}}) (.+?)\\s*$/.exec(line);
		if (m) found.push(`${{m[1].length}} ${{m[2]}}`);
	}}
	return found;
}}
"""


def tally(text):
    seen = {}
    for word in text.split():
        seen[word] = seen.get(word, 0) + 1
    return seen


def headings(text):
    found = re.findall(r"^(#{1,6}) (.+?)\s*$", text, re.MULTILINE)
    return [f"{len(marks)} {title}" for marks, title in found]


class Suites:
    def __init__(self, roll):
        self.roll = roll
        self.names = set()

    def words(self, n):
        lists = (KINDS, NOUNS, VERBS, KINDS, NOUNS, JOINS)
        return " ".join(self.roll.choice(lists[i % 6]) for i in range(n))

    def prose(self, lines, margin=" * "):
        said = [f"{self.words(5).capitalize()} — {self.words(6)}" for _ in range(lines)]
        return "".join(f"{margin}{line}.\n" for line in said)

    def name(self):
        while True:
            name = "-".join(
                self.roll.choice(part) for part in (VERBS, KINDS, NOUNS, NOUNS)
            )
            if name not in self.names:
                self.names.add(name)
                return name

    def table(self):
        text = "\n".join(
            f"{'#' * self.roll.randint(1, 4)} {self.words(3)}"
            if self.roll.random() < 0.5
            else self.words(8)
            for _ in range(self.roll.randint(3, 7))
        )
        row = [self.words(2) for _ in range(self.roll.randint(2, 5))]
        title = f"{self.words(3).title()}: {self.roll.randint(2, 99)} ({self.words(1)})"
        return [
            (SLUG, title, re.sub("[^a-z0-9]+", "-", title.lower()).strip("-")),
            (CELLS, f"| {' | '.join(row)} |", row),
            (TALLY, text, tally(text)),
            (HEADINGS, text, headings(text)),
        ]

    def script(self, name):
        funcs = ["slugOf", "cellsIn", "tallyOf", "headingsIn"]
        body = "".join(
            f"/*\n{self.prose(self.roll.randint(2, 6))} */\n{js.format(f=f)}\n"
            for f, (js, _, _) in zip(funcs, self.table(), strict=True)
        )
        return (
            f'"use strict";\n\n{body}module.exports = {{ {", ".join(funcs)} }};\n',
            funcs,
        )

    def case(self, funcs, wrong):
        at = self.roll.randrange(4)
        _, given, want = self.table()[at]
        if wrong:
            want = f"{want} moved" if isinstance(want, str) else ["moved"]
        lines = ",\n".join(f"\t\t{json.dumps(line)}" for line in given.split("\n"))
        return (
            f'\tconst given = [\n{lines},\n\t].join("\\n");\n'
            f"\tassert.deepEqual({funcs[at]}(given), {json.dumps(want)}, {json.dumps(wrong or self.words(4))});\n"
        )

    def note(self):
        lines = self.roll.choice((0, 0, 1, 2, 3, 5, 9))
        return f"\n/* {self.prose(lines, '   ').strip()} */\n" if lines else "\n"

    def folder(self, call, name):
        text = self.words(6)
        return (
            f"{self.note()}{call}({json.dumps(self.words(6))}, () => {{\n"
            f'\tconst dir = removeOnExit(fs.mkdtempSync(path.join(os.tmpdir(), "{name}-")));\n'
            f'\tconst file = path.join(dir, "{self.words(1)}.md");\n'
            f"\tfs.writeFileSync(file, {json.dumps('# ' + text)});\n"
            f'\tassert.deepEqual(headingsIn(fs.readFileSync(file, "utf8")), {json.dumps(["1 " + text])});\n}});\n'
        )

    def process(self, call, name):
        return (
            f"\n{call}({json.dumps(self.words(6))}, () => {{\n"
            '\tconst { execFileSync } = require("node:child_process");\n'
            '\tconst said = execFileSync("git", ["ls-files", "--", __filename], { encoding: "utf8" });\n'
            f"\tassert.match(said, /{name}\\.test\\.js/);\n}});\n"
        )

    def node_suite(self, name, shape, size, *, red, folders, processes):
        script, funcs = self.script(name)
        call = "check" if shape == "counts" else "test"
        why = self.words(6)
        parts = [
            f"#!/usr/bin/env node\n/*\n * Tests for {name}.js. Plain node, no runner:\n"
            f" *   node scripts/{name}.test.js\n *\n{self.prose(self.roll.randint(8, 20))} */\n"
            '"use strict";\n\nconst assert = require("node:assert/strict");\n'
            'const fs = require("node:fs");\nconst os = require("node:os");\n'
            'const path = require("node:path");\n'
            f'const {{ {", ".join(funcs)} }} = require("./{name}.js");\n'
            'const { removeOnExit } = require("./tmp-sandbox.js");\n\n',
            {
                "counts": "let failures = 0;\nfunction check(name, fn) {\n\ttry {\n\t\tfn();\n"
                "\t\tconsole.log(`  ok   ${name}`);\n\t} catch (error) {\n\t\tfailures++;\n"
                "\t\tconsole.log(`  FAIL ${name}\\n       ${error.message}`);\n\t}\n}\n",
                "throws": "let ran = 0;\nconst test = (name, fn) => {\n\tfn();\n\tran++;\n"
                "\tconsole.log(`  ok  ${name}`);\n};\n",
                "runner": 'const { test } = require("node:test");\n',
            }[shape],
        ]
        cases = [self.folder(call, name) for _ in range(folders)]
        cases += [self.process(call, name) for _ in range(processes)]
        length = sum(map(len, parts + cases))
        while length < size:
            cases.append(
                f"{self.note()}{call}({json.dumps(self.words(7))}, () => {{\n{self.case(funcs, '')}}});\n"
            )
            length += len(cases[-1])
        self.roll.shuffle(cases)
        if red:
            cases.append(
                f"\n{call}({json.dumps(self.words(7))}, () => {{\n{self.case(funcs, why)}}});\n"
            )
        parts += cases
        parts.append(
            {
                "counts": '\nconsole.log(failures ? `\\nFAILED ${failures}` : "\\nall passed");\n'
                "process.exit(failures ? 1 : 0);\n",
                "throws": "\nconsole.log(`  ${ran} passed`);\n",
                "runner": "",
            }[shape]
        )
        line = f"AssertionError [ERR_ASSERTION]: {why}"
        if shape != "throws":
            line = "red, but printed no assertion line — re-run it alone to see"
        return script, "".join(parts), line if red else None

    def python_suite(self, name, size, red):
        module, why = name.replace("-", "_"), self.words(6)
        script = (
            f'"""{self.prose(4, "").strip()}"""\n\nimport re\n\n\ndef slug_of(title):\n'
            '    return re.sub("[^a-z0-9]+", "-", title.lower()).strip("-")\n'
        )
        cases, length = [], 0
        while length < size:
            title = f"{self.words(4).title()} ({self.roll.randint(2, 99)})"
            want = re.sub("[^a-z0-9]+", "-", title.lower()).strip("-")
            cases.append(
                f"\n# {self.prose(self.roll.randint(2, 4), '# ')[2:]}"
                f"check({self.words(7)!r}, lambda: slug_of({title!r}) == {want!r})\n"
            )
            length += len(cases[-1])
        if red:
            cases[self.roll.randrange(len(cases))] = (
                f"\ncheck({why!r}, lambda: slug_of({why!r}) == 'moved')\n"
            )
        suite = (
            f'#!/usr/bin/env python3\n"""Tests for {name}.py. Plain python, no runner.\n\n'
            f'{self.prose(8, "")}"""\nimport importlib.util\nimport os\nimport sys\n\n'
            "HERE = os.path.dirname(os.path.abspath(__file__))\n"
            f"spec = importlib.util.spec_from_file_location({module!r}, os.path.join(HERE, '{name}.py'))\n"
            "mod = importlib.util.module_from_spec(spec)\nspec.loader.exec_module(mod)\n"
            "slug_of = mod.slug_of\nfailures = 0\n\n\ndef check(what, fn):\n    global failures\n"
            "    if fn():\n        print('  ok   ' + what)\n    else:\n        failures += 1\n"
            "        print('  FAIL ' + what)\n\n"
            + "".join(cases)
            + "\nprint()\nprint('FAILED %d' % failures if failures else 'all passed')\n"
            "sys.exit(1 if failures else 0)\n"
        )
        return script, suite, f"FAIL {why}" if red else None


def git(root, *args):
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
        cwd=root,
        check=True,
        stdout=subprocess.DEVNULL,
    )


def repository(root, roll, sizes, reds):
    shutil.copytree(
        SCRIPTS,
        root / "scripts",
        ignore=shutil.ignore_patterns("*.test.js", "*.test.py", "__pycache__"),
    )
    made, owed = Suites(roll), {}
    written = []
    for i, size in enumerate(sizes["node"]):
        name = made.name()
        red, folders = i in reds["node"], FOLDERS[i % len(FOLDERS)]
        script, suite, line = made.node_suite(
            name,
            SHAPES[i % len(SHAPES)],
            size,
            red=red,
            folders=folders,
            processes=i % 6 == 2,
        )
        written.append((name, "js", script, suite, line))
    for i, size in enumerate(sizes["python"]):
        name = made.name()
        written.append(
            (name, "py", *made.python_suite(name, size, i in reds["python"]))
        )
    for name, kind, script, suite, line in written:
        (root / f"scripts/{name}.{kind}").write_text(script, "utf-8")
        (root / f"scripts/{name}.test.{kind}").write_text(suite, "utf-8")
        if line:
            owed[f"scripts/{name}.test.{kind}"] = line
    git(root, "init", "--quiet", "--initial-branch=main")
    git(root, "add", "--all")
    git(root, "commit", "--quiet", "--message=Start")
    for name, kind, _, suite, _ in roll.sample(written, 3):
        mark = "//" if kind == "js" else "#"
        (root / f"scripts/{name}.test.{kind}").write_text(
            f"{suite}{mark} {made.words(8)}\n", "utf-8"
        )
    node = sorted(f for f in owed if f.endswith(".js"))
    python = sorted(f for f in owed if f.endswith(".py"))
    return "".join(f"{f}: red-suite\n    {owed[f]}\n" for f in node + python)
