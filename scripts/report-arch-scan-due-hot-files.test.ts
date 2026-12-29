// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	commit,
	git,
	installArchScanRepo,
	parseHotRows,
	parseQualifying,
	repo,
	run,
	writeRecord,
} from "./lib/arch-scan-due-testkit.ts";

installArchScanRepo();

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

	it("takes .mts and .cts files as code, and their declaration files as generated (#8660)", () => {
		const r = repo({});
		commit(r, { "a.mts": 2, "b.cts": 1, "c.d.mts": 1, "d.d.cts": 1 });
		const { code, stdout } = run(r, ["--dry-run"]);
		expect(code).toBe(0);
		expect(
			parseHotRows(stdout)
				.map((row) => row.split(" ").at(-1))
				.sort(),
		).toEqual(["a.mts", "b.cts"]);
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
