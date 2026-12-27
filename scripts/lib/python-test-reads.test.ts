// @vitest-environment node
import { describe, expect, it } from "vitest";
import { pythonReads, pythonUnseenSites } from "./python-test-reads.js";
import { buildManifest } from "./read-edges-manifest.mts";

const TEST = "tests/test_training.py";

describe("pythonReads (#6060)", () => {
	const tracked = new Set([
		TEST,
		"plan/state.json",
		"plan/log.md",
		"notes/training/seed.jsonl",
		"tests/fixtures/day.json",
		"scripts/a/test_x.py",
		"scripts/lib/x.py",
		"scripts/elsewhere/x.py",
	]);

	it("attributes a literal path resolved against the repo root", () => {
		const source =
			'STATE = Path("plan/state.json")\nSEED = Path("notes") / "training" / "seed.jsonl"\n';
		expect([...pythonReads(source, TEST, tracked)].sort()).toEqual([
			"notes/training/seed.jsonl",
			"plan/state.json",
		]);
	});

	it("still attributes a literal path resolved against the test's directory", () => {
		const source = 'DAY = HERE / "fixtures" / "day.json"\n';
		expect([...pythonReads(source, TEST, tracked)]).toEqual([
			"tests/fixtures/day.json",
		]);
	});

	it("attributes a literal path resolved against an ancestor of the test's directory, and no same-named file elsewhere", () => {
		const source = 'X = Path(__file__).parents[1] / "lib" / "x.py"\n';
		expect([...pythonReads(source, "scripts/a/test_x.py", tracked)]).toEqual([
			"scripts/lib/x.py",
		]);
	});

	it("attributes no path a comment names", () => {
		expect([
			...pythonReads('# reads "plan/state.json"\n', TEST, tracked),
		]).toEqual([]);
	});
});

const UNSEEN = 'def load(n):\n    open(f"plan/{n}.json")\n';
const headerSites = (source: string) =>
	pythonUnseenSites(`${source}${UNSEEN}`, TEST, new Set([TEST]));

describe("pythonUnseenSites' full-sweep-only: header (#6060)", () => {
	it.each([
		["a module docstring", '"""Training.\n\nfull-sweep-only: #145\n"""\n'],
		["a single-quoted docstring", "'full-sweep-only: #145'\nimport os\n"],
		["a leading # comment", "# full-sweep-only: #145\nimport os\n"],
		[
			"a # comment after a shebang and the docstring",
			'#!/usr/bin/env python3\n"""Tests."""\n# full-sweep-only: #145\nimport os\n',
		],
	])("reads the directive in %s", (_, source) => {
		expect(headerSites(source)).toEqual([]);
	});

	it.each([
		[
			"a comment below the first statement",
			"import os\n# full-sweep-only: #1\n",
		],
		["a string in a function", 'def f():\n    "full-sweep-only: #1"\n'],
		["prose naming it mid-line", '"""Not full-sweep-only: here."""\n'],
	])("ignores the directive in %s", (_, source) => {
		expect(headerSites(source)).toHaveLength(1);
	});
});

describe("pythonUnseenSites (#6060)", () => {
	const tracked = new Set([
		TEST,
		"plan/state.json",
		"tests/fixtures/a.json",
		"tests/fixtures/b.json",
	]);
	const anchored = "REPO = Path(__file__).resolve().parents[1]\n";
	const sitesOf = (source: string) => pythonUnseenSites(source, TEST, tracked);

	it.each([
		[
			"a path segment held in `name`",
			`${anchored}def load(name):\n    return (REPO / "plan" / name).read_text()\n`,
		],
		[
			"an f-string with an interpolation it cannot resolve",
			'def test_day(day):\n    open(f"plan/{day}.json")\n',
		],
		[
			"a listing of `tests/fixtures/` naming none or only some of its files",
			'HERE = Path(__file__).parent\nfor p in (HERE / "fixtures").iterdir():\n    p.read_text()\n',
		],
		[
			"a listing of `tests/fixtures/` naming none or only some of its files",
			'HERE = os.path.dirname(__file__)\nglob.glob(os.path.join(HERE, "fixtures", "*.json"))\n',
		],
	])("reports %s", (shape, source) => {
		expect(sitesOf(source).map((s) => s.shape)).toEqual([shape]);
	});

	it("reports the site's line", () => {
		const source = `${anchored}\ndef load(name):\n    return (REPO / name).read_text()\n`;
		expect(sitesOf(source)).toEqual([
			{ line: 4, shape: "a path segment held in `name`" },
		]);
	});

	it.each([
		[
			"a literal path off the root",
			`${anchored}(REPO / "plan/state.json").read_text()\n`,
		],
		[
			"a cwd-relative literal",
			'json.loads(Path("plan/state.json").read_text())\n',
		],
		[
			"a tmp_path read",
			'def test_x(tmp_path):\n    (tmp_path / "out.json").read_text()\n',
		],
		[
			"a loop over literal names",
			'HERE = Path(__file__).parent\nfor n in ("a.json", "b.json"):\n    (HERE / "fixtures" / n).read_text()\n',
		],
		[
			"a listing whose every file the test names",
			'HERE = Path(__file__).parent\nNAMES = ["a.json", "b.json"]\nlist((HERE / "fixtures").iterdir())\n',
		],
		[
			"a path a fixture call returns",
			'def test_x(corpus):\n    path = corpus("s", [f"r{i}" for i in range(3)])\n    with open(path, "a") as fh:\n        fh.write("x")\n',
		],
		[
			"an absolute f-string",
			'def test_x(pid):\n    open(f"/proc/{pid}/status")\n',
		],
		[
			"a module's open",
			'import gzip\ndef test_x(tmp_path):\n    gzip.open(tmp_path / "a.gz")\n',
		],
		["a read inside a string", `${anchored}X = "(REPO / name).read_text()"\n`],
	])("reports nothing for %s", (_, source) => {
		expect(sitesOf(source)).toEqual([]);
	});
});

describe("pythonUnseenSites' anchor, pattern and statement shapes (#6060)", () => {
	const tracked = new Set([
		TEST,
		"data/a.json",
		"data/b.json",
		"data/README.md",
		"tests/data/x.json",
	]);
	const root = "ROOT = Path(__file__).resolve().parents[1]\n";
	const shapesOf = (source: string) =>
		pythonUnseenSites(source, TEST, tracked).map((s) => s.shape);

	it("judges a listing against the directory its anchor names, not the nearest one holding the path", () => {
		const listing = 'list((ROOT / "data").glob("*.json"))\n';
		expect(shapesOf(`${root}N = ("a.json", "b.json")\n${listing}`)).toEqual([]);
		expect(shapesOf(`${root}N = "x.json"\n${listing}`)).toEqual([
			"a listing of `data/` naming none or only some of its files",
		]);
	});

	it("leaves out the files a listing's glob pattern does not match", () => {
		expect(
			shapesOf(
				`${root}N = ("a.json", "b.json")\nlist((ROOT / "data").glob("*.json"))\n`,
			),
		).toEqual([]);
		expect(
			shapesOf(
				`${root}N = ("a.json", "b.json")\nlist((ROOT / "data").iterdir())\n`,
			),
		).toEqual(["a listing of `data/` naming none or only some of its files"]);
	});

	it.each([
		["with", "    with (ROOT / n).open() as f:\n        f.read()\n"],
		[
			"elif",
			"    if n:\n        pass\n    elif (ROOT / n).read_text():\n        pass\n",
		],
	])("reads a receiver opened by %s", (_, body) => {
		expect(shapesOf(`${root}def load(n):\n${body}`)).toEqual([
			"a path segment held in `n`",
		]);
	});
});

describe("buildManifest's Python unseen read sites (#6060)", () => {
	const unseenRead =
		"REPO = Path(__file__).parents[1]\ndef load(name):\n    return (REPO / name).read_text()\n";
	const tracked = new Set([TEST, "plan/state.json"]);
	const unseenOf = (source: string, sites = true) =>
		buildManifest(tracked, (p) => (p === TEST ? source : ""), { sites }).unseen;

	it("lists a Python test's unseen read", () => {
		expect(unseenOf(unseenRead)).toEqual({
			[TEST]: [{ line: 3, shape: "a path segment held in `name`" }],
		});
	});

	it("lists nothing for a Python test whose header carries full-sweep-only:", () => {
		expect(unseenOf(`"""full-sweep-only: #145"""\n${unseenRead}`)).toEqual({});
	});

	it("lists nothing unless asked", () => {
		expect(unseenOf(unseenRead, false)).toEqual({});
	});
});
