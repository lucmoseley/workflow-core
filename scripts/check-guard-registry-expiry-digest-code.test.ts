// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ANCHORS, anchorExpiryKit } from "./lib/guard-registry-testkit.ts";

describe("--against HEAD reads HEAD under HEAD's own checker, so a digest-code change that expires a row is refused (#4807)", () => {
	const { stagingRepo, gate, review, added } = anchorExpiryKit();
	const digestCode = "scripts/lib/guard-digest.js";
	const loop = "for (const lib of sourcedBy(view, rel, text, !stack).sort())";
	const widen = (root: string) => {
		const code = fs.readFileSync(path.join(root, digestCode), "utf8");
		if (!code.includes(loop)) throw new Error(`no ${loop} in ${digestCode}`);
		return {
			[digestCode]: code.replace(
				loop,
				'for (const lib of [...sourcedBy(view, rel, text, !stack), ...(rel === "scripts/guard-branch.sh" ? ["scripts/guard-amend.sh"] : [])].sort())',
			),
		};
	};

	it("refuses the change, naming the one row it expired and that it may be re-anchored unread", () => {
		const { root, stage } = stagingRepo({ oneDigest: true });
		stage(widen(root));
		const r = gate(root);
		expect(r.code).toBe(1);
		expect(added(r)).toEqual([
			expect.stringContaining("scripts/guard-branch.sh"),
		]);
		expect(r.report).toContain("STALE-PROSE  scripts/guard-branch.sh");
		expect(r.report).not.toContain("STALE-PROSE  scripts/guard-amend.sh");
		expect(r.report).toContain(
			"none of its files changed: this commit changed how its digest is computed, so it may be re-anchored without a re-read (#4807)",
		);
	});

	it("passes the same change with that row re-anchored", () => {
		const { root, stage } = stagingRepo({ oneDigest: true });
		stage(widen(root));
		review(root, ["scripts/guard-branch.sh"]);
		stage({}, [ANCHORS]);
		const r = gate(root);
		expect(r.code).toBe(0);
		expect(added(r)).toEqual([]);
	});
});
