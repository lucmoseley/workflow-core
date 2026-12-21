// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	fixture,
	ids,
	job,
	ROADMAP_IDS,
	run,
} from "./lib/repo-checks-testkit.ts";

describe("repo-checks: ceilings", () => {
	it("kills a check at its ceiling, records it BROKEN, and still runs the next", () => {
		const f = fixture({
			stubs: { "digest-version": { sleepMs: 10_000 } },
		});
		const started = Date.now();
		run(f, { env: { WFC_REPO_CHECKS_CHECK_MS: "1000" }, launch: "spawned" });
		expect(Date.now() - started).toBeLessThan(8000);
		expect(job(f, "digest-version")).toMatchObject({
			outcome: "BROKEN",
			summary: expect.stringContaining("killed at its 1 s ceiling"),
		});
		expect(job(f, "digest-render").outcome).toBe("OK");
		expect(ids(f.launched())).toEqual(ROADMAP_IDS);
	});

	it("gives clobbers twice the per-check ceiling, which a whole-history window needs (#1628)", () => {
		const f = fixture({
			config: { contract: 1, founder: "F", tracker: "o/r", modules: [] },
			stubs: { cycles: { sleepMs: 1200 }, clobbers: { sleepMs: 1200 } },
		});
		run(f, { env: { WFC_REPO_CHECKS_CHECK_MS: "1000" }, launch: "spawned" });
		expect(job(f, "cycles")).toMatchObject({
			outcome: "BROKEN",
			summary: expect.stringContaining("killed at its 1 s ceiling"),
		});
		expect(job(f, "clobbers").outcome).toBe("OK");
	});

	it("records every check the run's ceiling leaves unreached MISSING", () => {
		const f = fixture({
			stubs: { "digest-version": { sleepMs: 10_000 } },
		});
		run(f, { env: { WFC_REPO_CHECKS_RUN_MS: "800" }, launch: "spawned" });
		expect(ids(f.launched())).toEqual(["digest-version"]);
		expect(job(f, "digest-version")).toMatchObject({
			outcome: "BROKEN",
			summary: expect.stringContaining("killed at the run's ceiling"),
		});
		for (const id of ROADMAP_IDS.slice(1))
			expect(job(f, id).outcome).toBe("MISSING");
	});
});

describe("repo-checks: what it never touches", () => {
	it("leaves .sweep-autofire as it found it, and calls no gh where no tracker resolves", () => {
		const f = fixture();
		const marker = path.join(f.common, ".sweep-autofire");
		fs.writeFileSync(marker, "2026-10-13 2\n");
		const old = new Date(Date.now() - 60_000);
		fs.utimesSync(marker, old, old);
		run(f);
		expect(fs.readFileSync(marker, "utf8")).toBe("2026-10-13 2\n");
		expect(fs.statSync(marker).mtimeMs).toBe(old.getTime());
		expect(fs.existsSync(f.ghLog)).toBe(false);
	});
});
