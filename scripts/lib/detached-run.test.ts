// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runConcurrently, startNode } from "./concurrent-writers-fixture.ts";
import { JOBS, openRun, RUN_FILE, recordRun } from "./detached-run.js";
import { exitCodeOf } from "./process-fixture.ts";
import { waitUntil } from "./wait-for.ts";

let cfg: string;
beforeEach(() => {
	cfg = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-detached-"));
	vi.stubEnv("CLAUDE_CONFIG_DIR", cfg);
});

afterEach(() => {
	fs.rmSync(cfg, { recursive: true, force: true });
});

const file = () => path.join(cfg, RUN_FILE);
const lockOf = (ledger: string) => `${ledger}.dlock`;
const readRows = () => JSON.parse(fs.readFileSync(file(), "utf8"));

const GRACE = 300_000;
const PAST_GRACE = GRACE + 60_000;
const pastGrace = (ms = PAST_GRACE) => Date.now() - ms;

describe("the record itself", () => {
	it("writes the start half before the work, so a child that never returns leaves one", () => {
		const record = openRun("prune-markers");
		expect(readRows()["prune-markers"].startedAt).toBe(record.startedAt);
		expect(readRows()["prune-markers"].finishedAt).toBeUndefined();
	});

	it("closes with ok true once the work returns", () => {
		recordRun("retire-stale-containers", () => 1);
		expect(readRows()["retire-stale-containers"].ok).toBe(true);
		expect(readRows()["retire-stale-containers"].finishedAt).toEqual(
			expect.any(String),
		);
	});

	it("records a throw as ok false with its message, and still finishes the row", () => {
		expect(() =>
			recordRun("prune-markers", () => {
				throw new Error("store unopenable");
			}),
		).toThrow("store unopenable");
		expect(readRows()["prune-markers"].ok).toBe(false);
		expect(readRows()["prune-markers"].error).toContain("store unopenable");
		expect(readRows()["prune-markers"].finishedAt).toEqual(expect.any(String));
	});

	it("drops a stored row of the wrong shape when it writes", () => {
		fs.writeFileSync(file(), JSON.stringify({ "retire-stale-containers": 7 }));
		recordRun("prune-markers", () => 1);
		expect(Object.keys(readRows())).toEqual(["prune-markers"]);
	});

	it("leaves another job's row alone", () => {
		recordRun("retire-stale-containers", () => 1);
		recordRun("prune-markers", () => 1);
		expect(Object.keys(readRows()).sort()).toEqual([
			"prune-markers",
			"retire-stale-containers",
		]);
	});

	it("leaves a reader that opened the ledger mid-write the whole old ledger, never a torn one", () => {
		recordRun("retire-stale-containers", () => 1);
		const before = fs.readFileSync(file(), "utf8");
		const reader = fs.openSync(file(), "r");
		try {
			recordRun("prune-markers", () => 1);
			expect(fs.readFileSync(reader, "utf8")).toBe(before);
		} finally {
			fs.closeSync(reader);
		}
		expect(Object.keys(readRows()).sort()).toEqual([
			"prune-markers",
			"retire-stale-containers",
		]);
	});

	it("returns what the work returned, unchanged", () => {
		expect(
			recordRun("retire-stale-containers", () => ({ status: "swept" })),
		).toEqual({
			status: "swept",
		});
	});
});

describe("the death count — what a later session reads", () => {
	it("stays at zero while every run closes", () => {
		for (let i = 0; i < 5; i++) recordRun("prune-markers", () => 1);
		expect(readRows()["prune-markers"].deaths).toBe(0);
	});

	it("counts a previous run that opened past its grace and never closed", () => {
		openRun("prune-markers", pastGrace());
		openRun("prune-markers");
		expect(readRows()["prune-markers"].deaths).toBe(1);
	});

	it("accumulates across consecutive deaths", () => {
		openRun("prune-markers", pastGrace(GRACE * 6));
		openRun("prune-markers", pastGrace(GRACE * 4));
		openRun("prune-markers", pastGrace(GRACE * 2));
		openRun("prune-markers");
		expect(readRows()["prune-markers"].deaths).toBe(3);
	});

	it("does NOT count a run still inside its grace — the concurrency case", () => {
		openRun("retire-stale-containers");
		openRun("retire-stale-containers");
		openRun("retire-stale-containers");
		openRun("retire-stale-containers");
		expect(readRows()["retire-stale-containers"].deaths).toBe(0);
	});

	it("counts a death from consecutive restarts each inside the grace of the one before it — the busy-machine case (mantahostels#1999)", () => {
		const step = GRACE / 3;
		const start = Date.now() - GRACE * 2;
		openRun("prune-markers", start);
		openRun("prune-markers", start + step);
		openRun("prune-markers", start + step * 2);
		openRun("prune-markers", start + step * 3);
		openRun("prune-markers", start + step * 4);
		expect(readRows()["prune-markers"].deaths).toBe(1);
	});

	it("counts one death from a burst of concurrent starts against an already-stale row, never one per opener", () => {
		openRun("prune-markers", pastGrace(GRACE * 3));
		const burstStart = Date.now();
		openRun("prune-markers", burstStart);
		openRun("prune-markers", burstStart + 2000);
		openRun("prune-markers", burstStart + 4000);
		expect(readRows()["prune-markers"].deaths).toBe(1);
	});

	it("clears the count as soon as one run closes", () => {
		openRun("prune-markers", pastGrace(GRACE * 4));
		openRun("prune-markers", pastGrace(GRACE * 2));
		recordRun("prune-markers", () => {
			expect(readRows()["prune-markers"].deaths).toBe(2);
		});
		openRun("prune-markers");
		expect(readRows()["prune-markers"].deaths).toBe(0);
	});

	it("leaves the count alone on a stamp it cannot age", () => {
		fs.mkdirSync(cfg, { recursive: true });
		fs.writeFileSync(
			file(),
			JSON.stringify({
				"retire-stale-containers": {
					job: "retire-stale-containers",
					startedAt: "not a date",
					openedSince: "not a date",
					deaths: 2,
				},
			}),
		);
		openRun("retire-stale-containers");
		expect(readRows()["retire-stale-containers"].deaths).toBe(2);
	});

	it("carries the last completion forward, so a healthy job is legible mid-run", () => {
		recordRun("retire-stale-containers", () => 1);
		const finishedAt = readRows()["retire-stale-containers"].finishedAt;
		openRun("retire-stale-containers");
		expect(readRows()["retire-stale-containers"].lastFinishedAt).toBe(
			finishedAt,
		);
		expect(readRows()["retire-stale-containers"].finishedAt).toBeUndefined();
	});
});

describe("it never throws on the session-start path", () => {
	it("survives a config dir it cannot write to", () => {
		const blocked = path.join(cfg, "not-a-dir");
		fs.writeFileSync(blocked, "x");
		vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(blocked, "cfg"));
		expect(() => recordRun("prune-markers", () => 1)).not.toThrow();
	});

	it("leaves a config dir that is gone unmade, filing no record (#2889)", () => {
		const gone = path.join(cfg, "removed");
		vi.stubEnv("CLAUDE_CONFIG_DIR", gone);
		expect(() => recordRun("prune-markers", () => 1)).not.toThrow();
		expect(fs.existsSync(gone)).toBe(false);
	});

	it("reads a corrupt record file as no record at all", () => {
		fs.mkdirSync(cfg, { recursive: true });
		fs.writeFileSync(file(), "{ not json");
		expect(() => openRun("prune-markers")).not.toThrow();
		expect(Object.keys(readRows())).toEqual(["prune-markers"]);
		expect(readRows()["prune-markers"].deaths).toBe(0);
	});

	it("reads an array as no record at all rather than indexing it", () => {
		fs.mkdirSync(cfg, { recursive: true });
		fs.writeFileSync(file(), "[]");
		openRun("prune-markers");
		expect(Object.keys(readRows())).toEqual(["prune-markers"]);
	});
});

describe("two writers at once (#7540)", () => {
	const lib = JSON.stringify(path.join(__dirname, "detached-run.js"));
	const writer = (tag: string) =>
		`const { recordRun } = require(${lib});
		for (let i = 0; i < 100; i++) recordRun("${tag}-" + i, () => 0);`;

	it("keeps every row when two processes write different jobs' rows at once", async () => {
		await runConcurrently([writer("a"), writer("b")], {
			CLAUDE_CONFIG_DIR: cfg,
		});
		expect(Object.keys(readRows())).toHaveLength(200);
	});

	it("opens from the close another run lands while it waits on the ledger, counting no death", async () => {
		fs.writeFileSync(
			file(),
			JSON.stringify({
				"prune-markers": {
					job: "prune-markers",
					startedAt: new Date(pastGrace()).toISOString(),
					openedSince: new Date(pastGrace()).toISOString(),
					deaths: 0,
				},
			}),
		);
		const lock = lockOf(file());
		const ready = path.join(cfg, "closer-holds-lock");
		const finishedAt = new Date().toISOString();
		const closer = startNode(
			`const fs = require("node:fs");
			fs.mkdirSync(${JSON.stringify(lock)});
			fs.writeFileSync(${JSON.stringify(ready)}, "");
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
			const rows = JSON.parse(fs.readFileSync(${JSON.stringify(file())}, "utf8"));
			Object.assign(rows["prune-markers"], { finishedAt: ${JSON.stringify(finishedAt)}, ok: true });
			fs.writeFileSync(${JSON.stringify(file())}, JSON.stringify(rows));
			fs.rmSync(${JSON.stringify(lock)}, { recursive: true });`,
			{},
		);
		await waitUntil("the closer to hold the lock", () => fs.existsSync(ready));
		recordRun("prune-markers", () => {
			expect(readRows()["prune-markers"]).toMatchObject({
				deaths: 0,
				lastFinishedAt: finishedAt,
			});
		});
		expect(await exitCodeOf(closer)).toBe(0);
		expect(readRows()["prune-markers"]).toMatchObject({
			deaths: 0,
			finishedAt: expect.any(String),
			ok: true,
		});
	});

	it("leaves a newer run's open row when an older run closes, so its death still counts #7730, paired with 'closes with ok true once the work returns'", () => {
		const newerOpen = Date.now() + 1000;
		recordRun("prune-markers", () => {
			openRun("prune-markers", newerOpen);
		});
		expect(readRows()["prune-markers"]).toMatchObject({
			startedAt: new Date(newerOpen).toISOString(),
		});
		expect(readRows()["prune-markers"].finishedAt).toBeUndefined();
		openRun("prune-markers", newerOpen + PAST_GRACE);
		expect(readRows()["prune-markers"].deaths).toBe(1);
	});

	// #7540
	it("still lands the write, without throwing, past the wait on a lock another writer holds", () => {
		fs.mkdirSync(lockOf(file()));
		expect(() => openRun("prune-markers")).not.toThrow();
		expect(readRows()["prune-markers"]).toMatchObject({
			startedAt: expect.any(String),
			deaths: 0,
		});
	});

	it("still lands the write, without throwing, when the lock itself throws", () => {
		fs.mkdirSync(lockOf(file()));
		const statSync = fs.statSync;
		const spy = vi.spyOn(fs, "statSync").mockImplementation(((
			p: fs.PathLike,
			o?: fs.StatSyncOptions,
		) => {
			if (p === lockOf(file()))
				throw Object.assign(new Error("EACCES"), { code: "EACCES" });
			return statSync(p, o);
		}) as typeof fs.statSync);
		try {
			expect(() => recordRun("prune-markers", () => 1)).not.toThrow();
		} finally {
			spy.mockRestore();
		}
		expect(readRows()["prune-markers"].finishedAt).toEqual(expect.any(String));
	});
});

describe("the job list", () => {
	it("names exactly the two children that record themselves", () => {
		expect(JOBS).toEqual(["prune-markers", "retire-stale-containers"]);
	});
});
