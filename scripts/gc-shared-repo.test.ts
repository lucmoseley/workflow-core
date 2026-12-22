// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	git,
	looseCount,
	repoWithUnreachableBlobs,
	runScript,
	SLOW_CASE_MS,
	WARNING,
} from "./lib/gc-shared-repo-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const LOW_GC_AUTO = "512";
// guess, #5938: 2,000 blobs comfortably pass ceil(512/256) in objects/17.
const BLOBS_OVER_LOW_GC_AUTO = 2000;
const packs = (repo: string) =>
	fs.readdirSync(path.join(repo, ".git", "objects", "pack"));
const HOOK = path.join(__dirname, "..", ".husky", "pre-auto-gc");
function gcWithHook(repo: string, hooked: boolean) {
	const hooks = path.join(path.dirname(repo), "hooks");
	fs.mkdirSync(hooks, { recursive: true });
	if (hooked)
		fs.writeFileSync(
			path.join(hooks, "pre-auto-gc"),
			`#!/bin/sh\nexec sh -e ${shellQuote(HOOK)}\n`,
			{ mode: 0o755 },
		);
	return git(repo, ["-c", `core.hooksPath=${hooks}`, "gc", "--auto"]);
}
const INIT_COMMIT_AND_TREE = 2;

describe("the shared repo's gc step (#5938, #7267)", () => {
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
		"packs them from .husky/pre-auto-gc too, so git's own gc --auto prints no warning, deleting none",
		() => {
			const config = [["gc.auto", LOW_GC_AUTO]];
			const unhooked = repoWithUnreachableBlobs(BLOBS_OVER_LOW_GC_AUTO, config);
			expect(gcWithHook(unhooked.repo, false).stderr).toContain(WARNING);
			const { repo, ids } = repoWithUnreachableBlobs(
				BLOBS_OVER_LOW_GC_AUTO,
				config,
			);
			expect(gcWithHook(repo, true).stderr).not.toContain(WARNING);
			expect(looseCount(repo)).toBeLessThan(Number(LOW_GC_AUTO));
			const checked = git(repo, ["cat-file", "--batch-check"], ids.join("\n"));
			expect(checked.stdout).not.toMatch(/ missing$/m);
		},
		SLOW_CASE_MS,
	);
});
