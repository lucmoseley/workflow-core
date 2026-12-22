import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import {
	defineTemplate,
	identityRepoTemplate,
	mkScratchDir,
} from "./git-fixture.ts";
import { runInProcess } from "./run-in-process.js";

const SCRIPT = path.resolve(__dirname, "../check-release-pin.js");

export let dir: string;

export let repo: string;

export let remote: string;

export const git = (at: string, ...args: string[]) =>
	execFileSync("git", args, { cwd: at, encoding: "utf8" }).trim();

export const writePlugin = (version: string, name = "demo") =>
	fs.writeFileSync(
		path.join(repo, ".claude-plugin", "plugin.json"),
		JSON.stringify({ name, version }),
	);

export const writeMarketplace = (
	entry: Record<string, unknown> | null,
	name = "demo",
) =>
	fs.writeFileSync(
		path.join(repo, ".claude-plugin", "marketplace.json"),
		JSON.stringify({
			name: "demo-market",
			plugins: entry === null ? [] : [{ name, source: entry }],
		}),
	);

export const buildUrlSource = (ref: string) => ({
	source: "url",
	url: `file://${remote}`,
	ref,
});

let envOverride: Record<string, string> = {};

export const overrideEnv = (env: Record<string, string>) => {
	envOverride = env;
};
export const pointRepoAt = (clone: string) => {
	repo = clone;
};

export const check = (...args: string[]) => {
	const env = {
		...process.env,
		GITHUB_ACTIONS: "false",
		CLAUDE_PROJECT_DIR: repo,
		...envOverride,
	};
	const r = runInProcess(SCRIPT, args, { cwd: repo, env });
	return {
		status: r.status,
		out: `${r.stdout}${r.stderr}`,
		tags: () => {
			const j = runInProcess(SCRIPT, [...args, "--json"], { cwd: repo, env });
			return (JSON.parse(j.stdout).findings ?? []).map(
				(f: { tag: string }) => f.tag,
			);
		},
		messages: () => {
			const j = runInProcess(SCRIPT, [...args, "--json"], { cwd: repo, env });
			return (JSON.parse(j.stdout).findings ?? []).map(
				(f: { message: string }) => f.message,
			);
		},
	};
};

const repoAndRemote = defineTemplate((at) => {
	const atRepo = path.join(at, "repo");
	const atRemote = path.join(at, "remote");
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", atRemote]);
	fs.mkdirSync(path.join(atRepo, ".claude-plugin"), { recursive: true });
	identityRepoTemplate(atRepo);
	git(atRepo, "config", "core.hooksPath", path.join(at, "no-hooks"));
	git(atRepo, "remote", "add", "origin", atRemote);
});

export function setUpReleasePin(): void {
	beforeEach(() => {
		dir = repoAndRemote.instantiate(mkScratchDir("release-pin-test-"));
		repo = path.join(dir, "repo");
		remote = path.join(dir, "remote");

		writePlugin("1.2.3");
		writeMarketplace(buildUrlSource("v1.2.3"));
		git(repo, "add", "-A");
		git(repo, "commit", "-qm", "init");
		git(repo, "push", "-q", "origin", "main");
	});
	afterEach(() => {
		envOverride = {};
		fs.rmSync(dir, { recursive: true, force: true });
	});
}
