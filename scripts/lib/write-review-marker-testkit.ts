import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { defineTemplate } from "./git-fixture.ts";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.resolve(__dirname, "../write-review-marker.js");
const COMMIT_PATHS = path.resolve(__dirname, "../commit-paths.js");
export const SID = "abcdef12-3456-7890-abcd-ef1234567890";

export let repo = "";

export const git = (...args: string[]) =>
	execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
		cwd: repo,
		encoding: "utf8",
		stdio: "pipe",
	}).trim();

const template = defineTemplate((dir) => {
	execFileSync("git", ["init", "-q"], { cwd: dir });
	fs.writeFileSync(path.join(dir, "a.js"), "one\n");
	execFileSync("git", ["add", "-A"], { cwd: dir });
	execFileSync(
		"git",
		["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "seed"],
		{ cwd: dir },
	);
});

beforeEach(() => {
	repo = fs.mkdtempSync(path.join(os.tmpdir(), "review-marker-"));
	template.instantiate(repo);
	claudeEnv = {};
});

afterEach(() => {
	fs.rmSync(repo, { recursive: true, force: true });
});

export const env = { ...process.env, CLAUDE_PROJECT_DIR: "" };
let claudeEnv: NodeJS.ProcessEnv = {};
export const setClaudeEnv = (to: NodeJS.ProcessEnv) => {
	claudeEnv = to;
};
export const run = (args: string[], sid = SID, cwd = repo) =>
	runInProcess(SCRIPT, args, {
		cwd,
		env: {
			...env,
			...claudeEnv,
			CLAUDE_PROJECT_DIR: repo,
			CLAUDE_CODE_SESSION_ID: sid,
			WFC_REFILL_DIR: path.join(repo, ".claude", "refill"),
		},
	});

export const marker = () =>
	path.join(repo, ".claude", "tmp", "markers", `.codereview-pass-${SID}`);
export const readMarkerText = () => fs.readFileSync(marker(), "utf8");

export const readTree = (args: string[], cwd = repo) => {
	const r = runInProcess(COMMIT_PATHS, ["--tree", ...args], {
		cwd,
		env: {
			...env,
			CLAUDE_PROJECT_DIR: repo,
			CLAUDE_CONFIG_DIR: path.join(repo, ".claude-config"),
		},
	});
	if (r.status !== 0)
		throw new Error(`commit-paths.js exited ${r.status}: ${r.stderr}`);
	return r.stdout.trim();
};

export const artefact = (
	axis: "standards" | "spec" | "reach" | "focus" | "attack",
	text = "- no findings\n",
	root = repo,
	sid8 = "abcdef12",
) => {
	fs.mkdirSync(path.join(root, ".claude", "tmp"), { recursive: true });
	fs.writeFileSync(
		path.join(root, ".claude", "tmp", `review-${axis}-${sid8}.md`),
		text,
	);
};
