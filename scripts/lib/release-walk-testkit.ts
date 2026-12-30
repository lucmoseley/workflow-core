import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll } from "vitest";
import { readRunReach } from "./code-edges.js";
import { initGitRepo } from "./git-fixture.ts";
import { runInProcess } from "./run-in-process.js";

const SCRIPT = path.resolve(__dirname, "../release-plugin.js");
const CORE = path.resolve(__dirname, "../..");
const RESOLVER = path.join(CORE, "scripts/lib/resolve-core.js");
const WALKED = [
	"scripts/upgrade.js",
	"scripts/lib/resolve-core.js",
	"scripts/lib/noop.js",
];

export const buildMigrationNote = (verify: string, residue = "{}") =>
	[
		"# v2.0.0",
		"",
		"## What changed",
		"",
		"Test.",
		"",
		"## Ruling",
		"",
		"#1.",
		"",
		"## Residue",
		"",
		"```json",
		residue,
		"```",
		"",
		"## Manual steps",
		"",
		"- [notice] none",
		"",
		"## Verify",
		"",
		"```sh",
		verify,
		"```",
		"",
	].join("\n");

export const buildHome = (tmp: string) => path.join(tmp, "home");

export const buildAdopter = (tmp: string, ref: string, name = "adopter") => {
	const adopter = path.join(buildHome(tmp), name);
	fs.mkdirSync(path.join(adopter, ".claude"), { recursive: true });
	fs.mkdirSync(path.join(adopter, ".husky"));
	fs.writeFileSync(
		path.join(adopter, ".husky/pre-commit"),
		"#!/bin/sh\nexit 0\n",
		{ mode: 0o755 },
	);
	fs.writeFileSync(
		path.join(adopter, ".claude/workflow-core.json"),
		JSON.stringify({ contract: 1 }),
	);
	fs.writeFileSync(
		path.join(adopter, ".claude/settings.json"),
		JSON.stringify({
			enabledPlugins: { "p@m": true },
			extraKnownMarketplaces: {
				m: {
					source: { source: "url", url: "https://example.invalid/p.git", ref },
				},
			},
		}),
	);
	return adopter;
};

export const publishAdopter = (tmp: string, adopter: string) => {
	const hooks = path.join(tmp, "no-hooks");
	fs.mkdirSync(hooks, { recursive: true });
	initGitRepo(adopter, hooks);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: adopter, encoding: "utf8" }).trim();
	git("add", "--all");
	git("commit", "-qm", "adopter");
	git("branch", "-M", "main");
	const origin = `${adopter}-origin.git`;
	git("clone", "-q", "--bare", adopter, path.join(tmp, path.basename(origin)));
	git("remote", "add", "origin", path.join(tmp, path.basename(origin)));
};

export const withHelperCheck = (adopter: string, body: string) => {
	fs.copyFileSync(RESOLVER, path.join(adopter, "resolve-core.js"));
	fs.writeFileSync(
		path.join(adopter, "check.js"),
		[
			'const path = require("node:path");',
			'const { resolveCore } = require("./resolve-core.js");',
			'const { noop } = require(path.join(resolveCore(), "scripts/lib/noop.js"));',
			"noop();",
			body,
		].join("\n"),
	);
};

export function releaseRepoFixture() {
	let scripts = "";
	const at = { dir: "", tmp: "" };
	beforeAll(() => {
		scripts = fs.mkdtempSync(path.join(os.tmpdir(), "release-walk-core-"));
		const reach = readRunReach(CORE);
		for (const start of WALKED)
			for (const rel of reach(start).files)
				if (rel.startsWith("scripts/"))
					fs.cpSync(path.join(CORE, rel), path.join(scripts, rel));
	});
	afterAll(() => fs.rmSync(scripts, { recursive: true, force: true }));

	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: at.dir, encoding: "utf8" }).trim();
	const write = (rel: string, body: string) => {
		fs.mkdirSync(path.dirname(path.join(at.dir, rel)), { recursive: true });
		fs.writeFileSync(path.join(at.dir, rel), body);
	};

	const setUp = ({
		verify = (_tmp: string): string => "true",
		residue = "{}",
		engines = { node: ">=24.0.0" } as object | null,
	} = {}) => {
		at.tmp = fs.mkdtempSync(path.join(os.tmpdir(), "release-walk-"));
		at.dir = path.join(at.tmp, "repo");
		fs.mkdirSync(path.join(at.tmp, "no-hooks"));
		initGitRepo(at.dir, path.join(at.tmp, "no-hooks"));
		write(
			".claude-plugin/plugin.json",
			JSON.stringify({ name: "p", version: "1.0.0" }),
		);
		write(
			".claude-plugin/marketplace.json",
			JSON.stringify({
				plugins: [{ name: "p", source: { source: "url", ref: "v1.0.0" } }],
			}),
		);
		write("package.json", JSON.stringify(engines ? { engines } : {}));
		write("self-plugin/hooks/hooks.json", JSON.stringify({ hooks: {} }));
		for (const hook of fs.readdirSync(path.join(CORE, ".husky")))
			write(`.husky/${hook}`, "exit 0\n");
		fs.symlinkSync(path.join(scripts, "scripts"), path.join(at.dir, "scripts"));
		git("add", "--all");
		git("commit", "-qm", "v1.0.0");
		git("tag", "-a", "v1.0.0", "-m", "prior release", "HEAD");
		write(
			".claude-plugin/plugin.json",
			JSON.stringify({ name: "p", version: "2.0.0" }),
		);
		write(
			".claude-plugin/marketplace.json",
			JSON.stringify({
				plugins: [{ name: "p", source: { source: "url", ref: "v2.0.0" } }],
			}),
		);
		write("migrations/v2.0.0.md", buildMigrationNote(verify(at.tmp), residue));
		write(".gitignore", "notes/\n");
		git("add", "--all");
		git("commit", "-qm", "bump to v2.0.0");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		return at.tmp;
	};
	const tearDown = () => fs.rmSync(at.tmp, { recursive: true, force: true });

	const release = (env: NodeJS.ProcessEnv = {}) =>
		runInProcess(SCRIPT, [], {
			cwd: at.dir,
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: at.dir,
				HOME: buildHome(at.tmp),
				...env,
			},
		});

	return { at, git, setUp, tearDown, release };
}
