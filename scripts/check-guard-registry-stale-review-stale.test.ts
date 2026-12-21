// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkDirOutsideRepo } from "./lib/git-fixture.ts";
import { build } from "./lib/guard-registry-stale-testkit.ts";
import {
	ANCHORS,
	buildInto,
	hooksWiring,
	readAnchors,
	region,
	reviewEnv,
	reviewIn,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("stale prose — has the guard moved since anyone confirmed the sentence", () => {
	describe("--review --stale, the list and the re-anchor in one call (#4170)", () => {
		let bare = "";
		beforeAll(() => {
			bare = mkDirOutsideRepo("guard-registry-stale-bare-");
			buildInto(bare, { claude: region() });
		});
		afterAll(() => fs.rmSync(bare, { recursive: true, force: true }));

		function staleA(): string {
			const root = build({
				claude: region(
					"- One. **Enforced** (#1): `scripts/guard-a.sh`.",
					"- Two. **Enforced** (#2): `scripts/guard-b.sh`.",
				),
				files: {
					"scripts/guard-a.sh": "#!/bin/sh\nexit 0\n",
					"scripts/guard-b.sh": "#!/bin/sh\nexit 0\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring(
						"scripts/guard-a.sh",
						"scripts/guard-b.sh",
					),
				},
			});
			reviewIn(root);
			fs.writeFileSync(
				path.join(root, "scripts", "guard-a.sh"),
				"#!/bin/sh\nexit 1\n",
			);
			return root;
		}

		it("re-anchors only the stale row, printing the rule it asserts was re-read", () => {
			const root = staleA();
			const before = readAnchors(root)["scripts/guard-b.sh"];
			const out = reviewIn(root, ["--stale"]);
			expect(out).toContain("anchored scripts/guard-a.sh");
			expect(out).toContain("describes: CLAUDE.md:");
			expect(out).not.toContain("anchored scripts/guard-b.sh");
			expect(readAnchors(root)["scripts/guard-b.sh"]).toBe(before);
			expect(run(root).json.warnings).toEqual([]);
		});

		it("drops an orphan row, one no rule names any more", () => {
			const root = staleA();
			reviewIn(root, ["--stale"]);
			fs.writeFileSync(
				path.join(root, ANCHORS),
				JSON.stringify({
					...readAnchors(root),
					"scripts/guard-gone.sh": "deadbeefdeadbeef",
				}),
			);
			expect(reviewIn(root, ["--stale"])).toContain(
				"dropped scripts/guard-gone.sh",
			);
			expect(readAnchors(root)).not.toHaveProperty("scripts/guard-gone.sh");
			expect(run(root).json.warnings).toEqual([]);
		});

		it("leaves the anchors file untouched where no row is stale", () => {
			const root = staleA();
			reviewIn(root, ["--stale"]);
			const before = fs.readFileSync(path.join(root, ANCHORS), "utf8");
			expect(reviewIn(root, ["--stale"])).toContain("No stale row");
			expect(fs.readFileSync(path.join(root, ANCHORS), "utf8")).toBe(before);
		});

		it.each([
			[["--stale"], "--stale only qualifies --review."],
			[
				["--review", "--stale", "scripts/guard-a.sh"],
				"--stale re-anchors the rows the scan finds stale, so it takes no path.",
			],
		])("refuses %j as BROKEN, naming the misuse", (args, message) => {
			const r = runInProcess(
				path.join(bare, "scripts", "check-guard-registry.js"),
				args,
				{ env: reviewEnv(bare) },
			);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(message);
		});
	});
});
