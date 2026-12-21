// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { plantDeadLock, plantLiveLock } from "./lib/pid-lock-testkit.ts";
import {
	buildOkEnvelope,
	fixture,
	ids,
	job,
	LOCK,
	RESULT,
	ROADMAP_IDS,
	ROADMAP_ONLY,
	run,
	STAMP,
} from "./lib/repo-checks-testkit.ts";

describe("repo-checks: the merged result", () => {
	it("keeps each envelope whole, with its repo key, in the git common directory", () => {
		const finding = {
			...buildOkEnvelope("roadmap-valid"),
			outcome: "WARN",
			count: 2,
			keys: ["#1", "#2"],
			summary: "WARN: 2 finding(s)",
		};
		const f = fixture({
			config: { ...ROADMAP_ONLY, tracker: "o/r" },
			stubs: { "roadmap-valid": { envelope: finding, exit: 0 } },
		});
		run(f, { launch: "spawned" });
		const result = f.result();
		expect(Object.keys(result).sort()).toEqual(
			["collectedAt", "jobs", "repo", "workflow"].sort(),
		);
		expect(result.repo).toBe("o.r");
		expect(result.collectedAt).toBe("2026-10-13T06:00:00.000Z");
		expect(job(f, "roadmap-valid")).toEqual({
			job: "roadmap-valid",
			...finding,
		});
	});

	it("records MISSING for a check reached that printed no envelope", () => {
		const f = fixture({
			stubs: { "digest-render": { envelope: null, exit: 2 } },
		});
		run(f, { launch: "spawned" });
		expect(job(f, "digest-render")).toMatchObject({
			outcome: "MISSING",
			keys: [],
			summary: expect.stringContaining("exit 2: a diagnostic line"),
		});
		expect(ids(f.launched())).toContain("roadmap-valid");
	});

	it("reads a reporter's non-zero exit as BROKEN, logging the reporter", () => {
		const f = fixture({
			config: { contract: 1, founder: "F", modules: ["governance"] },
			stubs: { "cycle-review": { exit: 2 } },
		});
		const r = run(f);
		expect(r.status).toBe(0);
		expect(job(f, "cycle-review").outcome).toBe("BROKEN");
		const log = readGuardErrorsLog(f.config).trim().split("\n");
		expect(log).toHaveLength(1);
		expect(log[0]).toContain("repo-checks");
		expect(log[0]).toContain("cycle-review exited 2");
	});
	const loadFailure = [
		"node:internal/modules/cjs/loader:1228",
		"  throw err;",
		"  ^",
		"",
		"Error: Cannot find module './lib/gone'",
		"Require stack:",
		"- /core/scripts/report-red-suite.js",
		"    at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)",
		"    at Module.load (node:internal/modules/cjs/loader:1594:32)",
		"",
	].join("\n");

	it("names a reporter's failed module from its error line, never its last stack frame, and keeps the whole stderr (#2480)", () => {
		const f = fixture({
			config: { contract: 1, founder: "F", modules: ["governance"] },
			stubs: { "cycle-review": { exit: 1, stderr: loadFailure } },
		});
		run(f);
		const broken = job(f, "cycle-review");
		expect(broken.summary).toBe(
			"BROKEN: cycle-review exited 1: Error: Cannot find module './lib/gone'",
		);
		expect(broken.stderr).toBe(loadFailure.trim());
	});

	it("keeps the last line that is no stack frame where stderr carries no error line (#2480)", () => {
		const f = fixture({
			config: { contract: 1, founder: "F", modules: ["governance"] },
			stubs: {
				"cycle-review": {
					exit: 2,
					stderr: "gh refused the label\n    at main (x.js:1:1)\n",
				},
			},
		});
		run(f);
		expect(job(f, "cycle-review").summary).toBe(
			"BROKEN: cycle-review exited 2: gh refused the label",
		);
	});
});

describe("repo-checks: the daily cap and the lock", () => {
	it("reads once a day: a second run inside 24 hours launches nothing", () => {
		const f = fixture();
		run(f);
		const first = f.launched().length;
		const again = run(f, { env: { WFC_NOW: "2026-10-14T05:00:00Z" } });
		expect(again.status).toBe(0);
		expect(again.stderr).toContain("under a day ago; nothing read");
		expect(f.launched()).toHaveLength(first);
		run(f, { env: { WFC_NOW: "2026-10-14T06:00:00Z" } });
		expect(f.launched()).toHaveLength(2 * first);
	});

	it("shares the stamp and the result across worktrees of one repo", () => {
		const f = fixture();
		run(f);
		const wt = path.join(f.base, "wt");
		execFileSync("git", [
			"-C",
			f.root,
			"worktree",
			"add",
			"-q",
			"--detach",
			wt,
		]);
		const r = run(f, { dir: wt });
		expect(r.stderr).toContain("nothing read");
		expect(fs.existsSync(path.join(f.common, STAMP))).toBe(true);
		expect(fs.existsSync(path.join(f.common, RESULT))).toBe(true);
	});

	it("stops at a live run's lock, however old", async () => {
		const f = fixture();
		const lock = path.join(f.common, LOCK);
		await plantLiveLock(lock, "repo-checks.js");
		const r = run(f);
		expect(r.stderr).toContain("Another run is reading");
		expect(f.launched()).toEqual([]);
		expect(fs.existsSync(lock)).toBe(true);
	});

	it("takes over a lock a dead run left, and releases its own", () => {
		const f = fixture();
		const lock = path.join(f.common, LOCK);
		plantDeadLock(lock);
		const r = run(f);
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain("Another run is reading");
		expect(ids(f.launched())).toEqual(ROADMAP_IDS);
		expect(fs.existsSync(lock)).toBe(false);
	});
});
