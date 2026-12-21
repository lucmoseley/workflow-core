// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	anchoredRepo,
	runTouchedBy,
	sharedLibRepo,
} from "./lib/guard-registry-landing-testkit.ts";
import {
	ANCHORS,
	reviewIn,
	SOURCES_DENY,
} from "./lib/guard-registry-testkit.ts";

describe("--touched-by <rev>, the post-commit notice (#2375)", () => {
	it("names a guard the commit re-anchored on disk but left its anchor out of", () => {
		const { root, commit } = anchoredRepo();
		fs.writeFileSync(
			path.join(root, "scripts", "guard-amend.sh"),
			"#!/bin/sh\nexit 1\n",
		);
		reviewIn(root, ["scripts/guard-amend.sh"]);
		commit("scripts/guard-amend.sh", "#!/bin/sh\nexit 1\n");
		const r = runTouchedBy(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => w.guard)).toEqual([
			"scripts/guard-amend.sh",
		]);
		expect(r.report).toContain(
			"node scripts/check-guard-registry.js --review <guard-path>",
		);
		expect(r.report).toContain(`and commit ${ANCHORS}`);
	});

	it("names an anchored guard the commit deleted, and --review <path> drops its anchor", () => {
		const { root, commit } = anchoredRepo();
		commit("scripts/guard-amend.sh", null);
		const r = runTouchedBy(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => [w.kind, w.guard])).toEqual([
			["GUARD-GONE", "scripts/guard-amend.sh"],
		]);
		expect(r.report).toContain("rule:  CLAUDE.md:");
		expect(r.report).toContain(
			"node scripts/check-guard-registry.js --review <guard-path>",
		);
		expect(reviewIn(root, ["scripts/guard-amend.sh"])).toContain(
			"dropped scripts/guard-amend.sh — file does not exist",
		);
		expect(
			Object.keys(
				JSON.parse(fs.readFileSync(path.join(root, ANCHORS), "utf8")),
			),
		).toEqual(["scripts/guard-branch.sh"]);
	});

	it("names only the guard a shared library's commit expired, not one stale before it (#6326)", () => {
		const { root, commit } = anchoredRepo(sharedLibRepo);
		commit("scripts/guard-amend.sh", `${SOURCES_DENY}exit 1\n`);
		commit("scripts/lib/deny.sh", "deny() { exit 0; }\n");
		const r = runTouchedBy(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => [w.kind, w.guard])).toEqual([
			["LIBRARY-MOVED", "scripts/guard-branch.sh"],
		]);
	});

	it("judges reach on the commit, not on an uncommitted edit that drops a guard's library (#6326)", () => {
		const { root, commit } = anchoredRepo();
		fs.writeFileSync(
			path.join(root, "scripts/guard-branch.sh"),
			"#!/bin/sh\nexit 2\n",
		);
		commit("scripts/lib/deny.sh", "deny() { exit 0; }\n");
		expect(runTouchedBy(root).json.warnings.map((w) => w.guard)).toEqual([
			"scripts/guard-branch.sh",
		]);
	});
});
