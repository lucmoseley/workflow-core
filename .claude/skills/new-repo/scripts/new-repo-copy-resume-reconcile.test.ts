// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { newRepoSuite, useWorlds } from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js --resume after a part-way copy", () => {
	const held = useWorlds(true);

	it("keeps the lowest reconcile ticket, links it under the map where a failed run left it unlinked, and closes every other", () => {
		const s = held.world.at("push");
		const gh = s.readState();
		const [map] = gh.issues;
		const ticket = {
			...map,
			title: "Reconcile octo/surf-lib's agent instructions with the core's",
			labels: ["wayfinder:grilling", "takes:wayfinder"],
			body: "filed by a failed run",
		};
		gh.issues.push(
			{ ...ticket, number: 2 },
			{ ...ticket, number: 3, parent: 1 },
		);
		fs.writeFileSync(
			path.join(s.sb, "github/lucmoseley/tides.json"),
			JSON.stringify(gh),
		);
		const r = s.resume();
		expect(r.status, r.stdout).toBe(0);
		expect(r.stdout).toContain("reconcile      repaired — #2 under #1\n");
		const [, kept, dup] = s.readState().issues;
		expect(kept.state).toBe("OPEN");
		expect(kept.parent).toBe(1);
		expect(dup.state).toBe("CLOSED");
		expect(dup.comments).toEqual([
			"duplicate of #2, filed by a failed new-repo run",
		]);
	}, 170_000);
});
