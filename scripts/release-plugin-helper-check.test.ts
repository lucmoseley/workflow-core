// @vitest-environment node
// full-sweep-only: #6300

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	buildAdopter,
	releaseRepoFixture,
	withHelperCheck,
} from "./lib/release-walk-testkit.ts";

const repo = releaseRepoFixture();
afterEach(() => repo.tearDown());

const declareHelperCheck = (adopter: string, declared: boolean) =>
	fs.writeFileSync(
		path.join(adopter, ".claude/workflow-core.json"),
		JSON.stringify({
			contract: 1,
			...(declared && { commands: { helper_check: "node check.js" } }),
		}),
	);

describe("the dry-run adopter's helper check (#464)", () => {
	it("refuses the cut where a declared check fails against the render, carrying its output", () => {
		const tmp = repo.setUp();
		const adopter = buildAdopter(tmp, "v1.0.0");
		declareHelperCheck(adopter, true);
		withHelperCheck(
			adopter,
			'console.error("check: answer is 41");\nprocess.exit(1);',
		);
		const r = repo.dryRunAdopter(adopter);
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(
			/the dry-run adopter's helper check failed \(`node check\.js`\)[\s\S]*check: answer is 41/,
		);
		expect(repo.git("tag", "--list", "v2.0.0")).toBe("");
	});

	it("skips where the adopter declares no helper check", () => {
		const tmp = repo.setUp();
		const adopter = buildAdopter(tmp, "v1.0.0");
		declareHelperCheck(adopter, false);
		const r = repo.dryRunAdopter(adopter);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"helper check: SKIPPED (commands.helper_check is undeclared in .claude/workflow-core.json)",
		);
	});
});
