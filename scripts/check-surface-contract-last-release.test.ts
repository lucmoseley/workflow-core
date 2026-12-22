// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	check,
	git,
	MANIFEST,
	release,
	repo,
	V1,
	writeSurface,
	writeVersion,
} from "./lib/surface-contract-testkit.ts";

describe("the release check-surface-contract judges against", () => {
	it("judges against the highest tag, reading v1.10.0 above v1.9.0", () => {
		writeVersion("1.9.0");
		release("v1.9.0");
		writeSurface({ ...V1, "scripts/lib/a.js": ["one", "two", "ten"] });
		writeVersion("1.10.0");
		release("v1.10.0");
		writeSurface(V1);
		writeVersion("1.10.1");
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("v1.10.1 is not a major bump over v1.10.0");
		expect(r.keys).toEqual(["removed:scripts/lib/a.js#ten"]);
	});

	it("skips where no release has been tagged", () => {
		git("tag", "-d", "v1.0.0");
		writeSurface({});
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/SKIP: no release tag yet/);
	});

	it("skips where the last release carried no manifest", () => {
		git("rm", "-q", MANIFEST);
		writeVersion("1.0.1");
		release("v1.0.1");
		writeSurface({});
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(
			/SKIP: v1\.0\.1 ships no scripts\/lib\/helper-surface\.json/,
		);
	});

	it("skips a repo declaring no surface", () => {
		fs.rmSync(path.join(repo, MANIFEST));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/SKIP: this repo declares no helper surface/);
	});
});
