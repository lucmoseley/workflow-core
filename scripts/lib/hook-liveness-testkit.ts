import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import { projectSlug } from "./project-slug.js";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.join(__dirname, "..", "check-hook-liveness.js");

export let dir: string;

export let second: string;

export let repo: string;

beforeEach(() => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "check-hook-liveness-"));
	dir = path.join(root, "one");
	second = path.join(root, "two");
	repo = path.join(root, "repo");
	for (const d of [dir, second, repo]) fs.mkdirSync(d, { recursive: true });
});

afterEach(() => {
	fs.rmSync(path.dirname(dir), { recursive: true, force: true });
});

export const run = (...args: string[]) => runUnder(dir, ...args);

let envExtra: Record<string, string> = {};

export function runWithEnv(extra: Record<string, string>, ...args: string[]) {
	envExtra = extra;
	try {
		return run(...args);
	} finally {
		envExtra = {};
	}
}

export const runUnder = (cfg: string, ...args: string[]) =>
	runFor(repo, cfg, ...args);

export function runFor(root: string, cfg: string, ...args: string[]) {
	const res = runInProcess(SCRIPT, args, {
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: root,
			CLAUDE_CONFIG_DIR: cfg,
			WFC_CLAUDE_CONFIG_A: dir,
			WFC_CLAUDE_CONFIG_B: second,
			WFC_CLAUDE_CONFIG_C: second,
			CLAUDE_CODE_SESSION_ID: "",
			GITHUB_ACTIONS: "",
			...envExtra,
		},
	});
	return { ...res, out: `${res.stdout}${res.stderr}` };
}

export const projectDir = (cfg: string, root = repo) =>
	path.join(cfg, "projects", projectSlug(root));

export function transcript(
	cfg: string,
	session: string,
	lines: string[],
	{ append = false } = {},
) {
	const at = path.join(projectDir(cfg), `${session}.jsonl`);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	const body = `${lines.join("\n")}\n`;
	if (append) fs.appendFileSync(at, body);
	else fs.writeFileSync(at, body);
	return at;
}

const marketRepo = defineTemplate(identityRepoTemplate);

export function plugin(
	cfg: string,
	{
		name = "demo",
		marketplace = "market",
		cached,
		upstream,
		git = false,
	}: {
		name?: string;
		marketplace?: string;
		cached: string | null;
		upstream: string | null;
		git?: boolean;
	},
) {
	const plugins = path.join(cfg, "plugins");
	const installPath = path.join(plugins, "cache", marketplace, name, "1.0.0");
	const marketDir = path.join(plugins, "marketplaces", marketplace);
	if (git) marketRepo.instantiate(marketDir);

	const marketAt = path.join(marketDir, ".claude-plugin", "marketplace.json");
	let marketDoc: {
		name: string;
		plugins: Array<{ name: string; source: string }>;
	};
	try {
		marketDoc = JSON.parse(fs.readFileSync(marketAt, "utf8"));
	} catch {
		marketDoc = { name: marketplace, plugins: [] };
	}
	marketDoc.plugins = marketDoc.plugins
		.filter((p) => p.name !== name)
		.concat({ name, source: "./" });
	fs.mkdirSync(path.join(marketDir, ".claude-plugin"), { recursive: true });
	fs.writeFileSync(marketAt, JSON.stringify(marketDoc));
	if (upstream !== null) {
		fs.mkdirSync(path.join(marketDir, "hooks"), { recursive: true });
		fs.writeFileSync(path.join(marketDir, "hooks", "hooks.json"), upstream);
	}
	if (cached !== null) {
		fs.mkdirSync(path.join(installPath, "hooks"), { recursive: true });
		fs.writeFileSync(path.join(installPath, "hooks", "hooks.json"), cached);
	}
	let gitCommitSha: string | undefined;
	if (git) {
		const marketGit = (...args: string[]) =>
			spawnSync("git", ["-C", marketDir, ...args], { encoding: "utf8" });
		marketGit("add", "-A");
		marketGit("commit", "-q", "-m", "fixture");
		gitCommitSha = marketGit("rev-parse", "HEAD").stdout.trim();
	}
	const installedAt = path.join(plugins, "installed_plugins.json");
	let installedDoc: { version: number; plugins: Record<string, unknown> };
	try {
		installedDoc = JSON.parse(fs.readFileSync(installedAt, "utf8"));
	} catch {
		installedDoc = { version: 2, plugins: {} };
	}
	installedDoc.plugins[`${name}@${marketplace}`] = [
		{ scope: "project", projectPath: repo, installPath, gitCommitSha },
	];
	fs.writeFileSync(installedAt, JSON.stringify(installedDoc));
}
