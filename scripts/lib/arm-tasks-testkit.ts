import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { runInProcess } from "./run-in-process.js";

export const ROOT = path.resolve(__dirname, "..", "..");
const CLI = path.join(ROOT, "scripts", "arm-tasks.js");
export const NODE_MODULES = path.join(ROOT, "node_modules");

export let tmp: string;
beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "arm-tasks-"));
});
afterEach(() => {
	fs.rmSync(tmp, { recursive: true, force: true });
});

export const run = (args: string[], env: NodeJS.ProcessEnv = {}) => {
	const r = runInProcess(CLI, args, {
		cwd: ROOT,
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: ROOT,
			CLAUDE_CONFIG_DIR: path.join(tmp, "claude-config"),
			...env,
		},
	});
	return { out: r.stdout, err: r.stderr, code: r.status };
};
