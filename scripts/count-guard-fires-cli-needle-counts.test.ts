// @vitest-environment node
// full-sweep-only: #6064

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	corpus,
	run,
	setUpFireCorpus,
} from "./lib/count-guard-fires-testkit.ts";

const FRAGMENT = "THE SHARED WORKING TREE STAYS ON `main`.";

const writeBranchDenyAndInjection = () => {
	fs.writeFileSync(
		path.join(corpus, "s2.jsonl"),
		`${JSON.stringify({
			type: "user",
			uuid: "u1",
			timestamp: "2026-08-07T09:00:00.000Z",
			message: {
				content: [
					{
						type: "tool_result",
						is_error: true,
						content: `This moves the shared working tree off its branch: git checkout x\n\n${FRAGMENT}\n`,
					},
				],
			},
		})}\n${JSON.stringify({
			type: "attachment",
			uuid: "a1",
			timestamp: "2026-08-29T09:00:00.000Z",
			attachment: {
				type: "hook_additional_context",
				toolUseID: "toolu_02",
				content: [`${FRAGMENT}\n\nNever \`git checkout\` it.`],
			},
		})}\n`,
	);
};

describe("the CLI, run as a command", () => {
	setUpFireCorpus();

	it("counts the injected rule as well as the deny, and dates them apart", () => {
		writeBranchDenyAndInjection();
		const { out } = run(["--dir", corpus]);
		expect(out).toContain("2026-08-29  guard-dispatch.js");
		expect(out).toContain("branch-move 1 across 1 session(s) (2026-08-07)");
		expect(out).toContain(
			"branch-shared-tree 1 across 1 session(s) (2026-08-29)",
		);
	});

	it("does not count the deny's reprint of the fragment as a second fire", () => {
		writeBranchDenyAndInjection();
		const { out } = run(["--dir", corpus]);
		const row = out
			.split("\n")
			.find((l: string) => l.includes("guard-dispatch.js"));
		expect(row).toMatch(/^\s+2\s+1\s+2026-08-29\s+guard-dispatch\.js/);
	});

	it("keys the byNeedle session count by needle, distinct from the guard's own SESSIONS column", () => {
		writeBranchDenyAndInjection();
		fs.writeFileSync(
			path.join(corpus, "s3.jsonl"),
			`${JSON.stringify({
				type: "attachment",
				uuid: "a2",
				timestamp: "2026-08-30T09:00:00.000Z",
				attachment: {
					type: "hook_additional_context",
					toolUseID: "toolu_03",
					content: [`${FRAGMENT}\n\nNever \`git checkout\` it.`],
				},
			})}\n`,
		);
		const { out } = run(["--dir", corpus]);
		const row = out
			.split("\n")
			.find((l: string) => l.includes("guard-dispatch.js"));
		expect(row).toMatch(/^\s+3\s+2\s+2026-08-30\s+guard-dispatch\.js/);
		expect(out).toContain("branch-move 1 across 1 session(s) (2026-08-07)");
		expect(out).toContain(
			"branch-shared-tree 2 across 2 session(s) (2026-08-30)",
		);
	});

	it("reproduces mantahostels#2119's '10 fires across 10 sessions' for branch-shared-tree off the report alone", () => {
		for (let i = 0; i < 10; i++) {
			fs.writeFileSync(
				path.join(corpus, `ten-${i}.jsonl`),
				`${JSON.stringify({
					type: "attachment",
					uuid: `a-${i}`,
					timestamp: `2026-08-${10 + i}T09:00:00.000Z`,
					attachment: {
						type: "hook_additional_context",
						toolUseID: `toolu-${i}`,
						content: [`${FRAGMENT}\n\nNever \`git checkout\` it.`],
					},
				})}\n`,
			);
		}
		const { out } = run(["--dir", corpus]);
		expect(out).toContain("branch-shared-tree 10 across 10 session(s)");
	});
});
