import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { bringCoreFiles } from "./core-owned-files.js";
import { defineTemplate } from "./git-fixture.ts";
import { noop } from "./noop.js";

export let root: string;

export let pluginRoot: string;

export let remote: string;

export let made: string[] = [];

export const write = (base: string, rel: string, body: string) => {
	const at = path.join(base, rel);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, body);
};

export const writeJson = (base: string, rel: string, body: unknown) =>
	write(base, rel, JSON.stringify(body));

export const readJson = (base: string, rel: string) =>
	JSON.parse(fs.readFileSync(path.join(base, rel), "utf8"));

export const note = (
	tag: string,
	residue: object,
	verify: string,
	steps = "- [notice] nothing",
) => `# ${tag}

## What changed

Test fixture.

## Ruling

#1.

## Residue

\`\`\`json
${JSON.stringify(residue)}
\`\`\`

## Manual steps

${steps}

## Verify

\`\`\`sh
${verify}
\`\`\`
`;

export function git(args: string[], cwd: string) {
	return execFileSync("git", args, { cwd, encoding: "utf8" });
}

export function commitAll(cwd: string, message: string) {
	git(["add", "-A"], cwd);
	git(["commit", "-q", "-m", message], cwd);
}

export function readLog(cwd: string) {
	return git(["log", "--format=%s%n%b%x00", "-z"], cwd)
		.split("\0")
		.filter(Boolean);
}

export function pinAt(ref: string, at = root, plugin = pluginRoot) {
	const source = {
		source: "url",
		url: "https://example.invalid/wc.git",
		ref,
	};
	writeJson(at, ".claude/settings.json", {
		enabledPlugins: { "workflow-core@wc": true },
		extraKnownMarketplaces: { wc: { source } },
	});
	bringCoreFiles({
		root: at,
		pluginRoot: plugin,
		dryRun: false,
		out: noop,
		record: null,
		pin: { marketplace: "wc", source, plugin: "workflow-core" },
	});
}

const pinnedAdopter = defineTemplate((tmp) => {
	const adopter = path.join(tmp, "adopter");
	const plugin = path.join(tmp, "plugin");
	const bare = path.join(tmp, "remote.git");
	fs.mkdirSync(adopter, { recursive: true });
	fs.mkdirSync(plugin, { recursive: true });
	writeJson(plugin, ".claude-plugin/plugin.json", {
		name: "workflow-core",
		version: "1.0.0",
	});
	pinAt("v1.0.0", adopter, plugin);
	execFileSync("git", ["init", "-q", "-b", "main"], { cwd: adopter });
	git(["config", "user.email", "t@t"], adopter);
	git(["config", "user.name", "t"], adopter);
	execFileSync("git", ["init", "-q", "--bare", bare]);
	git(["remote", "add", "origin", bare], adopter);
	commitAll(adopter, "initial");
	git(["push", "-q", "-u", "origin", "main"], adopter);
});

export const readRemoteHead = () =>
	execFileSync("git", ["rev-parse", "refs/heads/main"], {
		cwd: remote,
		encoding: "utf8",
	}).trim();

export const secondNoteFailingAs = (verify: string) => {
	writeJson(pluginRoot, ".claude-plugin/plugin.json", {
		name: "workflow-core",
		version: "3.0.0",
	});
	write(
		pluginRoot,
		"migrations/v2.0.0.md",
		note("v2.0.0", { contract: 2 }, "true"),
	);
	write(
		pluginRoot,
		"migrations/v3.0.0.md",
		note("v3.0.0", { contract: 3 }, verify),
	);
};

export function setUpWalk(): void {
	beforeEach(() => {
		const tmp = pinnedAdopter.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "walk-and-commit-test-")),
		);
		made.push(tmp);
		root = path.join(tmp, "adopter");
		pluginRoot = path.join(tmp, "plugin");
		remote = path.join(tmp, "remote.git");
	});
	afterEach(() => {
		for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
		made = [];
	});
}
