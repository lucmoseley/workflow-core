// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	perCaseRoots,
	region,
	reviewIn,
	run,
} from "./lib/guard-registry-testkit.ts";

const { build } = perCaseRoots("guard-registry-reads-");

describe("a gate stack's digest stops at the gates it runs (#4456)", () => {
	const header = (runs: string) =>
		[
			"#!/usr/bin/env sh",
			"# IMPLICIT:  runs every gate below and refuses the commit on a red.",
			"# JUSTIFIED: fail-safe — the last local moment before work is shared.",
			runs,
			"# DEFEAT:    WFC_ALLOW=1 skips it, the limb in scripts/lib/revert.js.",
			"",
		].join("\n");
	const stack = (runs: string) =>
		build({
			claude: region(
				"- Roadmap commits stay valid. **Enforced** (#9): `scripts/check-valid.js` in `.husky/pre-commit` refuses an invalid one.",
			),
			files: {
				".husky/pre-commit": `${header(runs)}. "\${ROOT:-.}"/scripts/lib/gate.sh\nnode "\${ROOT:-.}"/scripts/check-valid.js || exit "$?"\nnode "\${ROOT:-.}"/scripts/check-other.js || exit "$?"\n`,
				"scripts/lib/gate.sh":
					'gate() { node "$ROOT/scripts/lib/helper.js"; }\n',
				"scripts/lib/helper.js": "module.exports = 1;\n",
				"scripts/check-valid.js": 'require("./lib/valid-lib.js");\n',
				"scripts/lib/valid-lib.js": "module.exports = 1;\n",
				"scripts/check-other.js": 'require("./lib/other-lib.js");\n',
				"scripts/lib/other-lib.js": "module.exports = 1;\n",
				"scripts/lib/revert.js": 'require("./revert-dep.js");\n',
				"scripts/lib/revert-dep.js": "module.exports = 1;\n",
			},
		});
	const declared =
		"# RUNS:      gates — each program below is judged by its own row.";
	const edit = (root: string, rel: string) =>
		fs.writeFileSync(path.join(root, rel), "module.exports = 2;\n");
	const movedRows = (root: string) =>
		run(root)
			.json.warnings.filter((w) => w.kind === "LIBRARY-MOVED")
			.map((w) => w.guard)
			.sort();

	it("follows no gate's libraries where the stack declares RUNS: gates", () => {
		const root = stack(declared);
		reviewIn(root);
		edit(root, "scripts/lib/other-lib.js");
		edit(root, "scripts/lib/valid-lib.js");

		expect(movedRows(root)).toEqual(["scripts/check-valid.js"]);
	});

	it("follows no program a library the stack sources runs", () => {
		const root = stack(declared);
		reviewIn(root);
		edit(root, "scripts/lib/helper.js");

		expect(movedRows(root)).toEqual([]);
	});

	it("still follows the gates of a stack that declares nothing, as a thin wrapper needs", () => {
		const root = stack("#");
		reviewIn(root);
		edit(root, "scripts/lib/other-lib.js");

		expect(movedRows(root)).toEqual([".husky/pre-commit"]);
	});

	it("hashes the shell lib the stack sources from the repo root", () => {
		const root = stack(declared);
		reviewIn(root);
		fs.writeFileSync(
			path.join(root, "scripts", "lib", "gate.sh"),
			"gate() { exit 0; }\n",
		);

		expect(movedRows(root)).toEqual([".husky/pre-commit"]);
	});

	it("leaves out a .sh gate the stack runs by bash, as it does a node gate (#4730)", () => {
		const root = stack(declared);
		fs.appendFileSync(
			path.join(root, ".husky", "pre-commit"),
			`bash "\${ROOT:-.}"/scripts/check-margin.sh || exit "$?"\n`,
		);
		fs.writeFileSync(path.join(root, "scripts", "check-margin.sh"), "exit 0\n");
		reviewIn(root);
		fs.writeFileSync(path.join(root, "scripts", "check-margin.sh"), "exit 1\n");

		expect(movedRows(root)).toEqual([]);
	});

	it("hashes a file its own header names, but not that file's libraries", () => {
		const root = stack(declared);
		reviewIn(root);
		edit(root, "scripts/lib/revert-dep.js");
		expect(movedRows(root)).toEqual([]);

		edit(root, "scripts/lib/revert.js");
		expect(movedRows(root)).toEqual([".husky/pre-commit"]);
	});
});
