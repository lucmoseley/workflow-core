// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CI_WORKFLOW } from "./ci-workflow.js";
import { readText } from "./file-read.js";
import { execGit } from "./git.js";
import { defineTemplate, emptyRepoTemplate } from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import {
	GROUP_STEP,
	NAMED_JOB,
	RETRY_HANDOFF,
	RETRY_STEP,
	RUNNER_STEPS,
	SHARD_JOB,
	SUITE_PASSED_JOB,
} from "./lander-job-names.js";
import {
	LANDER_NAMED_WORKFLOW,
	LANDER_SUITE_WORKFLOW,
	renderLanderWorkflows,
} from "./lander-workflows.js";
import { buildRouteTable } from "./route-table-testkit.ts";
import {
	CLEARED,
	parseFailingFiles,
	STILL_FAILING,
	SUITE_NOT_RUN_EXIT,
} from "./suite-output.js";
import { upgrade } from "./upgrade-walk.js";
import { parseWorkflow } from "./workflow-yaml-testkit.ts";

const SCRIPT = path.resolve(__dirname, "..", "lander-ci.js");
const PATHS = [LANDER_SUITE_WORKFLOW, LANDER_NAMED_WORKFLOW];
const REPO_SETUP_STEP = "Repo setup";
const expr = (e: string) => `\${{ ${e} }}`;

const repoTemplate = defineTemplate(emptyRepoTemplate);

let tmp: string;
let root: string;
let pluginRoot: string;

const write = (base: string, rel: string, body: string) => {
	const at = path.join(base, rel);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, body);
};
const config = (extra: object = {}) =>
	write(
		root,
		".claude/workflow-core.json",
		JSON.stringify({
			contract: 1,
			founder: "A Founder",
			modules: [],
			...extra,
		}),
	);
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");
const exists = (rel: string) => fs.existsSync(path.join(root, rel));

beforeEach(() => {
	vi.stubEnv("WFC_MODULES", undefined);
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lander-workflows-test-"));
	root = path.join(tmp, "adopter");
	pluginRoot = path.join(tmp, "plugin");
	write(
		pluginRoot,
		".claude-plugin/plugin.json",
		JSON.stringify({ name: "workflow-core", version: "1.0.0" }),
	);
	config();
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

function run() {
	const lines: string[] = [];
	const r = upgrade({ root, pluginRoot, out: (l) => lines.push(l) });
	expect(r.status).toBe(0);
	return lines;
}

const parsed = (rel: string) => parseWorkflow(read(rel));

describe("the upgrade's lander workflows", () => {
	it("writes both where landingTester is absent or auto, on the marker, and says nothing once current", () => {
		const lines = run();
		for (const rel of PATHS) {
			expect(lines).toContain(`wrote   ${rel}`);
			expect(read(rel)).toMatch(/^# CORE-OWNED\./);
		}
		config({ landingTester: "auto" });
		expect(run().filter((l) => PATHS.some((p) => l.includes(p)))).toEqual([]);
	});

	it("fires the suite on lander suite refs and the named rerun on a dispatch titled by sha and nonce", () => {
		run();
		const suite = read(LANDER_SUITE_WORKFLOW);
		expect(suite).toContain(
			'  push:\n    branches: ["lander/batch*", "lander/iso-suite-*"]\n',
		);
		const named = parsed(LANDER_NAMED_WORKFLOW);
		expect(Object.keys(named.on?.workflow_dispatch?.inputs ?? {})).toEqual([
			"sha",
			"files",
			"nonce",
		]);
		expect(read(LANDER_NAMED_WORKFLOW)).toContain(
			`run-name: named-rerun ${expr("inputs.sha")} ${expr("inputs.nonce")}\n`,
		);
	});

	it("removes the core's copies where landingTester pins local, and writes none where it pins actions", () => {
		run();
		config({ landingTester: "local" });
		const lines = run();
		for (const rel of PATHS) {
			expect(lines).toContain(
				`removed ${rel} — .claude/workflow-core.json pins "landingTester": "local"`,
			);
			expect(exists(rel)).toBe(false);
		}
		config({ landingTester: "actions" });
		expect(run().filter((l) => PATHS.some((p) => l.includes(p)))).toEqual([]);
		for (const rel of PATHS) expect(exists(rel)).toBe(false);
	});

	it.each([{ landingTester: "sometimes" }, { fullTestShards: "two" }])(
		"skips both, writing neither, where a key they read is malformed: %o",
		(bad) => {
			config(bad);
			const lines = run();
			expect(
				lines.some((l) => l.startsWith(`skipped ${PATHS.join(", ")}: `)),
			).toBe(true);
			for (const rel of PATHS) expect(exists(rel)).toBe(false);
		},
	);

	it("leaves an adopter's own file at either path alone, whatever landingTester is", () => {
		for (const rel of PATHS) write(root, rel, "name: own\n");
		for (const landingTester of ["auto", "local"]) {
			config({ landingTester });
			expect(run().join("\n")).toContain(`skipped ${LANDER_SUITE_WORKFLOW}`);
			for (const rel of PATHS) expect(read(rel)).toBe("name: own\n");
		}
	});

	it("runs one shard job per fullTestShards group, on the ci key's runner and ceiling, else arm64 and 15 min", () => {
		config({ commands: { full_test: "npm test" }, fullTestShards: 3 });
		run();
		const suite = parsed(LANDER_SUITE_WORKFLOW);
		const shardNames = Object.values(suite.jobs)
			.map((j) => j.name)
			.filter((n) => n?.startsWith("Vitest"));
		expect(shardNames).toEqual([
			"Vitest (1/3)",
			"Vitest (2/3)",
			"Vitest (3/3)",
		]);
		for (const rel of PATHS) {
			expect(read(rel)).toContain("runs-on: ubuntu-24.04-arm\n");
			expect(read(rel)).toContain("timeout-minutes: 15\n");
		}
		config({
			commands: { test: "npm test" },
			ci: { runner: "ubuntu-slim", timeoutMinutes: 9 },
		});
		run();
		expect(
			Object.values(parsed(LANDER_SUITE_WORKFLOW).jobs).map((j) => j.name),
		).toEqual(["Vitest (1/1)", "Suite passed"]);
		for (const rel of PATHS) {
			expect(read(rel)).toContain("runs-on: ubuntu-slim\n");
			expect(read(rel)).not.toContain("ubuntu-24.04-arm");
			expect(read(rel)).toContain("timeout-minutes: 9\n");
		}
	});

	it("runs the ciSetup key's commands, in order, after the lockfile install in every job of both workflows and the CI job; none without the key (#5700)", () => {
		const setup = [
			"python3 -m pip install -r plugin/requirements.txt",
			"python3 -m playwright install --with-deps chromium",
		];
		const setupOf = (rel: string) =>
			Object.values(parsed(rel).jobs)
				.filter((j) =>
					(j.steps ?? []).some(
						(s) => (s as { name?: string }).name === "Install dependencies",
					),
				)
				.map((j) => {
					const names = (j.steps ?? []).map(
						(s) => (s as { name?: string }).name,
					);
					const at = names.indexOf(REPO_SETUP_STEP);
					expect(at).toBe(names.indexOf("Install dependencies") + 1);
					return (j.steps ?? [])[at]?.run;
				});
		config({ ciSetup: setup, ci: { runner: "ubuntu-24.04-arm" } });
		run();
		for (const rel of [...PATHS, CI_WORKFLOW]) {
			const runs = setupOf(rel);
			expect(runs.length).toBeGreaterThan(0);
			for (const r of runs) expect(r).toBe(`${setup.join("\n")}\n`);
		}
		config({ ci: { runner: "ubuntu-24.04-arm" } });
		run();
		for (const rel of [...PATHS, CI_WORKFLOW])
			expect(read(rel)).not.toContain(REPO_SETUP_STEP);
	});

	it.each([[[]], [["pip install x\nrm -rf y"]]])(
		"skips both workflows naming the fault where ciSetup is %j, no list of one-line commands (#5700)",
		(ciSetup) => {
			config({ ciSetup });
			const lines = run();
			expect(lines.join("\n")).toMatch(
				/skipped \.github\/workflows\/workflow-core-lander\.yml.*ciSetup/,
			);
			for (const rel of PATHS) expect(exists(rel)).toBe(false);
		},
	);

	it("reads contents alone, names no secret and pins every action to a full sha", () => {
		run();
		for (const rel of PATHS) {
			const body = read(rel);
			expect(body).toContain("permissions:\n  contents: read\n");
			expect(body).not.toContain("secrets.");
			for (const [, ref] of body.matchAll(/uses: [^@\s]+@(\S+)/g))
				expect(ref).toMatch(/^[0-9a-f]{40}$/);
			expect(body).toContain("npm ci");
			expect(body).toContain("requirements-dev.txt");
			expect(body).toContain(`ref: ${expr("steps.core-pin.outputs.ref")}`);
		}
	});
});

describe("the job contract the Actions tester reads", () => {
	const [suite, named] = renderLanderWorkflows({
		commands: { full_test: "npm test" } as never,
		fullTestShards: 2,
		ci: undefined,
	}).map(({ body }) => parseWorkflow(body));

	it("names each shard job, Suite passed, Named files and the runner-readying steps as the tester matches them", () => {
		const jobs = Object.values(suite?.jobs ?? {});
		const shards = jobs.filter((j) => SHARD_JOB.test(j.name ?? ""));
		expect(shards.map((j) => j.name?.match(SHARD_JOB)?.slice(1))).toEqual([
			["1", "2"],
			["2", "2"],
		]);
		expect(jobs.map((j) => j.name)).toContain(SUITE_PASSED_JOB);
		expect(Object.values(named?.jobs ?? {}).map((j) => j.name)).toEqual([
			NAMED_JOB,
		]);
		for (const job of [...shards, ...Object.values(named?.jobs ?? {})]) {
			const steps = job.steps ?? [];
			const readying = steps.filter((s) =>
				/^actions\/(checkout|setup-node)@/.test(s.uses ?? ""),
			);
			expect(readying.length).toBeGreaterThan(0);
			for (const s of readying)
				expect(RUNNER_STEPS.has((s as { name?: string }).name ?? "")).toBe(
					true,
				);
		}
		for (const job of shards)
			expect(
				(job.steps ?? []).map((s) => (s as { name?: string }).name),
			).toContain(GROUP_STEP);
	});

	it("retries each shard's failed files once after its group, on a batch ref, through env and never an expression in `run:` (#7423)", () => {
		const shards = Object.values(suite?.jobs ?? {}).filter((j) =>
			SHARD_JOB.test(j.name ?? ""),
		);
		expect(shards.length).toBe(2);
		for (const job of shards) {
			const steps = job.steps ?? [];
			const at = steps.findIndex((s) => s.name === GROUP_STEP);
			const groupStep = steps[at];
			const retryStep = steps[at + 1];
			expect(retryStep?.name).toBe(RETRY_STEP);
			expect(groupStep?.["continue-on-error"]).toBeUndefined();
			expect(groupStep?.env?.[RETRY_HANDOFF.env]).toBe(
				expr("startsWith(github.ref_name, 'lander/batch-')"),
			);
			expect(retryStep?.if).toBe(
				expr(
					`!cancelled() && steps.${groupStep?.id}.outputs.${RETRY_HANDOFF.output} == 'true'`,
				),
			);
			expect(retryStep?.run).toContain(`"$RUNNER_TEMP/${RETRY_HANDOFF.list}"`);
		}
		const namedSteps = Object.values(named?.jobs ?? {}).flatMap(
			(j) => j.steps ?? [],
		);
		for (const s of [...shards.flatMap((j) => j.steps ?? []), ...namedSteps])
			expect(s.run ?? "").not.toContain("${{");
		expect(namedSteps.map((s) => s.name)).not.toContain(RETRY_STEP);
		expect(JSON.stringify(namedSteps)).not.toContain(RETRY_HANDOFF.env);
	});
});

describe("lander-ci.js, each job's step", () => {
	const fakeRunner = `const fs = require("node:fs");
let red = false;
const named = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const shard = process.argv.find((a) => a.startsWith("--shard="));
fs.appendFileSync("ran.txt", (shard ?? "whole") + " " + named.join(" ") + "\\n");
if (process.argv.includes("--nameless")) process.exit(1);
for (const f of named) if (f.includes("red")) { red = true; console.log(f.endsWith(".py") ? "FAILED " + f + "::test_x - AssertionError" : " FAIL  " + f + " > it fails"); }
process.exit(red ? 1 : 0);
`;
	const landerWith = (extra: NodeJS.ProcessEnv, ...args: string[]) => {
		const { WFC_MODULES: _, ...env } = process.env;
		return keptSpawn("fd").spawnSync(process.execPath, [SCRIPT, ...args], {
			cwd: root,
			env: { ...env, CLAUDE_PROJECT_DIR: root, ...extra },
			encoding: "utf8",
		});
	};
	const lander = (...args: string[]) => landerWith({}, ...args);
	beforeEach(() => {
		repoTemplate.instantiate(root);
		write(root, "run.js", fakeRunner);
		write(root, "a.check.js", "");
		write(root, "red.check.js", "");
	});
	const ran = () => read("ran.txt").trim().split("\n");

	it("runs the k-th whole-run group, its shard flag the local tester's", () => {
		config({ commands: { full_test: "node run.js" }, fullTestShards: 2 });
		expect(lander("group", "2/2").status).toBe(0);
		expect(ran()).toEqual(["--shard=2/2"]);
	});

	it("fails naming both counts where the workflow's groups are not the config's", () => {
		config({ commands: { full_test: "node run.js" }, fullTestShards: 3 });
		const r = lander("group", "1/2");
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("runs 2 group(s), but the config here plans 3");
		expect(r.stderr).toContain(
			"the next workflow-core upgrade rewrites the workflow to match",
		);
	});

	it("runs the named files the tree holds, and a red prints the FAIL or FAILED line the tester reads", () => {
		config({ commands: { test: "node run.js" } });
		write(root, "red_test.py", "");
		const r = lander(
			"files",
			"a.check.js",
			"red.check.js",
			"red_test.py",
			"gone.check.js",
		);
		expect(r.status).toBe(1);
		expect(ran()).toEqual(["whole a.check.js red.check.js red_test.py"]);
		expect(parseFailingFiles(r.stdout)).toEqual([
			"red.check.js",
			"red_test.py",
		]);
	});

	describe("the group's hand-off to the retry step on a batch ref (#7423)", () => {
		const groupRunner = `const fs = require("node:fs");
process.stdout.write(fs.readFileSync("group-out.txt", "utf8"));
process.exit(Number(fs.readFileSync("group-exit.txt", "utf8")));
`;
		let temp: string;
		let output: string;
		const list = () => path.join(temp, RETRY_HANDOFF.list);
		const group = (handOff: boolean) =>
			landerWith(
				{
					RUNNER_TEMP: temp,
					GITHUB_OUTPUT: output,
					[RETRY_HANDOFF.env]: String(handOff),
				},
				"group",
				"1/1",
			);
		const red = (out: string, code = 1) => {
			write(root, "group-out.txt", out);
			write(root, "group-exit.txt", String(code));
		};
		const readOutput = () => {
			const got = readText(output);
			return got.state === "read" ? got.data : "";
		};
		beforeEach(() => {
			write(root, "group.js", groupRunner);
			temp = path.join(tmp, "runner-temp");
			fs.mkdirSync(temp, { recursive: true });
			output = path.join(tmp, "github-output");
			config({
				commands: { full_test: "node group.js", test: "node run.js" },
			});
		});
		const twoRed = " FAIL  red.check.js > it\n FAIL  a.check.js > it\n";

		it("hands a red naming files in the tree to the retry step, warning which, and passes", () => {
			red(`${twoRed} FAIL  gone.check.js > it\n`);
			const r = group(true);
			expect(r.status).toBe(0);
			expect(fs.readFileSync(list(), "utf8").trim().split("\n")).toEqual([
				"red.check.js",
				"a.check.js",
			]);
			expect(readOutput()).toBe(`${RETRY_HANDOFF.output}=true\n`);
			expect(r.stdout).toMatch(
				new RegExp(
					`^::warning title=${GROUP_STEP}::.*"${RETRY_STEP}": red\\.check\\.js, a\\.check\\.js$`,
					"m",
				),
			);
		});

		it.each([
			{
				where: "the mode is off",
				out: twoRed,
				code: 1,
				handOff: false,
				why: "lander-ci: node group.js failed\n",
			},
			{
				where: "the red names no file",
				out: "boom\n",
				code: 1,
				handOff: true,
				why: "named no failing file",
			},
			{
				where: "the group ends without a verdict",
				out: twoRed,
				code: SUITE_NOT_RUN_EXIT,
				handOff: true,
				why: "refused before the suite ran",
			},
		])(
			"fails, handing nothing, where $where",
			({ out, code, handOff, why }) => {
				red(out, code);
				const r = group(handOff);
				expect(r.status).toBe(1);
				expect(fs.existsSync(list())).toBe(false);
				expect(readOutput()).toBe("");
				expect(r.stderr).toContain(why);
			},
		);

		it("fails, handing nothing, where the files have no rerun plan", () => {
			config({ commands: { full_test: "node group.js" } });
			red(twoRed);
			const r = group(true);
			expect(r.status).toBe(1);
			expect(fs.existsSync(list())).toBe(false);
			expect(readOutput()).toBe("");
			expect(r.stderr).toContain("no test command is declared");
		});
	});

	describe("retry, the retry step's command (#7423)", () => {
		const listFile = () => path.join(tmp, "retry-list.txt");
		const retry = (files: string[] | null) => {
			if (files) fs.writeFileSync(listFile(), files.join("\n"));
			return lander("retry", listFile());
		};
		const parseLine = (out: string, prefix: string) =>
			out
				.split("\n")
				.find((l) => l.startsWith(prefix))
				?.slice(prefix.length)
				.trim();
		const parseVerdict = (out: string) => ({
			cleared: parseLine(out, CLEARED),
			still: parseLine(out, STILL_FAILING),
		});

		it("passes where the rerun clears every file, naming them cleared", () => {
			config({ commands: { test: "node run.js" } });
			const r = retry(["a.check.js"]);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				"re-running 1 failed file(s) once: a.check.js",
			);
			expect(parseVerdict(r.stdout)).toEqual({
				cleared: "a.check.js",
				still: "none",
			});
			expect(r.stdout.indexOf(CLEARED)).toBeLessThan(
				r.stdout.indexOf(STILL_FAILING),
			);
		});

		it("fails naming only the files that failed again, the rest cleared, their FAIL lines in its output", () => {
			config({ commands: { test: "node run.js" } });
			const r = retry(["a.check.js", "red.check.js"]);
			expect(r.status).toBe(1);
			expect(parseVerdict(r.stdout)).toEqual({
				cleared: "a.check.js",
				still: "red.check.js",
			});
			expect(parseFailingFiles(r.stdout)).toEqual(["red.check.js"]);
		});

		it("leaves every file failing where the rerun fails naming none", () => {
			config({ commands: { test: "node run.js --nameless" } });
			const r = retry(["a.check.js", "red.check.js"]);
			expect(r.status).toBe(1);
			expect(parseVerdict(r.stdout)).toEqual({
				cleared: "none",
				still: "a.check.js, red.check.js",
			});
		});

		it("reruns .py files through pytest where Python routes to test, the rest through commands.test", () => {
			const core = path.join(tmp, "core");
			write(
				core,
				"scripts/run-pytest.js",
				fakeRunner.replace('(shard ?? "whole")', '"pytest"'),
			);
			write(
				root,
				"docs/code-standards.md",
				buildRouteTable({ "**/test_*.py": "test" }),
			);
			config({
				commands: { test: "node run.js" },
			});
			write(root, "test_a.py", "");
			execGit(["init", "-q"], { cwd: root });
			execGit(["add", "-A"], { cwd: root });
			fs.writeFileSync(listFile(), "a.check.js\ntest_a.py\n");
			const r = landerWith({ WFC_SCRIPT_ROOT: core }, "retry", listFile());
			expect(r.status).toBe(0);
			expect(ran()).toEqual(["whole a.check.js", "pytest test_a.py"]);
		});

		it.each([
			["missing", null, "no retry list at"],
			["empty", [], "is empty"],
		])("fails where the list is %s, printing both lines", (_, files, why) => {
			config({ commands: { test: "node run.js" } });
			const r = retry(files);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(why);
			expect(parseVerdict(r.stdout)).toEqual({
				cleared: "none",
				still: "none",
			});
		});

		it("fails where the list has no rerun plan, naming every file still failing", () => {
			config();
			const r = retry(["a.check.js"]);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain("no test command is declared");
			expect(parseVerdict(r.stdout)).toEqual({
				cleared: "none",
				still: "a.check.js",
			});
		});
	});

	it("passes a repo declaring no suite, naming that nothing ran", () => {
		config();
		const r = lander("group", "1/1");
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("nothing to run here");
	});
});
