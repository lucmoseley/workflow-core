// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	GUARD_REL,
	git,
	LINED,
	reword,
	setUpCensus,
} from "./issue-close-census-testkit.ts";
import { faults, readDenyReason, shared } from "./issue-close-testkit.ts";

setUpCensus();

describe("the census rows it reads off the committed anchors", () => {
	it("denies on HEAD's anchors where only a neighbour's dirty copy is broken (#3521)", () => {
		reword();
		fs.writeFileSync(
			path.join(shared, "scripts/instruction-surface-anchors.json"),
			"{ not json",
		);
		expect(readDenyReason("gh issue close 12", LINED)).toContain(
			`  ${GUARD_REL}\n`,
		);
		expect(faults).toEqual([]);
	});

	const malform = (anchors: string) => {
		reword();
		fs.writeFileSync(
			path.join(shared, "scripts/instruction-surface-anchors.json"),
			anchors,
		);
		git("commit", "-qam", "Malform the anchors");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
	};

	it.each([
		[
			"{ not json",
			/scripts\/instruction-surface-anchors\.json will not parse: .*JSON/,
		],
		["[]", "scripts/instruction-surface-anchors.json is not a JSON object"],
		[
			'{"guards": []}',
			"scripts/instruction-surface-anchors.json's guards is not a JSON object",
		],
		[
			'{"guards": {"scripts/lib/x.js": {}}}',
			"scripts/instruction-surface-anchors.json gives scripts/lib/x.js no digest",
		],
		[
			'{"reachReads": 1}',
			"scripts/instruction-surface-anchors.json's reachReads is not a list of paths",
		],
	])(
		"denies a close over the committed anchors %s, naming the fault (#7998)",
		(anchors, why) => {
			malform(anchors);
			const reason = readDenyReason("gh issue close 12", LINED);
			expect(reason).toContain(
				"The census check refuses this close: gh issue close 12\n\n#12's census check cannot run",
			);
			if (typeof why === "string") expect(reason).toContain(why);
			else expect(reason).toMatch(why);
			expect(faults).toEqual([]);
		},
	);
});
