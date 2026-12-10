// @vitest-environment node
// full-sweep-only: #7305

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { lookup } from "./lib/pass-store.js";
import { readAudits } from "./lib/read-audit.js";
import { KEEP_ENV } from "./lib/row-measure.js";

const REPO_ROOT = path.dirname(__dirname);
const PROBES = {
	"scripts/probe-node.test.ts":
		'// @vitest-environment node\ntest("probe", () => {});\n',
	"scripts/probe-jsdom.test.ts": 'test("probe", () => {});\n',
};

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

const suiteCheckout = defineTemplate((dir) => {
	const listed = git(
		REPO_ROOT,
		"ls-files",
		"-co",
		"--exclude-standard",
		"-z",
		"--",
		"vitest.config.ts",
		"vitest.setup.ts",
		"scripts/vitest-temp-root.ts",
		"scripts/vitest-tree-watch.ts",
		"scripts/vitest-pass-reporter.ts",
		"scripts/vitest-inflight-reporter.ts",
		"scripts/lib/git-local-env.js",
		"scripts",
		"package.json",
		"tsconfig.json",
		"docs/test-read-edges.json",
		".gitignore",
		".claude/workflow-core.json",
	)
		.split("\0")
		.filter((f) => f && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(f));
	for (const f of new Set(listed)) {
		const from = path.join(REPO_ROOT, f);
		if (!fs.statSync(from, { throwIfNoEntry: false })?.isFile()) continue;
		fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
		fs.copyFileSync(from, path.join(dir, f));
	}
	for (const [probe, body] of Object.entries(PROBES))
		fs.writeFileSync(path.join(dir, probe), body);
	fs.symlinkSync(
		fs.realpathSync(path.join(REPO_ROOT, "node_modules")),
		path.join(dir, "node_modules"),
	);
	git(dir, "init", "-q", "-b", "main");
	git(dir, "add", "-A");
	git(
		dir,
		"-c",
		"user.email=t@example.com",
		"-c",
		"user.name=T",
		"-c",
		"core.hooksPath=/dev/null",
		"commit",
		"-q",
		"-m",
		"base",
	);
});

function suiteEnv(): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...process.env };
	for (const name of Object.keys(env))
		if (name.startsWith("WFC_") || name === "NODE_OPTIONS") delete env[name];
	env.PATH = (env.PATH ?? "")
		.split(path.delimiter)
		.filter((d) => path.basename(d) !== "host-git-guard")
		.join(path.delimiter);
	return env;
}

function runGreenSuite(dir: string, keep: string) {
	const r = keptSpawn("boundary").spawnSync(
		process.execPath,
		[
			path.join(dir, "node_modules/vitest/vitest.mjs"),
			"run",
			...Object.keys(PROBES),
		],
		{ cwd: dir, encoding: "utf8", env: { ...suiteEnv(), [KEEP_ENV]: keep } },
	);
	expect(r.status, r.stdout + r.stderr).toBe(0);
	const doubts = fs
		.readdirSync(keep)
		.flatMap((log) => [...readAudits(path.join(keep, log), dir)])
		.flatMap(([file, audit]) =>
			"doubt" in audit ? [`${file}: ${audit.doubt}`] : [],
		);
	return [...doubts, r.stdout + r.stderr].join("\n");
}

describe("a real suite run of files that read nothing, under its own setup files and globalSetup (#7305)", () => {
	let dir: string;
	let keep: string;

	beforeEach(() => {
		dir = suiteCheckout.instantiate(
			fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wfc-psr-"))),
		);
		keep = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-psr-keep-"));
	});

	afterEach(() => {
		for (const d of [dir, keep]) fs.rmSync(d, { recursive: true, force: true });
	});

	it("records a pass row per environment that the next run looks up as cached", () => {
		const diagnosis = runGreenSuite(dir, keep);
		const files = Object.keys(PROBES);
		expect(
			lookup(files, { root: dir, storeRoot: dir, rowless: false })
				.cached.map((c) => c.file)
				.sort(),
			diagnosis,
		).toEqual([...files].sort());
	});
});
