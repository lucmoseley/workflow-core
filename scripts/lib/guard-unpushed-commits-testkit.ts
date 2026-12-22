import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { defineTemplate } from "./git-fixture.ts";
import { projectSlug } from "./project-slug.js";
import { readStopGuardBlock } from "./stop-guard-testkit.ts";

// code-edges loads: ./landing-refs.js
// code-edges loads: ./project-slug.js
// code-edges loads: ./script-path.js
export const GUARD = path.join(__dirname, "..", "guard-unpushed-commits.js");

export let root: string;
export let sid: string;

export const config = () => path.join(root, ".claude-home");

export function git(...args: string[]): string {
	return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

const pushedRepo = defineTemplate((base) => {
	const dir = path.join(base, "work");
	const origin = path.join(base, "origin.git");
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
	execFileSync("git", ["init", "-q", "-b", "main", dir]);
	const fixtureGit = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, stdio: "ignore" });
	fixtureGit("config", "user.email", "t@example.com");
	fixtureGit("config", "user.name", "T");
	fixtureGit("remote", "add", "origin", origin);
	fixtureGit("commit", "-q", "--allow-empty", "-m", "base");
	fixtureGit("push", "-q", "-u", "origin", "main");
});

function makeRepo(): string {
	const base = pushedRepo.instantiate(
		fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "unpushed-"))),
	);
	return path.join(base, "work");
}

export function commit(subject: string): string {
	git("commit", "-q", "--allow-empty", "-m", subject);
	return git("rev-parse", "HEAD");
}

export function ledgerFile(): string {
	return path.join(
		config(),
		"projects",
		projectSlug(root),
		"commits",
		`${sid}.txt`,
	);
}

export function ledger(shas: string[]) {
	fs.mkdirSync(path.dirname(ledgerFile()), { recursive: true });
	fs.writeFileSync(ledgerFile(), shas.map((s) => `${s}\n`).join(""));
}

export function run(
	message = "result: done.",
	transcript?: string,
	dir = root,
	env: NodeJS.ProcessEnv = {},
) {
	return readStopGuardBlock(GUARD, {
		dir,
		sid,
		config: config(),
		message,
		transcript,
		env,
	});
}

beforeEach(() => {
	root = makeRepo();
	sid = `test-session-${Math.random().toString(36).slice(2)}`;
});

afterEach(() => {
	fs.rmSync(path.dirname(root), { recursive: true, force: true });
});
