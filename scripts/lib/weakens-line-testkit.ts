import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import { seenFrom } from "./core-path-testkit.ts";
import { defineTemplate, initGitRepo, mkScratchDir } from "./git-fixture.ts";
import { readRuleText } from "./rule-text.js";
import { shellQuote } from "./sh-quote.mts";

// code-edges loads: ../../docs/agents/rules/weakens-line.txt

const ROOT = path.join(__dirname, "..", "..");
const SCRIPT = path.join(__dirname, "..", "check-weakens-line.js");
const rule = () => seenFrom(dir, () => readRuleText("weakens-line"));

export let dir: string;
export let hooks: string;

export const write = (file: string, body: string) => {
	fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
	fs.writeFileSync(path.join(dir, file), body);
};

const ENV = Object.fromEntries(
	Object.entries(process.env).filter(([k]) => !/^WFC_[A-Z0-9_]+_OFF$/.test(k)),
);

const gitWith = (env: Record<string, string>, ...args: string[]) =>
	spawnSync("git", args, {
		cwd: dir,
		encoding: "utf8",
		env: { ...ENV, WFC_PLUGIN_ROOT: ROOT, ...env },
	});
export const git = (...args: string[]) => gitWith({}, ...args);

export const commit = (message: string, env: Record<string, string> = {}) => {
	git("add", "-A");
	const file = path.join(hooks, "..", `${path.basename(hooks)}-msg`);
	fs.writeFileSync(file, message);
	const r = gitWith(env, "commit", "-q", "-F", file);
	fs.rmSync(file, { force: true });
	return { status: r.status, out: r.stdout + r.stderr };
};

export const seed = () => {
	const r = commit("seed");
	expect(r.status, r.out).toBe(0);
};

export const expectRefused = (
	r: { status: number | null; out: string },
	...names: string[]
) => {
	expect(r.status).toBe(1);
	for (const name of names) expect(r.out).toContain(`Weakens: ${name}`);
	expect(r.out).toContain(rule());
};

export const CONFIG = ".claude/workflow-core.json";
export const config = (body: object) => `${JSON.stringify(body, null, "\t")}\n`;

export const workflow = (...steps: string[]) =>
	[
		"name: ci",
		"on: push",
		"jobs:",
		"  ci:",
		"    runs-on: ubuntu-latest",
		"    steps:",
		...steps,
		"",
	].join("\n");
export const step = (name: string, run: string) =>
	`      - name: ${name}\n        run: ${run}`;

export const LINT = step("Lint", "node scripts/check-foo.js");
export const SUITE = step("Suite", "npm run test -- --full=coverage");

const hookedRepo = defineTemplate((at) => {
	const atHooks = path.join(at, "hooks");
	fs.mkdirSync(atHooks);
	fs.writeFileSync(
		path.join(atHooks, "commit-msg"),
		`#!/bin/sh\nexec node ${shellQuote(SCRIPT)} "$1"\n`,
		{ mode: 0o755 },
	);
	initGitRepo(path.join(at, "repo"), atHooks);
});

let scratch: string;

export function weakensLineSandbox() {
	beforeEach(() => {
		scratch = hookedRepo.instantiate(mkScratchDir("weakens-line-"));
		dir = path.join(scratch, "repo");
		hooks = path.join(scratch, "hooks");
	});
	afterEach(() => {
		fs.rmSync(scratch, { recursive: true, force: true });
	});
}
