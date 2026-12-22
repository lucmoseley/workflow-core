// @vitest-environment node

import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildRepo,
	byTag,
	CLAIMS,
	gate,
	kinds,
	LIBRARY,
	OWN,
} from "./lib/guard-registry-library-moved-testkit.ts";
import {
	dropOwnDigests,
	readAnchors,
	reviewIn,
	run,
} from "./lib/guard-registry-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("a library-only move notifies; a guard's own move refuses (#8136)", () => {
	it("writes each row with both digests", () => {
		const { root } = buildRepo();
		for (const row of Object.values(readAnchors(root)))
			expect(row).toMatch(/^[0-9a-f]{16}:[0-9a-f]{16}$/);
	});

	it("commits a library-only edit, refusing nothing", () => {
		const { root, stage } = buildRepo();
		stage(LIBRARY);
		const r = gate(root);
		expect(r.code).toBe(0);
		expect(byTag(r, "NEW-FAULT")).toEqual([]);
	});

	it("refuses a one-digest row's library move, as before the own digest (cutover)", () => {
		const { root, git, stage } = buildRepo();
		dropOwnDigests(root);
		git("commit", "-qam", "rows in the old form");
		stage(LIBRARY);
		const r = gate(root);
		expect(r.code).toBe(1);
		expect(byTag(r, "NEW-FAULT")).toEqual([
			expect.stringContaining(
				"scripts/guard-branch.sh — the guard or a library its digest hashes changed since the last review, and its row records no own digest",
			),
		]);
	});

	it("reports each row under its kind on a bare run", () => {
		const { root, commit } = buildRepo();
		commit(LIBRARY);
		commit(OWN);
		const r = run(root);
		expect(r.code).toBe(0);
		expect(kinds(r)).toEqual([
			["STALE-PROSE", "scripts/guard-amend.sh"],
			["LIBRARY-MOVED", "scripts/guard-branch.sh"],
		]);
		expect(r.report).toContain(
			"1 guard(s) moved only through a library their digest hashes.",
		);
	});

	it("--review <guard> writes both digests whatever the row's kind", () => {
		const { root, commit } = buildRepo();
		commit(LIBRARY);
		const was = readAnchors(root)["scripts/guard-branch.sh"];
		reviewIn(root, ["scripts/guard-branch.sh"], CLAIMS);
		const now = readAnchors(root)["scripts/guard-branch.sh"];
		expect(now).toMatch(/^[0-9a-f]{16}:[0-9a-f]{16}$/);
		expect(now?.split(":")[1]).toBe(was?.split(":")[1]);
		expect(now).not.toBe(was);
		expect(kinds(run(root))).toEqual([]);
	});

	it("--review --stale re-anchors the own-file row and leaves the library-moved one", () => {
		const { root, commit } = buildRepo();
		commit(LIBRARY);
		commit(OWN);
		const before = readAnchors(root);
		reviewIn(root, ["--stale"], CLAIMS);
		const after = readAnchors(root);
		expect(after["scripts/guard-branch.sh"]).toBe(
			before["scripts/guard-branch.sh"],
		);
		expect(after["scripts/guard-amend.sh"]).not.toBe(
			before["scripts/guard-amend.sh"],
		);
		expect(kinds(run(root))).toEqual([
			["LIBRARY-MOVED", "scripts/guard-branch.sh"],
		]);
	});
});

describe("--reanchor-library-moved, the queue lander's step (#8136)", () => {
	const reanchor = (root: string) =>
		runInProcess(
			path.join(root, "scripts", "check-guard-registry.js"),
			["--root", root, "--reanchor-library-moved"],
			{ cwd: root, env: { ...process.env, ...CLAIMS } },
		).stdout;

	it("re-anchors library-moved rows, upgrades fresh one-digest rows, and leaves own moves stale", () => {
		const { root, git, commit } = buildRepo();
		dropOwnDigests(root);
		git("commit", "-qam", "rows in the old form");
		const oneDigest = readAnchors(root);
		reviewIn(root, ["scripts/guard-branch.sh"], CLAIMS);
		git("commit", "-qam", "guard-branch in the two-digest form");
		commit({ ...LIBRARY, ...OWN });
		const out = reanchor(root);
		expect(out).toContain(
			"1 row(s) moved only through a library re-anchored (scripts/guard-branch.sh), 1 fresh row(s) rewritten in the two-digest form.",
		);
		const after = readAnchors(root);
		expect(after["scripts/act.sh"]).toMatch(
			new RegExp(`^${oneDigest["scripts/act.sh"]}:[0-9a-f]{16}$`),
		);
		expect(after["scripts/guard-amend.sh"]).toBe(
			oneDigest["scripts/guard-amend.sh"],
		);
		expect(kinds(run(root))).toEqual([
			["STALE-PROSE", "scripts/guard-amend.sh"],
		]);
	});
});
