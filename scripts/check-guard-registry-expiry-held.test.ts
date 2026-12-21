// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeFaultyGit } from "./lib/git-fault-fake.ts";
import {
	anchorExpiryKit,
	buildLock,
	readAnchors,
	reviewIn,
	run,
} from "./lib/guard-registry-testkit.ts";

describe("--against HEAD refuses the commit that expires an anchor (#2617); a one-digest row stands in for any library move (#8136)", () => {
	const { stagingRepo, buildClaimsEnv, gate, mint } = anchorExpiryKit();
	it("stands down a path a live neighbour holds dirty, and says whose", () => {
		const { root, stage } = stagingRepo({ oneDigest: true });
		stage({ "scripts/lib/deny.sh": "deny() { exit 0; }\n" });
		fs.writeFileSync(
			path.join(root, "scripts", "guard-branch.sh"),
			'#!/bin/sh\nsource "$(dirname "$0")/lib/deny.sh"\nexit 3\n',
		);
		const r = gate(root, [buildLock("scripts/guard-branch.sh")]);
		expect(r.code).toBe(0);
		expect(r.report).toContain("not refusing scripts/guard-branch.sh");
		expect(r.report).toContain("neighbour-session");
	});

	it("stands down a row whose LIBRARY a live neighbour holds dirty, not only its guard", () => {
		const { root, stage } = stagingRepo({ oneDigest: true });
		stage({ "scripts/lib/deny.sh": "deny() { exit 0; }\n" });
		fs.writeFileSync(
			path.join(root, "scripts", "lib", "deny.sh"),
			"deny() { exit 5; }\n",
		);
		const r = gate(root, [buildLock("scripts/lib/deny.sh")]);
		expect(r.code).toBe(0);
		expect(r.report).toContain(
			"not refusing scripts/guard-branch.sh — scripts/lib/deny.sh is dirty and claimed by neighbour-session",
		);
	});

	it("--review skips the same row the gate stands down, where only its LIBRARY is held, and still anchors a guard that does not read it (#2853)", () => {
		const { root, stage } = stagingRepo();
		stage({ "scripts/lib/deny.sh": "deny() { exit 0; }\n" });
		fs.writeFileSync(
			path.join(root, "scripts", "lib", "deny.sh"),
			"deny() { exit 5; }\n",
		);
		const before = readAnchors(root);
		const out = reviewIn(
			root,
			["scripts/guard-branch.sh", "scripts/guard-amend.sh"],
			buildClaimsEnv([buildLock("scripts/lib/deny.sh")]),
		);
		expect(out).toContain(
			"not anchored scripts/guard-branch.sh — scripts/lib/deny.sh is dirty and claimed by neighbour-session",
		);
		expect(out).toMatch(/^\s*anchored scripts\/guard-amend\.sh/m);
		expect(out).toContain("1 path(s) re-anchored");
		expect(readAnchors(root)).toEqual(before);
	});

	it('says so where the staged read behind the "(through …)" notes fails, and still refuses (#2853)', () => {
		const { root, stage } = stagingRepo({ oneDigest: true });
		stage({ "scripts/lib/deny.sh": "deny() { exit 0; }\n" });
		const failing = writeFaultyGit(
			{ words: ["diff", "--cached", "--name-only", "-z", "HEAD"] },
			{ exit: 7 },
			{ under: mint("faulty-git-") },
		);
		const r = run(root, ["--against", "HEAD"], {
			cwd: root,
			env: { ...buildClaimsEnv(), WFC_GIT: failing.git },
		});
		expect(r.code).toBe(1);
		expect(r.report).toContain(
			"the paths each row went stale through not named — git diff --cached failed (exit 7).",
		);
		expect(r.report).toContain("STALE-PROSE  scripts/guard-branch.sh\n");
	});
});
