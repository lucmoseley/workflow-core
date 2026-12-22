// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAY_MS } from "./retained-jsonl.js";
import {
	MEMORY_ENV,
	readRunAdmission,
	readRunMemory,
	startSampler,
} from "./run-memory.js";
import {
	markerFrom,
	readMarkers,
	record,
	recordFailure,
	storePath,
} from "./test-pass-marker.js";

// #5722
const NOW = Date.parse("2026-10-24T12:00:00Z");
beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
});
const dirs: string[] = [];
afterEach(() => {
	vi.useRealTimers();
	while (dirs.length > 0)
		fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});
const sandbox = () => {
	const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ledger-")));
	dirs.push(d);
	return d;
};
const ledgerOf = (root: string) =>
	path.join(root, ".claude/tmp/markers/.test-runs.jsonl");
const read = (root: string) =>
	fs
		.readFileSync(ledgerOf(root), "utf8")
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l));

const SHA = "a".repeat(40);
const TREE = "t".repeat(40);
const buildMarker = (over: Record<string, unknown> = {}) => ({
	sha: SHA,
	at: "2026-10-24T10:00:30.000Z",
	startedAt: "2026-10-24T10:00:00.000Z",
	durationMs: 30_000,
	treeAtEnd: TREE,
	sessionId: "s-1",
	suite: "vitest",
	argv: [],
	scope: { modulesRun: 3, modulesTotal: 300, tests: 9, skipped: 0 },
	...over,
});
const lineFor = (over: Record<string, unknown>, green = true) => {
	const root = sandbox();
	(green ? record : recordFailure)(buildMarker(over), { root });
	const [line] = read(root);
	return line;
};

describe("the ledger beside the marker stores (#2824)", () => {
	it("carries the load the run started under, and none where the run read no machine (#7864)", () => {
		const machine = { load1: 30.9, load1AtStart: 21.55 };
		expect(lineFor({ machine }).load1AtStart).toBe(21.55);
		expect(lineFor({ machine }, false).load1AtStart).toBe(21.55);
		expect(lineFor({})).not.toHaveProperty("load1AtStart");
		expect(lineFor({ machine: { load1AtStart: null } })).not.toHaveProperty(
			"load1AtStart",
		);
	});

	it("carries what the call spent before vitest started, and none of it where nothing was measured (#7925)", () => {
		const prep = {
			renderS: 1.234,
			deriveCache: "partial",
			filesParsed: 7,
			snapshotS: 0.5,
		};
		const scope = { modulesRun: 3, modulesTotal: 300, tests: 9, skipped: 0 };
		expect(lineFor({ scope: { ...scope, prep } })).toMatchObject(prep);
		expect(lineFor({ scope: { ...scope, prep } }, false)).toMatchObject(prep);
		expect(
			lineFor({ scope: { ...scope, prep: { renderInWaitS: 0.4 } } }),
		).toMatchObject({ renderInWaitS: 0.4 });
		const none = lineFor({ scope });
		for (const field of [
			"renderS",
			"deriveCache",
			"filesParsed",
			"renderInWaitS",
			"renders",
			"snapshotS",
			"snapshotInWaitS",
		])
			expect(none).not.toHaveProperty(field);
	});

	it("carries the tests a touched run left to the lander (#4967)", () => {
		const scope = { touched: true, resolvedFiles: 2, modulesRun: 2 };
		expect(
			lineFor({ scope: { ...scope, leftOut: ["lib/b.test.ts"] } }).leftOut,
		).toEqual(["lib/b.test.ts"]);
		expect(lineFor({ scope: { ...scope, leftOut: [] } }).leftOut).toEqual([]);
		expect(lineFor({ scope }).leftOut).toBeNull();
	});

	it("carries a bounded touched run's pre-bound selection size, and no such field off an unbounded run (#5878)", () => {
		const scope = { touched: true, resolvedFiles: 120, modulesRun: 120 };
		expect(
			lineFor({
				scope: { ...scope, leftOut: ["lib/b.test.ts"], boundedFrom: 121 },
			}),
		).toMatchObject({ boundedFrom: 121, leftOut: ["lib/b.test.ts"] });
		expect(lineFor({ scope: { ...scope, leftOut: [] } })).not.toHaveProperty(
			"boundedFrom",
		);
	});

	it("writes one line for a certificate and one for a red marker", () => {
		const root = sandbox();
		expect(record(buildMarker(), { root })).toBe(true);
		expect(recordFailure(buildMarker({ sessionId: null }), { root })).toBe(
			true,
		);
		expect(read(root)).toEqual([
			{
				startedAt: "2026-10-24T10:00:00.000Z",
				at: "2026-10-24T10:00:30.000Z",
				durationMs: 30_000,
				kind: "bare",
				verdict: "green",
				suite: "vitest",
				session: "s-1",
				lander: false,
				sha: SHA,
				treeAtEnd: TREE,
				argv: [],
				resolvedFiles: null,
				leftOut: null,
				touchedBase: null,
				wholeSlot: false,
				cachedFiles: null,
				ranFiles: 3,
				memory: null,
				checkout: null,
				bashTask: null,
				bashBackground: null,
				repo: path.basename(root),
			},
			expect.objectContaining({ verdict: "red", session: null }),
		]);
	});

	it("carries the checkout and Bash background its launch pinned (#7979)", () => {
		const config = sandbox();
		const project = path.join(config, "projects", "-home-u-repo");
		fs.mkdirSync(project, { recursive: true });
		fs.writeFileSync(
			path.join(project, "s-1.jsonl"),
			`${JSON.stringify({ text: "moved to the background (ID: b0aqnpbcq)." })}\n`,
		);
		vi.stubEnv("CLAUDE_CONFIG_DIR", config);
		vi.stubEnv(
			"WFC_RUN_ORIGIN",
			JSON.stringify({
				checkout: "linked",
				task: { project: "-home-u-repo", session: "s-1", id: "b0aqnpbcq" },
				atMs: 0,
			}),
		);
		expect(lineFor({})).toMatchObject({
			checkout: "linked",
			bashTask: "b0aqnpbcq",
			bashBackground: "moved",
		});
		vi.stubEnv(
			"WFC_RUN_ORIGIN",
			JSON.stringify({ checkout: "main", task: null }),
		);
		expect(lineFor({})).toMatchObject({
			checkout: "main",
			bashTask: null,
			bashBackground: null,
		});
	});

	it("carries the lander's mark, which runs.py reads its reruns off (#4757)", () => {
		expect(lineFor({ argv: ["--retest"], lander: true })).toMatchObject({
			kind: "named",
			lander: true,
		});
	});

	it("signs its launcher's note with the ledger it wrote to (#8401)", () => {
		const note = path.join(sandbox(), "rows");
		vi.stubEnv("WFC_RUN_ROW_NOTE", note);
		const root = sandbox();
		record(buildMarker(), { root });
		vi.unstubAllEnvs();
		expect(fs.readFileSync(note, "utf8")).toBe(`${ledgerOf(root)}\n`);
	});

	it("says so where its launcher's note cannot be signed (#8401)", () => {
		vi.stubEnv("WFC_RUN_ROW_NOTE", sandbox());
		const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		record(buildMarker(), { root: sandbox() });
		const text = said.mock.calls.join("");
		said.mockRestore();
		vi.unstubAllEnvs();
		expect(text).toMatch(/note was not signed .* will show twice/);
	});

	it("leaves no line for a refused launch, which ran nothing", () => {
		const root = sandbox();
		recordFailure(buildMarker({ refused: true }), { root });
		expect(fs.existsSync(ledgerOf(root))).toBe(false);
	});

	it("still lands the marker where the ledger cannot be written", () => {
		const root = sandbox();
		fs.mkdirSync(ledgerOf(root), { recursive: true });
		expect(record(buildMarker(), { root })).toBe(true);
		expect(readMarkers({ root })).toHaveLength(1);
	});

	it("still writes the ledger line where the marker store cannot be written", () => {
		const root = sandbox();
		fs.mkdirSync(storePath(root), { recursive: true });
		expect(record(buildMarker(), { root })).toBe(false);
		expect(read(root)).toHaveLength(1);
	});

	it("drops lines past 30 days once the oldest is a day beyond", () => {
		const root = sandbox();
		const ago = (days: number) => new Date(NOW - days * DAY_MS).toISOString();
		fs.mkdirSync(path.dirname(ledgerOf(root)), { recursive: true });
		const daysAgo = Array.from({ length: 32 }, (_, i) => 32 - i);
		fs.writeFileSync(
			ledgerOf(root),
			daysAgo
				.map((d) => `${JSON.stringify({ at: ago(d), sha: SHA })}\n`)
				.join(""),
		);
		record(buildMarker({ at: ago(0) }), { root });
		expect(read(root).map((l) => l.at)).toEqual(
			[...daysAgo.filter((d) => d <= 30), 0].map(ago),
		);
	});
});

describe("a line's kind, cause and verdict (#2812 runs.py rules)", () => {
	it.each([
		["pytest", { suite: "pytest", argv: ["--full"] }],
		[
			"lander",
			{ argv: ["--shared", "--full=push-gate"], sessionId: null, lander: true },
		],
		["full", { argv: ["--shared", "--full=push-gate"] }],
		["full", { argv: ["--full=other", "--shared"], sessionId: null }],
		[
			"full",
			{ argv: undefined, scope: { modulesRun: 270, modulesTotal: 300 } },
		],
		["adopt", { argv: ["--adopt"] }],
		["changed", { argv: ["--changed"] }],
		["changed", { scope: { viaChanged: true } }],
		["named", { argv: ["--retest"] }],
		["named", { argv: ["-t", "x"] }],
		["named", { argv: ["scripts/lib/foo.test.ts"] }],
		["named", { argv: undefined, scope: { fileFilters: ["foo"] } }],
		["bare", { argv: undefined, scope: { fileFilters: [] } }],
		["bare", { argv: ["--queue"] }],
		[
			"touched",
			{
				argv: [],
				scope: { touched: true, modulesRun: 290, modulesTotal: 300 },
			},
		],
		[
			"touched",
			{
				suite: "pytest",
				scope: { touched: true, resolvedFiles: 2, modulesRun: 2 },
			},
		],
	])("kinds %s from %j", (kind, over) => {
		expect(lineFor(over).kind).toBe(kind);
	});

	it.each([
		["coverage", { argv: ["--full=coverage"] }],
		["rule-edit", { scope: { full: true, fullCause: "rule-edit" } }],
		["bare --full", { argv: ["--full"] }],
	])("carries the full cause %s from %j", (cause, over) => {
		expect(lineFor(over).fullCause).toBe(cause);
	});

	it("carries no full cause on a run that was not full", () => {
		expect(lineFor({ argv: ["--changed"] })).not.toHaveProperty("fullCause");
	});

	it("records the resolved file count and whether the run took the whole slot (#2931)", () => {
		const scope = { modulesRun: 3, modulesTotal: 300, tests: 9, skipped: 0 };
		expect(lineFor({ scope: { ...scope, resolvedFiles: 3 } })).toMatchObject({
			resolvedFiles: 3,
			wholeSlot: false,
		});
		expect(
			lineFor({ scope: { ...scope, resolvedFiles: 300, wholeSlot: true } }),
		).toMatchObject({ resolvedFiles: 300, wholeSlot: true });
	});

	it("counts the files the pass store cached and those the run ran (#4790)", () => {
		const scope = { modulesRun: 2, modulesTotal: 300, tests: 9, skipped: 0 };
		const cached = [
			{ file: "a.test.ts", sha: SHA, at: "2026-10-24T09:00:00.000Z" },
		];
		expect(lineFor({ scope, cached })).toMatchObject({
			cachedFiles: 1,
			ranFiles: 2,
		});
		expect(lineFor({ scope })).toMatchObject({
			cachedFiles: null,
			ranFiles: 2,
		});
	});

	it("reads a ceiling kill and a stall over the store's verdict", () => {
		expect(lineFor({ ceilingKill: true }, false).verdict).toBe("killed");
		expect(lineFor({ stalled: true }, false).verdict).toBe("stalled");
		expect(lineFor({}, false).verdict).toBe("red");
	});
	it("carries how the gate admitted a part-suite from the run file, peak and ladder alike (#5366)", () => {
		const store = sandbox();
		const peak = {
			mode: "peak",
			kind: "named",
			sizedBy: "named",
			bucket: "1",
			p99Mb: 609,
			rungMb: 1750,
			climbMb: 120,
			samples: 683,
			perFileMb: 0,
		} as const;
		const ladder = {
			mode: "ladder",
			cause: "thin",
			kind: "touched",
			bucket: "5-20",
			rungMb: 3650,
			climbMb: 0,
		} as const;
		for (const admission of [peak, ladder]) {
			const sampler = startSampler(
				{
					session: "s-1",
					kind: admission.kind,
					argv: [],
					files: [],
					fileCount: 0,
					repo: "r",
					mode: admission.mode,
					admission,
				},
				{ dir: store, intervalMs: 60_000, bootId: null },
			);
			const env = { [MEMORY_ENV]: sampler.file };
			const file = JSON.parse(fs.readFileSync(sampler.file, "utf8"));
			sampler.stop();
			expect(file.mode).toBe(admission.mode);
			const built = markerFrom(null, { head: SHA, files: {} }, null, {
				admission: readRunAdmission(env),
			});
			expect(lineFor(built).admission).toEqual(admission);
		}
		expect(
			lineFor(markerFrom(null, { head: SHA, files: {} }, null, {})),
		).not.toHaveProperty("admission");
	});

	it("carries the run's pids and four peaks from the wrapper's run file, null where none was sampled (#5183)", () => {
		const store = sandbox();
		const sampler = startSampler(
			{
				session: "s-1",
				kind: "named",
				argv: [],
				files: [],
				fileCount: 0,
				repo: "r",
			},
			{ dir: store, intervalMs: 60_000, bootId: null },
		);
		sampler.setMain(process.ppid);
		sampler.sample();
		const memory = readRunMemory({
			[MEMORY_ENV]: sampler.file,
		});
		sampler.stop();
		const built = markerFrom(null, { head: SHA, files: {} }, null, { memory });
		const line = lineFor(built);
		expect(line.memory).toEqual(memory);
		expect(Object.keys(line.memory.peaksMiB)).toEqual([
			"wrapper",
			"main",
			"worker",
			"sum",
		]);
		expect(line.memory.pids).toMatchObject({
			wrapper: process.pid,
			main: process.ppid,
		});
		expect(line.memory.peaksMiB.wrapper).toBeGreaterThan(0);
		expect(lineFor({}).memory).toBeNull();
	});
});
