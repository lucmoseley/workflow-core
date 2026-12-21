import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, vi } from "vitest";
import { CI_WORKFLOW } from "./lib/ci-workflow.js";
import {
	type PluginFake,
	writeClaudePluginFake,
} from "./lib/claude-plugin-fake.ts";
import { skeletonPaths } from "./lib/core-owned-files.js";
import { defineTemplate, mkDirOutsideRepo } from "./lib/git-fixture.ts";
import { adopt } from "./lib/init-adopter-core.js";
import { resolveConfigDir } from "./lib/plugin-state.js";
import { gateTmpdir } from "./lib/precommit-gate-harness.js";
import { runInProcess } from "./lib/run-in-process.js";
import { withOnlyEnv } from "./lib/scoped-env-testkit.ts";
import { upgrade } from "./lib/upgrade-walk.js";

export const SKELETON_PATHS = skeletonPaths(
	(rel) => rel !== "package.json" && rel !== CI_WORKFLOW,
	{ isHeld: () => false },
);

export const CORE = path.resolve(__dirname, "..");
export const SCRIPT = path.join(__dirname, "init-adopter.js");

export const made: string[] = [];
afterAll(() => {
	for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
});

export function fakeClaude(fake: PluginFake) {
	const stub = fs.mkdtempSync(path.join(os.tmpdir(), "adopter-claude-"));
	made.push(stub);
	return writeClaudePluginFake(stub, fake);
}

export const configPath = (dir: string) =>
	path.join(dir, ".claude/workflow-core.json");
export const readConfig = (dir: string) =>
	JSON.parse(fs.readFileSync(configPath(dir), "utf8"));
export const readSettings = (dir: string) =>
	JSON.parse(fs.readFileSync(path.join(dir, ".claude/settings.json"), "utf8"));
export const write = (dir: string, rel: string, body: string) => {
	fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
	fs.writeFileSync(path.join(dir, rel), body);
};

// #2875
const emptyRepo = defineTemplate((dir) => {
	const env = { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(dir) };
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, env });
	git("init", "-q", "-b", "main", ".");
	git("config", "user.email", "fixture@example.invalid");
	git("config", "user.name", "Adopter Fixture");
});

export function repo() {
	return adopterFrom((dir) => emptyRepo.instantiate(dir));
}

function adopterFrom(fill: (dir: string) => void) {
	const dir = mkDirOutsideRepo("adopter-");
	made.push(dir);
	fill(dir);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf8" });
	return { dir, git };
}

// #4296
const initedTrees = new Map<string, string>();
export function initialised(founder = "A Founder") {
	let tree = initedTrees.get(founder);
	if (tree === undefined) {
		tree = repo().dir;
		expect(init(tree, "--founder", founder, "--no-tracker").status).toBe(0);
		initedTrees.set(founder, tree);
	}
	const built = tree;
	return adopterFrom((dir) => fs.cpSync(built, dir, { recursive: true }));
}

function runNodeInProcess(
	root: string,
	script: string,
	args: string[],
	{ quiet = false }: { quiet?: boolean } = {},
) {
	const r = runInProcess(script, args, {
		cwd: root,
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: root,
			CLAUDE_CONFIG_DIR: resolveConfigDir(undefined),
		},
	});
	if (r.status === 0) return r.stdout;
	const stderr = quiet ? null : r.stderr;
	throw Object.assign(
		new Error(
			`Command failed: ${process.execPath} ${[script, ...args].join(" ")}${stderr ? `\n${stderr}` : ""}`,
		),
		{ status: r.status, stdout: r.stdout, stderr },
	);
}

export function adoptWith(
	args: string[],
	{ cwd, env = process.env }: { cwd: string; env?: NodeJS.ProcessEnv },
) {
	let stdout = "";
	let stderr = "";
	const savedCwd = process.cwd();
	process.chdir(cwd);
	try {
		const status = withOnlyEnv(env, () =>
			adopt(args, {
				out: (text) => {
					stdout += text;
				},
				err: (text) => {
					stderr += text;
				},
				runNode: runNodeInProcess,
			}),
		);
		return { status, stdout, stderr };
	} finally {
		process.chdir(savedCwd);
	}
}

const fixtureArgs = (dir: string, args: string[]) => [
	"--root",
	dir,
	"--plugin-root",
	CORE,
	// #75
	"--no-plugin-install",
	...args,
];

export const buildEnvSkippingPypdfProbe = (): NodeJS.ProcessEnv => ({
	...process.env,
	WFC_PYTHON: "true",
});

// #5
export const init = (dir: string, ...args: string[]) =>
	initIn(buildEnvSkippingPypdfProbe(), dir, ...args);

export const initIn = (
	env: NodeJS.ProcessEnv,
	dir: string,
	...args: string[]
) => adoptWith(fixtureArgs(dir, args), { cwd: dir, env });

export const initProgram = (dir: string, ...args: string[]) =>
	initProgramIn(buildEnvSkippingPypdfProbe(), dir, ...args);

export const initProgramIn = (
	env: NodeJS.ProcessEnv,
	dir: string,
	...args: string[]
) => runInProcess(SCRIPT, fixtureArgs(dir, args), { cwd: dir, env });

export function commitThroughHooks(
	dir: string,
	message: string,
	paths = SKELETON_PATHS,
	env = process.env,
) {
	execFileSync("git", ["add", "-N", ...paths], { cwd: dir });
	return spawnSync("git", ["commit", "-m", message, "--", ...paths], {
		cwd: dir,
		encoding: "utf8",
		env: buildHookEnv(dir, env),
	});
}

// #1839 #2648 #3296 lucmoseley/mantahostels#1452
function buildHookEnv(dir: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const config = fs.mkdtempSync(path.join(os.tmpdir(), "adopter-config-"));
	made.push(config);
	const { WFC_MODULES: _suite, ...own } = env;
	return {
		WORKFLOW_CORE_DIR: CORE,
		...own,
		CLAUDE_PROJECT_DIR: dir,
		CLAUDE_CONFIG_DIR: config,
		TMPDIR: gateTmpdir(dir),
	};
}

export function rangeRunThroughHook(
	dir: string,
	paths: string[],
	env = process.env,
) {
	execFileSync("git", ["add", "-A", "--", ...paths], { cwd: dir });
	return spawnSync("sh", [".husky/pre-commit", "--gates=range"], {
		cwd: dir,
		encoding: "utf8",
		env: buildHookEnv(dir, env),
	});
}

export function upgradeAfterInit(
	dir: string,
	labels?: Parameters<typeof upgrade>[0]["labels"],
) {
	const lines: string[] = [];
	vi.stubEnv("WFC_MODULES", undefined);
	try {
		upgrade({ root: dir, pluginRoot: CORE, out: (l) => lines.push(l), labels });
	} finally {
		vi.unstubAllEnvs();
	}
	return lines;
}

// #224
export const HAS_GITLEAKS = (() => {
	try {
		execFileSync(process.env.WFC_GITLEAKS || "gitleaks", ["version"], {
			stdio: "ignore",
		});
		return true;
	} catch {
		return false;
	}
})();

// guess: an init and a commit through every gate, #4296
export const COMMIT_BUDGET_MS = 180_000;
