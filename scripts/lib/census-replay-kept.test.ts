// #8470
// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchReplays } from "./census-kept-testkit.ts";
import { payloadsOf, replaySettled, replayTwice } from "./census-replay.mts";
import { commit, dir, named, shaOf } from "./census-replay-testkit.ts";
import { configDir } from "./config-dir.js";
import { CeilingPassed } from "./git-ceiling.js";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import {
	openKeptOutputs,
	payloadKey,
	type ReplayHost,
	readReplayHost,
} from "./kept-outputs.mts";
import { gitIn, writeIn } from "./repo-tree-testkit.ts";

const REL = "scripts/guard.js";

const { ceiling, ranFile, takeRuns, takeTreeCalls, storeDir } = watchReplays(
	() => dir,
);

const readStoredOutputs = () =>
	fs
		.readdirSync(storeDir("census-outputs"))
		.map((name) => path.join(storeDir("census-outputs"), name));

const buildCounted = (name: string, script: string, extra = {}) => ({
	name,
	argv: ["node", "-e", `const fs = require("node:fs"); ${script}`],
	stdin: "",
	env: { RAN: ranFile() },
	...extra,
});

const RECORD =
	'fs.appendFileSync(process.env.RAN, fs.readFileSync("scripts/a.txt", "utf8"));';

const buildReading = (extra = {}) =>
	buildCounted("read", `${RECORD} process.stdout.write("same")`, extra);

const settleAt = (
	rev: string,
	anchor: string,
	payload: unknown = buildReading(),
	host?: ReplayHost,
) =>
	named(
		replaySettled(
			dir,
			{ sha: shaOf(rev), rev },
			{
				[REL]: { anchor: shaOf(anchor), payloads: payloadsOf(REL, [payload]) },
			},
			{ ceiling, ...(host && { host }) },
		).moved,
	);

const twoCommits = defineTemplate((at) => {
	identityRepoTemplate(at);
	for (const body of ["one\n", "two\n"]) {
		writeIn(at, "scripts/a.txt", body);
		gitIn(at, "add", "-A");
		gitIn(at, "commit", "-q", "-m", "scripts/a.txt");
	}
});

beforeEach(() => {
	takeTreeCalls();
	twoCommits.instantiate(dir);
});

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
		const read = buildCounted(
			"read",
			`${RECORD} process.stdout.write(fs.readFileSync("scripts/a.txt", "utf8"))`,
		);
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

const outside = () => path.join(dir, ".git", "outside");

describe("a payload reading what its key leaves out (#8470)", () => {
	const buildOutside = () =>
		buildCounted(
			"outside",
			`${RECORD} process.stdout.write(fs.readFileSync(${JSON.stringify(outside())}, "utf8"))`,
		);
	const ageConfirmations = () => {
		for (const file of readStoredOutputs()) {
			const { key, value } = JSON.parse(fs.readFileSync(file, "utf8"));
			for (const entry of Object.values<{ confirmedIn: string[] }>(value))
				entry.confirmedIn = ["an earlier run"];
			fs.writeFileSync(file, JSON.stringify({ key, value }));
		}
	};

	it("is not called moved for a change outside the two commits, and is not kept", () => {
		fs.writeFileSync(outside(), "morning");
		expect(settleAt("HEAD", "HEAD^", buildOutside())).toEqual({});
		commit("scripts/a.txt", "three\n");
		fs.writeFileSync(outside(), "evening");
		takeRuns();
		expect(settleAt("HEAD", "HEAD~2", buildOutside())).toEqual({});
		expect(takeRuns()).toEqual(["three", "three", "one"]);
		expect(settleAt("HEAD", "HEAD~2", buildOutside())).toEqual({});
		expect(takeRuns()).toEqual(["three", "one"]);
	});

	it("is not called moved for one odd output, and is not kept", () => {
		const flickering = buildCounted(
			"flickering",
			`${RECORD} const ran = fs.readFileSync(process.env.RAN, "utf8").split("\\n").length - 1; process.stdout.write(ran === 2 ? "odd" : "even")`,
		);
		expect(settleAt("HEAD", "HEAD^", flickering)).toEqual({});
		expect(takeRuns()).toEqual(["two", "one", "two", "one"]);
		expect(settleAt("HEAD", "HEAD^", flickering)).toEqual({});
		expect(takeRuns()).toHaveLength(4);
	});

	it("is run once more on each side to confirm a move, then never again", () => {
		const read = buildCounted(
			"read",
			`${RECORD} process.stdout.write(fs.readFileSync("scripts/a.txt", "utf8"))`,
		);
		settleAt("HEAD", "HEAD^", read);
		ageConfirmations();
		commit("scripts/a.txt", "three\n");
		takeRuns();
		const moved = { [REL]: ["read"] };
		expect(settleAt("HEAD", "HEAD~2", read)).toEqual(moved);
		expect(takeRuns()).toEqual(["three", "three", "one"]);
		expect(settleAt("HEAD", "HEAD~2", read)).toEqual(moved);
		expect(settleAt("HEAD^", "HEAD~2", read)).toEqual(moved);
		expect(takeRuns()).toEqual([]);
	});
});

describe("a payload killed before it finishes (#8470)", () => {
	it("leaves a move both sides printed standing where its confirming run is killed", () => {
		const cutLater = buildCounted(
			"cut-later",
			`${RECORD} if (fs.readFileSync(process.env.RAN, "utf8").split("\\n").length > 3) process.kill(process.pid, "SIGKILL"); process.stdout.write(fs.readFileSync("scripts/a.txt", "utf8"))`,
		);
		const moved = { [REL]: ["cut-later"] };
		expect(settleAt("HEAD", "HEAD^", cutLater)).toEqual(moved);
		expect(takeRuns()).toHaveLength(4);
	});

	const buildKilled = (times: number) =>
		buildCounted(
			"killed",
			`${RECORD} if (fs.readFileSync(process.env.RAN, "utf8").split("\\n").length - 1 <= ${times}) process.kill(process.pid, "SIGKILL"); process.stdout.write("done")`,
		);

	it("gives its verdict from one more run", () => {
		expect(settleAt("HEAD", "HEAD^", buildKilled(1))).toEqual({});
		expect(takeRuns()).toEqual(["two", "two", "one"]);
		expect(settleAt("HEAD", "HEAD^", buildKilled(1))).toEqual({});
		expect(takeRuns()).toEqual([]);
	});

	it("refuses as unfinished, and is not kept, where that run is killed too", () => {
		expect(() => settleAt("HEAD", "HEAD^", buildKilled(2))).toThrow(
			expect.objectContaining({ unfinished: true }),
		);
		expect(takeRuns()).toEqual(["two", "two"]);
		expect(() => settleAt("HEAD", "HEAD^", buildKilled(2))).toThrow(
			"did not finish at HEAD: killed by SIGKILL",
		);
	});

	const settleBeside = (at = ceiling) =>
		replaySettled(
			dir,
			{ sha: shaOf("HEAD"), rev: "HEAD" },
			{
				[REL]: {
					anchor: shaOf("HEAD^"),
					payloads: payloadsOf(REL, [
						buildReading(),
						buildCounted("killed", 'process.kill(process.pid, "SIGKILL")'),
					]),
				},
			},
			{ ceiling: at },
		);

	it("leaves what finished beside it kept", () => {
		expect(settleBeside).toThrow("killed by SIGKILL");
		expect(takeRuns()).toEqual(["two"]);
		expect(settleBeside).toThrow("killed by SIGKILL");
		expect(takeRuns()).toEqual([]);
	});

	it("leaves what finished beside it kept where the ceiling passes before its second run", () => {
		let checkouts = 0;
		const { passed } = settleBeside({
			...ceiling,
			git: (args, opts, what) => {
				if (what.startsWith("git checkout")) checkouts += 1;
				if (checkouts > 1) throw new CeilingPassed("out of time");
				return ceiling.git(args, opts, what);
			},
		});
		expect(passed).toBeInstanceOf(CeilingPassed);
		expect(takeRuns()).toEqual(["two"]);
		settleAt("HEAD", "HEAD^");
		expect(takeRuns()).toEqual(["one"]);
	});
});

describe("replayTwice (#8470)", () => {
	it("runs a payload twice, and names one that varies, while the store holds an output for it", () => {
		const varying = buildCounted(
			"varying",
			`${RECORD} process.stdout.write(fs.readFileSync(process.env.RAN, "utf8"))`,
		);
		settleAt("HEAD", "HEAD^", varying);
		takeRuns();
		const found = replayTwice(
			dir,
			{ sha: shaOf("HEAD"), rev: "HEAD" },
			{ [REL]: payloadsOf(REL, [varying]) },
			{ ceiling },
		);
		expect(found[REL]).toMatchObject({ payload: "varying" });
		expect(takeRuns()).toEqual(["two", "two"]);
	});
});
