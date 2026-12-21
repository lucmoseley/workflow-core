// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ANCHORS,
	perCaseRoots,
	readAnchors,
	region,
	reviewIn,
} from "./lib/guard-registry-testkit.ts";

const { committedRepo, mint } = perCaseRoots("guard-registry-reads-");

describe("a row's digest is the commit's, not the worktree's (#4508)", () => {
	const shadows = [
		".husky/lib/gate.sh",
		".husky/scripts/check-valid.js",
		"scripts/lib/absent.js",
		"scripts/not-yet.js",
	];
	const rows = [".husky/pre-commit", "scripts/check-valid.js"];
	const commitWithWorktree = () => {
		const root = committedRepo({
			claude: region(
				"- Roadmap commits stay valid. **Enforced** (#9): `scripts/check-valid.js` in `.husky/pre-commit` refuses an invalid one.",
			),
			files: {
				".husky/pre-commit": [
					"#!/usr/bin/env sh",
					"# IMPLICIT:  runs every gate below and refuses the commit on a red.",
					"# JUSTIFIED: fail-safe — the last local moment before work is shared.",
					"# RUNS:      gates — scripts/not-yet.js joins them later.",
					"# DEFEAT:    none.",
					"#",
					'. "$ROOT"/scripts/lib/gate.sh',
					'node "$ROOT"/scripts/check-valid.js || exit "$?"',
					"",
				].join("\n"),
				"scripts/lib/gate.sh": "gate() { :; }\n",
				"scripts/check-valid.js": 'require("./lib/absent.js");\n',
				".gitignore": ".husky/lib/\n",
				[ANCHORS]: JSON.stringify(
					Object.fromEntries(rows.map((g) => [g, "0"])),
				),
			},
		});
		const other = mint("wt-");
		execFileSync("git", ["worktree", "add", "-q", "--detach", other], {
			cwd: root,
		});
		return { root, other };
	};
	const plant = (tree: string) => {
		for (const rel of shadows) {
			fs.mkdirSync(path.dirname(path.join(tree, rel)), { recursive: true });
			fs.writeFileSync(path.join(tree, rel), "planted\n");
		}
	};
	it("writes one set of anchors from --review in both worktrees", () => {
		const { root, other } = commitWithWorktree();
		plant(other);
		reviewIn(root);
		reviewIn(other);

		expect(readAnchors(other)).toEqual(readAnchors(root));
	});

	it("re-anchors nothing where git cannot read the index", () => {
		const { root } = commitWithWorktree();
		const before = readAnchors(root);
		expect(() => reviewIn(root, [], { PATH: "" })).toThrow(
			/--review re-anchors nothing: git rev-parse failed/,
		);
		expect(readAnchors(root)).toEqual(before);
	});
});
