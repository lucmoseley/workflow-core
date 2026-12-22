import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import { installCommitMsgHook } from "./commit-msg-testkit.ts";
import { initGitRepo, mkScratchDir } from "./git-fixture.ts";

const ROOT = path.join(__dirname, "..", "..");
const RULE = fs
	.readFileSync(
		path.join(ROOT, "docs", "agents", "rules", "commit-message.txt"),
		"utf8",
	)
	.trimEnd();

let dir: string;
export let hooks: string;

export const git = (args: string[], env: NodeJS.ProcessEnv = {}) => {
	const r = spawnSync("git", args, {
		cwd: dir,
		encoding: "utf8",
		env: { ...process.env, CLAUDE_PROJECT_DIR: dir, ...env },
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

export const buildSubject = (n: number, fill = "x") =>
	`Add ${fill.repeat(n - 4)}`;

let change = 0;
export const stage = () => {
	change += 1;
	fs.writeFileSync(path.join(dir, "a.md"), `a ${change}\n`);
	git(["add", "a.md"]);
};

export const commitWithM = (message: string) => {
	stage();
	return git(["commit", "-q", "-m", message]);
};

export const expectRefused = (
	r: { status: number | null; out: string },
	s: string,
) => {
	expect(r.status).toBe(1);
	expect(r.out).toContain(
		`subject is ${[...s].length} characters, over the 72-character limit`,
	);
	expect(r.out).toContain(`Subject: ${s}`);
	expect(r.out).toContain(RULE);
};

beforeEach(() => {
	dir = mkScratchDir("commit-subject-");
	hooks = mkScratchDir("commit-subject-hooks-");
	initGitRepo(dir, hooks);
	installCommitMsgHook(hooks);
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
	fs.rmSync(hooks, { recursive: true, force: true });
});
