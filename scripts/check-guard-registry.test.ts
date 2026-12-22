// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AS_ROOT } from "./lib/as-root-testkit.ts";
import {
	buildImplicitRows,
	hooksWiring,
	perCaseRoots,
	REAL_SCRIPT,
	region,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

// code-edges loads: ../docs/agents/issue-tracker.md
// code-edges loads: ../docs/environment.md
// code-edges loads: guard-dispatch.js

const { build } = perCaseRoots("guard-registry-");

describe("false enforcement claims — the reason the script exists", () => {
	it("fails when an Enforced rule names a guard that does not exist", () => {
		const root = build({
			claude: region(
				"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies it.",
			),
			files: {
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-branch.sh"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["BROKEN-CLAIM"]);
		expect(r.json.findings[0].detail).toContain("does not exist");
	});

	it("fails when the guard exists but nothing triggers it, as UNWIRED", () => {
		const root = build({
			claude: region(
				"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies it.",
			),
			files: {
				"scripts/guard-branch.sh": "#!/bin/sh\nexit 0\n",
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-pull-form.sh"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["UNWIRED"]);
		expect(r.json.findings[0].detail).toContain("nothing triggers it");
	});

	it("passes when the guard exists and the self-plugin file wires it", () => {
		const root = build({
			claude: region(
				"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies it.",
			),
			files: {
				"scripts/guard-branch.sh": "#!/bin/sh\nexit 0\n",
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-branch.sh"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(0);
		expect(r.kinds).toEqual([]);
		expect(r.json.byMarker.Enforced).toBe(1);
	});

	it("treats a .husky hook as wired by existence", () => {
		const root = build({
			claude: region(
				"- Stay on `main`. **Enforced** (#110): `.husky/pre-commit` blocks it.",
			),
			files: {
				".husky/pre-commit": "exit 0\n",
				...buildImplicitRows({
					".husky/pre-commit": {
						IMPLICIT: "runs the gate stack on every commit.",
						JUSTIFIED:
							"fail-safe — nothing else gates before the work is shared.",
						DEFEAT: "none",
					},
				}),
			},
		});
		expect(run(root).code).toBe(0);
	});

	it("fails an Enforced rule that names no guard at all", () => {
		const root = build({
			claude: region(
				"- Stay on `main`. **Enforced** — a hook takes care of it.",
			),
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["NO-GUARD-NAMED"]);
	});
});

describe("package.json as wiring (mantahostels#2347)", () => {
	const rule =
		"- Run the suite. **Enforced** (#1230): `scripts/run-vitest.js` records the certificate.";

	it("treats a script an npm script runs as wired", () => {
		const root = build({
			claude: region(rule),
			files: {
				"scripts/run-vitest.js": "process.exit(0);\n",
				"package.json": JSON.stringify({
					scripts: { test: "node scripts/run-vitest.js" },
				}),
			},
		});
		expect(run(root).code).toBe(0);
	});

	it("reads every script key, not just `test`", () => {
		const root = build({
			claude: region(rule),
			files: {
				"scripts/run-vitest.js": "process.exit(0);\n",
				"package.json": JSON.stringify({
					scripts: {
						test: "vitest run",
						"test:changed": "node scripts/run-vitest.js --changed",
					},
				}),
			},
		});
		expect(run(root).code).toBe(0);
	});

	it("does not let package.json's comments block wire a path", () => {
		const root = build({
			claude: region(rule),
			files: {
				"scripts/run-vitest.js": "process.exit(0);\n",
				"package.json": JSON.stringify({
					scripts: { test: "vitest run" },
					comments: { "scripts.test": "routed through scripts/run-vitest.js" },
				}),
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["UNWIRED"]);
	});
});

describe("the guard-registry document (#2033)", () => {
	const registryDoc = "docs/agents/guard-registry.md";

	it("passes rules moved out of CLAUDE.md into it, CLAUDE.md keeping its own region", () => {
		const root = build({
			claude: region(
				"- Show the diff before committing. **Unenforceable**: nobody can see it.",
			),
			files: {
				[registryDoc]: `# Guard registry\n\n${region(
					"- **Stay on `main`.** **Enforced** (#110): `scripts/guard-branch.sh`.",
					"- **Release a held file.** **Unenforced** (mantahostels#121): nothing makes a session call it.",
				)}`,
				"scripts/guard-branch.sh": "#!/bin/sh\nexit 0\n",
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-branch.sh"),
			},
		});
		const r = run(root);
		expect(r.code).toBe(0);
		expect(r.json.regionCount).toBe(2);
		expect(r.json.ruleCount).toBe(3);
	});

	it("refuses a rule in it carrying no tag", () => {
		const root = build({
			claude: region(
				"- Show the diff before committing. **Unenforceable**: nobody can see it.",
			),
			files: {
				[registryDoc]: region("- **Stay on `main`.** Nothing said about it."),
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["UNMARKED"]);
		expect(r.json.findings[0]?.file).toBe(registryDoc);
	});

	it("fails when it has lost its region, CLAUDE.md keeping its own, naming the registry document", () => {
		const root = build({
			claude: region(
				"- Show the diff before committing. **Unenforceable**: nobody can see it.",
			),
			files: {
				[registryDoc]:
					"# Guard registry\n\n- **Stay on `main`.** **Enforced** (#110): `scripts/guard-branch.sh`.\n",
			},
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["NO-REGION"]);
		expect(r.json.findings[0]?.file).toBe(registryDoc);
	});
});

describe("reporting", () => {
	it("--warn reports the same findings but exits 0", () => {
		const root = build({ claude: region("- A rule with no marker.") });
		expect(run(root).code).toBe(1);
		const warned = run(root, ["--warn"]);
		expect(warned.code).toBe(0);
		expect(warned.kinds).toEqual(["UNMARKED"]);
	});

	it("does not mistake ordinary backticked prose for a guard path", () => {
		const root = build({
			claude: region(
				'- Stay on `main`; use `git worktree add "$CLAUDE_JOB_DIR/tmp/x" main`, never `--no-verify`, escape with `WFC_ALLOW_BRANCH=1`. **Enforced** (#110): `scripts/guard-branch.sh`.',
			),
			files: {
				"scripts/guard-branch.sh": "#!/bin/sh\nexit 0\n",
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-branch.sh"),
			},
		});
		expect(run(root).code).toBe(0);
	});
});

describe("the live repository", () => {
	it("passes against this repo's own CLAUDE.md", () => {
		const r = runInProcess(REAL_SCRIPT, [], {
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: path.resolve(__dirname, ".."),
			},
		});
		expect(
			r.status,
			`check-guard-registry.js fails on the live repo:\n${r.stdout}${r.stderr}`,
		).toBe(0);
	});
});

describe("the checker breaking is not the same event as a rule being false", () => {
	function raw(root: string, extra: string[] = []) {
		const r = runInProcess(
			path.join(root, "scripts", "check-guard-registry.js"),
			extra,
			{
				stdin: "",
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: root,
					GITHUB_ACTIONS: "",
				},
			},
		);
		return { code: r.status, stdout: r.stdout, stderr: r.stderr };
	}

	const wellFormed = () =>
		region("- Stay on `main`. **Unenforceable**: no hook can see this.");

	it("reports an unexpected throw as BROKEN at exit 2, not as a false claim at exit 1", () => {
		const root = build({ claude: wellFormed() });
		fs.writeFileSync(path.join(root, ".husky"), "not a directory\n");

		const r = raw(root);
		expect(r.code).toBe(2);
		expect(r.stderr).toContain("BROKEN:");
		expect(r.stderr).toContain("unhandled error in guard-registry");
		expect(r.stderr).toContain("ENOTDIR");
	});

	it("keeps the same throw off stdout, which belongs to the machine reader", () => {
		const root = build({ claude: wellFormed() });
		fs.writeFileSync(path.join(root, ".husky"), "not a directory\n");

		const r = raw(root);
		expect(r.stdout).toBe("");
	});

	it.skipIf(AS_ROOT)(
		"reports a tracked directory it cannot read as BROKEN, not as a clean scan",
		() => {
			const root = build({ claude: wellFormed() });
			fs.mkdirSync(path.join(root, "docs"), { recursive: true });
			fs.writeFileSync(path.join(root, "docs", "rules.md"), wellFormed());
			fs.chmodSync(path.join(root, "docs"), 0o000);

			try {
				const r = raw(root);
				expect(r.code).toBe(2);
				expect(r.stderr).toContain("BROKEN:");
				expect(r.stderr).toContain("EACCES");
			} finally {
				fs.chmodSync(path.join(root, "docs"), 0o755);
			}
		},
	);

	it("refuses --review --json with its usage line, and anchors nothing, rather than describe a run that never happened", () => {
		const root = build({ claude: wellFormed() });
		const r = raw(root, ["--review", "--json"]);

		expect(r.code).toBe(2);
		const envelope = JSON.parse(r.stdout);
		expect(envelope.outcome).toBe("BROKEN");
		expect(envelope.summary).toContain("no --json form");
		expect(envelope.summary).toContain("usage:");
		expect(
			fs.existsSync(path.join(root, ".claude", "guard-registry-anchors.json")),
		).toBe(false);
	});
});
