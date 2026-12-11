// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keptSpawn } from "./lib/kept-spawn.js";
import { measure, replayEach } from "./lib/parse-fallback-tally.mts";
import { buildFallbackShapes } from "./lib/parse-fallback-testkit.ts";
import { buildBashCall } from "./lib/transcript-testkit.ts";

const SCRIPT = path.join(__dirname, "measure-parse-fallback.mts");
const NOW = "2026-12-06T12:00:00Z";
const TODAY = "2026-12-06T10:00:00Z";
const LAST_WEEK = "2026-11-29T10:00:00Z";
const BY_GUARD = { "guard-rm-unchecked": 3 };

let dir = "";
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "parse-fallback-"));
	fs.mkdirSync(path.join(dir, "project"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const buildCall = (command: string, id: string, timestamp = TODAY) => ({
	...buildBashCall(command, id, { timestamp }),
	cwd: path.join(dir, "gone"),
});

const runReplay = (args: string[]) =>
	keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT, ...args], {
		encoding: "utf8",
		env: {
			...process.env,
			WFC_NOW: NOW,
			CLAUDE_CONFIG_DIR: path.join(dir, "config"),
			CLAUDE_PROJECT_DIR: path.join(dir, "project"),
		},
	});

const replayCorpus = (records: object[]) => {
	fs.writeFileSync(
		path.join(dir, "t.jsonl"),
		`${records.map((record) => JSON.stringify(record)).join("\n")}\n`,
	);
	const r = runReplay(["--dir", dir, "--days", "1", "--json"]);
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
	return JSON.parse(r.stdout);
};

describe("the parse-fallback replay (#7141)", () => {
	it("counts each distinct command in the window once, and the refusals by path and guard", async () => {
		const { outer, stdinScript } = buildFallbackShapes("rm -rf $X/y");
		const shapes = Object.fromEntries(
			[...outer, ...stdinScript].map(({ shape, shaped }) => [shape, shaped]),
		);
		const out = replayCorpus([
			buildCall("git status", "t1"),
			buildCall("git status", "t2"),
			buildCall("ls\nls", "t3"),
			buildCall(shapes["line-split"], "t4"),
			buildCall(shapes["line-split"], "t5"),
			buildCall(shapes["dash-c"], "t6"),
			buildCall(shapes["nested-backtick"], "t7"),
			buildCall(shapes["dash-c"].replace("y", "z"), "t8", LAST_WEEK),
		]);
		expect(out).toMatchObject({
			calls: 7,
			distinct: 5,
			refused: 3,
			rate: 0.6,
			byPath: { "line-split": 1, "script-join": 1, "nested-backtick": 1 },
			threw: 0,
		});
		expect(out.byGuard).toEqual(BY_GUARD);
		expect(out.threwByGuard).toEqual({});
		expect(
			out.top.map((r: { command: string; typed: number }) => [
				r.command,
				r.typed,
			]),
		).toEqual([
			[shapes["line-split"], 2],
			[shapes["dash-c"], 1],
			[shapes["nested-backtick"], 1],
		]);
	});

	it("counts a one-line command a replay refused, as it does a multi-line one", () => {
		const out = measure(
			new Map([['rm -rf $X/y; echo "b', { typed: 1, cwd: null }]]),
			() => ({
				refusedBy: [{ name: "guard-rm-unchecked", path: "line-split" }],
				threw: [],
			}),
			20,
		);
		expect(out).toMatchObject({ refused: 1, byPath: { "line-split": 1 } });
	});

	it("counts a replay that threw apart from the refusals, by guard", () => {
		const out = measure(
			new Map([
				["a\nb", { typed: 1, cwd: null }],
				["c\nd", { typed: 1, cwd: null }],
			]),
			(command) => ({
				refusedBy: [],
				threw:
					command === "a\nb"
						? [
								{ name: "guard-x", message: "boom" },
								{ name: "guard-y", message: "boom" },
							]
						: [],
			}),
			20,
		);
		expect(out).toMatchObject({
			refused: 0,
			threw: 1,
			threwByGuard: { "guard-x": 1, "guard-y": 1 },
		});
	});

	it("counts a command under each path the guards refused it through", () => {
		const out = measure(
			new Map([["a\nb", { typed: 1, cwd: null }]]),
			() => ({
				refusedBy: [
					{ name: "guard-x", path: "line-split" },
					{ name: "guard-y", path: "nested-backtick" },
					{ name: "guard-z", path: "line-split" },
				],
				threw: [],
			}),
			20,
		);
		expect(out).toMatchObject({
			refused: 1,
			byPath: { "line-split": 1, "nested-backtick": 1 },
		});
		expect(out.top[0]?.paths).toEqual(["line-split", "nested-backtick"]);
	});

	it("records a guard that threw and goes on to the next guard", () => {
		expect(
			replayEach([{ name: "guard-x" }, { name: "guard-y" }], ({ name }) => {
				if (name === "guard-x") throw new Error("boom");
				return "script-join";
			}),
		).toEqual({
			refusedBy: [{ name: "guard-y", path: "script-join" }],
			threw: [{ name: "guard-x", message: "boom" }],
		});
	});

	it.each([
		["--days", "0"],
		["--top", "-1"],
	])("exits 2 on %s %s", (flag, value) => {
		const r = runReplay(["--dir", dir, flag, value]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"--days must be above 0 and --top at least 0\n\nusage: node scripts/measure-parse-fallback.mts",
		);
	});

	it("refuses a transcript directory it cannot read rather than reporting zero", async () => {
		const missing = path.join(dir, "nope");
		const r = runReplay(["--dir", missing, "--json"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			`cannot read ${missing} — name a readable transcript directory with --dir`,
		);
	});
});
