import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { getPoolFiles } from "./always-loaded-pool.js";
import { SHED_REGISTERS } from "./context-budget-pathspecs.js";
import { liveCaps } from "./context-budget-testkit.ts";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import { runInProcess } from "./run-in-process.js";
import {
	TEXT_MODULE,
	textModuleSource,
	writeTextModule,
} from "./tracker-text-fixture.ts";

export const SCRIPT = path.resolve(__dirname, "..", "check-context-budget.js");
export const { pool: CAP, injection: INJECTION_CAP } = liveCaps();

export let dir: string;

export const rulesFallbackDirs: string[] = [];

function poolMember(pick: (rel: string) => boolean, missing: string): string {
	const p = getPoolFiles().find(pick);
	if (!p)
		throw new Error(
			`this suite's alwaysLoaded pool has ${missing} — check vitest.setup.ts's WFC_ALWAYS_LOADED default`,
		);
	return p;
}

export const VOICE_PATH: string = poolMember(
	(f) => f === process.env.WFC_OUTPUT_STYLE,
	"no member matching WFC_OUTPUT_STYLE",
);

export const SPARE_PATH: string = poolMember(
	(f) => f !== "CLAUDE.md" && f !== VOICE_PATH,
	"no member beyond CLAUDE.md and the style to spare",
);

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctxbudget-"));
	vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(dir, "config"));
	fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
	fs.mkdirSync(path.join(dir, ".claude", "skills"), { recursive: true });
	fs.mkdirSync(path.join(dir, ".claude", "commands"), { recursive: true });
	vi.stubEnv("WFC_TRACKER_TEXT_FILE", path.join(dir, TEXT_MODULE));
	const emptyFallback = fs.mkdtempSync(
		path.join(os.tmpdir(), "ctxbudget-fallback-"),
	);
	rulesFallbackDirs.push(emptyFallback);
	vi.stubEnv("WFC_RULES_FALLBACK_DIR", emptyFallback);
	injector(INJECTION_CAP - 1);
});

export function injector(bytes: number, extra = "") {
	writeTextModule(dir, textModuleSource("x".repeat(bytes), extra));
}

export function agent(name: string, description: string, body = "") {
	fs.mkdirSync(path.join(dir, ".claude", "agents"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, ".claude", "agents", `${name}.md`),
		`---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`,
	);
}

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
	for (const d of rulesFallbackDirs.splice(0))
		fs.rmSync(d, { recursive: true, force: true });
});

export function buildPoolText(rel: string, bytes: number) {
	const head = rel === "CLAUDE.md" ? `@${VOICE_PATH}\n` : "";
	return head + "x".repeat(bytes - head.length);
}

export function pool(bytes: number) {
	const voice = Math.floor(bytes / 5);
	const rest = bytes - 2 * voice;
	const members = getPoolFiles().filter((f) => f !== VOICE_PATH);
	const each = Math.floor(rest / members.length);
	const last = members.length - 1;
	for (const [i, rel] of [...members, VOICE_PATH].entries()) {
		let size = each;
		if (i > last) size = voice;
		else if (i === last) size = rest - each * last;
		fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
		fs.writeFileSync(path.join(dir, rel), buildPoolText(rel, size));
	}
	vi.stubEnv("WFC_OUTPUT_STYLE", VOICE_PATH);
}

export function shedRegister() {
	for (const rel of Object.values(SHED_REGISTERS)) {
		fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
		fs.writeFileSync(path.join(dir, rel), "# register\n");
	}
}

export function skill(
	name: string,
	description: string,
	vendored = false,
	disabled = false,
) {
	const flag = disabled ? "disable-model-invocation: true\n" : "";
	const body = `---\nname: ${name}\ndescription: ${description}\n${flag}---\n\n# ${name}\n`;
	if (vendored) {
		const src = path.join(dir, ".agents", "skills", name);
		fs.mkdirSync(src, { recursive: true });
		fs.writeFileSync(path.join(src, "SKILL.md"), body);
		fs.symlinkSync(
			path.join("..", "..", ".agents", "skills", name),
			path.join(dir, ".claude", "skills", name),
		);
		return;
	}
	const at = path.join(dir, ".claude", "skills", name);
	fs.mkdirSync(at, { recursive: true });
	fs.writeFileSync(path.join(at, "SKILL.md"), body);
}

export function run(...args: string[]) {
	const r = runInProcess(SCRIPT, ["--root", dir, ...args]);
	return { ...r, json: () => JSON.parse(r.stdout) };
}

export function gate(...args: string[]) {
	const r = keptSpawn("fd").spawnSync(
		"node",
		[SCRIPT, "--against", "HEAD", ...args],
		{
			cwd: dir,
			encoding: "utf8",
		},
	);
	return { ...r, json: () => JSON.parse(r.stdout) };
}

export function git(...args: string[]) {
	const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
	if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
	return r.stdout;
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

export function stage(rel: string, bytes: number) {
	fs.writeFileSync(path.join(dir, rel), buildPoolText(rel, bytes));
	git("add", "--", rel);
}

export function stageInjector(bytes: number) {
	injector(bytes);
	git("add", "--", TEXT_MODULE);
}

export function totalIn(line: string) {
	const m = line.match(/ (\d+) B,/);
	if (!m) throw new Error(`no byte total in ${JSON.stringify(line)}`);
	return Number(m[1]);
}
