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

const SCRIPT = path.resolve(__dirname, "../check-surface-contract.js");

export const MANIFEST = "scripts/lib/helper-surface.json";

let dir: string;

export let repo: string;

export const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();

export const write = (rel: string, body: string) => {
	fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
	fs.writeFileSync(path.join(repo, rel), body);
};

export const writeSurface = (entryPoints: Record<string, string[]>) =>
	write(MANIFEST, JSON.stringify({ entryPoints }));

export const writeVersion = (v: string) =>
	write(
		".claude-plugin/plugin.json",
		JSON.stringify({ name: "p", version: v }),
	);

export const release = (tag: string) => {
	git("add", "--all");
	git("commit", "-qm", `cut ${tag}`);
	git("tag", "-a", tag, "-m", tag);
};

export const check = () => {
	git("add", "--all");
	git("commit", "-qm", "edit", "--allow-empty");
	const env = { ...process.env, CLAUDE_PROJECT_DIR: repo };
	const r = runInProcess(SCRIPT, [], { cwd: repo, env });
	const j = runInProcess(SCRIPT, ["--json"], { cwd: repo, env });
	return {
		status: r.status,
		out: `${r.stdout}${r.stderr}`,
		keys: JSON.parse(j.stdout).keys as string[],
	};
};

export const V1 = {
	"scripts/lib/a.js": ["one", "two"],
	"scripts/lib/b.sh": ["b_fn"],
};

const releasedTemplate = defineTemplate((at) => {
	identityRepoTemplate(at);
	repo = at;
	git("config", "core.hooksPath", ".git/no-hooks");
	writeSurface(V1);
	writeVersion("1.0.0");
	release("v1.0.0");
});

beforeEach(() => {
	dir = mkScratchDir("surface-contract-test-");
	repo = releasedTemplate.instantiate(path.join(dir, "repo"));
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
