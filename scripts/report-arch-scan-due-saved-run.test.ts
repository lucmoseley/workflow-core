// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	commit,
	git,
	installArchScanRepo,
	parseHotRows,
	type Repo,
	read,
	repo,
	run,
	writeRecord,
} from "./lib/arch-scan-due-testkit.ts";
import { coreFile } from "./lib/core-path-testkit.ts";

installArchScanRepo();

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
