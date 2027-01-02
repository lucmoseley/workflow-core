import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, vi } from "vitest";
import { queueLanderFiles } from "./lander-files.js";
import {
	commit,
	git,
	installStubTracker,
	landerSandbox,
	levelStub,
	tmp,
	work,
} from "./lander-testkit.ts";
import { noop } from "./noop.js";
import { runQueueLander } from "./queue-lander.js";
import { buildLanderDeps } from "./queue-lander-deps.js";
import { admitted } from "./suite-slot-fake.ts";

// code-edges loads: ./queue-lander.js
// code-edges loads: ./queue-lander-deps.js
// code-edges loads: ./lander-files.js
// code-edges loads: ./queue-log.js

const stubTracker = installStubTracker();

landerSandbox();

const ROOT = path.resolve(__dirname, "../..");

const RUNNER = `const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
let red = false;
for (const f of process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(".").filter((n) => n.endsWith(".check.js"))) {
	if (!fs.existsSync(f)) continue;
	try { execFileSync("node", [f], { stdio: "ignore" }); console.log(" ✓ " + f); }
	catch { red = true; console.log(" FAIL  " + f + " > it fails"); }
}
process.exit(red ? 1 : 0);
`;

export const write = (rel: string, text: string) => {
	fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
	fs.writeFileSync(path.join(work, rel), text);
};

const pushEnv = () => {
	const env: NodeJS.ProcessEnv = { ...process.env, WFC_PLUGIN_ROOT: ROOT };
	delete env.WFC_MODULES;
	delete env.CLAUDE_PROJECT_DIR;
	return env;
};

export const push = (refspec: string, flags: string[] = []) =>
	spawnSync("git", ["push", ...flags, "origin", refspec], {
		cwd: work,
		env: pushEnv(),
		encoding: "utf8",
	});

export const adopt = (modules: string[]) => {
	vi.stubEnv("WFC_MODULES", undefined);
	write(
		".claude/workflow-core.json",
		JSON.stringify({
			contract: 1,
			modules,
			tracker: "o/here",
			commands: { test: "node run.js" },
		}),
	);
	write("run.js", RUNNER);
	write(".gitignore", ".claude/worktrees/\n.claude/tmp/\nnode_modules/\n");
	const sha = commit("adopter");
	git(work, "push", "-q", "origin", "HEAD:main");
	const hooks = path.join(tmp, "hooks");
	fs.mkdirSync(hooks, { recursive: true });
	fs.writeFileSync(
		path.join(hooks, "pre-push"),
		`#!/bin/sh\nexec sh ${JSON.stringify(path.join(ROOT, ".husky", "pre-push"))} "$@"\n`,
	);
	fs.chmodSync(path.join(hooks, "pre-push"), 0o755);
	git(work, "config", "core.hooksPath", hooks);
	return sha;
};

export const pushQueue = (
	name: string,
	from: string,
	check: string,
	flags: string[] = [],
) => {
	git(work, "checkout", "-q", "--detach", from);
	write(`${name}.check.js`, check);
	const sha = commit(name);
	const pushed = push(`${sha}:refs/heads/queue/${name}`, flags);
	expect(pushed.status, pushed.stderr).toBe(0);
	return sha;
};

export const runAdopterLander = async () => {
	const { gh, readStore } = stubTracker();
	vi.stubEnv("WFC_GH", gh.env.WFC_GH);
	vi.stubEnv("WFC_LEVEL_MAIN_SCRIPT", levelStub());
	vi.stubEnv("CLAUDE_PROJECT_DIR", work);
	const slot = admitted();
	await runQueueLander(buildLanderDeps(work, { admit: slot.admit, say: noop }));
	return { files: queueLanderFiles(work), slot, readStore };
};
