// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildEnv,
	dirtyGuard,
	mint,
	SELF,
	twoGuards,
} from "./lib/guard-registry-stale-testkit.ts";
import {
	ANCHORS,
	buildLock,
	NEIGHBOUR,
	ownLocks,
	readAnchors,
	reviewIn,
	run,
} from "./lib/guard-registry-testkit.ts";

describe("stale prose — has the guard moved since anyone confirmed the sentence", () => {
	it("--review <path> leaves every entry but the named one byte-identical (mantahostels#2636)", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		const before = fs.readFileSync(path.join(root, ANCHORS), "utf8");
		dirtyGuard(root, "guard-a.sh");
		dirtyGuard(root, "guard-b.sh");
		reviewIn(root, ["scripts/guard-a.sh"], buildEnv(ownLocks(root, SELF)));
		const after = fs.readFileSync(path.join(root, ANCHORS), "utf8");
		expect(after).not.toBe(before);
		const strip = (raw: string) =>
			raw
				.split("\n")
				.filter((l) => !l.includes('"scripts/guard-a.sh"'))
				.join("\n");
		expect(strip(after)).toBe(strip(before));
	});

	it("counts what the run wrote, not what the anchors file holds (mantahostels#2636)", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		const out = reviewIn(root, ["scripts/guard-a.sh"], buildEnv([]));
		expect(out).toContain("1 path(s) re-anchored");
		expect(out).toContain("1 existing entry was left byte-identical");
		expect(reviewIn(root, [], buildEnv([]))).toContain("2 path(s) re-anchored");
	});

	it("will not anchor a path a live neighbour holds dirty, and says whose", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		const before = readAnchors(root);
		dirtyGuard(root, "guard-a.sh");
		const out = reviewIn(
			root,
			["scripts/guard-a.sh"],
			buildEnv([buildLock("scripts/guard-a.sh")]),
		);
		expect(out).toContain("not anchored scripts/guard-a.sh");
		expect(out).toContain(NEIGHBOUR);
		expect(out).toContain("0 path(s) re-anchored");
		expect(out).toContain("Re-run once the holder releases");
		expect(readAnchors(root)).toEqual(before);
	});

	it("anchors the named path when the claim is on a DIFFERENT file", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		const before = readAnchors(root);
		dirtyGuard(root, "guard-a.sh");
		dirtyGuard(root, "guard-b.sh");
		const out = reviewIn(
			root,
			["scripts/guard-a.sh"],
			buildEnv([
				buildLock("scripts/guard-b.sh"),
				...ownLocks(root, SELF, ["scripts/guard-b.sh"]),
			]),
		);
		expect(out).toContain("anchored scripts/guard-a.sh");
		expect(out).toContain("1 path(s) re-anchored");
		expect(readAnchors(root)["scripts/guard-a.sh"]).not.toBe(
			before["scripts/guard-a.sh"],
		);
	});

	it("tells a reader a GONE holder will never release", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		dirtyGuard(root, "guard-a.sh");
		const out = reviewIn(
			root,
			["scripts/guard-a.sh"],
			buildEnv([buildLock("scripts/guard-a.sh", { alive: false })]),
		);
		expect(out).toContain("(GONE)");
		expect(out).toContain("commit or revert the file");
		expect(out).not.toContain("Re-run once the holder releases");
	});

	it("a bare --review carries a held path's anchor over rather than dropping it", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		const before = readAnchors(root);
		dirtyGuard(root, "guard-a.sh");
		reviewIn(root, [], buildEnv([buildLock("scripts/guard-a.sh")]));
		expect(readAnchors(root)["scripts/guard-a.sh"]).toBe(
			before["scripts/guard-a.sh"],
		);
		expect(run(root).json.warnings.map((w) => w.kind)).toEqual(["STALE-PROSE"]);
	});
});
