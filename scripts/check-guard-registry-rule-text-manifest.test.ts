// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	preemptiveEmitter,
	triggerRule,
} from "./lib/guard-registry-rule-text-testkit.ts";
import {
	hooksWiring,
	perCaseRoots,
	region,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";

const { build, mint } = perCaseRoots("guard-registry-rule-text-");

beforeEach(() => {
	vi.stubEnv("CLAUDE_CONFIG_DIR", mint("config-"));
});

describe("the rule-text store", () => {
	function manifest(rules: Record<string, unknown>): string {
		return `${JSON.stringify({ comment: "fixture", rules }, null, "\t")}\n`;
	}

	const IndexEntry = "scripts/inject-tracker-docs.js";
	function injectorIndex(...ids: string[]): Record<string, string> {
		const lines = ids
			.map(
				(id) =>
					`\t${JSON.stringify(id)}: ${JSON.stringify(`- \`rule:${id}\` — before the act it binds on.`)},`,
			)
			.join("\n");
		return {
			[IndexEntry]: "#!/usr/bin/env node\n",
			"scripts/lib/tracker-inject-text.js": `const INDEX_LINES = {\n${lines}\n};\nmodule.exports = { INDEX_LINES };\n`,
		};
	}

	it("exempts a manifest fragment no emitter prints, when an index names it", () => {
		const r = run(
			build({
				claude: region(
					"- Pick the right label. **Enforced** (#453): `scripts/guard-label.sh` denies it.",
				),
				files: {
					"docs/agents/rules/takes-value-vocabulary.txt":
						"Use this repo's labels.\n",
					"docs/agents/rules/manifest.json": manifest({
						"takes-value-vocabulary": {
							source: "docs/agents/triage-labels.md",
							trigger: "a `gh issue create` on the Bash tool",
						},
					}),
					...injectorIndex("takes-value-vocabulary"),
					"scripts/guard-label.sh": "#!/usr/bin/env bash\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring(
						"scripts/guard-label.sh",
						IndexEntry,
					),
				},
			}),
		);
		expect(r.kinds).toEqual([]);
		expect(r.code).toBe(0);
	});

	it("still fails a fragment in neither the manifest nor any emitter, as UNPRINTED-RULE naming that fragment alone", () => {
		const r = run(
			build({
				claude: region(
					"- Pick the right label. **Enforced** (#453): `scripts/guard-label.sh` denies it.",
				),
				files: {
					"docs/agents/rules/takes-value-vocabulary.txt":
						"Use this repo's labels.\n",
					"docs/agents/rules/dead-rule.txt": "Nobody prints this.\n",
					"docs/agents/rules/manifest.json": manifest({
						"takes-value-vocabulary": {
							source: "docs/agents/triage-labels.md",
							trigger: "a `gh issue create` on the Bash tool",
						},
					}),
					...injectorIndex("takes-value-vocabulary"),
					"scripts/guard-label.sh": "#!/usr/bin/env bash\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring(
						"scripts/guard-label.sh",
						IndexEntry,
					),
				},
			}),
		);
		expect(r.kinds).toEqual(["UNPRINTED-RULE"]);
		expect(
			r.json.findings.find((f: { kind: string }) => f.kind === "UNPRINTED-RULE")
				?.file,
		).toContain("dead-rule");
	});

	it("fails a manifest id that no fragment answers to, as MANIFEST-ORPHAN, naming generate-rule-fragments as the way out", () => {
		const r = run(
			build({
				claude: region(
					"- Pick the right label. **Enforced** (#453): `scripts/guard-label.sh` denies it.",
				),
				files: {
					"docs/agents/rules/manifest.json": manifest({
						"no-such-rule": {
							source: "docs/agents/triage-labels.md",
							trigger: "a `gh issue create` on the Bash tool",
						},
					}),
					...injectorIndex("no-such-rule"),
					"scripts/guard-label.sh": "#!/usr/bin/env bash\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring(
						"scripts/guard-label.sh",
						IndexEntry,
					),
				},
			}),
		);
		expect(r.kinds).toContain("MANIFEST-ORPHAN");
		expect(r.code).toBe(1);
		expect(
			r.json.findings.find(
				(f: { kind: string }) => f.kind === "MANIFEST-ORPHAN",
			)?.detail,
		).toMatch(/no fragment/);
		expect(
			r.json.findings.find(
				(f: { kind: string }) => f.kind === "MANIFEST-ORPHAN",
			)?.detail,
		).toMatch(/generate-rule-fragments/);
	});

	it("fails a manifest entry that names no trigger", () => {
		const r = run(
			build({
				claude: region(
					"- Pick the right label. **Enforced** (#453): `scripts/guard-label.sh` denies it.",
				),
				files: {
					"docs/agents/rules/takes-value-vocabulary.txt":
						"Use this repo's labels.\n",
					"docs/agents/rules/manifest.json": manifest({
						"takes-value-vocabulary": {
							source: "docs/agents/triage-labels.md",
							trigger: "   ",
						},
					}),
					...injectorIndex("takes-value-vocabulary"),
					"scripts/guard-label.sh": "#!/usr/bin/env bash\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring(
						"scripts/guard-label.sh",
						IndexEntry,
					),
				},
			}),
		);
		expect(r.kinds).toEqual(["MANIFEST-NO-TRIGGER"]);
		expect(r.code).toBe(1);
		expect(
			r.json.findings.find(
				(f: { kind: string }) => f.kind === "MANIFEST-NO-TRIGGER",
			)?.detail,
		).toMatch(/takes-value-vocabulary.+names no trigger/);
	});

	it("fails a manifest id no emitter prints and no index names", () => {
		const r = run(
			build({
				claude: region(
					"- Pick the right label. **Enforced** (#453): `scripts/guard-label.sh` denies it.",
				),
				files: {
					"docs/agents/rules/takes-value-vocabulary.txt":
						"Use this repo's labels.\n",
					"docs/agents/rules/manifest.json": manifest({
						"takes-value-vocabulary": {
							source: "docs/agents/triage-labels.md",
							trigger: "a `gh issue create` on the Bash tool",
						},
						"commit-pathspec": {
							source: "CLAUDE.md",
							trigger: "a `git add` on the Bash tool",
						},
					}),
					"docs/agents/rules/commit-pathspec.txt": "Commit by pathspec.\n",
					...injectorIndex("commit-pathspec"),
					"scripts/guard-label.sh": "#!/usr/bin/env bash\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring(
						"scripts/guard-label.sh",
						IndexEntry,
					),
				},
			}),
		);
		expect(r.kinds).toEqual(["UNINDEXED-RULE"]);
		expect(r.code).toBe(1);
		const found = r.json.findings.find(
			(f: { kind: string }) => f.kind === "UNINDEXED-RULE",
		);
		expect(found?.detail).toMatch(/takes-value-vocabulary/);
		expect(found?.detail).toMatch(/tracker-inject-text\.js/);
	});

	it("counts an index nothing wires as no index at all", () => {
		const r = run(
			build({
				claude: region(
					"- Pick the right label. **Enforced** (#453): `scripts/guard-label.sh` denies it.",
				),
				files: {
					"docs/agents/rules/takes-value-vocabulary.txt":
						"Use this repo's labels.\n",
					"docs/agents/rules/manifest.json": manifest({
						"takes-value-vocabulary": {
							source: "docs/agents/triage-labels.md",
							trigger: "a `gh issue create` on the Bash tool",
						},
					}),
					...injectorIndex("takes-value-vocabulary"),
					"scripts/guard-label.sh": "#!/usr/bin/env bash\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-label.sh"),
				},
			}),
		);
		expect(r.kinds).toEqual(["UNINDEXED-RULE"]);
	});

	it("fails a manifest entry whose trigger key is absent, not merely blank", () => {
		const r = run(
			build({
				claude: region(
					"- Pick the right label. **Enforced** (#453): `scripts/guard-label.sh` denies it.",
				),
				files: {
					"docs/agents/rules/takes-value-vocabulary.txt":
						"Use this repo's labels.\n",
					"docs/agents/rules/manifest.json": manifest({
						"takes-value-vocabulary": {
							source: "docs/agents/triage-labels.md",
						},
					}),
					...injectorIndex("takes-value-vocabulary"),
					"scripts/guard-label.sh": "#!/usr/bin/env bash\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring(
						"scripts/guard-label.sh",
						IndexEntry,
					),
				},
			}),
		);
		expect(r.kinds).toEqual(["MANIFEST-NO-TRIGGER"]);
	});

	it("passes a manifest id a wired emitter prints, with no index entry", () => {
		const r = run(
			build({
				claude: region(
					triggerRule("takes-value-vocabulary", "scripts/guard-label.js"),
				),
				files: {
					"docs/agents/rules/takes-value-vocabulary.txt":
						"Use this repo's labels.\n",
					"docs/agents/rules/manifest.json": manifest({
						"takes-value-vocabulary": {
							source: "docs/agents/triage-labels.md",
							trigger: "a `gh issue create` on the Bash tool",
						},
					}),
					"scripts/guard-label.js": preemptiveEmitter("takes-value-vocabulary"),
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-label.js"),
				},
			}),
		);
		expect(r.kinds).toEqual([]);
		expect(r.code).toBe(0);
	});
});
