// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ANCHORS, anchorExpiryKit } from "./lib/guard-registry-testkit.ts";

describe("--against HEAD refuses the commit that expires an anchor (#2617); a one-digest row stands in for any library move (#8136)", () => {
	const { stagingRepo, gate, review, added } = anchorExpiryKit();
	it("refuses a library change that expires a guard's anchor, naming the path, its rule, the --review line and the pathspec", () => {
		const { root, stage } = stagingRepo({ oneDigest: true });
		stage({ "scripts/lib/deny.sh": "deny() { exit 0; }\n" });
		const r = gate(root);
		expect(r.code).toBe(1);
		expect(added(r)).toEqual([
			expect.stringContaining(
				"scripts/guard-branch.sh — the guard or a library its digest hashes changed since",
			),
		]);
		expect(r.report).toContain("STALE-PROSE  scripts/guard-branch.sh");
		expect(r.report).toContain("rule:  CLAUDE.md:");
		expect(r.report).toContain(
			"node scripts/check-guard-registry.js --review scripts/guard-branch.sh",
		);
		expect(r.report).toContain(`put ${ANCHORS} in this commit's pathspec`);
	});

	it("passes the same change once its re-anchor is staged with it", () => {
		const { root, stage } = stagingRepo();
		stage({ "scripts/guard-amend.sh": "#!/bin/sh\nexit 1\n" });
		expect(gate(root).code).toBe(1);
		review(root, ["scripts/guard-amend.sh"]);
		stage({}, [ANCHORS]);
		const r = gate(root);
		expect(r.code).toBe(0);
		expect(added(r)).toEqual([]);
	});

	it("passes a commit over a row already stale at HEAD", () => {
		const { root, git, stage } = stagingRepo();
		stage({ "scripts/guard-amend.sh": "#!/bin/sh\nexit 1\n" });
		git("commit", "-qm", "stale at HEAD");
		stage({
			"CLAUDE.md": `${fs.readFileSync(path.join(root, "CLAUDE.md"), "utf8")}\n`,
		});
		const r = gate(root);
		expect(r.code).toBe(0);
		expect(added(r)).toEqual([]);
	});

	it("names the library a guard went stale through", () => {
		const { root, stage } = stagingRepo({ oneDigest: true });
		stage({ "scripts/lib/deny.sh": "deny() { exit 0; }\n" });
		expect(gate(root).report).toContain(
			"STALE-PROSE  scripts/guard-branch.sh (through scripts/lib/deny.sh)",
		);
	});
});
