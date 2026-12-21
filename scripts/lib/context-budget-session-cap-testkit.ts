import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import { runInProcess } from "./run-in-process.js";
import { textModuleSource, writeTextModule } from "./tracker-text-fixture.ts";

export const SCRIPT = path.resolve(__dirname, "..", "check-context-budget.js");

export const SESSION_CAP = 34_000;

export const RULE_CAP = 4000;

const OVER_TARGET = SESSION_CAP + 1300;
export const STAGED_FRAGMENT = 3500;
export const OVER_N = Math.ceil(OVER_TARGET / (STAGED_FRAGMENT - 500));
export const OVER_EACH = Math.ceil(OVER_TARGET / OVER_N);
export const OVER_TOTAL = OVER_N * OVER_EACH;

export let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctxbudget-session-"));
	pool();
	injector();
	ruleCap(RULE_CAP);
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

export const write = (rel: string, body: string) => {
	const abs = path.join(dir, rel);
	fs.mkdirSync(path.dirname(abs), { recursive: true });
	fs.writeFileSync(abs, body);
	return abs;
};

function pool() {
	for (const rel of [
		"CLAUDE.md",
		"AGENTS.md",
		"docs/working-contract.md",
		".claude/output-styles/core-voice.md",
	])
		write(rel, "x\n");
}

function injector() {
	vi.stubEnv(
		"WFC_TRACKER_TEXT_FILE",
		writeTextModule(dir, textModuleSource("fixture.")),
	);
}

export const ruleCap = (bytes: number) => {
	vi.stubEnv(
		"WFC_CAP_FILE",
		write("scripts/lib/hook-limits.js", `const RULE_CAP = ${bytes};\n`),
	);
};

export const fragment = (id: string, bytes: number) =>
	write(`docs/agents/rules/${id}.txt`, "x".repeat(bytes));

export const guard = (name: string, ids: string[]) =>
	write(
		`scripts/${name}`,
		`module.exports = () => ({ injectRules: [${ids.map((id) => `"${id}"`).join(", ")}] });\n`,
	);

const buildWiringJson = (wiring: Record<string, string[]>) =>
	JSON.stringify({
		hooks: {
			PreToolUse: Object.entries(wiring).map(([matcher, guards]) => ({
				matcher,
				hooks: guards.map((g) => ({
					command: `"$CLAUDE_PROJECT_DIR"/scripts/${g}`,
				})),
			})),
		},
	});

export function settings(wiring: Record<string, string[]>, raw?: string) {
	write(".claude/settings.json", raw ?? buildWiringJson(wiring));
}

export function selfPlugin(wiring: Record<string, string[]>) {
	write("self-plugin/hooks/hooks.json", buildWiringJson(wiring));
}

export function group(matcher: string, n: number, bytes: number) {
	const names: string[] = [];
	for (let i = 0; i < n; i++) {
		fragment(`rule-${matcher.toLowerCase()}-${i}`, bytes);
		const name = `guard-${matcher.toLowerCase()}-${i}.js`;
		guard(name, [`rule-${matcher.toLowerCase()}-${i}`]);
		names.push(name);
	}
	return names;
}

export function run(...args: string[]) {
	const r = runInProcess(SCRIPT, ["--root", dir, ...args]);
	return { ...r, json: () => JSON.parse(r.stdout) };
}

export const readFindings = (tag: string) =>
	run("--json")
		.json()
		.findings.filter((f: { tag: string }) => f.tag === tag);

export const readSessionFindings = () => readFindings("OVER-SESSION");

export function git(...args: string[]) {
	const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
	if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
	return r.stdout;
}

export function gate(...args: string[]) {
	const r = keptSpawn("fd").spawnSync(
		"node",
		[SCRIPT, "--against", "HEAD", ...args],
		{
			cwd: dir,
			encoding: "utf8",
			env: {
				...process.env,
				CLAUDE_CONFIG_DIR: path.join(dir, "config"),
				CLAUDE_PROJECT_DIR: dir,
			},
		},
	);
	return { ...r, json: () => JSON.parse(r.stdout) };
}

const mainRepo = defineTemplate(identityRepoTemplate);

export function useMainRepo(): void {
	beforeEach(() => {
		mainRepo.instantiate(dir);
	});
}

export function baseline() {
	git("add", "-A");
	git("commit", "-q", "--no-verify", "-m", "baseline");
}

export function stageFragment(id: string, bytes: number) {
	fragment(id, bytes);
	git("add", "--", `docs/agents/rules/${id}.txt`);
}
