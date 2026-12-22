import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { defineTemplate } from "./git-fixture.ts";

export const BATCH0 = { kind: "batch", slot: 0 } as const;

export let tmp: string;
export let work: string;
let remote: string;

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const RUNNER = `const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
let red = false;
for (const f of process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(".").filter((n) => n.endsWith(".check.js"))) {
	try { execFileSync("node", [f], { stdio: "ignore" }); console.log(" ✓ " + f); }
	catch { red = true; console.log(" FAIL  " + f + " > it fails"); }
}
process.exit(red ? 1 : 0);
`;

export const write = (rel: string, text: string) => {
	fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
	fs.writeFileSync(path.join(work, rel), text);
};

export const config = (extra: object = {}) =>
	write(
		".claude/workflow-core.json",
		JSON.stringify({
			contract: 1,
			commands: { test: "node run.js" },
			...extra,
		}),
	);

export const commit = (message: string) => {
	git(work, "add", "-A");
	git(
		work,
		"-c",
		"user.email=t@t",
		"-c",
		"user.name=t",
		"commit",
		"-qm",
		message,
	);
	return git(work, "rev-parse", "HEAD");
};

export const recordingExec = () => {
	const installs: { bin: string; cwd: string; args: string[] }[] = [];
	return {
		installs,
		exec: (bin: string, args: string[], cwd: string) => {
			if (args[0] === "ci") {
				installs.push({ bin, cwd, args });
				fs.mkdirSync(path.join(cwd, "node_modules"), { recursive: true });
				return;
			}
			execFileSync(bin, args, { cwd, stdio: "ignore" });
		},
	};
};

export let passing: string;

const atRoot = (root: string) => {
	tmp = root;
	remote = path.join(tmp, "remote.git");
	work = path.join(tmp, "work");
};

const seeded = defineTemplate((dir) => {
	atRoot(dir);
	git(tmp, "init", "-q", "--bare", "-b", "main", remote);
	git(tmp, "clone", "-q", remote, work);
	write("run.js", RUNNER);
	write("a.check.js", "");
	write(".gitignore", ".claude/worktrees/\n.claude/tmp/\nnode_modules/\n");
	config();
	commit("passing");
});

export function localTesterSandbox() {
	beforeEach(() => {
		atRoot(
			seeded.instantiate(
				fs.mkdtempSync(path.join(os.tmpdir(), "local-tester-")),
			),
		);
		passing = git(work, "rev-parse", "HEAD");
	});

	afterEach(() => {
		fs.rmSync(tmp, { recursive: true, force: true });
	});
}
