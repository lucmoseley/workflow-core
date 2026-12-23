// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	cutWorktree,
	defineTemplate,
	mkScratchDir,
	setIdentity,
} from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { MARKERS_REL } from "./lib/marker-root.js";
import { RUN_LEDGER } from "./lib/run-ledger.js";
import { EDGES_FILE } from "./lib/test-pass-marker.js";

const SCRIPT = path.join(__dirname, "list-touched-tests.mts");

const many = (name: (n: string) => string) =>
	Array.from({ length: 121 }, (_, i) => name(String(i).padStart(3, "0")));
const PY_MANY = many((n) => `scripts/test_b${n}.py`);
const JS_MANY = many((n) => `bot/b${n}.test.js`);

const FILES: Record<string, string> = {
	"scripts/scan.py": "X = 1\n",
	"scripts/test_scan.py": "import scan\n",
	"scripts/test_scan_more.py": "import scan\n",
	"scripts/test_other.py": "import os\n",
	"scripts/hub.py": "X = 1\n",
	"bot/a.js": "module.exports = 1;\n",
	"bot/a.test.js": 'require("node:test");\nrequire("./a.js");\n',
	"bot/more.test.js": 'require("node:test");\nrequire("./a.js");\n',
	"bot/other.test.js": 'require("node:test");\n',
	"bot/hub.js": "module.exports = 1;\n",
	"docs/facts.md": "# facts\n",
	"bot/facts.test.js":
		'const fs = require("node:fs");\nconst path = require("node:path");\nfs.readFileSync(path.join(__dirname, "..", "docs/facts.md"), "utf8");\n',
	...Object.fromEntries(PY_MANY.map((f) => [f, "import hub\n"])),
	...Object.fromEntries(JS_MANY.map((f) => [f, 'require("./hub.js");\n'])),
};

const adopter = defineTemplate((dir) => {
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, stdio: "ignore" });
	for (const [f, text] of Object.entries(FILES)) {
		fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
		fs.writeFileSync(path.join(dir, f), text);
	}
	git("init", "-q");
	setIdentity(dir);
	git("add", ".");
	git("commit", "-qm", "root");
});

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		fs.rmSync(dir, { recursive: true, force: true });
});

function repo(...edited: string[]) {
	const dir = fs.realpathSync(mkScratchDir("list-touched-"));
	dirs.push(dir);
	adopter.instantiate(dir);
	for (const f of edited) fs.appendFileSync(path.join(dir, f), "\n");
	return dir;
}

function list(dir: string, ...argv: string[]) {
	return listAs("", dir, ...argv);
}

function listAs(sessionId: string, dir: string, ...argv: string[]) {
	const r = keptSpawn("boundary").spawnSync(
		process.execPath,
		[SCRIPT, ...argv],
		{
			cwd: dir,
			encoding: "utf8",
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: dir,
				CLAUDE_CODE_SESSION_ID: sessionId,
			},
		},
	);
	return { ...r, files: r.stdout.split("\n").filter(Boolean) };
}

// #7864
const RUNS_ENOUGH_TO_MEASURE = 10;
// #7864
const FILES_ENOUGH_TO_MEASURE = 21;

const ledgerOf = (dir: string) => path.join(dir, MARKERS_REL, RUN_LEDGER);

function writeKilledRuns(dir: string, suite: string) {
	const row = JSON.stringify({
		kind: "touched",
		suite,
		verdict: "killed",
		resolvedFiles: FILES_ENOUGH_TO_MEASURE,
		durationMs: 1,
		load1AtStart: 1,
		startedAt: new Date(Date.now() - 60_000).toISOString(),
	});
	fs.mkdirSync(path.dirname(ledgerOf(dir)), { recursive: true });
	fs.writeFileSync(ledgerOf(dir), `${row}\n`.repeat(RUNS_ENOUGH_TO_MEASURE));
}

const SUITES = [
	{
		suite: "pytest",
		touched: ["scripts/test_scan.py", "scripts/test_scan_more.py"],
		hub: "scripts/hub.py",
		hubReaders: PY_MANY,
	},
	{
		suite: "vitest",
		touched: ["bot/a.test.js", "bot/more.test.js"],
		hub: "bot/hub.js",
		hubReaders: JS_MANY,
	},
];

describe.each(SUITES)("listing $suite's touched tests", (row) => {
	const { suite, touched, hub, hubReaders } = row;

	it("prints exactly that suite's files, the banner on stderr, and records no run", () => {
		const dir = repo("scripts/scan.py", "bot/a.js");
		const r = list(dir, suite);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toBe(touched.map((f) => `${f}\n`).join(""));
		expect(r.stderr).toContain("TOUCHED TESTS ONLY — 2 test file(s)");
		expect(fs.existsSync(ledgerOf(dir))).toBe(false);
	});

	it("cuts to a measured time bound, which --unbounded lifts", () => {
		const dir = repo("scripts/scan.py", "bot/a.js");
		writeKilledRuns(dir, suite);
		const cut = list(dir, suite);
		expect(cut.files).toHaveLength(1);
		expect(cut.stderr).toContain("LEFT TO THE LANDER");
		const all = list(dir, suite, "--unbounded");
		expect(all.files).toEqual(touched);
		expect(all.stderr).not.toContain("LEFT TO THE LANDER");
	});

	it("cuts to 120 files, which --unbounded lifts", () => {
		const dir = repo(hub);
		expect(list(dir, suite).files).toHaveLength(120);
		expect(list(dir, suite, "--unbounded").files).toEqual(hubReaders);
	});
});

describe("with a session id, after a Bash route no ledger records wrote the files (#8432)", () => {
	const edited = ["bot/a.js", "scripts/scan.py"];

	it("selects their tests in a linked worktree", () => {
		const dir = cutWorktree(repo());
		for (const f of edited) fs.appendFileSync(path.join(dir, f), "\n");
		const r = listAs("bash-route", dir, "pytest");
		expect(r.status, r.stderr).toBe(0);
		expect(r.files).toEqual([
			"scripts/test_scan.py",
			"scripts/test_scan_more.py",
		]);
		expect(r.stderr).not.toContain("NOT SELECTED FOR");
	});

	it("names them on stderr in a shared checkout, with the way to run their tests", () => {
		const dir = repo(...edited);
		fs.writeFileSync(path.join(dir, "bot/new.test.js"), "\n");
		const r = listAs("bash-route", dir, "pytest");
		expect(r).toMatchObject({ status: 0, stdout: "" });
		expect(r.stderr).toContain("NOT SELECTED FOR — 3 uncommitted file(s)");
		expect(r.stderr).toContain("run its tests by name");
		for (const f of [...edited, "bot/new.test.js"])
			expect(r.stderr).toContain(`\n  ${f}\n`);
	});
});

describe("the read-edge manifest", () => {
	it("selects a test only the live read graph reaches where the repo has no manifest", () => {
		const r = list(repo("docs/facts.md"), "vitest");
		expect(r.files).toEqual(["bot/facts.test.js"]);
		expect(r.stderr).not.toContain("FELL BACK");
	});

	it("selects a deleted document's reader where the repo has no manifest", () => {
		const dir = repo();
		fs.rmSync(path.join(dir, "docs/facts.md"));
		const r = list(dir, "vitest");
		expect(r.files, r.stderr).toEqual(["bot/facts.test.js"]);
	});

	it("falls back, loudly, and lists nothing where the manifest is malformed", () => {
		const dir = repo("docs/facts.md");
		fs.writeFileSync(path.join(dir, EDGES_FILE), "{");
		const r = list(dir, "vitest");
		expect(r).toMatchObject({ status: 1, stdout: "" });
		expect(r.stderr).toContain("FELL BACK");
	});
});

describe("a listing that cannot be made", () => {
	it("exits 1 with nothing on stdout where the selection fails", () => {
		const dir = repo("scripts/scan.py");
		fs.mkdirSync(path.join(dir, "pytest.ini"));
		const r = list(dir, "pytest");
		expect(r).toMatchObject({ status: 1, stdout: "" });
		expect(r.stderr).toContain("could not be selected");
	});

	it.each([
		[["jest"], "no suite named jest"],
		[["pytest", "--no-such-flag"], "--no-such-flag"],
	])("exits 2 with nothing on stdout on argv %j", (argv, said) => {
		const r = list(repo(), ...argv);
		expect(r).toMatchObject({ status: 2, stdout: "" });
		expect(r.stderr).toContain(said);
	});
});
