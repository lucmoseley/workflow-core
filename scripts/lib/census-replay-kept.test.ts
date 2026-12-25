// @vitest-environment node

import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { replaySettled } from "./census-replay.mts";
import {
	buildPrintingFile,
	buildReading,
	buildRow,
	ceiling,
	REL,
	settleAt,
	takeRuns,
	takeTreeCalls,
} from "./census-replay-kept-testkit.ts";
import { commit, dir, shaOf } from "./census-replay-testkit.ts";
import { configDir } from "./config-dir.js";
import { gitIn } from "./repo-tree-testkit.ts";

afterEach(() => vi.unstubAllEnvs());

describe("replaySettled over kept outputs (#8470)", () => {
	it("runs no payload, checkout or init where every output is kept", () => {
		expect(settleAt("HEAD", "HEAD^")).toEqual({});
		expect(takeRuns()).toEqual(["two", "one"]);
		expect(takeTreeCalls()).toContain("git init");
		expect(settleAt("HEAD", "HEAD^")).toEqual({});
		expect(takeRuns()).toEqual([]);
		expect(takeTreeCalls()).toEqual([]);
	});

	it("runs only the new commit's side against an anchor already replayed", () => {
		settleAt("HEAD", "HEAD^");
		commit("scripts/a.txt", "three\n");
		takeRuns();
		takeTreeCalls();
		settleAt("HEAD", "HEAD~2");
		expect(takeRuns()).toEqual(["three"]);
		expect(
			takeTreeCalls().filter((what) => what.startsWith("git checkout")),
		).toEqual(["git checkout HEAD"]);
	});

	it("still names a payload whose output moved, from kept outputs alone", () => {
		const read = buildPrintingFile();
		const first = settleAt("HEAD", "HEAD^", read);
		expect(first).toEqual({ [REL]: ["read"] });
		takeRuns();
		expect(settleAt("HEAD", "HEAD^", read)).toEqual(first);
		expect(takeRuns()).toEqual([]);
	});

	it("reuses outputs across the PATHs a git hook, npm and a session each give", () => {
		settleAt("HEAD", "HEAD^");
		takeRuns();
		const added = [
			"node_modules/.bin",
			"/usr/lib/git-core",
			path.join(dir, "node_modules", ".bin"),
			path.join(configDir(), "rm-guard", "abc"),
		];
		vi.stubEnv("PATH", [...added, process.env.PATH].join(path.delimiter));
		settleAt("HEAD", "HEAD^");
		expect(takeRuns()).toEqual([]);
	});

	it("shares outputs across the repo's worktrees", () => {
		settleAt("HEAD", "HEAD^");
		takeRuns();
		const other = path.join(dir, "other");
		gitIn(dir, "worktree", "add", "--detach", "--quiet", other);
		replaySettled(
			other,
			{ sha: shaOf("HEAD"), rev: "HEAD" },
			buildRow("HEAD^", [buildReading()]),
			{ ceiling },
		);
		expect(takeRuns()).toEqual([]);
	});
});
