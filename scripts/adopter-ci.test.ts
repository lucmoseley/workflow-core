// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "vitest";
import { renderCiWorkflow } from "./lib/adopter-ci.js";
import { CI_WORKFLOW } from "./lib/ci-workflow.js";
import { defineTemplate } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { renderLanderWorkflows } from "./lib/lander-workflows.js";
import { noop } from "./lib/noop.js";
import { buildTree } from "./lib/plugin-tree.js";
import { resolveCore } from "./lib/resolve-core.js";
import { runInProcess } from "./lib/run-in-process.js";
import { unsetCommands } from "./lib/workflow-core-config.js";
import { parseWorkflow } from "./lib/workflow-yaml-testkit.ts";

const SCRIPT = path.resolve(__dirname, "adopter-ci.js");
const PERMISSIONS_CHECK = "scripts/check-workflow-permissions.js";
const actionsExpression = (expr: string) => `\${{ ${expr} }}`;

const repoTemplate = defineTemplate((dir) => {
	execFileSync("git", ["init", "-q"], { cwd: dir });
});

let root: string;

const write = (rel: string, body: string) => {
	const at = path.join(root, rel);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, body);
};
const config = (extra: object) =>
	write(
		".claude/workflow-core.json",
		JSON.stringify({
			contract: 1,
			founder: "A Founder",
			modules: [],
			...extra,
		}),
	);
const run = () => {
	execFileSync("git", ["add", "-A"], { cwd: root });
	const { WFC_MODULES: _, ...env } = process.env;
	return runInProcess(SCRIPT, [], {
		cwd: root,
		env: { ...env, CLAUDE_PROJECT_DIR: root },
	});
};

beforeEach(() => {
	root = path.join(
		fs.mkdtempSync(path.join(os.tmpdir(), "adopter-ci-test-")),
		"repo",
	);
	repoTemplate.instantiate(root);
});
afterEach(() =>
	fs.rmSync(path.dirname(root), { recursive: true, force: true }),
);

describe("the declared commands", () => {
	it("runs every one after a failure and fails naming the red one", () => {
		config({
			commands: {
				lint: "touch lint.ran; exit 3",
				test: "touch test.ran",
			},
		});
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("commands.lint");
		expect(r.stderr).not.toContain("commands.test");
		expect(fs.existsSync(path.join(root, "test.ran"))).toBe(true);
	});

	it("names a step killed by a signal as killed, beside the case that fails naming the red one (#7383)", () => {
		config({ commands: { lint: "kill -9 $$" } });
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"commands.lint: kill -9 $$ (killed by signal 9)",
		);
	});

	it("passes where every declared command does", () => {
		config({ commands: { check: "true", test: "true" } });
		const r = run();
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("every step passed");
	});
});

describe("the shipped tree checks", () => {
	it("runs a check whose gate holds and fails on its FAIL", () => {
		expect(
			fs.existsSync(path.resolve(__dirname, "..", PERMISSIONS_CHECK)),
		).toBe(true);
		config({});
		write(
			".github/workflows/x.yml",
			"name: x\non: push\npermissions: write-all\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo hi\n",
		);
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("check workflow-permissions");
	});

	it("passes the core's own rendered workflow, and skips a check whose gate fails, naming why", () => {
		config({ ci: { runner: "ubuntu-slim" } });
		write(CI_WORKFLOW, renderCiWorkflow({ runner: "ubuntu-slim" }));
		const r = run();
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			'skipped digest-version: module "roadmap" is off',
		);
	});
});

describe("the Node every core-owned workflow sets up", () => {
	it("is a range from the plugin's engines floor within its major, so no older cached Node satisfies it (#6246)", () => {
		const floor = JSON.parse(
			fs.readFileSync(path.resolve(__dirname, "..", "package.json"), "utf8"),
		).engines.node.replace(/^>=/, "");
		const bodies = [
			renderCiWorkflow({ runner: "ubuntu-slim" }),
			...renderLanderWorkflows({
				commands: { ...unsetCommands(), full_test: "npm test" },
				fullTestShards: 2,
				ci: undefined,
			}).map(({ body }) => body),
		];
		const versions = bodies.flatMap((body) =>
			Object.values(parseWorkflow(body).jobs).flatMap((j) =>
				(j.steps ?? [])
					.filter((s) => s.uses?.startsWith("actions/setup-node@"))
					.map((s) => s.with?.["node-version"]),
			),
		);
		expect(versions.length).toBeGreaterThanOrEqual(bodies.length);
		for (const v of versions) expect(v).toBe(`^${floor}`);
	});

	describe("in a shipped plugin, which carries engines.json and no package.json (#6296)", () => {
		let cache: string;
		let plugin: string;
		beforeAll(() => {
			cache = fs.mkdtempSync(path.join(os.tmpdir(), "adopter-ci-plugin-"));
			plugin = path.join(cache, "plugin");
			buildTree(path.resolve(__dirname, ".."), plugin);
		});
		afterAll(() => fs.rmSync(cache, { recursive: true, force: true }));

		it("is the same range the checkout renders", () => {
			const { WFC_SCRIPT_ROOT: _, ...withoutScriptRoot } = process.env;
			expect(fs.existsSync(path.join(plugin, "package.json"))).toBe(false);
			const shipped = keptSpawn("boundary").execFileSync(
				process.execPath,
				[
					"-e",
					'process.stdout.write(require(process.argv[1]).renderCiWorkflow({ runner: "ubuntu-slim" }))',
					path.join(plugin, "scripts", "lib", "adopter-ci.js"),
				],
				{ encoding: "utf8", env: withoutScriptRoot },
			);
			const nodeVersion = (body: string) =>
				parseWorkflow(body).jobs.ci?.steps?.find((s) =>
					s.uses?.startsWith("actions/setup-node@"),
				)?.with?.["node-version"];
			expect(nodeVersion(shipped)).toBe(
				nodeVersion(renderCiWorkflow({ runner: "ubuntu-slim" })),
			);
		});
	});
});

const job = parseWorkflow(renderCiWorkflow({ runner: "ubuntu-slim" })).jobs.ci;
const steps = job?.steps ?? [];
const pinStep = steps.find((s) => s.id === "core-pin");
const coreCheckout = steps.find((s) => s.with?.path === ".workflow-core");

describe("the workflow's pin step and core checkout", () => {
	const buildPinned = (source: object, marketplace = "wc") => ({
		extraKnownMarketplaces: { [marketplace]: { source } },
		enabledPlugins: {
			"other@elsewhere": true,
			[`workflow-core@${marketplace}`]: true,
		},
	});
	const atUrl = (ref: string) =>
		buildPinned({
			source: "url",
			url: "https://github.com/o/workflow-core.git",
			ref,
		});
	const runPinStep = (settings: unknown) => {
		if (settings !== undefined)
			write(
				".claude/settings.json",
				typeof settings === "string" ? settings : JSON.stringify(settings),
			);
		const out = path.join(root, "github-output");
		fs.writeFileSync(out, "");
		const r = spawnSync("bash", ["-e", "-c", pinStep?.run ?? ""], {
			cwd: root,
			env: { ...process.env, GITHUB_OUTPUT: out },
			encoding: "utf8",
		});
		return {
			status: r.status,
			stderr: r.stderr,
			output: fs.readFileSync(out, "utf8"),
		};
	};
	const resolverPin = () => {
		try {
			resolveCore({
				root,
				env: { CLAUDE_CONFIG_DIR: path.dirname(root) },
				warn: noop,
			});
		} catch (e) {
			const pin = /for pin (\S+) —/.exec((e as Error).message)?.[1];
			if (pin) return pin;
			throw e;
		}
		throw new Error("resolveCore found a core in an empty config dir");
	};

	it.each([
		["v1.4.2", "v1.4.2"],
		["1.4.2", "v1.4.2"],
		["v2.0.0-rc.1", "v2.0.0-rc.1"],
	])("pin %s outputs ref=%s, the pin resolveCore() reads", (ref, tag) => {
		const r = runPinStep(atUrl(ref));
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.output).toBe(`repo=o/workflow-core\nref=${tag}\n`);
		expect(`v${resolverPin().replace(/^v/, "")}`).toBe(tag);
	});

	it("reads a github source's repo, and a url's whose name holds a dot", () => {
		expect(
			runPinStep(buildPinned({ source: "github", repo: "o/wc", ref: "v3.0.0" }))
				.output,
		).toBe("repo=o/wc\nref=v3.0.0\n");
		expect(
			runPinStep(
				buildPinned({
					source: "url",
					url: "git@github.com:o/work.flow.git",
					ref: "v3.0.0",
				}),
			).output,
		).toBe("repo=o/work.flow\nref=v3.0.0\n");
	});

	it.each([
		["no workflow-core enabled", { ...atUrl("v1.4.2"), enabledPlugins: {} }],
		[
			"a marketplace settings do not know",
			{ ...atUrl("v1.4.2"), extraKnownMarketplaces: {} },
		],
		[
			"an unknown marketplace named like an Object method",
			{
				...atUrl("v1.4.2"),
				enabledPlugins: { "workflow-core@toString": true },
			},
		],
		["no settings file", undefined],
	])(
		"fails on %s, where resolveCore() reads no pin either, naming the fix and writing no output",
		(_, settings) => {
			const r = runPinStep(settings);
			expect(r.status).not.toBe(0);
			expect(r.stderr).toContain("pins no workflow-core release tag");
			expect(r.stderr).toContain("pin a release tag");
			expect(r.output).toBe("");
		},
	);

	it("fails on a malformed settings file naming the read fault, not a missing pin, and writes no output", () => {
		const r = runPinStep("{ not json");
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(".claude/settings.json will not read");
		expect(r.stderr).toContain("JSON");
		expect(r.stderr).toContain("pins a workflow-core release tag");
		expect(r.output).toBe("");
	});

	it.each([
		["a branch pin", "main"],
		["a SHA pin", "b88b6baafe3998bb3f84a5aa495d4ab01c2945f4"],
	])("fails on %s, which names no release", (_, ref) => {
		const r = runPinStep(atUrl(ref));
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(`(found: ${ref} on o/workflow-core)`);
		expect(r.output).toBe("");
	});

	it("fails on a source off GitHub, which no runner can check out", () => {
		const r = runPinStep(
			buildPinned({ source: "directory", path: "/x", ref: "v1.4.2" }),
		);
		expect(r.status).not.toBe(0);
		expect(r.output).toBe("");
	});

	it("checks the core out at the pin step's repo and tag, where WORKFLOW_CORE_CHECKOUT points, keeping no credentials", () => {
		expect(steps.indexOf(pinStep ?? {})).toBeLessThan(
			steps.indexOf(coreCheckout ?? {}),
		);
		expect(coreCheckout?.with?.repository).toBe(
			actionsExpression("steps.core-pin.outputs.repo"),
		);
		expect(coreCheckout?.with?.ref).toBe(
			actionsExpression("steps.core-pin.outputs.ref"),
		);
		expect(coreCheckout?.with?.["persist-credentials"]).toBe(false);
		expect(job?.env?.WORKFLOW_CORE_CHECKOUT).toBe(
			`\${{ github.workspace }}/${coreCheckout?.with?.path}`,
		);
	});
});
