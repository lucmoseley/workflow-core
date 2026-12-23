// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { payloadsOf, replaySettled, replayTwice } from "./census-replay.mts";
import { commit, dir, named, shaOf } from "./census-replay-testkit.ts";
import { type GitCeiling, NO_CEILING } from "./git-ceiling.js";
import { type ReplayHost, readReplayHost } from "./kept-outputs.mts";

const REL = "scripts/guard.js";

let asked: string[];

const watching: GitCeiling = {
	git: (args, opts, what) => {
		asked.push(what);
		return NO_CEILING.git(args, opts, what);
	},
	msLeft: NO_CEILING.msLeft,
};

const ranFile = () => path.join(dir, ".git", "ran");

const countRuns = () => {
	const ran = fs.existsSync(ranFile())
		? fs.readFileSync(ranFile(), "utf8")
		: "";
	fs.rmSync(ranFile(), { force: true });
	return ran.split("\n").filter(Boolean);
};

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
			{ ceiling: watching, ...(host && { host }) },
		).moved,
	);

const storeDir = () =>
	path.join(dir, ".git", "workflow-core", "census-outputs");

beforeEach(() => {
	asked = [];
	commit("scripts/a.txt", "one\n");
	commit("scripts/a.txt", "two\n");
});

describe("replaySettled over kept outputs (#8470)", () => {
	it("runs no payload, checkout or init where every output is kept", () => {
		expect(settleAt("HEAD", "HEAD^")).toEqual({});
		expect(countRuns()).toEqual(["two", "one"]);
		expect(asked).toContain("git init");
		asked = [];
		expect(settleAt("HEAD", "HEAD^")).toEqual({});
		expect(countRuns()).toEqual([]);
		expect(asked).toEqual([]);
	});

	it("runs only the new commit's side against an anchor already replayed", () => {
		settleAt("HEAD", "HEAD^");
		commit("scripts/a.txt", "three\n");
		countRuns();
		asked = [];
		settleAt("HEAD", "HEAD~2");
		expect(countRuns()).toEqual(["three"]);
		expect(asked.filter((what) => what.startsWith("git checkout"))).toEqual([
			"git checkout HEAD",
		]);
	});

	it("still names a payload whose output moved, from kept outputs alone", () => {
		const read = buildCounted(
			"read",
			`${RECORD} process.stdout.write(fs.readFileSync("scripts/a.txt", "utf8"))`,
		);
		const first = settleAt("HEAD", "HEAD^", read);
		expect(first).toEqual({ [REL]: ["read"] });
		countRuns();
		expect(settleAt("HEAD", "HEAD^", read)).toEqual(first);
		expect(countRuns()).toEqual([]);
	});

	it.each([
		["Node version", { node: "v0.0.0" }],
		["installed modules", { modules: "another lockfile" }],
		["replay code", { code: "another version" }],
		["PATH", { path: `${path.dirname(process.execPath)}:/usr/bin:/bin` }],
	])("runs again on a changed %s", (_, changed) => {
		settleAt("HEAD", "HEAD^");
		countRuns();
		settleAt("HEAD", "HEAD^", buildReading(), {
			...readReplayHost(dir),
			...changed,
		});
		expect(countRuns()).toEqual(["two", "one"]);
	});

	it.each([
		[
			"argv",
			{ argv: ["node", "-e", `const fs = require("node:fs");${RECORD}`] },
		],
		["stdin", { stdin: "other" }],
		["files", { files: { "f.txt": "f" } }],
		["mask", { mask: ["s"] }],
	])("runs again on a changed %s", (_, changed) => {
		settleAt("HEAD", "HEAD^");
		countRuns();
		settleAt("HEAD", "HEAD^", buildReading(changed));
		expect(countRuns()).toEqual(["two", "one"]);
	});

	it("runs again on a changed env", () => {
		settleAt("HEAD", "HEAD^");
		countRuns();
		const env = { RAN: ranFile(), MORE: "1" };
		settleAt("HEAD", "HEAD^", buildReading({ env }));
		expect(countRuns()).toEqual(["two", "one"]);
	});

	it("keys on the lockfile of the installed modules, and keeps nothing where they carry none", () => {
		const lock = path.join(dir, "node_modules", ".package-lock.json");
		expect(readReplayHost(dir).modules).toBe("none");
		fs.mkdirSync(path.dirname(lock));
		expect(readReplayHost(dir).modules).toBeNull();
		settleAt("HEAD", "HEAD^");
		expect(fs.existsSync(storeDir())).toBe(false);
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
		countRuns();
		for (const name of fs.readdirSync(storeDir()))
			spoil(path.join(storeDir(), name));
		expect(settleAt("HEAD", "HEAD^")).toEqual({});
		expect(countRuns()).toEqual(["two", "one"]);
	});

	it("gives its verdict where the store cannot be written", () => {
		fs.writeFileSync(path.join(dir, ".git", "workflow-core"), "a file");
		expect(settleAt("HEAD", "HEAD^")).toEqual({});
		expect(settleAt("HEAD", "HEAD^")).toEqual({});
		expect(countRuns()).toEqual(["two", "one", "two", "one"]);
	});

	it("shares outputs across the repo's worktrees", () => {
		settleAt("HEAD", "HEAD^");
		countRuns();
		const other = path.join(dir, "other");
		NO_CEILING.git(
			["-C", dir, "worktree", "add", "--detach", "--quiet", other],
			{},
			"",
		);
		replaySettled(
			other,
			{ sha: shaOf("HEAD"), rev: "HEAD" },
			{
				[REL]: {
					anchor: shaOf("HEAD^"),
					payloads: payloadsOf(REL, [buildReading()]),
				},
			},
			{ ceiling: watching },
		);
		expect(countRuns()).toEqual([]);
	});
});

const outside = () => path.join(dir, ".git", "outside");

describe("a payload reading what its key leaves out (#8470)", () => {
	const buildOutside = () =>
		buildCounted(
			"outside",
			`${RECORD} process.stdout.write(fs.readFileSync(${JSON.stringify(outside())}, "utf8"))`,
		);
	const relabelRuns = () => {
		for (const name of fs.readdirSync(storeDir())) {
			const file = path.join(storeDir(), name);
			const { key, value } = JSON.parse(fs.readFileSync(file, "utf8"));
			for (const entry of Object.values<{ runs: string[] }>(value))
				entry.runs = ["an earlier run"];
			fs.writeFileSync(file, JSON.stringify({ key, value }));
		}
	};

	it("is not called moved for a change outside the two commits, and is not kept", () => {
		fs.writeFileSync(outside(), "morning");
		expect(settleAt("HEAD", "HEAD^", buildOutside())).toEqual({});
		relabelRuns();
		commit("scripts/a.txt", "three\n");
		fs.writeFileSync(outside(), "evening");
		countRuns();
		expect(settleAt("HEAD", "HEAD~2", buildOutside())).toEqual({});
		expect(countRuns()).toEqual(["three", "one"]);
		expect(settleAt("HEAD", "HEAD~2", buildOutside())).toEqual({});
		expect(countRuns()).toEqual(["three", "one"]);
	});

	it("runs a kept anchor once more to confirm a move, then never again", () => {
		const read = buildCounted(
			"read",
			`${RECORD} process.stdout.write(fs.readFileSync("scripts/a.txt", "utf8"))`,
		);
		settleAt("HEAD", "HEAD^", read);
		relabelRuns();
		commit("scripts/a.txt", "three\n");
		countRuns();
		const moved = { [REL]: ["read"] };
		expect(settleAt("HEAD", "HEAD~2", read)).toEqual(moved);
		expect(countRuns()).toEqual(["three", "one"]);
		expect(settleAt("HEAD", "HEAD~2", read)).toEqual(moved);
		expect(settleAt("HEAD^", "HEAD~2", read)).toEqual(moved);
		expect(countRuns()).toEqual([]);
	});
});

describe("a payload killed before it finishes (#8470)", () => {
	const buildKilled = (times: number) =>
		buildCounted(
			"killed",
			`${RECORD} if (fs.readFileSync(process.env.RAN, "utf8").split("\\n").length - 1 <= ${times}) process.kill(process.pid, "SIGKILL"); process.stdout.write("done")`,
		);

	it("gives its verdict from one more run", () => {
		expect(settleAt("HEAD", "HEAD^", buildKilled(1))).toEqual({});
		expect(countRuns()).toEqual(["two", "two", "one"]);
		expect(settleAt("HEAD", "HEAD^", buildKilled(1))).toEqual({});
		expect(countRuns()).toEqual([]);
	});

	it("refuses as unfinished, and is not kept, where that run is killed too", () => {
		expect(() => settleAt("HEAD", "HEAD^", buildKilled(2))).toThrow(
			expect.objectContaining({ unfinished: true }),
		);
		expect(countRuns()).toEqual(["two", "two"]);
		expect(() => settleAt("HEAD", "HEAD^", buildKilled(2))).toThrow(
			"did not finish at HEAD: killed by SIGKILL",
		);
	});

	it("keeps what finished beside it", () => {
		const alwaysKilled = buildCounted(
			"killed",
			'process.kill(process.pid, "SIGKILL")',
		);
		const settle = () =>
			replaySettled(
				dir,
				{ sha: shaOf("HEAD"), rev: "HEAD" },
				{
					[REL]: {
						anchor: shaOf("HEAD^"),
						payloads: payloadsOf(REL, [buildReading(), alwaysKilled]),
					},
				},
				{ ceiling: watching },
			);
		expect(settle).toThrow("killed by SIGKILL");
		expect(countRuns()).toEqual(["two"]);
		expect(settle).toThrow("killed by SIGKILL");
		expect(countRuns()).toEqual([]);
	});
});

describe("replayTwice (#8470)", () => {
	it("runs a payload twice, and names one that varies, while the store holds an output for it", () => {
		const varying = buildCounted(
			"varying",
			`${RECORD} process.stdout.write(fs.readFileSync(process.env.RAN, "utf8"))`,
		);
		settleAt("HEAD", "HEAD^", varying);
		countRuns();
		const found = replayTwice(
			dir,
			{ sha: shaOf("HEAD"), rev: "HEAD" },
			{ [REL]: payloadsOf(REL, [varying]) },
			{ ceiling: watching },
		);
		expect(found[REL]).toMatchObject({ payload: "varying" });
		expect(countRuns()).toEqual(["two", "two"]);
	});
});
