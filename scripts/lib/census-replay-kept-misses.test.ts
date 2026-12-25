// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { payloadsOf } from "./census-replay.mts";
import {
	buildReading,
	REL,
	readStoredOutputs,
	settleAt,
	storeDir,
	takeRuns,
} from "./census-replay-kept-testkit.ts";
import { dir } from "./census-replay-testkit.ts";
import {
	openKeptOutputs,
	payloadKey,
	readReplayHost,
} from "./kept-outputs.mts";

describe("replaySettled where no kept output answers (#8470)", () => {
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
			{ argv: [...buildReading().argv, "more"] },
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
});
