// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ANCHORS, anchorExpiryKit } from "./lib/guard-registry-testkit.ts";

describe("--against HEAD refuses the commit that expires an anchor (#2617); a one-digest row stands in for any library move (#8136)", () => {
	const { stagingRepo, gate, review } = anchorExpiryKit();
	it("says so where the working tree differs from the staged bytes a re-anchor must match", () => {
		const { root, stage } = stagingRepo();
		stage({ "scripts/guard-amend.sh": "#!/bin/sh\nexit 1\n" });
		fs.writeFileSync(
			path.join(root, "scripts", "guard-amend.sh"),
			"#!/bin/sh\nexit 4\n",
		);
		review(root, ["scripts/guard-amend.sh"]);
		stage({}, [ANCHORS]);
		const r = gate(root);
		expect(r.code).toBe(1);
		expect(r.report).toContain(
			"scripts/guard-amend.sh in the working tree differs from the staged copy, and --review hashes the working tree",
		);
	});

	it("says so where a re-anchor already run is left out of the commit", () => {
		const { root, stage } = stagingRepo();
		stage({ "scripts/guard-amend.sh": "#!/bin/sh\nexit 1\n" });
		review(root, ["scripts/guard-amend.sh"]);
		const r = gate(root);
		expect(r.code).toBe(1);
		expect(r.report).toContain(
			`${ANCHORS} in the working tree differs from the staged copy`,
		);
	});
});
