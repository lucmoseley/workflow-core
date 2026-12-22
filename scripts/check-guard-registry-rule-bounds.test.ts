// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	perCaseRoots,
	region,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";

const { build } = perCaseRoots("guard-registry-");

describe("rule boundaries", () => {
	it("treats indented sub-bullets as continuation, not as separate rules", () => {
		const root = build({
			claude: region(
				"- Commit by pathspec. **Unenforced**: #117 owns it.",
				"  - Never `git commit -a`.",
				"  - Never `git commit -i`.",
			),
		});
		const r = run(root);
		expect(r.code).toBe(0);
		expect(r.json.ruleCount).toBe(1);
	});

	it("ignores rules outside the delimiters", () => {
		const root = build({
			claude: [
				"- Commit messages are short and imperative.",
				"",
				region("- Stay on `main`. **Unenforceable**: nothing to check."),
				"- Biome is the formatter of record.",
			].join("\n"),
		});
		const r = run(root);
		expect(r.code).toBe(0);
		expect(r.json.ruleCount).toBe(1);
	});

	it("finds regions in any scanned document, not just CLAUDE.md", () => {
		const root = build({
			files: {
				"docs/environment.md": region(
					"- A rule. **Unenforceable**: nothing to check.",
				),
			},
		});
		const r = run(root);
		expect(r.code).toBe(0);
		expect(r.json.regionCount).toBe(1);
	});
});

describe("regressions found by code review — a gate that passed when it should fail", () => {
	it("fails a rule written as an ordered-list item or a bold paragraph instead of a bullet, each as UNRULED", () => {
		const root = build({
			claude: region(
				"1. Never checkout the shared tree.",
				"",
				"**A rule written as a bold paragraph.**",
				"",
				"- A valid bullet. **Unenforceable**: nothing to check.",
			),
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds.filter((k) => k === "UNRULED")).toHaveLength(2);
	});

	it("does not count a guard mentioned only in a comment as wired", () => {
		const root = build({
			claude: region("- R. **Enforced** (#1): `scripts/guard-x.sh`."),
			files: {
				"scripts/guard-x.sh": "#!/bin/sh\nexit 0\n",
				".github/workflows/w.yml":
					"# TODO: one day wire scripts/guard-x.sh here\n",
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["UNWIRED"]);
	});

	it("counts a guard named in a workflow run: step as wired", () => {
		const root = build({
			claude: region("- R. **Enforced** (#1): `scripts/guard-x.sh`."),
			files: {
				"scripts/guard-x.sh": "#!/bin/sh\nexit 0\n",
				".github/workflows/w.yml":
					"jobs:\n  a:\n    steps:\n      - run: bash scripts/guard-x.sh\n",
			},
		});
		expect(run(root).code).toBe(0);
	});

	it("does not count a path outside a hook command as wiring", () => {
		const root = build({
			claude: region("- R. **Enforced** (#1): `scripts/guard-x.sh`."),
			files: {
				"scripts/guard-x.sh": "#!/bin/sh\nexit 0\n",
				[SELF_PLUGIN_HOOKS]: JSON.stringify({
					hooks: {},
					notes: "scripts/guard-x.sh is planned",
				}),
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["UNWIRED"]);
	});

	it("reports the rule's true file line", () => {
		const root = build({
			claude: [
				"# Heading",
				"",
				"<!-- guard-registry:begin -->",
				"",
				"- Unmarked rule.",
				"",
				"<!-- guard-registry:end -->",
				"",
			].join("\n"),
		});
		const r = run(root);
		expect(r.json.findings[0].kind).toBe("UNMARKED");
		expect(r.json.findings[0].line).toBe(5);
	});

	it("ignores a bullet inside a fenced code block", () => {
		const root = build({
			claude: region(
				"- A real rule. **Unenforceable**: nothing to check.",
				"",
				"```",
				"- this is an example, not a rule",
				"```",
			),
		});
		const r = run(root);
		expect(r.code).toBe(0);
		expect(r.json.ruleCount).toBe(1);
	});
});

describe("the region itself", () => {
	it("fails when no region exists anywhere", () => {
		const root = build({ claude: "## Conventions\n\n- Stay on `main`.\n" });
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["NO-REGION"]);
	});

	it("fails an opened region that is never closed", () => {
		const root = build({
			claude:
				"<!-- guard-registry:begin -->\n\n- A rule. **Unenforceable**: no.\n",
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toContain("UNTERMINATED");
	});
});
