import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { dataOrThrow, readText } from "./file-read.js";
import { defineTemplate } from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import { runInProcess } from "./run-in-process.js";

export const LIB = path.resolve(__dirname, "check.js");
export const REPO = path.resolve(__dirname, "..", "..");

export let dir: string;

export const configureIdentity = (root: string) => {
	execFileSync("git", ["init", "-q", "."], { cwd: root });
	execFileSync("git", ["config", "user.email", "t@t"], { cwd: root });
	execFileSync("git", ["config", "user.name", "t"], { cwd: root });
};

export const identityRepo = defineTemplate({
	configured: configureIdentity,
	seeded: (root) => {
		configureIdentity(root);
		execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "seed"], {
			cwd: root,
		});
	},
});

export const registerScratchDir = () => {
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-lib-test-"));
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});
};

export const buildChecker = (
	body: string,
	spec = "",
	kind: "sync" | "async" = "sync",
) => {
	const file = path.join(dir, "fixture-check.js");
	const head =
		kind === "async" ? "async run(ctx) { await later();" : "run(ctx) {";
	fs.writeFileSync(
		file,
		`const { runCheck } = require(${JSON.stringify(LIB)});
const later = () => new Promise((resolve) => setImmediate(resolve));
runCheck({
  name: "fixture",
  usage: "node fixture-check.js [--warn] [--json]",
  ${spec}
  ${head} ${body} },
});
`,
	);
	return file;
};

export const run = (
	file: string,
	args: string[] = [],
	env: Record<string, string> = {},
) => {
	const r = runInProcess(file, args, {
		cwd: dir,
		env: { ...process.env, GITHUB_ACTIONS: "", ...env },
	});
	return {
		status: r.status,
		stdout: r.stdout,
		stderr: r.stderr,
		out: `${r.stdout}${r.stderr}`,
	};
};

export const AGAINST_SPEC = `against: { profile: "guard-test-isolation", materialise: "tree" },`;

export const buildRootLogPath = () => path.join(dir, "roots.log");

export const buildGitRepo = (prefix: string) => {
	const root = identityRepo.instantiate(
		fs.mkdtempSync(path.join(dir, prefix)),
		"configured",
	);
	const git = (...args: string[]) =>
		spawnSync("git", args, { cwd: root, encoding: "utf8" });
	return { root, git };
};

export const buildFaultsRepo = (head: string) => {
	const { root, git } = buildGitRepo("repo-");
	fs.writeFileSync(
		path.join(root, "fixture-check.js"),
		`const fs = require("node:fs");
const p = require("node:path");
const { runCheck } = require(${JSON.stringify(LIB)});
runCheck({
  name: "fixture",
  usage: "node fixture-check.js [--against <rev>]",
  valueFlags: ["--root"],
  against: { profile: "guard-test-isolation", materialise: "tree" },
  run(ctx) {
    const root = ctx.value("--root", process.cwd());
    fs.appendFileSync(${JSON.stringify(buildRootLogPath())}, root + "\\n");
    ctx.say("THE-CHECKER'S-OWN-REPORT");
    if (fs.existsSync(p.join(root, "broken.txt"))) ctx.broken("apparatus gone.");
    let text = "";
    try { text = fs.readFileSync(p.join(root, "faults.txt"), "utf8"); } catch {}
    for (const line of text.split("\\n").filter(Boolean))
      ctx.fail("F", line, { file: line });
    return { noun: "faults" };
  },
});
`,
	);
	fs.writeFileSync(path.join(root, "faults.txt"), head);
	git("add", "--", "faults.txt");
	git("commit", "-qm", "seed");
	return { root, git };
};

export const gate = (
	head: string,
	staged: string,
	{
		worktree,
		args = ["--against", "HEAD"],
		env = {},
	}: {
		worktree?: string;
		args?: string[];
		env?: Record<string, string>;
	} = {},
) => {
	fs.rmSync(buildRootLogPath(), { force: true });
	const { root, git } = buildFaultsRepo(head);
	if (staged !== undefined) {
		fs.writeFileSync(path.join(root, "faults.txt"), staged);
		git("add", "--", "faults.txt");
	}
	if (worktree !== undefined)
		fs.writeFileSync(path.join(root, "faults.txt"), worktree);
	const r = keptSpawn("fd").spawnSync(
		"node",
		[path.join(root, "fixture-check.js"), ...args],
		{
			cwd: root,
			encoding: "utf8",
			env: { ...process.env, GITHUB_ACTIONS: "", ...env },
		},
	);
	return {
		root,
		git,
		status: r.status ?? -1,
		stdout: r.stdout ?? "",
		out: `${r.stdout ?? ""}${r.stderr ?? ""}`,
		roots: dataOrThrow(readText(buildRootLogPath()))?.trim().split("\n") ?? [],
	};
};
