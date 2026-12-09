// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initGitRepo, mainWorktreeOf } from "./scripts/lib/git-fixture.ts";
import { readGitLocalEnvVars } from "./scripts/lib/git-local-env.js";
import { readAudits } from "./scripts/lib/read-audit.js";

const readStartedEnv = (name: string) =>
	fs
		.readFileSync("/proc/self/environ", "utf8")
		.split("\0")
		.find((entry) => entry.startsWith(`${name}=`))
		?.slice(name.length + 1);

describe("the Claude config dir a test case sees", () => {
	it.runIf(fs.existsSync("/proc/self/environ"))(
		"is not the one the runner was started with",
		() => {
			expect(process.env.CLAUDE_CONFIG_DIR).not.toBe(
				readStartedEnv("CLAUDE_CONFIG_DIR"),
			);
		},
	);

	it("is a directory under the OS temp dir", () => {
		const dir = process.env.CLAUDE_CONFIG_DIR ?? "";
		expect(dir.startsWith(os.tmpdir() + path.sep)).toBe(true);
		expect(fs.statSync(dir).isDirectory()).toBe(true);
	});
});

const REPO_ROOT = path.dirname(fileURLToPath(import.meta.url));

const runNestedVitest = (
	dir: string,
	env: NodeJS.ProcessEnv,
	outFile: string,
	withSetup: boolean,
	globalSetup: string[] = [],
): unknown => {
	const out = fs.mkdtempSync(path.join(dir, "out-"));
	const config = path.join(dir, "probe.config.mts");
	fs.writeFileSync(
		config,
		`export default ${JSON.stringify({
			test: {
				root: dir,
				include: ["probe.test.ts"],
				globals: true,
				environment: "node",
				setupFiles: withSetup ? [path.join(REPO_ROOT, "vitest.setup.ts")] : [],
				globalSetup,
			},
		})};\n`,
	);
	const r = spawnSync(
		process.execPath,
		[
			path.join(REPO_ROOT, "node_modules/vitest/vitest.mjs"),
			"run",
			"--config",
			config,
		],
		{ cwd: dir, encoding: "utf8", env: { ...env, PROBE_OUT: out } },
	);
	expect(r.status, r.stdout + r.stderr).toBe(0);
	return JSON.parse(fs.readFileSync(path.join(out, outFile), "utf8"));
};

const GIT_LOCALS = readGitLocalEnvVars();

describe("a run started under a worktree's exported git variables (#1677)", () => {
	let dir: string;
	let gitDir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-git-env-"));
		const git = (...args: string[]) =>
			execFileSync("git", args, { cwd: dir, stdio: "pipe" });
		const hooks = path.join(dir, "no-hooks");
		fs.mkdirSync(hooks);
		initGitRepo(path.join(dir, "scratch"), hooks);
		git("-C", "scratch", "worktree", "add", "-q", "--detach", "../wt");
		gitDir = path.join(dir, "scratch", ".git", "worktrees", "wt");
		fs.writeFileSync(
			path.join(dir, "probe.test.ts"),
			`import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
test("probe", () => {
	const out = process.env.PROBE_OUT as string;
	const fresh = path.join(out, "fresh");
	execFileSync("git", ["init", "-q", fresh]);
	execFileSync("git", ["config", "user.email", "t@t"], { cwd: fresh });
	const seen = Object.fromEntries(
		Object.entries(process.env).filter(([k]) => k.startsWith("GIT_")),
	);
	fs.writeFileSync(path.join(out, "env.json"), JSON.stringify(seen));
});
`,
		);
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	const runProbe = (leaked: Record<string, string>, withSetup = true) =>
		runNestedVitest(
			dir,
			{ ...process.env, ...leaked },
			"env.json",
			withSetup,
		) as Record<string, string>;
	const readCoreBare = () =>
		execFileSync(
			"git",
			["-C", path.join(dir, "scratch"), "config", "core.bare"],
			{ encoding: "utf8" },
		).trim();

	it("marks the worktree's main repo bare without the setup file: the control", () => {
		runProbe({ GIT_DIR: gitDir }, false);
		expect(readCoreBare()).toBe("true");
	});

	it("leaves the worktree's main repo non-bare when a fixture runs a plain git init", () => {
		runProbe({ GIT_DIR: gitDir });
		expect(readCoreBare()).toBe("false");
	});

	it("writes a fixture's identity into the file GIT_CONFIG names without the setup file: the control", () => {
		const sentinel = path.join(dir, "sentinel.gitconfig");
		fs.writeFileSync(sentinel, "");
		runProbe({ GIT_CONFIG: sentinel }, false);
		expect(fs.readFileSync(sentinel, "utf8")).toContain("t@t");
	});

	it("leaves the file GIT_CONFIG names unchanged when a fixture sets its identity (#6011)", () => {
		const sentinel = path.join(dir, "sentinel.gitconfig");
		fs.writeFileSync(sentinel, "");
		runProbe({ GIT_CONFIG: sentinel });
		expect(fs.readFileSync(sentinel, "utf8")).toBe("");
	});

	it("hands the worker none of the variables git rev-parse --local-env-vars names, but the suite's own config count", () => {
		const scratch = path.join(dir, "scratch", ".git");
		const leaked: Record<string, string> = {
			GIT_DIR: gitDir,
			GIT_WORK_TREE: path.join(dir, "wt"),
			GIT_INDEX_FILE: path.join(gitDir, "index"),
			GIT_COMMON_DIR: scratch,
			GIT_OBJECT_DIRECTORY: path.join(scratch, "objects"),
			GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(scratch, "objects"),
			GIT_PREFIX: "sub/",
			GIT_CONFIG: path.join(dir, "leaked.gitconfig"),
			GIT_CONFIG_PARAMETERS: "'probe.leak'='1'",
			GIT_CONFIG_COUNT: "1",
			GIT_CONFIG_KEY_0: "probe.leak",
			GIT_CONFIG_VALUE_0: "1",
			GIT_IMPLICIT_WORK_TREE: "0",
			GIT_GRAFT_FILE: path.join(dir, "leaked-grafts"),
			GIT_NO_REPLACE_OBJECTS: "1",
			GIT_REPLACE_REF_BASE: "refs/leaked/",
			GIT_SHALLOW_FILE: path.join(dir, "leaked-shallow"),
		};
		for (const name of GIT_LOCALS) leaked[name] ??= "leaked";
		const seen = runProbe(leaked);
		expect(
			GIT_LOCALS.filter((name) => name !== "GIT_CONFIG_COUNT" && name in seen),
		).toEqual([]);
		expect(seen.GIT_CONFIG_COUNT).toBe("2");
	});
});

describe("the host a test that drops its pin reads (#3334)", () => {
	const hostRootModule = path.join(REPO_ROOT, "scripts/lib/host-root.js");
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-host-env-"));
		fs.writeFileSync(
			path.join(dir, "probe.test.ts"),
			`import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { hostRoot, worktreeRoot } from ${JSON.stringify(hostRootModule)};
test("probe", () => {
	const from = ${JSON.stringify(REPO_ROOT)};
	const host = hostRoot(from);
	const spawned = execFileSync(
		process.execPath,
		["-e", ${JSON.stringify(`process.stdout.write(require(${JSON.stringify(hostRootModule)}).hostRoot())`)}],
		{ cwd: from, encoding: "utf8" },
	);
	fs.writeFileSync(
		path.join(process.env.PROBE_OUT as string, "host.json"),
		JSON.stringify({
			host,
			worktree: worktreeRoot(from),
			spawned,
			entries: fs.readdirSync(host),
		}),
	);
});
`,
		);
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	const readHost = (projectDir: string | undefined, withSetup = true) => {
		const env: NodeJS.ProcessEnv = { ...process.env };
		if (projectDir === undefined) delete env.CLAUDE_PROJECT_DIR;
		else env.CLAUDE_PROJECT_DIR = projectDir;
		return runNestedVitest(dir, env, "host.json", withSetup) as {
			host: string;
			worktree: string;
			spawned: string;
			entries: string[];
		};
	};

	it("reads the main checkout owning this one with the variable unset and no setup file: the control", () => {
		expect(readHost(undefined, false).host).toBe(mainWorktreeOf(REPO_ROOT));
	});

	it.each([
		["set to a session's live checkout", REPO_ROOT],
		["unset, as in CI", undefined],
	])("is an empty temp dir when the run starts with it %s", (_, projectDir) => {
		const seen = readHost(projectDir);
		expect(seen.host.startsWith(fs.realpathSync(os.tmpdir()) + path.sep)).toBe(
			true,
		);
		expect(seen.entries).toEqual([]);
		expect(seen.worktree).toBe(seen.host);
		expect(seen.spawned).toBe(seen.host);
	});
});

describe("the session id a test started from a session sees (#6712)", () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-session-env-"));
		fs.writeFileSync(
			path.join(dir, "probe.test.ts"),
			`import fs from "node:fs";
import path from "node:path";
test("probe", () => {
	fs.writeFileSync(
		path.join(process.env.PROBE_OUT as string, "sid.json"),
		JSON.stringify({ sid: process.env.CLAUDE_CODE_SESSION_ID ?? null }),
	);
});
`,
		);
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	it("is none, as in CI, where the run starts with one", () => {
		const seen = runNestedVitest(
			dir,
			{ ...process.env, CLAUDE_CODE_SESSION_ID: "sess-6712" },
			"sid.json",
			true,
		);
		expect(seen).toEqual({ sid: null });
	});
});

describe("the setup file's own git call under the read audit (#4932)", () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-audit-env-"));
		fs.writeFileSync(
			path.join(dir, "probe.test.ts"),
			'test("probe", () => {});\n',
		);
		fs.writeFileSync(
			path.join(dir, "arm.cjs"),
			`const fs = require("node:fs");
const path = require("node:path");
const { install } = require(${JSON.stringify(path.join(REPO_ROOT, "scripts/lib/read-audit.js"))});
module.exports = () => {
	const log = install(${JSON.stringify(REPO_ROOT)});
	fs.writeFileSync(path.join(process.env.PROBE_OUT, "log.json"), JSON.stringify(log));
};
`,
		);
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	it("leaves a test file that reads nothing with reads, not a doubt", () => {
		const env: NodeJS.ProcessEnv = { ...process.env };
		for (const name of [
			"WFC_READ_AUDIT",
			"WFC_READ_AUDIT_OWNER",
			"NODE_OPTIONS",
		])
			delete env[name];
		env.PATH = (env.PATH ?? "")
			.split(path.delimiter)
			.filter((d) => path.basename(d) !== "host-git-guard")
			.join(path.delimiter);
		const log = runNestedVitest(dir, env, "log.json", true, [
			path.join(dir, "arm.cjs"),
		]) as string;
		try {
			const audits = [...readAudits(log, REPO_ROOT).values()];
			expect(audits).toHaveLength(1);
			expect(audits[0]).not.toHaveProperty("doubt");
		} finally {
			fs.rmSync(log, { recursive: true, force: true });
		}
	});
});
