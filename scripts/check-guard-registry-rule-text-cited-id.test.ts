// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	hooksWiring,
	perCaseRoots,
	type Result,
	region,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";

const { build, mint } = perCaseRoots("guard-registry-rule-text-");

beforeEach(() => {
	vi.stubEnv("CLAUDE_CONFIG_DIR", mint("config-"));
});

describe("a `rule:<id>` cited in a script's comment or string (mantahostels#3135)", () => {
	const claude = region(
		"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies it.",
	);
	const wired = {
		[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-branch.sh"),
	};
	const orphan = (r: Result) =>
		r.json.findings.filter((f) => f.kind === "ORPHAN-TRIGGER");

	it("fails a dangling id cited in a wired guard's comment, naming the file, line and id", () => {
		const r = run(
			build({
				claude,
				files: {
					...wired,
					"scripts/guard-branch.sh":
						"#!/usr/bin/env bash\n# a condition `rule:no-such-rule` says is live\nexit 0\n",
				},
			}),
		);
		expect(orphan(r)).toEqual([
			expect.objectContaining({
				file: "scripts/guard-branch.sh",
				line: 2,
			}),
		]);
		expect(orphan(r)[0]?.detail).toMatch(/cites rule id "no-such-rule"/);
		expect(r.code).toBe(1);
	});

	it("fails one cited in a hand-run script nothing wires, naming the script", () => {
		const r = run(
			build({
				claude,
				files: {
					...wired,
					"scripts/guard-branch.sh": "#!/usr/bin/env bash\n",
					"scripts/issue-body.js": "// see `rule:no-such-rule`\n",
				},
			}),
		);
		expect(orphan(r).map((f) => f.file)).toEqual(["scripts/issue-body.js"]);
	});

	it("reads a citation inside a double-quoted bash string", () => {
		const r = run(
			build({
				claude,
				files: {
					...wired,
					"scripts/guard-branch.sh":
						'#!/usr/bin/env bash\necho "no watchdog (\\`rule:no-such-rule\\`)"\n',
				},
			}),
		);
		expect(orphan(r).map((f) => f.line)).toEqual([2]);
	});

	it("passes a cited id a fragment answers to", () => {
		const r = run(
			build({
				claude,
				files: {
					...wired,
					"docs/agents/rules/branch-shared-tree.txt": "Stay on main.\n",
					"scripts/guard-branch.sh":
						'#!/usr/bin/env bash\n# prints `rule:branch-shared-tree` below\nsource "$here/lib/rule-text.sh"\nrule_text branch-shared-tree >&2\nexit 2\n',
				},
			}),
		);
		expect(r.kinds).toEqual([]);
	});

	it("does not read an id spelled without backticks", () => {
		const r = run(
			build({
				claude,
				files: {
					...wired,
					"scripts/guard-branch.sh":
						"#!/usr/bin/env bash\n# rule:no-such-rule was not selected\n",
				},
			}),
		);
		expect(r.kinds).toEqual([]);
	});

	it("does not read the store's grammar placeholders as citations", () => {
		const r = run(
			build({
				claude,
				files: {
					...wired,
					"scripts/guard-branch.sh":
						"#!/usr/bin/env bash\n# bares `rule:x` to `x`; `rule:-x` never matches; `rule:rule:x` strips once\n",
				},
			}),
		);
		expect(r.kinds).toEqual([]);
	});

	it("reads a lib nothing sources", () => {
		const r = run(
			build({
				claude,
				files: {
					...wired,
					"scripts/guard-branch.sh": "#!/usr/bin/env bash\n",
					"scripts/lib/orphan-lib.sh": "# see `rule:no-such-rule`\n",
				},
			}),
		);
		expect(orphan(r).map((f) => f.file)).toEqual(["scripts/lib/orphan-lib.sh"]);
	});
});
