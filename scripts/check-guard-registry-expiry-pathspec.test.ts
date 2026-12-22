// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ANCHORS,
	anchorExpiryKit,
	buildLock,
	readAnchors,
	reviewIn,
} from "./lib/guard-registry-testkit.ts";

describe("--against HEAD refuses the commit that expires an anchor (#2617)", () => {
	const { stagingRepo, buildClaimsEnv, gate, review, hookCommitter } =
		anchorExpiryKit();

	it("is the refusal a pathspec commit meets through the hook's own line", () => {
		const { root, git } = stagingRepo();
		const hookCommit = hookCommitter(root);
		fs.writeFileSync(
			path.join(root, "scripts", "guard-amend.sh"),
			"#!/bin/sh\nexit 1\n",
		);
		const refused = hookCommit("scripts/guard-amend.sh");
		expect(refused.status).not.toBe(0);
		expect(refused.stderr).toContain("--review scripts/guard-amend.sh");
		review(root, ["scripts/guard-amend.sh"]);
		expect(hookCommit("scripts/guard-amend.sh", ANCHORS).status).toBe(0);
		expect(git("status", "--porcelain")).toBe("");
	});

	it("refuses a stale row held only through a file the pathspec commit takes whole, and its --taking re-anchor clears it (#3255)", () => {
		const { root, git } = stagingRepo({ oneDigest: true });
		const locks = [buildLock("scripts/lib/deny.sh", { alive: false })];
		const hookCommit = hookCommitter(root, locks);
		fs.writeFileSync(
			path.join(root, "scripts", "lib", "deny.sh"),
			"deny() { exit 0; }\n",
		);
		const refused = hookCommit("scripts/lib/deny.sh");
		expect(refused.status).not.toBe(0);
		expect(refused.stderr).not.toContain("not refusing");
		expect(refused.stderr).toContain(
			"--review scripts/guard-branch.sh --taking scripts/lib/deny.sh",
		);
		const out = reviewIn(
			root,
			["scripts/guard-branch.sh", "--taking", "scripts/lib/deny.sh"],
			buildClaimsEnv(locks),
		);
		expect(out).toContain(
			"taking scripts/lib/deny.sh from neighbour-session (GONE)'s claim",
		);
		expect(out).toMatch(/^\s*anchored scripts\/guard-branch\.sh/m);
		expect(hookCommit("scripts/lib/deny.sh", ANCHORS).status).toBe(0);
		expect(git("status", "--porcelain")).toBe("");
	});

	it("--review without --taking still skips a claimed file the shared index stages whole, as the neighbour's own (#3255)", () => {
		const { root, stage } = stagingRepo();
		stage({ "scripts/lib/deny.sh": "deny() { exit 0; }\n" });
		const before = readAnchors(root);
		const out = reviewIn(
			root,
			["scripts/guard-branch.sh"],
			buildClaimsEnv([buildLock("scripts/lib/deny.sh")]),
		);
		expect(out).toContain(
			"not anchored scripts/guard-branch.sh — scripts/lib/deny.sh is dirty and claimed by neighbour-session",
		);
		expect(readAnchors(root)).toEqual(before);
	});

	it("still stands a row down, naming the holder, where the claimed file's working tree carries bytes the commit does not (#3255)", () => {
		const { root, stage } = stagingRepo({ oneDigest: true });
		stage({ "scripts/lib/deny.sh": "deny() { exit 0; }\n" });
		fs.appendFileSync(path.join(root, "scripts", "lib", "deny.sh"), "# more\n");
		const r = gate(root, [buildLock("scripts/lib/deny.sh", { alive: false })]);
		expect(r.code).toBe(0);
		expect(r.report).toContain(
			"not refusing scripts/guard-branch.sh — scripts/lib/deny.sh is dirty and claimed by neighbour-session (GONE)",
		);
	});
});
