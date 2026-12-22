// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BUILD,
	buildRow,
	commit,
	git,
	IN,
	installArchScanRepo,
	NOW,
	type Repo,
	read,
	readGhCalls,
	readGhWrites,
	repo,
	run,
	seedTracker,
	TITLE,
	writeRecord,
} from "./lib/arch-scan-due-testkit.ts";
import { GH_FAILING_SCRIPT } from "./lib/gh-stub.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { plantLiveLock } from "./lib/pid-lock-testkit.ts";
import { parsePathsLine } from "./lib/rulings.mts";

installArchScanRepo();

const STAMP = ".arch-scan-read";

const LOCK = ".arch-scan-read.lock";

const DAY = 24 * 3_600_000;

const readCreates = (r: Repo) =>
	readGhCalls(r)
		.split(/\n(?=issue (?:list|view|create|edit) )/)
		.filter((l) => l.startsWith("issue create"));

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

	it("names the scan record on a Paths: line, so duet-dispatch pick does not skip the due issue (#7971)", () => {
		const r = repo();
		commit(r, { "a.js": 5 });

		expect(run(r, []).code).toBe(0);
		const [create] = readCreates(r);
		expect(parsePathsLine(create ?? "")).toEqual([
			{ path: "docs/data/arch-scan-runs.jsonl", headings: null },
		]);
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
			expect(stderr).toContain("the next reading, a day or more on, retries");
			expect(readGuardErrorsLog(r.config)).toContain("report-arch-scan-due");
			expect(readCreates(r)).toEqual([]);
		},
	);
});
