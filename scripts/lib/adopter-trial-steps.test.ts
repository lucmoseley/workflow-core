// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildCoreReader,
	publish,
	tmp,
	trial,
} from "./adopter-trial-testkit.ts";
import { buildAdopter } from "./release-walk-testkit.ts";

describe("the other steps and checkouts a trial covers (#8625)", () => {
	it("runs a command with no declared canary whole, naming no file to it, and tells a new red from one outside the core already red on the pin", () => {
		publish(
			{
				"a.test.js": buildCoreReader("old"),
				"apart.test.js": "process.exit(1);",
				"whole.js": `if (process.argv.length > 2) process.exit(2);
const red = ["a.test.js", "apart.test.js"].filter((f) =>
	require("node:child_process").spawnSync(process.execPath, [f]).status);
for (const f of red) console.log(f + ": red-suite\\n    FAIL  the-count drifted");
process.exit(red.length ? 1 : 0);`,
			},
			{ config: { contract: 1, commands: { test: "node whole.js" } } },
		);
		const { text, refusals } = trial();
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toMatch(/^shop: a\.test\.js passed on v1/);
		expect(text).toContain("apart.test.js is already red on v1.0.0");
	});

	it("tries the upgrade and a commit where no test reaches the core, and says no test ran", () => {
		publish({ "apart.test.js": "process.exit(1);" });
		const { text, refusals } = trial();
		expect(refusals).toEqual([]);
		expect(text).toContain("ran commit\n  no test ran: none reaches the core");
	});

	it("refuses a commit the adopter's own hooks refuse on the candidate alone", () => {
		publish({
			".husky/pre-commit": `#!/bin/sh
grep -q old "$WORKFLOW_CORE_DIR/answer.js" || { echo "hook says no"; exit 1; }
`,
		});
		const { refusals } = trial();
		expect(refusals[0]).toMatch(/^shop: commit passed on v1\.0\.0 /);
		expect(refusals[0]).toContain("hook says no");
	});

	it("refuses a declared helper check that fails on the candidate alone, carrying its output (#464)", () => {
		publish(
			{ "check.js": `console.log("check says no");${buildCoreReader("old")}` },
			{ config: { contract: 1, commands: { helper_check: "node check.js" } } },
		);
		const { refusals } = trial();
		expect(refusals[0]).toMatch(/^shop: helper_check passed on v1\.0\.0 /);
		expect(refusals[0]).toContain("check says no");
	});

	it("tries every adopter past a failed one, and names each that failed", () => {
		publish({ "a.test.js": buildCoreReader("old") }, { name: "one" });
		publish({ "b.test.js": buildCoreReader("old") }, { name: "two" });
		publish({ "c.test.js": buildCoreReader("new") }, { name: "well" });
		const { text, refusals } = trial();
		expect(refusals.map((r) => r.split(" ")[0])).toEqual(["one:", "two:"]);
		expect(text).toContain("adopter trial: well, ");
	});

	it("leaves out a linked worktree, naming it, and the core's own checkout", () => {
		const linked = buildAdopter(tmp, "v1.0.0", "linked");
		fs.writeFileSync(path.join(linked, ".git"), "gitdir: elsewhere\n");
		publish(
			{
				".claude-plugin/plugin.json": JSON.stringify({ name: "workflow-core" }),
			},
			{ name: "core-host" },
		);
		expect(trial()).toEqual({
			text: `adopter trial: left out ${linked} (not a main checkout)\nadopter trial: none, since no adopter checkout was found\n`,
			refusals: [],
		});
	});
});
