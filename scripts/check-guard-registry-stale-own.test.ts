// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildEnv,
	dirtyGuard,
	mint,
	SELF,
	twoGuards,
} from "./lib/guard-registry-stale-testkit.ts";
import {
	buildLock,
	ownLocks,
	readAnchors,
	reviewIn,
} from "./lib/guard-registry-testkit.ts";

describe("stale prose — has the guard moved since anyone confirmed the sentence", () => {
	it("anchors nothing dirty when it could not ask who holds what, and says so (#3339)", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		const before = readAnchors(root);
		dirtyGuard(root, "guard-a.sh");
		const out = reviewIn(root, [], { CLAUDE_CODE_SESSION_ID: "" });
		expect(out).toContain("claim check skipped — this session is unidentified");
		expect(out).toContain(
			"not anchored scripts/guard-a.sh — scripts/guard-a.sh is dirty and not claimed by this session",
		);
		expect(out).toContain("anchored scripts/guard-b.sh @");
		expect(readAnchors(root)).toEqual(before);
	});

	it("anchors nothing through a dirty input no claim covers, so no anchor departs from HEAD's digest (#3339)", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		const before = readAnchors(root);
		dirtyGuard(root, "guard-a.sh");
		const out = reviewIn(root, [], buildEnv([]));
		expect(out).toContain(
			"not anchored scripts/guard-a.sh — scripts/guard-a.sh is dirty and not claimed by this session",
		);
		expect(out).toContain("claim scripts/guard-a.sh if yours (");
		expect(out).not.toContain("Re-run once the holder releases");
		expect(readAnchors(root)).toEqual(before);
		reviewIn(root, [], buildEnv(ownLocks(root, SELF)));
		expect(readAnchors(root)["scripts/guard-a.sh"]).not.toBe(
			before["scripts/guard-a.sh"],
		);
	});

	it("routes a dirty input a live neighbour claims in another tree to --own, never to a claim that cannot take it (#6293)", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		const before = readAnchors(root);
		dirtyGuard(root, "guard-a.sh");
		const elsewhere = {
			...buildLock("scripts/guard-a.sh"),
			tree: "/elsewhere/worktree",
		};
		const out = reviewIn(root, [], buildEnv([elsewhere]));
		expect(out).toContain("is dirty and not claimed by this session");
		expect(out).toContain("`claim` cannot take it");
		expect(out).toContain("re-run with --own scripts/guard-a.sh");
		expect(out).not.toContain("claim scripts/guard-a.sh if yours");
		expect(readAnchors(root)).toEqual(before);
		reviewIn(root, ["--own", "scripts/guard-a.sh"], buildEnv([elsewhere]));
		expect(readAnchors(root)["scripts/guard-a.sh"]).not.toBe(
			before["scripts/guard-a.sh"],
		);
	});

	it("--sole-writer reads every dirty input as the caller's, as init-adopter's fresh tree needs", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		const before = readAnchors(root);
		dirtyGuard(root, "guard-a.sh");
		const out = reviewIn(root, ["--sole-writer"], buildEnv([]));
		expect(out).toContain("anchored scripts/guard-a.sh @");
		expect(readAnchors(root)["scripts/guard-a.sh"]).not.toBe(
			before["scripts/guard-a.sh"],
		);
	});

	it("--own reads a named dirty input as the caller's, though no claim names it (#4078)", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		const before = readAnchors(root);
		dirtyGuard(root, "guard-a.sh");
		const out = reviewIn(
			root,
			["scripts/guard-a.sh", "--own", "scripts/guard-a.sh"],
			buildEnv([]),
		);
		expect(out).toContain("anchored scripts/guard-a.sh @");
		expect(readAnchors(root)["scripts/guard-a.sh"]).not.toBe(
			before["scripts/guard-a.sh"],
		);
		expect(readAnchors(root)["scripts/guard-b.sh"]).toBe(
			before["scripts/guard-b.sh"],
		);
	});

	it("--own takes no path a live neighbour holds dirty (#4078)", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		const before = readAnchors(root);
		dirtyGuard(root, "guard-a.sh");
		const out = reviewIn(
			root,
			["scripts/guard-a.sh", "--own", "scripts/guard-a.sh"],
			buildEnv([buildLock("scripts/guard-a.sh")]),
		);
		expect(out).toContain("not anchored scripts/guard-a.sh");
		expect(readAnchors(root)).toEqual(before);
	});
});
