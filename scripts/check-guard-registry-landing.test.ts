// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { committedRepo } from "./lib/guard-registry-landing-testkit.ts";
import {
	hooksWiring,
	region,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

describe("--against HEAD, the shape .husky/pre-commit's guard-registry gate runs (mantahostels#2077)", () => {
	const kept =
		"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies it.";
	const preexisting =
		"- A pre-existing gap. **Enforced** (#1): `scripts/guard-preexisting.sh` denies it.";
	const clean = region(kept, preexisting);
	const cleanFiles = {
		"scripts/guard-branch.sh": "#!/bin/sh\nexit 0\n",
		[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-branch.sh"),
	};

	it("reports the fault a staged change adds over a clean HEAD", () => {
		const root = committedRepo({ claude: clean, files: cleanFiles });
		fs.writeFileSync(
			path.join(root, "CLAUDE.md"),
			region(
				kept,
				preexisting,
				"- A new rule. **Enforced** (#2077): `scripts/guard-nope.sh` denies it.",
			),
		);
		execFileSync("git", ["add", "-A"], { cwd: root });

		const r = run(root, ["--against", "HEAD"]);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["NEW-FAULT"]);
		expect(r.json.findings[0].message).toContain("does not exist");
	});

	it("passes when the staged tree adds no fault HEAD did not already carry", () => {
		const root = committedRepo({ claude: clean, files: cleanFiles });
		fs.mkdirSync(path.join(root, "docs"), { recursive: true });
		fs.writeFileSync(path.join(root, "docs", "note.md"), "unrelated\n");
		execFileSync("git", ["add", "-A"], { cwd: root });

		const r = run(root, ["--against", "HEAD"]);
		expect(r.code).toBe(0);
		expect(r.kinds).toEqual([]);
	});

	it("reports the materialised side's gitignore filter as not run, never FAILED OPEN (#710)", () => {
		const root = committedRepo({ claude: clean, files: cleanFiles });
		const r = keptSpawn("fd").spawnSync(
			"node",
			[
				path.join(root, "scripts", "check-guard-registry.js"),
				"--against",
				"HEAD",
			],
			{
				cwd: root,
				encoding: "utf8",
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: root,
					WFC_RULES_DIR: "",
					WFC_RULES_FALLBACK_DIR: "",
				},
			},
		);
		expect(r.status).toBe(0);
		expect(r.stderr + r.stdout).toContain("Gitignore filter: not run");
		expect(r.stderr + r.stdout).not.toContain("FAILED OPEN");
	});
});
