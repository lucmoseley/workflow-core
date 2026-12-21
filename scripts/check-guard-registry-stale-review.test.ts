// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { build, guardRepo } from "./lib/guard-registry-stale-testkit.ts";
import {
	ANCHORS,
	hooksWiring,
	readAnchors,
	region,
	reviewIn,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";

describe("stale prose — has the guard moved since anyone confirmed the sentence", () => {
	it("warns when the guard changes and its registry sentence does not, as STALE-PROSE", () => {
		const root = guardRepo();
		reviewIn(root);
		fs.writeFileSync(
			path.join(root, "scripts", "guard-branch.sh"),
			"#!/bin/sh\n# now it only warns\nexit 0\n",
		);
		const r = run(root);
		expect(r.code).toBe(0);
		expect(r.json.warnings.map((w) => w.kind)).toEqual(["STALE-PROSE"]);
		expect(r.json.warnings[0].detail).toContain("since the last review");
	});

	it("stops warning by itself when the guard is changed back", () => {
		const root = guardRepo();
		reviewIn(root);
		const guard = path.join(root, "scripts", "guard-branch.sh");
		const original = fs.readFileSync(guard, "utf8");
		fs.writeFileSync(guard, "#!/bin/sh\nexit 0\n");
		expect(run(root).json.warnings).toHaveLength(1);
		fs.writeFileSync(guard, original);
		expect(run(root).json.warnings).toEqual([]);
	});

	it("names every rule describing the changed guard, not just the first", () => {
		const root = build({
			claude: region(
				"- Claiming. **Enforced** (#113): `scripts/guard-file-claim.sh` denies the write.",
				"- Warning. **Enforced** (#120): the same `scripts/guard-file-claim.sh` hook warns of a neighbour's claim.",
			),
			files: {
				"scripts/guard-file-claim.sh": "#!/bin/sh\nexit 2\n",
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-file-claim.sh"),
			},
		});
		reviewIn(root);
		fs.writeFileSync(
			path.join(root, "scripts", "guard-file-claim.sh"),
			"#!/bin/sh\nexit 0\n",
		);
		const w = run(root).json.warnings;
		expect(w).toHaveLength(1);
		expect(w[0].rules).toHaveLength(2);
	});

	it("anchors a guard named inside a longer backticked command", () => {
		const root = build({
			claude: region(
				"- Release it: `node scripts/session-arbiter.js release <path>`. **Unenforced** (#121): nothing makes a session call it.",
			),
			files: { "scripts/session-arbiter.js": "// arbiter\n" },
		});
		expect(run(root).json.warnings[0].guard).toBe("scripts/session-arbiter.js");
	});

	it("does not anchor a config file a rule mentions in passing", () => {
		const root = build({
			claude: region(
				"- A session held `.claude/settings.json` too long. **Unenforced** (#121): nothing makes it release.",
			),
			files: { [SELF_PLUGIN_HOOKS]: hooksWiring() },
		});
		expect(run(root).json.warnings).toEqual([]);
	});

	it("reports an anchor no rule names any more, and a bare --review drops it", () => {
		const root = guardRepo();
		reviewIn(root);
		fs.writeFileSync(
			path.join(root, ANCHORS),
			JSON.stringify({
				"scripts/guard-branch.sh": readAnchors(root)["scripts/guard-branch.sh"],
				"scripts/guard-gone.sh": "deadbeefdeadbeef",
			}),
		);
		expect(run(root).json.warnings.map((w) => w.kind)).toEqual([
			"ORPHAN-ANCHOR",
		]);
		expect(reviewIn(root)).toContain("dropped scripts/guard-gone.sh");
		expect(run(root).json.warnings).toEqual([]);
	});

	it("refuses a run over an anchors file that is not a JSON object of digests, and a targeted --review leaves it as it was (#4177)", () => {
		const root = guardRepo();
		const malformed = '{"scripts/guard-branch.sh": 1}\n';
		fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
		fs.writeFileSync(path.join(root, ANCHORS), malformed);
		const r = run(root);
		expect(r.code).toBe(2);
		expect(JSON.stringify(r.json)).toContain(
			`${ANCHORS} is not a JSON object of digests`,
		);
		expect(() => reviewIn(root, ["scripts/guard-branch.sh"])).toThrow(
			/--review exited 2/,
		);
		expect(fs.readFileSync(path.join(root, ANCHORS), "utf8")).toBe(malformed);
	});

	it("--review <path> re-anchors only that guard", () => {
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
		fs.writeFileSync(
			path.join(root, "scripts", "guard-b.sh"),
			"#!/bin/sh\nexit 1\n",
		);
		expect(run(root).json.warnings).toHaveLength(2);
		reviewIn(root, ["scripts/guard-a.sh"]);
		const w = run(root).json.warnings;
		expect(w).toHaveLength(1);
		expect(w[0].guard).toBe("scripts/guard-b.sh");
	});
});
