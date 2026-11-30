// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildTempRepo, registerTempCleanup } from "./precommit-gate-harness";
import { ROOT } from "./precommit-gate-testkit";
import { runInProcess } from "./run-in-process.js";

const temps = registerTempCleanup();
const PROGRAM = path.join(ROOT, "scripts", "lib", "ci-runs.js");

const { renderCiWorkflow } = require("./adopter-ci.js");

const host = (
	workflows: Record<string, string>,
	scripts?: Record<string, string>,
	config?: Record<string, unknown>,
) => {
	const { root } = buildTempRepo("ci-runs-host-", temps);
	const dir = path.join(root, ".github", "workflows");
	fs.mkdirSync(dir, { recursive: true });
	for (const [name, body] of Object.entries(workflows))
		fs.writeFileSync(path.join(dir, name), body);
	if (scripts)
		fs.writeFileSync(
			path.join(root, "package.json"),
			JSON.stringify({ scripts }),
		);
	if (config) {
		fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(root, ".claude", "workflow-core.json"),
			JSON.stringify(config),
		);
	}
	return root;
};

const run = (root: string, args: string[]) => {
	const r = runInProcess(PROGRAM, args, { cwd: root, env: process.env });
	return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};

describe("ci-runs.js as a program — tool_gate's reading (#1629)", () => {
	it("names every workflow running the tool, through npm scripts too", () => {
		const root = host(
			{
				"a.yml": "      - run: actionlint\n",
				"b.yml": "      - run: npm run lint:actions\n",
				"c.yml": "      - run: npm test\n",
			},
			{ "lint:actions": "actionlint -color" },
		);
		expect(run(root, ["actionlint"])).toEqual({
			code: 0,
			stdout: "ci:.github/workflows/a.yml, .github/workflows/b.yml\n",
			stderr: "",
		});
	});

	it("reads past an npm flag to the script name, before the name and after it, a value-taking flag with its value (#6053)", () => {
		const root = host(
			{
				"a.yml": "      - run: npm run --silent lint:actions\n",
				"b.yml": "      - run: npm run lint:actions --if-present\n",
				"c.yml": "      - run: npm run --prefix . -w pkg lint:actions\n",
			},
			{ "lint:actions": "actionlint -color" },
		);
		expect(run(root, ["actionlint"])).toEqual({
			code: 0,
			stdout:
				"ci:.github/workflows/a.yml, .github/workflows/b.yml, .github/workflows/c.yml\n",
			stderr: "",
		});
	});

	it("prints a bare `ci:` where no workflow runs it, a comment line not counting", () => {
		const root = host({ "a.yml": "      # shellcheck runs elsewhere\n" });
		const { code, stdout } = run(root, ["shellcheck"]);
		expect(stdout).toBe("ci:\n");
		expect(code).toBe(0);
	});

	it("refuses a tool it does not know with its usage, exiting 2 and printing no `ci:` line", () => {
		const { code, stdout, stderr } = run(host({}), ["no-such-linter"]);
		expect(stdout).toBe("");
		expect(stderr).toMatch(/usage: node ci-runs\.js <shfmt\|.*\|actionlint>/);
		expect(code).toBe(2);
	});
});

describe("the generated CI workflow's commands count as what it runs (#6001)", () => {
	const generated = {
		"workflow-core-ci.yml": renderCiWorkflow({ runner: "ubuntu-slim" }),
	};
	const tools = ["ruffCheck", "ruffFormat", "shfmt"] as const;
	const ci = (root: string) => tools.map((t) => run(root, [t]).stdout.trim());

	it("reads commands.check through package.json as a workflow's own text is read", () => {
		const root = host(
			generated,
			{ "check:py": "ruff check . && ruff format --check ." },
			{ commands: { check: "npm run check:py" } },
		);
		expect(ci(root)).toEqual([
			"ci:.github/workflows/workflow-core-ci.yml",
			"ci:.github/workflows/workflow-core-ci.yml",
			"ci:",
		]);
	});

	it("reads commands.test, which the generated workflow's suite step runs", () => {
		const named = host(
			generated,
			{ "test:all": "vitest run && ruff check ." },
			{ commands: { test: "npm run test:all" } },
		);
		expect(run(named, ["ruffCheck"]).stdout).toBe(
			"ci:.github/workflows/workflow-core-ci.yml\n",
		);
	});

	it("reads no declared command into another core-owned workflow, such as the lander's", () => {
		const root = host(
			{
				"workflow-core-lander.yml":
					"# CORE-OWNED. lander\n      - run: node lander-ci.js\n",
			},
			{},
			{ commands: { check: "ruff check ." } },
		);
		expect(run(root, ["ruffCheck"]).stdout).toBe("ci:\n");
	});

	it("warns of a ciRuns entry naming no tool it knows, reading it as absent", () => {
		const r = run(host(generated, {}, { ciRuns: ["ruff"] }), ["ruffCheck"]);
		expect(r.stdout).toBe("ci:\n");
		expect(r.stderr).toMatch(
			/^WARN \.claude\/workflow-core\.json: "ciRuns" is not /,
		);
	});

	it("reads no declared command into a workflow of the repo's own", () => {
		const root = host(
			{ "own.yml": "      - run: npm test\n" },
			{ "check:py": "ruff check ." },
			{ commands: { check: "npm run check:py" } },
		);
		expect(run(root, ["ruffCheck"]).stdout).toBe("ci:\n");
	});

	it("takes mantahostels' runner, which names its tools in a script file, at its ciRuns declaration", () => {
		const scripts = {
			"check:ci": "node scripts/ci-checks.js",
			"check:py": "ruff check . && ruff format --check .",
			"check:sh:format":
				"node scripts/lib/resolve-core.js scripts/check-shfmt.js",
		};
		const commands = { check: "npm run check:ci" };
		expect(ci(host(generated, scripts, { commands }))).toEqual([
			"ci:",
			"ci:",
			"ci:",
		]);
		const declared = host(generated, scripts, {
			commands,
			ciRuns: [...tools],
		});
		expect(ci(declared)).toEqual(
			tools.map(
				() =>
					"ci:CI, through a script file .claude/workflow-core.json's ciRuns names",
			),
		);
	});
});
