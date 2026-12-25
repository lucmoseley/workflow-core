// #8470
// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { payloadsOf, replaySettled } from "./census-replay.mts";
import {
	buildPrinting,
	buildReading,
	ceiling,
	REL,
	readStoredOutputs,
	settleAt,
	storeDir,
	takeRuns,
	takeTreeCalls,
} from "./census-replay-kept-testkit.ts";
import { commit, dir, shaOf } from "./census-replay-testkit.ts";
import { configDir } from "./config-dir.js";
import {
	openKeptOutputs,
	payloadKey,
	readReplayHost,
} from "./kept-outputs.mts";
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
		const read = buildPrinting();
		const first = settleAt("HEAD", "HEAD^", read);
		expect(first).toEqual({ [REL]: ["read"] });
		takeRuns();
		expect(settleAt("HEAD", "HEAD^", read)).toEqual(first);
		expect(takeRuns()).toEqual([]);
	});

	it("runs again on a changed host or a changed payload", () => {
		settleAt("HEAD", "HEAD^");
		takeRuns();
		settleAt("HEAD", "HEAD^", buildReading(), {
			...readReplayHost(dir),
			code: "another version",
		});
		expect(takeRuns()).toEqual(["two", "one"]);
		settleAt("HEAD", "HEAD^", buildReading({ stdin: "other" }));
		expect(takeRuns()).toEqual(["two", "one"]);
	});

	it.each([
		["Node version", { node: "v0.0.0" }],
		["installed modules", { modules: "another lockfile" }],
		["replay code", { code: "another version" }],
		["platform", { platform: "another machine" }],
		["PATH", { path: "/bin" }],
	])("misses on a changed %s", (_, changed) => {
		const host = readReplayHost(dir);
		const outputs = new Map([["key", { output: "said", confirmedIn: [] }]]);
		openKeptOutputs(dir, host).write("sha", outputs);
		expect(openKeptOutputs(dir, host).read("sha")).toEqual(outputs);
		const other = openKeptOutputs(dir, { ...host, ...changed });
		expect(other.read("sha").size).toBe(0);
	});

	it("gives each part of a payload a say in its key", () => {
		const keys = [
			{},
			{ argv: ["node"] },
			{ stdin: "other" },
			{ env: { MORE: "1" } },
			{ files: { "f.txt": "f" } },
			{ mask: ["s"] },
		].flatMap((changed) =>
			payloadsOf(REL, [buildReading(changed)]).map((p) => payloadKey(REL, p)),
		);
		expect(new Set(keys).size).toBe(6);
	});

	it("keys on the lockfile of the installed modules, and keeps nothing where they carry none", () => {
		const lock = path.join(dir, "node_modules", ".package-lock.json");
		expect(readReplayHost(dir).modules).toBe("none");
		fs.mkdirSync(path.dirname(lock));
		expect(readReplayHost(dir).modules).toBeNull();
		settleAt("HEAD", "HEAD^");
		expect(fs.existsSync(storeDir("census-outputs"))).toBe(false);
		fs.writeFileSync(lock, "{}");
		const before = readReplayHost(dir).modules;
		fs.writeFileSync(lock, '{ "packages": {} }');
		expect(readReplayHost(dir).modules).not.toBe(before);
	});

	it.each([
		["unparseable", (file: string) => fs.writeFileSync(file, "{ not json")],
		[
			"in another shape",
			(file: string) => {
				const { key } = JSON.parse(fs.readFileSync(file, "utf8"));
				const value = { a: { output: 1 }, b: null };
				fs.writeFileSync(file, JSON.stringify({ key, value }));
			},
		],
	])("reads an entry %s as a miss", (_, spoil) => {
		settleAt("HEAD", "HEAD^");
		takeRuns();
		readStoredOutputs().forEach(spoil);
		expect(settleAt("HEAD", "HEAD^")).toEqual({});
		expect(takeRuns()).toEqual(["two", "one"]);
	});

	it("gives its verdict where the store cannot be written", () => {
		fs.writeFileSync(path.join(dir, ".git", "workflow-core"), "a file");
		expect(settleAt("HEAD", "HEAD^")).toEqual({});
		expect(settleAt("HEAD", "HEAD^")).toEqual({});
		expect(takeRuns()).toEqual(["two", "one", "two", "one"]);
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
			{
				[REL]: {
					anchor: shaOf("HEAD^"),
					payloads: payloadsOf(REL, [buildReading()]),
				},
			},
			{ ceiling },
		);
		expect(takeRuns()).toEqual([]);
	});
});
