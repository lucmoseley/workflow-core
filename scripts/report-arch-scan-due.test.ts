// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ARCH_SCAN,
	BUILD,
	buildRow,
	commit,
	installArchScanRepo,
	issuesPage,
	parseQualifying,
	readGhCalls,
	readGhWrites,
	repo,
	run,
	seedTracker,
	TITLE,
} from "./lib/arch-scan-due-testkit.ts";
import { coreFile } from "./lib/core-path-testkit.ts";
import { GH_FAILING_SCRIPT } from "./lib/gh-stub.ts";

installArchScanRepo();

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
			r.builds,
			issuesPage([{ number: 40, labels: [ARCH_SCAN] }], {
				state: "all",
				label: ARCH_SCAN,
			}),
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
