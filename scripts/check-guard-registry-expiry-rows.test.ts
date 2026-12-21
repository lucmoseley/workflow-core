// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DISPATCH_ENTRY, MANIFEST_REL } from "./lib/guard-cores.js";
import {
	ANCHORS,
	anchorExpiryKit,
	hooksWiring,
	region,
	reviewIn,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";

describe("--against HEAD refuses the commit that expires an anchor (#2617); a one-digest row stands in for any library move (#8136)", () => {
	const { stagingRepo, buildClaimsEnv, gate, review, committedRepo } =
		anchorExpiryKit();
	it("refuses a rule newly naming a guard nobody anchored, as UNANCHORED", () => {
		const { root, stage } = stagingRepo();
		stage({
			"CLAUDE.md": region(
				"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies the checkout.",
				"- Never amend. **Enforced** (#111): `scripts/guard-amend.sh` denies it.",
				"- Never rebase. **Enforced** (#112): `scripts/guard-rebase.sh` denies it.",
			),
			"scripts/guard-rebase.sh": "#!/bin/sh\nexit 2\n",
			[SELF_PLUGIN_HOOKS]: hooksWiring(
				"scripts/guard-branch.sh",
				"scripts/guard-amend.sh",
				"scripts/guard-rebase.sh",
			),
		});
		const r = gate(root);
		expect(r.code).toBe(1);
		expect(r.report).toContain("UNANCHORED  scripts/guard-rebase.sh");
		expect(r.report).toContain("--review scripts/guard-rebase.sh");
	});

	it("refuses a commit that orphans an anchor, which --review <path> then drops", () => {
		const { root, stage } = stagingRepo();
		stage({
			"CLAUDE.md": region(
				"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies the checkout.",
			),
			[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-branch.sh"),
		});
		const r = gate(root);
		expect(r.code).toBe(1);
		expect(r.report).toContain("ORPHAN-ANCHOR  scripts/guard-amend.sh");
		expect(review(root, ["scripts/guard-amend.sh"])).toContain(
			"dropped scripts/guard-amend.sh — no rule names it and no wiring reaches it",
		);
		stage({}, [ANCHORS]);
		expect(gate(root).code).toBe(0);
	});

	it("moves the dispatcher's row through a commit that adds a core in the manifest alone, refusing nothing (#3124, #8136)", () => {
		const guard = DISPATCH_ENTRY;
		const manifest = MANIFEST_REL;
		const rows = (...cores: string[]) =>
			JSON.stringify({
				PreToolUse: cores.map((core) => ({
					name: core,
					core: `${core}.js`,
					tools: "Bash",
					failure: "open",
				})),
			});
		const root = committedRepo(
			{
				claude: region(
					`- One dispatcher. **Enforced** (#2786): \`${guard}\` runs the cores.`,
				),
				files: {
					[guard]: 'require("./lib/guard-dispatch.js");\n',
					"scripts/lib/guard-dispatch.js": "// the kit\n",
					[manifest]: rows("a"),
					"scripts/lib/a.js": "// a\n",
					"scripts/lib/b.js": "// b\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring(guard),
				},
			},
			(repo) => reviewIn(repo, [], buildClaimsEnv()),
		);
		expect(gate(root).code).toBe(0);
		fs.writeFileSync(path.join(root, manifest), rows("a", "b"));
		execFileSync("git", ["add", "--", manifest], { cwd: root });
		expect(gate(root).code).toBe(0);
		expect(run(root).json.warnings.map((w) => [w.kind, w.guard])).toEqual([
			["LIBRARY-MOVED", guard],
		]);
	});
});
