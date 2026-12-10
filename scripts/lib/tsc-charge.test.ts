// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate } from "./git-fixture.ts";
import { chargeMb } from "./launch-charge.js";
import {
	capKills,
	coldTscMb,
	outgrown,
	readTscPeaks,
	tscPeakLogPath,
	warmTscMb,
} from "./tsc-charge.mts";

const SEED_7 = 2050;
const SEED_5 = 2045;
const HOUR_MS = 60 * 60 * 1000;

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-charge-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const buildRow = (
	peakMb: number,
	cold: boolean,
	{ major = 7 as number | null, hoursAgo = 1, now = Date.now() } = {},
) => ({
	at: new Date(now - hoursAgo * HOUR_MS).toISOString(),
	session: "s1",
	peakMb,
	cold,
	major,
	chargeMb: SEED_7,
	code: 0,
	wallS: 12,
	command: "sh -c tsc",
});

const repo = defineTemplate((root) => {
	execFileSync("git", ["init", "-q", root]);
});

const checkout = (rows: object[] | null) => {
	repo.instantiate(dir);
	const file = tscPeakLogPath(dir);
	if (file === null) throw new Error("no log path for a git checkout");
	if (rows !== null)
		fs.writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
	return dir;
};

const fullWindow = () =>
	Array.from({ length: 100 }, (_, i) =>
		buildRow(1901 + i, true, { hoursAgo: 100 - i }),
	);

describe("the derived tsc charge (#7340)", () => {
	it("charges a full window its p99 plus 50 MB, below the seed if the peaks are, and the warm cap 300 MB under it", () => {
		const root = checkout(fullWindow());
		expect(chargeMb({ kind: "tsc", major: 7, root })).toBe(2049);
		expect(chargeMb({ kind: "tsc", major: 7, warm: true, root })).toBe(1749);
		expect(warmTscMb(7, root)).toBe(1749);
	});

	it("charges a thin window above the seed its highest peak plus 50 MB", () => {
		const root = checkout([buildRow(1900, true), buildRow(2100, true)]);
		expect(coldTscMb(7, root)).toBe(2150);
		expect(warmTscMb(7, root)).toBe(1850);
	});

	it("charges the seed where the log is empty, absent or unreadable, or no checkout is named", () => {
		const root = checkout([]);
		expect(coldTscMb(7, root)).toBe(SEED_7);
		fs.rmSync(tscPeakLogPath(root) as string);
		expect(coldTscMb(7, root)).toBe(SEED_7);
		fs.mkdirSync(tscPeakLogPath(root) as string);
		expect(coldTscMb(7, root)).toBe(SEED_7);
		expect(coldTscMb(7, undefined)).toBe(SEED_7);
		expect(warmTscMb(7, undefined)).toBe(SEED_7 - 300);
		expect(coldTscMb(5, undefined)).toBe(SEED_5);
	});

	it("leaves out a run its cap killed, a run older than 7 days, a warm run and another major's", () => {
		const root = checkout([
			...fullWindow(),
			{ ...buildRow(2500, true), capKilled: true },
			buildRow(2600, true, { hoursAgo: 8 * 24 }),
			buildRow(2700, false),
			buildRow(2800, true, { major: 5 }),
		]);
		expect(coldTscMb(7, root)).toBe(2049);
		expect(coldTscMb(5, root)).toBe(2850);
	});

	it("charges an unknown major the highest of the seeded majors' charges, and runs no unknown major warm", () => {
		const root = checkout([buildRow(2300, true, { major: 5 })]);
		expect(coldTscMb(null, root)).toBe(2350);
		expect(coldTscMb(6, root)).toBe(2350);
		expect(warmTscMb(5, root)).toBeNull();
		expect(warmTscMb(null, root)).toBeNull();
	});

	it("re-reads the log once it changes", () => {
		const root = checkout([buildRow(2100, true)]);
		expect(coldTscMb(7, root)).toBe(2150);
		const file = tscPeakLogPath(root) as string;
		fs.appendFileSync(file, `${JSON.stringify(buildRow(2200, true))}\n`);
		expect(coldTscMb(7, root)).toBe(2250);
	});
});

describe("outgrown", () => {
	const now = Date.parse("2026-12-10T00:00:00.000Z");

	it("judges each cold run in the window against the charge derived from the runs before it", () => {
		const rows = [
			buildRow(2000, true, { hoursAgo: 30, now }),
			buildRow(2051, true, { hoursAgo: 20, now }),
			buildRow(2100, true, { hoursAgo: 10, now }),
			buildRow(2100, true, { hoursAgo: 9, now }),
		];
		expect(outgrown(rows, now)).toEqual({
			cold: 4,
			over: [{ ...rows[1], derivedMb: SEED_7 }],
		});
	});

	it("leaves out runs outside the window, warm runs and runs their cap killed", () => {
		const rows = [
			buildRow(2600, true, { hoursAgo: 8 * 24, now }),
			buildRow(2600, false, { now }),
			{ ...buildRow(2600, true, { now }), capKilled: true },
		];
		expect(outgrown(rows, now)).toEqual({ cold: 0, over: [] });
	});
});

describe("capKills", () => {
	it("counts the runs a cap held, and those it killed", () => {
		const capped = { ...buildRow(900, false), capMb: 1750, capKilled: false };
		expect(
			capKills([
				buildRow(900, false),
				buildRow(1800, true),
				capped,
				{ ...capped, capMb: 1812, peakMb: 1812, capKilled: true },
			]),
		).toEqual({ capped: 2, killed: 1 });
	});
});

describe("readTscPeaks", () => {
	it("is null where no log exists, and counts rows without a peak as bad", () => {
		const file = path.join(dir, "peaks.jsonl");
		expect(readTscPeaks(file)).toBeNull();
		const row = buildRow(1, true);
		fs.writeFileSync(file, `${JSON.stringify(row)}\n{"at":"x"}\nnot json\n`);
		expect(readTscPeaks(file)).toEqual({ rows: [row], bad: 2 });
	});
});
