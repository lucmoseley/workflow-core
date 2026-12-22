import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { cutWorktree, defineTemplate } from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import { projectSlug } from "./project-slug.js";

export const PRICED_OPTIONS = "guard-priced-options.js";
export const UNPUSHED_COMMITS = "guard-unpushed-commits.js";

// code-edges loads: ../guard-priced-options.js
// code-edges loads: ../guard-unpushed-commits.js
const CORE = path.resolve(__dirname, "..", "..");
const HOOKS = JSON.parse(
	fs.readFileSync(path.resolve(__dirname, "..", "../hooks/hooks.json"), "utf8"),
);
const STOP_COMMANDS: string[] = HOOKS.hooks.Stop.flatMap(
	(group: { hooks: { command: string }[] }) =>
		group.hooks.map((h) => h.command),
);

export const RESULT = [
	"Built the change.",
	"",
	"waits on you: nothing",
	"",
	"result: committed a1b2c3d, queued for the lander on queue/q1, not on main — nothing waits on you",
].join("\n");

let base: string;
let root: string;
let wt: string;
let sid: string;

const g = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const template = defineTemplate((dir) => {
	const work = path.join(dir, "work");
	const origin = path.join(dir, "origin.git");
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
	execFileSync("git", ["init", "-q", "-b", "main", work]);
	g(work, "config", "user.email", "t@example.com");
	g(work, "config", "user.name", "T");
	g(work, "remote", "add", "origin", origin);
	g(work, "commit", "-q", "--allow-empty", "-m", "base");
	g(work, "push", "-q", "-u", "origin", "main");
	g(cutWorktree(work, "q1"), "commit", "-q", "--allow-empty", "-m", "mine");
});

beforeEach(() => {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "queued-job-")));
	template.instantiate(base);
	root = path.join(base, "work");
	wt = path.join(root, ".claude", "worktrees", "q1");
	sid = `queued-job-${Math.random().toString(36).slice(2)}`;
	const ledger = path.join(
		base,
		"config",
		"projects",
		projectSlug(root),
		"commits",
		`${sid}.txt`,
	);
	fs.mkdirSync(path.dirname(ledger), { recursive: true });
	fs.writeFileSync(ledger, `${g(wt, "rev-parse", "HEAD")}\n`);
});

afterEach(() => {
	fs.rmSync(base, { recursive: true, force: true });
});

export const queue = () => {
	g(wt, "push", "-q", "origin", "HEAD:refs/heads/queue/q1");
	g(wt, "fetch", "-q", "origin");
};

export function readBlockingHooks(message: string): string[] {
	const transcript = path.join(base, "transcript.jsonl");
	fs.writeFileSync(
		transcript,
		`${JSON.stringify({ type: "user", message: { content: "go" } })}\n`,
	);
	const env: NodeJS.ProcessEnv = {
		...process.env,
		CLAUDE_PLUGIN_ROOT: CORE,
		CLAUDE_CONFIG_DIR: path.join(base, "config"),
		CLAUDE_PROJECT_DIR: wt,
		CLAUDE_JOB_DIR: path.join(base, "job"),
		WFC_REPO_ROOT: root,
	};
	const stdin = JSON.stringify({
		session_id: sid,
		hook_event_name: "Stop",
		last_assistant_message: message,
		transcript_path: transcript,
		cwd: wt,
	});
	return STOP_COMMANDS.flatMap((command) => {
		const out = keptSpawn("boundary").spawnSync("sh", ["-c", command], {
			input: stdin,
			cwd: wt,
			env,
			encoding: "utf8",
		});
		const blocked =
			out.status === 2 || /"decision"\s*:\s*"block"/.test(out.stdout);
		return blocked ? [`${command}\n${out.stdout}${out.stderr}`] : [];
	});
}
