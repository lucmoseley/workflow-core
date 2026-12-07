// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { shellQuote } from "./lib/sh-quote.mts";

const SCRIPT = path.join(__dirname, "gc-shared-repo.sh");

const envWithRepoGcConfig = Object.fromEntries(
	Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_CONFIG_")),
);

function git(repo: string, args: string[], input?: string) {
	const run = spawnSync("git", ["-C", repo, ...args], {
		input,
		encoding: "utf8",
		env: envWithRepoGcConfig,
	});
	if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
	return run;
}

// https://git-scm.com/docs/git-config#Documentation/git-config.txt-gcauto
const GC_AUTO_DEFAULT = 6700;
const WARNING = "too many unreachable loose objects";
// guess, #5938: a 10,000-blob fixture and a pack took under 4 s here.
const SLOW_CASE_MS = 60_000;
const LOW_GC_AUTO = "512";
// guess, #5938: 2,000 blobs comfortably pass ceil(512/256) in objects/17.
const BLOBS_OVER_LOW_GC_AUTO = 2000;

function repoWithUnreachableBlobs(count: number, config: string[][] = []) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gc-shared-repo-"));
	onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
	const repo = path.join(dir, "repo");
	git(dir, ["init", "-q", repo]);
	for (const [key, value] of [["gc.autoDetach", "false"], ...config])
		git(repo, ["config", key, value]);
	git(repo, [
		"-c",
		"user.name=t",
		"-c",
		"user.email=t@t",
		"commit",
		"-q",
		"--allow-empty",
		"-m",
		"init",
	]);
	const blobs = path.join(dir, "blobs");
	fs.mkdirSync(blobs);
	const paths = Array.from({ length: count }, (_, i) => {
		const file = path.join(blobs, String(i));
		fs.writeFileSync(file, `blob ${i}\n`);
		return file;
	});
	const ids = git(
		repo,
		["hash-object", "-w", "--stdin-paths"],
		paths.join("\n"),
	)
		.stdout.trim()
		.split("\n");
	return { repo, ids };
}

const looseCount = (repo: string) =>
	Number(
		/^count: (\d+)$/m.exec(git(repo, ["count-objects", "-v"]).stdout)?.[1],
	);

const packs = (repo: string) =>
	fs.readdirSync(path.join(repo, ".git", "objects", "pack"));

const HOOK = path.join(__dirname, "..", ".husky", "pre-auto-gc");

function commitWithHook(repo: string, hooked: boolean) {
	const hooks = path.join(path.dirname(repo), "hooks");
	fs.mkdirSync(hooks, { recursive: true });
	if (hooked)
		fs.writeFileSync(
			path.join(hooks, "pre-auto-gc"),
			`#!/bin/sh\nexec sh -e ${shellQuote(HOOK)}\n`,
			{ mode: 0o755 },
		);
	return git(repo, [
		"-c",
		`core.hooksPath=${hooks}`,
		"-c",
		"user.name=t",
		"-c",
		"user.email=t@t",
		"commit",
		"-q",
		"--allow-empty",
		"-m",
		"next",
	]);
}

const runScript = (repo: string) =>
	spawnSync("bash", [SCRIPT, repo], {
		encoding: "utf8",
		env: envWithRepoGcConfig,
	});

const INIT_COMMIT_AND_TREE = 2;

describe("the shared repo's gc step (#5938, #7267)", () => {
	it(
		"brings young unreachable loose objects under gc.auto, so its gc prints the warning plain gc --auto prints no more, deleting none",
		() => {
			const { repo, ids } = repoWithUnreachableBlobs(10_000);
			expect(git(repo, ["gc", "--auto"]).stderr).toContain(WARNING);
			const run = runScript(repo);
			expect(run.status).toBe(0);
			expect(run.stderr).not.toContain(WARNING);
			expect(looseCount(repo)).toBeLessThan(GC_AUTO_DEFAULT);
			const checked = git(repo, ["cat-file", "--batch-check"], ids.join("\n"));
			expect(checked.stdout).not.toMatch(/ missing$/m);
		},
		SLOW_CASE_MS,
	);

	it(
		"reads gc.auto from config, where plain gc --auto would warn",
		() => {
			const config = [["gc.auto", LOW_GC_AUTO]];
			const unpacked = repoWithUnreachableBlobs(BLOBS_OVER_LOW_GC_AUTO, config);
			expect(git(unpacked.repo, ["gc", "--auto"]).stderr).toContain(WARNING);
			const { repo } = repoWithUnreachableBlobs(BLOBS_OVER_LOW_GC_AUTO, config);
			const run = runScript(repo);
			expect(run.status).toBe(0);
			expect(run.stderr).not.toContain(WARNING);
			expect(looseCount(repo)).toBe(0);
			expect(packs(repo).some((p) => p.startsWith("loose-"))).toBe(true);
		},
		SLOW_CASE_MS,
	);

	it(
		"leaves the pile loose where gc.cruftPacks is off",
		() => {
			const { repo, ids } = repoWithUnreachableBlobs(BLOBS_OVER_LOW_GC_AUTO, [
				["gc.auto", LOW_GC_AUTO],
				["gc.cruftPacks", "false"],
			]);
			const run = runScript(repo);
			expect(run.status).toBe(0);
			expect(run.stderr).toContain(WARNING);
			expect(packs(repo).some((p) => p.startsWith("loose-"))).toBe(false);
			expect(looseCount(repo)).toBe(ids.length);
		},
		SLOW_CASE_MS,
	);

	it(
		"leaves a loose count under gc.auto to plain gc --auto",
		() => {
			const { repo, ids } = repoWithUnreachableBlobs(200);
			expect(runScript(repo).status).toBe(0);
			expect(looseCount(repo)).toBe(ids.length + INIT_COMMIT_AND_TREE);
			expect(packs(repo)).toEqual([]);
		},
		SLOW_CASE_MS,
	);

	it(
		"packs them from .husky/pre-auto-gc too, so the gc a commit starts prints no warning, deleting none",
		() => {
			const config = [["gc.auto", LOW_GC_AUTO]];
			const unhooked = repoWithUnreachableBlobs(BLOBS_OVER_LOW_GC_AUTO, config);
			expect(commitWithHook(unhooked.repo, false).stderr).toContain(WARNING);
			const { repo, ids } = repoWithUnreachableBlobs(
				BLOBS_OVER_LOW_GC_AUTO,
				config,
			);
			expect(commitWithHook(repo, true).stderr).not.toContain(WARNING);
			expect(looseCount(repo)).toBeLessThan(Number(LOW_GC_AUTO));
			const checked = git(repo, ["cat-file", "--batch-check"], ids.join("\n"));
			expect(checked.stdout).not.toMatch(/ missing$/m);
		},
		SLOW_CASE_MS,
	);
});
