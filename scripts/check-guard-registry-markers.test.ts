// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	hooksWiring,
	perCaseRoots,
	region,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";

const { build } = perCaseRoots("guard-registry-");

describe("marker presence", () => {
	it("fails a rule inside the region carrying no marker", () => {
		const root = build({
			claude: region("- Commit by pathspec, never `git add` first."),
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["UNMARKED"]);
	});

	it("fails a rule carrying two conflicting markers", () => {
		const root = build({
			claude: region(
				"- A rule. **Enforced** by nothing. **Unenforceable** anyway.",
			),
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["AMBIGUOUS"]);
	});

	it("does not let Unenforced swallow Unenforceable", () => {
		const root = build({
			claude: region(
				"- Show the diff before committing. **Unenforceable**: nobody can see it.",
			),
		});
		const r = run(root);
		expect(r.code).toBe(0);
		expect(r.json.byMarker.Unenforceable).toBe(1);
		expect(r.json.byMarker.Unenforced).toBe(0);
	});

	it("requires an Unenforced rule to name the issue that owns the guard", () => {
		const root = build({
			claude: region(
				"- Commit by pathspec. **Unenforced**: nothing catches this today.",
			),
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["UNOWNED"]);
	});

	it("accepts an Unenforced rule that names its owning issue", () => {
		const root = build({
			claude: region(
				"- Commit by pathspec. **Unenforced**: #117 builds the guard; honour system until then.",
			),
		});
		expect(run(root).code).toBe(0);
	});
});

describe("the Advisory marker (#185)", () => {
	it("accepts an Advisory rule naming a wired path and no issue", () => {
		const root = build({
			claude: region(
				"- A hand-rolled wait loop takes a ceiling. **Advisory**: `scripts/guard-wait-loop.sh` warns and never denies.",
			),
			files: {
				"scripts/guard-wait-loop.sh": "#!/bin/sh\nexit 0\n",
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-wait-loop.sh"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(0);
		expect(r.kinds).toEqual([]);
		expect(r.json.byMarker.Advisory).toBe(1);
		expect(r.json.byMarker.Enforced).toBe(0);
	});

	it("fails an Advisory rule that names no guard path", () => {
		const root = build({
			claude: region(
				"- A hand-rolled wait loop takes a ceiling. **Advisory** (#2042): a hook warns on it.",
			),
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["NO-GUARD-NAMED"]);
		expect(r.json.findings[0].detail).toContain("**Advisory**");
	});

	it("tests the named path for existence like Enforced does", () => {
		const root = build({
			claude: region(
				"- A hand-rolled wait loop takes a ceiling. **Advisory**: `scripts/guard-nope.sh` warns.",
			),
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["BROKEN-CLAIM"]);
		expect(r.json.findings[0].detail).toContain("does not exist");
	});

	it("tests the named path for wiring like Enforced does", () => {
		const root = build({
			claude: region(
				"- A hand-rolled wait loop takes a ceiling. **Advisory**: `scripts/guard-wait-loop.sh` warns.",
			),
			files: { "scripts/guard-wait-loop.sh": "#!/bin/sh\nexit 0\n" },
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["UNWIRED"]);
		expect(r.json.findings[0].detail).toContain("nothing triggers it");
	});
});

describe("the plain-prose decision seam's Advisory entry (#205)", () => {
	const styleText = fs.readFileSync(
		path.join(__dirname, "..", ".claude", "output-styles", "core-voice.md"),
		"utf8",
	);
	const opens = "- **A choice put to the founder in plain prose";
	const liveRule = styleText.split("\n").find((l) => l.startsWith(opens));

	it("stands in core-voice.md, marked Advisory, naming both wired scripts", () => {
		expect(liveRule, `no rule in core-voice.md opens "${opens}"`).toBeDefined();
		expect(liveRule).toContain("**Advisory**");
		expect(liveRule).toContain("`scripts/guard-jev-advisory.js`");
		expect(liveRule).toContain("`scripts/check-jev-flags.js`");
	});

	it("leaves the conceding clause nowhere in the style", () => {
		expect(styleText).not.toContain("caught by nothing");
	});

	it("passes the checker the way #185's Advisory case does", () => {
		const root = build({
			claude: region(liveRule as string),
			files: {
				"scripts/guard-jev-advisory.js": "#!/usr/bin/env node\n",
				"scripts/check-jev-flags.js": "#!/usr/bin/env node\n",
				[SELF_PLUGIN_HOOKS]: hooksWiring(
					"scripts/guard-jev-advisory.js",
					"scripts/check-jev-flags.js",
				),
			},
		});
		const r = run(root);
		expect(r.code).toBe(0);
		expect(r.kinds).toEqual([]);
		expect(r.json.byMarker.Advisory).toBe(1);
		expect(r.json.byMarker.Enforced).toBe(0);
	});
});

describe("a guard path named under Unenforced (mantahostels#2347)", () => {
	const rule =
		"- Nothing refuses a Bash-route write. **Unenforced** (#287): `scripts/guard-claimed-bash-write.sh` injects the claims.";

	it("fails when the path does not exist, as BROKEN-CLAIM", () => {
		const root = build({
			claude: region(rule),
			files: {
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-claimed-bash-write.sh"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["BROKEN-CLAIM"]);
		expect(r.json.findings[0].detail).toContain("does not exist");
	});

	it("fails when the path exists but nothing triggers it, as UNWIRED", () => {
		const root = build({
			claude: region(rule),
			files: {
				"scripts/guard-claimed-bash-write.sh": "#!/bin/sh\nexit 0\n",
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-branch.sh"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["UNWIRED"]);
		expect(r.json.findings[0].detail).toContain("nothing triggers it");
	});

	it("passes when the path exists and is wired", () => {
		const root = build({
			claude: region(rule),
			files: {
				"scripts/guard-claimed-bash-write.sh": "#!/bin/sh\nexit 0\n",
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-claimed-bash-write.sh"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(0);
		expect(r.json.byMarker.Unenforced).toBe(1);
	});

	it("reports the bad path alongside UNOWNED, not instead of it", () => {
		const root = build({
			claude: region(
				"- Nothing refuses it. **Unenforced**: `scripts/guard-nope.sh` does the injecting.",
			),
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds.sort()).toEqual(["BROKEN-CLAIM", "UNOWNED"]);
	});

	it("tests a path named under Unenforceable too", () => {
		const root = build({
			claude: region(
				"- Push when the suite is green. **Unenforceable** (#244): `scripts/guard-push-rules.js` hands you the rule.",
			),
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["BROKEN-CLAIM"]);
	});

	it("leaves an Unenforced rule naming no path alone", () => {
		const root = build({
			claude: region(
				"- Nothing makes a session release a file. **Unenforced** (#121): nothing calls it.",
			),
		});
		expect(run(root).code).toBe(0);
	});
});
