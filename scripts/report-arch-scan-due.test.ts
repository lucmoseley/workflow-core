// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit";
import { dataOrThrow, readText } from "./lib/file-read.js";
import { GH_FAILING_SCRIPT } from "./lib/gh-stub";
import { defineTemplate, initGitRepo } from "./lib/git-fixture";
import { readGuardErrorsLog } from "./lib/guard-errors-log";
import { plantLiveLock } from "./lib/pid-lock-testkit";
import { runInProcess } from "./lib/run-in-process";

const SCRIPT = path.join(__dirname, "report-arch-scan-due.js");
const IN = "2026-10-01T12:00:00Z";
const TITLE = "Architecture scan due";
const STAMP = ".arch-scan-read";
const LOCK = ".arch-scan-read.lock";
const NOW = "2026-10-12T06:00:00Z";
const DAY = 24 * 3_600_000;

const fixture = defineTemplate((at) => {
	const hooks = path.join(at, "hooks");
	fs.mkdirSync(hooks);
	initGitRepo(path.join(at, "repo"), hooks);
	fs.mkdirSync(path.join(at, "repo", ".claude"));
});

let base: string;
beforeEach(() => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "arch-scan-"));
	fixture.instantiate(base);
});
afterEach(() => {
	fs.rmSync(base, { recursive: true, force: true });
});

function repo(
	opts: { archScan?: unknown; record?: object[]; tracker?: string } = {},
) {
	const root = path.join(base, "repo");
	fs.writeFileSync(
		path.join(root, ".claude", "workflow-core.json"),
		JSON.stringify({
			contract: 1,
			founder: "F",
			...(opts.archScan === undefined ? {} : { archScan: opts.archScan }),
			...(opts.tracker === undefined ? {} : { tracker: opts.tracker }),
		}),
	);
	if (opts.record) writeRecord(root, opts.record);
	const argvLog = path.join(base, "gh-argv.log");
	const ghStub = path.join(base, "gh");
	const tracker = path.join(base, "tracker.json");
	fs.writeFileSync(tracker, "[]");
	fs.writeFileSync(
		ghStub,
		`#!/usr/bin/env node
const fs = require("node:fs");
const argv = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(argvLog)}, argv.join(" ") + "\\n");
const rows = JSON.parse(fs.readFileSync(${JSON.stringify(tracker)}, "utf8"));
const field = (k) => argv.find((a) => a.startsWith(k + "="))?.slice(k.length + 1);
const inState = (s) => (r) => s === "all" || (s === "closed") === Boolean(r.closedAt);
const [a, b] = argv;
if (a === "issue" && b === "list")
	process.stdout.write(JSON.stringify(rows.filter(inState(argv[argv.indexOf("--state") + 1]))));
else if (a === "api" && /^repos\\/[^/]+\\/[^/]+\\/issues$/.test(b)) {
	const label = field("labels");
	const page = rows
		.filter(inState(field("state")))
		.filter((r) => !label || (r.labels ?? []).includes(label))
		.map(({ closedAt, createdAt, labels, ...r }) => ({
			...r,
			labels: (labels ?? []).map((name) => ({ name })),
			closed_at: closedAt ?? null,
			created_at: createdAt,
		}));
	process.stdout.write(JSON.stringify([page]));
} else if (a === "issue" && b === "view") process.stdout.write("an older body\\n");
else if (a === "issue" && b === "create")
	process.stdout.write("https://github.com/o/r/issues/999\\n");
`,
	);
	fs.chmodSync(ghStub, 0o755);
	const bodyLog = path.join(base, "issue-body-argv.log");
	const bodyScript = path.join(base, "issue-body.js");
	fs.writeFileSync(
		bodyScript,
		`require("node:fs").appendFileSync(${JSON.stringify(bodyLog)}, process.argv.slice(2).join(" ") + "\\n");`,
	);
	return {
		base,
		root,
		ghStub,
		argvLog,
		tracker,
		bodyScript,
		bodyLog,
		config: path.join(base, "config"),
	};
}
type Repo = ReturnType<typeof repo>;

interface Row {
	number: number;
	title: string;
	labels?: string[];
	closedAt?: string | null;
}

function seedTracker(r: Repo, rows: Row[]) {
	fs.writeFileSync(
		r.tracker,
		JSON.stringify(
			rows.map((row) => ({
				labels: [],
				createdAt: "2026-09-01T00:00:00Z",
				closedAt: null,
				...row,
			})),
		),
	);
}

const BUILD = "Architecture scan build: deepen the thing";
const ARCH_SCAN = "origin:architecture-scan";
const buildRow = (number: number, closedAt: string | null = null): Row => ({
	number,
	title: BUILD,
	labels: [ARCH_SCAN],
	closedAt,
});

function writeRecord(root: string, rows: object[]) {
	fs.mkdirSync(path.join(root, "docs", "data"), { recursive: true });
	fs.writeFileSync(
		path.join(root, "docs", "data", "arch-scan-runs.jsonl"),
		rows.map((r) => `${JSON.stringify(r)}\n`).join(""),
	);
}

const git = (root: string, args: string[], date = IN) =>
	execFileSync("git", args, {
		cwd: root,
		encoding: "utf8",
		env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
	}).trim();

const lines = (n: number, tag = "x") =>
	Array.from({ length: n }, (_, i) => `${tag}${i}\n`).join("");

function commit(
	r: Repo,
	add: Record<string, number>,
	date = IN,
	message = "c",
): string {
	for (const [p, n] of Object.entries(add)) {
		const file = path.join(r.root, p);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.appendFileSync(file, lines(n, `${p}:${Date.now()}:`));
		git(r.root, ["add", "--", p]);
	}
	git(r.root, ["commit", "-qm", message], date);
	return git(r.root, ["rev-parse", "HEAD"]);
}

function run(r: Repo, args: string[], at = NOW, dir = r.root) {
	const out = runInProcess(SCRIPT, args, {
		cwd: dir,
		env: {
			...process.env,
			WFC_GH: r.ghStub,
			WFC_ISSUE_BODY: r.bodyScript,
			CLAUDE_PROJECT_DIR: dir,
			CLAUDE_CONFIG_DIR: r.config,
			WFC_CLAUDE_CONFIG_A: r.config,
			WFC_CLAUDE_CONFIG_B: r.config,
			WFC_CLAUDE_CONFIG_C: r.config,
			WFC_NOW: at,
		},
	});
	return { code: out.status, stdout: out.stdout, stderr: out.stderr };
}

const read = (f: string) => dataOrThrow(readText(f)) ?? "";
const readGhCalls = (r: Repo) => read(r.argvLog);
const readCreates = (r: Repo) =>
	readGhCalls(r)
		.split(/\n(?=issue (?:list|view|create|edit) )/)
		.filter((l) => l.startsWith("issue create"));

const parseHotRows = (stdout: string) =>
	[...stdout.matchAll(/^ +(\d+) commits +([+-]\d+) {2}(.+)$/gm)].map(
		(m) => `${m[1]} ${m[2]} ${m[3]}`,
	);
const parseQualifying = (stdout: string) =>
	/^Qualifying commit: (\S+)/m.exec(stdout)?.[1];
const readGhWrites = (r: Repo) =>
	readGhCalls(r)
		.split("\n")
		.filter((l) => /^issue (?:create|edit|close|comment)/.test(l));

describe("--dry-run, the active-day reading", () => {
	it("names the newest qualifying commit, no pending item, and that a filing run would file, calling gh only to read", () => {
		const r = repo();
		commit(r, { "a.js": 5 });
		const head = commit(r, { "b.js": 1 });
		commit(r, { "notes.md": 1 });

		const { code, stdout } = run(r, ["--dry-run"]);
		expect(code).toBe(0);
		expect(parseQualifying(stdout)).toBe(head);
		expect(stdout).toContain("Pending: none");
		expect(stdout).toContain(
			`A filing run would file the due issue: ${head} is a non-test code commit since 2026-09-21T00:00Z (default start), and no architecture item is open.`,
		);
		expect(stdout).toContain("Dry run: nothing filed.");
		expect(readGhCalls(r)).toContain("issue list");
		expect(readGhWrites(r)).toEqual([]);
	});

	it("says a filing run would file nothing with no qualifying commit", () => {
		const r = repo();
		commit(r, { "notes.md": 5, "a.test.ts": 3 });

		const { code, stdout } = run(r, ["--dry-run"]);
		expect(code).toBe(0);
		expect(stdout).toContain(
			"Qualifying commit: none since 2026-09-21T00:00Z (default start)",
		);
		expect(stdout).toContain(
			"A filing run would file nothing: no non-test code commit since 2026-09-21T00:00Z (default start).",
		);
	});

	it("names the open build ticket that holds the repo pending", () => {
		const r = repo();
		commit(r, { "a.js": 5 });
		seedTracker(r, [buildRow(40)]);

		const { code, stdout } = run(r, ["--dry-run"]);
		expect(code).toBe(0);
		expect(stdout).toContain(`Pending: #40, the open build ticket "${BUILD}"`);
		expect(stdout).toContain(
			`A filing run would file nothing: #40, the open build ticket "${BUILD}" holds the repo.`,
		);
	});

	it("reads build tickets from the REST issues endpoint on the origin label, never through gh's search route (#6110)", () => {
		const r = repo();
		commit(r, { "a.js": 5 });
		seedTracker(r, [buildRow(40)]);

		const { code } = run(r, ["--dry-run"]);
		expect(code).toBe(0);
		const calls = readGhCalls(r).split("\n");
		expect(calls).toContain(
			`api repos/{owner}/{repo}/issues -X GET -f state=all -f per_page=100 -f labels=${ARCH_SCAN} --paginate --slurp`,
		);
		expect(
			calls.filter((l) => /^issue list .*(?:--state all|--label)/.test(l)),
		).toEqual([]);
	});

	it("leaves a build-titled issue without the origin label out of the pending gate", () => {
		const r = repo();
		commit(r, { "a.js": 5 });
		seedTracker(r, [{ number: 40, title: BUILD }]);

		const { code, stdout } = run(r, ["--dry-run"]);
		expect(code).toBe(0);
		expect(stdout).toContain("Pending: none");
	});

	it("fails on a tracker row with no title, rather than reading a build ticket as absent", () => {
		const r = repo();
		commit(r, { "a.js": 5 });
		fs.writeFileSync(
			r.tracker,
			JSON.stringify([{ number: 40, labels: [ARCH_SCAN] }]),
		);

		const { code, stderr } = run(r, ["--dry-run"]);
		expect(code).not.toBe(0);
		expect(stderr).toContain(
			"gh answered an issue row with no number or title",
		);
	});

	it("names the open due issue and says a filing run would refresh it", () => {
		const r = repo();
		commit(r, { "a.js": 5 });
		seedTracker(r, [{ number: 5, title: TITLE }]);

		const { code, stdout } = run(r, ["--dry-run"]);
		expect(code).toBe(0);
		expect(stdout).toContain("Pending: #5, the open due issue");
		expect(stdout).toContain("A filing run would refresh the due issue:");
		expect(readGhWrites(r)).toEqual([]);
	});
});

describe("--dry-run, which files are hot", () => {
	it("takes the ten code files with the most commits, leaving out test kind and its support, vendored, generated, excluded and non-code paths (#6089 for *.test.py)", () => {
		const r = repo({ archScan: { exclude: ["data/**"] } });
		const ignored = [
			"scripts/a.test.ts",
			"app/b.test.tsx",
			"c.test.js",
			"c2.test.mjs",
			"c3.test.cjs",
			"test/helper.js",
			"tests/helper.js",
			"lib/fixtures/probe.js",
			"lib/thing-testkit.js",
			"lib/fake-gh.js",
			"py/test_d.py",
			"py/e_test.py",
			"py/f.test.py",
			"py/conftest.py",
			".agents/skills/v.js",
			"types/g.d.ts",
			"public/h.min.js",
			"data/deep/i.js",
			"notes.md",
		];
		for (let i = 0; i < 6; i++)
			commit(r, Object.fromEntries(ignored.map((p) => [p, 1])));
		const code = [
			"k1.js",
			"k2.mjs",
			"k3.cjs",
			"k4.ts",
			"k5.tsx",
			"k6.sh",
			"k7.py",
			".husky/pre-commit",
			"lib/k9.js",
			"scripts/k10.js",
			"scripts/k11.js",
		];
		for (let n = 1; n <= code.length; n++)
			commit(r, Object.fromEntries(code.slice(n - 1).map((p) => [p, 1])));

		const { code: status, stdout } = run(r, ["--dry-run"]);
		expect(status).toBe(0);
		expect(parseHotRows(stdout)).toEqual([
			"11 +11 scripts/k11.js",
			"10 +10 scripts/k10.js",
			"9 +9 lib/k9.js",
			"8 +8 .husky/pre-commit",
			"7 +7 k7.py",
			"6 +6 k6.sh",
			"5 +5 k5.tsx",
			"4 +4 k4.ts",
			"3 +3 k3.cjs",
			"2 +2 k2.mjs",
		]);
	});

	it("counts a renamed file by its line change, under its new name", () => {
		const r = repo({
			record: [{ date: "x", mode: "seed", since: "2026-09-21T00:00Z" }],
		});
		commit(r, { "old.js": 20 }, "2026-09-10T00:00:00Z");
		commit(r, { "old.js": 3 });
		git(r.root, ["mv", "old.js", "new.js"]);
		commit(r, { "new.js": 2 });

		const { stdout } = run(r, ["--dry-run"]);
		expect(parseHotRows(stdout)).toEqual(["2 +5 new.js"]);
	});

	it("counts a file moved out of an excluded path by its line change, not its whole body", () => {
		const r = repo({ archScan: { exclude: ["data/**"] } });
		commit(r, { "data/big.js": 40 }, "2026-09-10T00:00:00Z");
		git(r.root, ["mv", "data/big.js", "big.js"]);
		commit(r, { "big.js": 2 });

		expect(parseHotRows(run(r, ["--dry-run"]).stdout)).toEqual(["1 +2 big.js"]);
	});

	it("leaves out a file deleted by the window's end", () => {
		const r = repo();
		commit(r, { "gone.js": 5, "kept.js": 1 });
		git(r.root, ["rm", "-q", "gone.js"]);
		git(r.root, ["commit", "-qm", "rm"]);

		expect(parseHotRows(run(r, ["--dry-run"]).stdout)).toEqual([
			"1 +1 kept.js",
		]);
	});
});

describe("--dry-run, where the window starts and ends", () => {
	function history(record?: object[]) {
		const r = repo({ record });
		const s1 = commit(r, { "a.js": 1 }, "2026-09-10T00:00:00Z");
		const s2 = commit(r, { "a.js": 2 }, "2026-09-18T00:00:00Z");
		const scanned = commit(r, { "a.js": 4 }, "2026-09-25T00:00:00Z");
		const last = commit(r, { "a.js": 8 }, "2026-10-01T00:00:00Z");
		return { r, s1, s2, scanned, last };
	}

	it("starts at the default date with no scan or seed line", () => {
		const { r } = history();
		const { stdout } = run(r, ["--dry-run"]);
		expect(stdout).toContain("since 2026-09-21T00:00Z (default start)");
		expect(parseHotRows(stdout)).toEqual(["2 +12 a.js"]);
	});

	it("starts at the newest seed line's since", () => {
		const { r } = history([
			{ date: "d", mode: "seed", since: "2026-09-26T00:00Z" },
			{ date: "d", mode: "seed", since: "2026-09-15T00:00Z" },
		]);
		const { stdout } = run(r, ["--dry-run"]);
		expect(stdout).toContain("since 2026-09-15T00:00Z (seed line)");
		expect(parseHotRows(stdout)).toEqual(["3 +14 a.js"]);
	});

	it("starts at the newest scan line's head, over any seed line, reading old rows that carry growth, threshold and close lines", () => {
		const { r, scanned, s1, last } = history();
		writeRecord(r.root, [
			{
				date: "d",
				mode: "scan",
				head: s1,
				growth: 9000,
				threshold: 8750,
				thresholdSource: "default",
				map: "o/r#3",
			},
			{
				date: "d",
				mode: "close",
				map: "o/r#3",
				yield: 4,
				threshold: 8750,
				nextThreshold: 8750,
			},
			{ date: "d", mode: "scan", head: scanned, map: "o/r#7" },
			{ date: "d", mode: "seed", since: "2026-09-15T00:00Z" },
		]);
		const { code, stdout } = run(r, ["--dry-run"]);
		expect(code).toBe(0);
		expect(stdout).toContain(`since ${scanned} (newest scan line)`);
		expect(parseHotRows(stdout)).toEqual(["1 +8 a.js"]);
		expect(parseQualifying(stdout)).toBe(last);
	});

	it("ends at origin's HEAD where the clone knows one, not the checked-out HEAD", () => {
		const { r, scanned } = history();
		git(r.root, ["update-ref", "refs/remotes/origin/HEAD", scanned]);
		const { stdout } = run(r, ["--dry-run"]);
		expect(stdout).toContain(`to ${scanned} (refs/remotes/origin/HEAD)`);
		expect(parseHotRows(stdout)).toEqual(["1 +4 a.js"]);
	});
});

describe("--hot-files, a saved dry run read back for the scan line (#1490)", () => {
	it("prints the files and figures the dry run computed, in its order", () => {
		const r = repo();
		commit(r, { "a.js": 10, "dir with space/b.js": 4 });
		commit(r, { "a.js": 3 });
		fs.writeFileSync(path.join(r.root, "a.js"), "one\n");
		git(r.root, ["commit", "-qam", "shrink"]);
		const dry = run(r, ["--dry-run"]).stdout;
		const saved = path.join(r.base, "count.txt");
		fs.writeFileSync(saved, dry);

		const { code, stdout } = run(r, ["--hot-files", saved]);
		expect(code).toBe(0);
		expect(stdout.trimEnd().split("\n")).toHaveLength(1);
		const hot = JSON.parse(stdout);
		expect(hot).toEqual([
			{ path: "a.js", commits: 3, net: 1 },
			{ path: "dir with space/b.js", commits: 1, net: 4 },
		]);
		expect(
			hot.map(
				(f: { path: string; commits: number; net: number }) =>
					`${f.commits} ${f.net >= 0 ? "+" : ""}${f.net} ${f.path}`,
			),
		).toEqual(parseHotRows(dry));
	});

	it("reads a negative net as a negative number", () => {
		const r = repo();
		commit(r, { "a.js": 10 }, "2026-09-01T00:00:00Z");
		fs.writeFileSync(path.join(r.root, "a.js"), "one\n");
		git(r.root, ["commit", "-qam", "shrink"]);
		const saved = path.join(r.base, "count.txt");
		fs.writeFileSync(saved, run(r, ["--dry-run"]).stdout);
		expect(JSON.parse(run(r, ["--hot-files", saved]).stdout)).toEqual([
			{ path: "a.js", commits: 1, net: -9 },
		]);
	});

	it("is BROKEN, not an empty array, on a dry run that names no hot file", () => {
		const r = repo();
		commit(r, { "notes.md": 5 });
		const saved = path.join(r.base, "count.txt");
		fs.writeFileSync(saved, run(r, ["--dry-run"]).stdout);
		const { code, stdout, stderr } = run(r, ["--hot-files", saved]);
		expect([code, stdout]).toEqual([2, ""]);
		expect(stderr).toContain(
			`BROKEN: ${saved} holds no hot-file row of a --dry-run output — save one with: node ${coreFile("scripts/report-arch-scan-due.js")} --dry-run > ${saved}`,
		);
	});

	it("is BROKEN on a file that does not exist, naming it and how to save one", () => {
		const r = repo();
		const missing = path.join(r.base, "nope");
		const { code, stderr } = run(r, ["--hot-files", missing]);
		expect(code).toBe(2);
		expect(stderr).toContain(
			`BROKEN: ${missing} does not exist — save one with: node ${coreFile("scripts/report-arch-scan-due.js")} --dry-run > ${missing}`,
		);
	});
});

describe("--partners, each hot file's change-coupling partners over a saved dry run (#1743)", () => {
	const save = (r: Repo) => {
		const file = path.join(r.base, "count.txt");
		fs.writeFileSync(file, run(r, ["--dry-run"]).stdout);
		return file;
	};
	const partnersOut = (r: Repo, file: string) => {
		const { code, stdout, stderr } = run(r, ["--partners", file]);
		expect(stderr).toBe("");
		expect(code).toBe(0);
		return JSON.parse(stdout) as Array<{
			path: string;
			partners: Array<{ path: string; commits: number }>;
		}>;
	};

	it("names the three code files most often in the hot file's commits, never test kind, vendored, generated or excluded paths", () => {
		const r = repo({ archScan: { exclude: ["data/**"] } });
		const neverPartners = {
			"hot.test.ts": 1,
			"tests/h.js": 1,
			"lib/fixtures/f.js": 1,
			"lib/hot-testkit.js": 1,
			".agents/v.js": 1,
			"types/g.d.ts": 1,
			"data/x.js": 1,
			"notes.md": 1,
		};
		for (let i = 0; i < 4; i++) commit(r, { "hot.js": 1, ...neverPartners });
		for (let i = 0; i < 3; i++) commit(r, { "hot.js": 1, "p1.js": 1 });
		for (let i = 0; i < 2; i++) commit(r, { "hot.js": 1, "p2.sh": 1 });
		commit(r, { "hot.js": 1, "p3.py": 1, "p4.ts": 1 });
		commit(r, { "p1.js": 1, "p2.sh": 1 });

		const hot = partnersOut(r, save(r)).find((f) => f.path === "hot.js");
		expect(hot?.partners).toEqual([
			{ path: "p1.js", commits: 3 },
			{ path: "p2.sh", commits: 2 },
			{ path: "p3.py", commits: 1 },
		]);
	});

	it("counts over the saved run's window, not commits landed since, and follows a renamed hot file back through its old name", () => {
		const r = repo();
		commit(r, { "old.js": 1, "p.js": 1 });
		git(r.root, ["mv", "old.js", "hot.js"]);
		commit(r, { "hot.js": 1, "q.js": 1 });
		const file = save(r);
		commit(r, { "hot.js": 1, "late.js": 1 });

		const hot = partnersOut(r, file).find((f) => f.path === "hot.js");
		expect(hot?.partners).toEqual([
			{ path: "p.js", commits: 1 },
			{ path: "q.js", commits: 1 },
		]);
	});

	it("starts at a saved scan-line head, so commits before the scan name no partner", () => {
		const r = repo();
		commit(r, { "hot.js": 1, "before.js": 1 }, "2026-09-25T00:00:00Z");
		const scanned = commit(r, { "a.js": 1 }, "2026-09-26T00:00:00Z");
		writeRecord(r.root, [{ mode: "scan", map: "#1", head: scanned }]);
		commit(r, { "hot.js": 1, "after.js": 1 });

		const file = save(r);
		expect(read(file)).toContain(`since ${scanned} (newest scan line)`);
		const hot = partnersOut(r, file).find((f) => f.path === "hot.js");
		expect(hot?.partners).toEqual([{ path: "after.js", commits: 1 }]);
	});

	it("is BROKEN on a saved file with hot-file rows but no Window line, naming how to save one", () => {
		const r = repo();
		const file = path.join(r.base, "count.txt");
		fs.writeFileSync(file, "      2 commits       +4  a.js\n");

		const { code, stderr } = run(r, ["--partners", file]);
		expect(code).toBe(2);
		expect(stderr).toContain("BROKEN:");
		expect(stderr).toContain("no Window line");
		expect(stderr).toContain("--dry-run >");
	});
});

describe("refusals", () => {
	it.each([
		[
			"a dry run named with --hot-files",
			["--dry-run", "--hot-files", "count.txt"],
			"Name one mode at most",
		],
	])("exits 2 on %s, naming the fault and the usage", (_, args, why) => {
		const r = repo();
		const { code, stdout, stderr } = run(r, args);
		expect([code, stdout]).toEqual([2, ""]);
		expect(stderr).toContain(why);
		expect(stderr).toContain(
			`usage: node ${coreFile("scripts/report-arch-scan-due.js")} [--dry-run | --hot-files <file> | --partners <file>]`,
		);
	});

	it("is BROKEN on a malformed archScan value, naming the file and key, rather than reading it as unset", () => {
		const r = repo({ archScan: { exclude: "data/**" } });
		const { code, stderr } = run(r, ["--dry-run"]);
		expect(code).toBe(2);
		expect(stderr).toContain(
			'BROKEN: .claude/workflow-core.json: "archScan.exclude" is not an array of non-empty strings',
		);
	});

	it("warns on a stale archScan.threshold as an unknown key, and still reads", () => {
		const r = repo({ archScan: { threshold: 8750 } });
		commit(r, { "a.js": 1 });
		const { code, stdout, stderr } = run(r, ["--dry-run"]);
		expect(code).toBe(0);
		expect(stderr).toContain('unknown key "archScan.threshold"');
		expect(stdout).toContain("A filing run would file the due issue");
	});

	it("is BROKEN, filing nothing, on a tracker read that fails", () => {
		const r = repo();
		commit(r, { "a.js": 1 });
		fs.writeFileSync(r.ghStub, GH_FAILING_SCRIPT);
		const { code, stdout, stderr } = run(r, ["--dry-run"]);
		expect([code, stdout]).toEqual([2, ""]);
		expect(stderr).toContain("BROKEN:");
		expect(stderr).toContain("gh auth login");
	});

	it("is BROKEN on a run log line that is not JSON, naming its file and line, rather than reading it as never scanned", () => {
		const r = repo();
		fs.mkdirSync(path.join(r.root, "docs", "data"), { recursive: true });
		fs.writeFileSync(
			path.join(r.root, "docs", "data", "arch-scan-runs.jsonl"),
			"{not json\n",
		);
		const { code, stderr } = run(r, ["--dry-run"]);
		expect(code).toBe(2);
		expect(stderr).toContain(
			"BROKEN: docs/data/arch-scan-runs.jsonl:1 is not a JSON object",
		);
	});

	it("is BROKEN on a torn last line, rather than reading the run before it as the newest", () => {
		const r = repo();
		fs.mkdirSync(path.join(r.root, "docs", "data"), { recursive: true });
		fs.writeFileSync(
			path.join(r.root, "docs", "data", "arch-scan-runs.jsonl"),
			'{"at":"2026-01-01T00:00:00Z"}\n{"at":',
		);
		const { code, stderr } = run(r, ["--dry-run"]);
		expect(code).toBe(2);
		expect(stderr).toContain(
			"BROKEN: docs/data/arch-scan-runs.jsonl:2 is not a JSON object",
		);
	});

	it("is BROKEN on a run log line a crash zeroed, naming its file and line, rather than reading the run before it as the newest (#5775)", () => {
		const r = repo();
		fs.mkdirSync(path.join(r.root, "docs", "data"), { recursive: true });
		fs.writeFileSync(
			path.join(r.root, "docs", "data", "arch-scan-runs.jsonl"),
			'{"at":"2026-01-01T00:00:00Z"}\n\0\0\0{"at":"2026-01-02T00:00:00Z"}\n',
		);
		const { code, stderr } = run(r, ["--dry-run"]);
		expect(code).toBe(2);
		expect(stderr).toContain(
			"BROKEN: docs/data/arch-scan-runs.jsonl:2 holds a record zeroed by a crash",
		);
	});
});

describe("the daily filing run", () => {
	const buildScanLine = (head: string) => ({ date: "d", mode: "scan", head });

	it("files the due issue on a qualifying code commit since the last scan head, with the window, the commit, the hot files and the instruction", () => {
		const r = repo();
		const scanned = commit(r, { "a.js": 10 });
		writeRecord(r.root, [buildScanLine(scanned)]);
		const head = commit(r, { "a.js": 20 }, IN, "deepen a\n\nbody");

		const { code, stdout } = run(r, []);
		expect(code).toBe(0);
		expect(stdout).toContain(
			`${head} is a non-test code commit since ${scanned} (newest scan line), and no architecture item is open. Filed https://github.com/o/r/issues/999`,
		);
		const creates = readCreates(r);
		expect(creates).toHaveLength(1);
		const [create] = creates;
		expect(create).toContain(`--title ${TITLE}`);
		expect(create).toContain("--label takes:implement");
		expect(create).toContain("silently overwrites it");
		expect(create).toContain(
			`Window: since ${scanned} (newest scan line) to ${head}.`,
		);
		expect(create).toContain(
			`Qualifying commit, since ${scanned} (newest scan line): ${head} (2026-10-01T12:00:00.000Z) deepen a`,
		);
		expect(create).toContain("| 1 | +20 | `a.js` |");
		expect(create).toContain(
			"run the `architecture-scan` skill with this issue's number: `scan <this issue>`. It files one `Architecture scan build:` ticket at most",
		);
		expect(create).not.toMatch(/[Gg]rowth|[Tt]hreshold/);
	});

	it.each([
		["test files", { "a.test.ts": 4, "tests/helper.js": 2 }, {}],
		["non-code files", { "notes.md": 4, "data.json": 1 }, {}],
		["archScan.exclude paths", { "data/x.js": 4 }, { exclude: ["data/**"] }],
	])("files nothing when only %s changed", (_, add, archScan) => {
		const r = repo({ archScan });
		const scanned = commit(r, { "a.js": 1 });
		writeRecord(r.root, [buildScanLine(scanned)]);
		commit(r, add);

		const { code, stdout } = run(r, []);
		expect(code).toBe(0);
		expect(stdout).toContain(
			`no non-test code commit since ${scanned} (newest scan line): nothing filed.`,
		);
		expect(readCreates(r)).toEqual([]);
	});

	it("files nothing when the only commits since the last run name the newest build ticket's number, and files on one that does not", () => {
		const r = repo();
		const scanned = commit(r, { "a.js": 1 });
		writeRecord(r.root, [buildScanLine(scanned)]);
		seedTracker(r, [
			buildRow(41, "2026-09-01T00:00:00Z"),
			buildRow(4, "2026-08-01T00:00:00Z"),
		]);
		commit(r, { "a.js": 3 }, IN, "Deepen the thing (#41)");

		const first = run(r, []);
		expect(first.code).toBe(0);
		expect(first.stdout).toContain("nothing filed.");
		expect(readCreates(r)).toEqual([]);

		const other = commit(r, { "b.js": 1 }, IN, "Fix #410, #4 and o/other#41");
		const again = run(r, [], "2026-10-13T06:00:00Z");
		expect(again.code).toBe(0);
		expect(again.stdout).toContain(`${other} is a non-test code commit`);
		expect(readCreates(r)).toHaveLength(1);
	});

	it.each([
		[
			"the build ticket in the own tracker's full form",
			"Deepen the thing (O/R#41)",
			0,
			": nothing filed.",
		],
		[
			"another tracker's issue of that number",
			"Fix o/other#41",
			1,
			"Filed https://github.com/o/r/issues/999",
		],
		[
			"the same number in a tracker whose name ends in the own one",
			"Fix my-o/r#41",
			1,
			"Filed https://github.com/o/r/issues/999",
		],
	])(
		"on a commit naming %s (%s), files %i due issue(s) (#6104)",
		(_, message, files, printed) => {
			const r = repo({ tracker: "o/r" });
			const scanned = commit(r, { "a.js": 1 });
			writeRecord(r.root, [buildScanLine(scanned)]);
			seedTracker(r, [buildRow(41, "2026-09-01T00:00:00Z")]);
			commit(r, { "a.js": 3 }, IN, message);

			const { code, stdout } = run(r, []);
			expect(code).toBe(0);
			expect(stdout).toContain(printed);
			expect(readCreates(r)).toHaveLength(files);
		},
	);

	it("files nothing while a build ticket is open, even with qualifying commits", () => {
		const r = repo();
		commit(r, { "a.js": 5 });
		seedTracker(r, [buildRow(40)]);

		const { code, stdout } = run(r, []);
		expect(code).toBe(0);
		expect(stdout).toContain(
			`#40, the open build ticket "${BUILD}" holds the repo: nothing filed.`,
		);
		expect(readGhWrites(r)).toEqual([]);
	});

	it("refreshes the open due issue's body and files nothing new", () => {
		const r = repo();
		commit(r, { "a.js": 5 });
		seedTracker(r, [{ number: 5, title: TITLE }]);

		const { code, stdout } = run(r, []);
		expect(code).toBe(0);
		expect(stdout).toContain("and the due issue #5 is open. Refreshed #5.");
		expect(readCreates(r)).toEqual([]);
		expect(read(r.bodyLog)).toMatch(/^replace 5 --file /);
	});

	it("after the newest build ticket closed, counts only commits after its close time", () => {
		const r = repo();
		const scanned = commit(r, { "a.js": 1 }, "2026-10-01T00:00:00Z");
		writeRecord(r.root, [buildScanLine(scanned)]);
		commit(r, { "b.js": 2 }, "2026-10-02T00:00:00Z");
		seedTracker(r, [buildRow(42, "2026-10-03T00:00:00Z")]);

		const before = run(r, []);
		expect(before.code).toBe(0);
		expect(before.stdout).toContain(
			`no non-test code commit since ${scanned} (newest scan line), and after #42 closed at 2026-10-03T00:00:00Z: nothing filed.`,
		);

		const after = commit(r, { "b.js": 1 }, "2026-10-04T00:00:00Z");
		const again = run(r, [], "2026-10-13T06:00:00Z");
		expect(again.code).toBe(0);
		expect(again.stdout).toContain(`${after} is a non-test code commit`);
		expect(readCreates(r)).toEqual([
			expect.stringContaining(
				`Qualifying commit, since ${scanned} (newest scan line), and after #42 closed at 2026-10-03T00:00:00Z: ${after}`,
			),
		]);
	});

	it("counts a commit made before the build ticket closed that landed after it, by its merge (#6104)", () => {
		const r = repo();
		const scanned = commit(r, { "a.js": 1 }, "2026-10-01T00:00:00Z");
		writeRecord(r.root, [buildScanLine(scanned)]);
		git(r.root, ["checkout", "-qb", "side"]);
		const early = commit(r, { "b.js": 2 }, "2026-10-02T00:00:00Z");
		git(r.root, ["checkout", "-q", "-"]);
		seedTracker(r, [buildRow(42, "2026-10-03T00:00:00Z")]);
		git(
			r.root,
			["merge", "-q", "--no-ff", "-m", "land side", "side"],
			"2026-10-04T00:00:00Z",
		);

		const { code, stdout } = run(r, []);
		expect(code).toBe(0);
		expect(stdout).toContain(`${early} is a non-test code commit`);
		expect(readCreates(r)).toHaveLength(1);
	});

	it.each([
		[
			"the seed line's since",
			[{ date: "d", mode: "seed", since: "2026-09-25T00:00Z" }],
			"2026-09-25T00:00Z (seed line)",
		],
		["the default start", undefined, "2026-09-21T00:00Z (default start)"],
	])(
		"with no scan line, starts at %s and fires on the first qualifying commit",
		(_, record, since) => {
			const r = repo({ record });
			commit(r, { "a.js": 5 }, "2026-09-20T00:00:00Z");
			commit(r, { "notes.md": 1 }, "2026-09-26T00:00:00Z");

			expect(run(r, []).stdout).toContain(
				`no non-test code commit since ${since}`,
			);
			expect(readCreates(r)).toEqual([]);

			const first = commit(r, { "a.js": 1 }, "2026-09-27T00:00:00Z");
			expect(run(r, [], "2026-10-13T06:00:00Z").stdout).toContain(
				`${first} is a non-test code commit since ${since}`,
			);
			expect(readCreates(r)).toHaveLength(1);
		},
	);

	it("reads at most once a day", () => {
		const r = repo();
		commit(r, { "a.js": 5 });

		run(r, []);
		expect(fs.existsSync(path.join(r.root, ".git", STAMP))).toBe(true);
		const calls = readGhCalls(r);
		const again = run(
			r,
			[],
			new Date(Date.parse(NOW) + DAY - 60_000).toISOString(),
		);
		expect(again.stdout).toContain("under a day ago; nothing read");
		expect(readGhCalls(r)).toBe(calls);

		run(r, [], new Date(Date.parse(NOW) + DAY).toISOString());
		expect(readCreates(r)).toHaveLength(2);
	});

	it("keeps its stamp in the git common directory, which a worktree shares", () => {
		const r = repo();
		commit(r, { "a.js": 5 });
		const tree = path.join(r.base, "tree");
		git(r.root, ["worktree", "add", "-q", "--detach", tree]);

		run(r, [], NOW, tree);
		expect(fs.existsSync(path.join(r.root, ".git", STAMP))).toBe(true);
		expect(run(r, []).stdout).toContain("under a day ago; nothing read");
	});

	it("reads nothing while another run holds a live lock", async () => {
		const r = repo();
		commit(r, { "a.js": 5 });
		await plantLiveLock(
			path.join(r.root, ".git", LOCK),
			"report-arch-scan-due.js",
		);

		const { code, stdout } = run(r, []);
		expect(code).toBe(0);
		expect(stdout).toContain("Another run is reading; nothing read.");
		expect(readGhCalls(r)).toBe("");
	});

	it.each([
		[
			"a malformed archScan key",
			(r: Repo) =>
				fs.writeFileSync(
					path.join(r.root, ".claude", "workflow-core.json"),
					JSON.stringify({
						contract: 1,
						founder: "F",
						archScan: { exclude: [""] },
					}),
				),
			'"archScan.exclude" is not an array of non-empty strings',
		],
		[
			"a run log line that is not JSON",
			(r: Repo) => {
				fs.mkdirSync(path.join(r.root, "docs", "data"), { recursive: true });
				fs.writeFileSync(
					path.join(r.root, "docs", "data", "arch-scan-runs.jsonl"),
					"{not json\n",
				);
			},
			"docs/data/arch-scan-runs.jsonl:1 is not a JSON object",
		],
		[
			"a gh failure",
			(r: Repo) => fs.writeFileSync(r.ghStub, GH_FAILING_SCRIPT),
			"gh auth login",
		],
		[
			"a git failure",
			(r: Repo) =>
				fs.rmSync(path.join(r.root, ".git"), { recursive: true, force: true }),
			"not a git repository",
		],
	])(
		"fails open on %s, filing nothing: one line in the error log, exit 0",
		(_, breakIt, why) => {
			const r = repo();
			commit(r, { "a.js": 5 });
			breakIt(r);

			const { code, stderr } = run(r, []);
			expect(code).toBe(0);
			expect(stderr).toContain("FAILED OPEN: ");
			expect(stderr).toContain(why);
			expect(stderr).toContain("the next day's reading retries");
			expect(readGuardErrorsLog(r.config)).toContain("report-arch-scan-due");
			expect(readCreates(r)).toEqual([]);
		},
	);
});
