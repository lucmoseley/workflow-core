import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeLedgerRow, type Ledger, updateLedger } from "./keyed-ledger.mts";

interface Row {
	key: string;
	n: number;
}

const AS_ROOT = typeof process.getuid === "function" && process.getuid() === 0;

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-keyed-ledger-"));
});
afterEach(() => {
	const pinned = path.join(lockPath(), "pinned");
	if (fs.existsSync(pinned)) fs.chmodSync(pinned, 0o755);
	fs.rmSync(dir, { recursive: true, force: true });
});

const buildLedger = (): Ledger<Row> => ({
	file: path.join(dir, "ledger.json"),
	isRow: (v): v is Row =>
		typeof v === "object" && v !== null && "key" in v && "n" in v,
	keyOf: (row) => row.key,
	mkdir: false,
});
const lockPath = () => `${buildLedger().file}.dlock`;
const readRows = () =>
	JSON.parse(fs.readFileSync(buildLedger().file, "utf8")) as Record<
		string,
		Row
	>;

describe("updateLedger", () => {
	it("lands the row under the lock and leaves no lock behind", () => {
		const build = vi.fn(() => {
			expect(fs.existsSync(lockPath())).toBe(true);
			return { key: "a", n: 1 };
		});
		expect(updateLedger(buildLedger(), build)).toEqual({ key: "a", n: 1 });
		expect(readRows()).toEqual({ a: { key: "a", n: 1 } });
		expect(fs.existsSync(lockPath())).toBe(false);
	});

	it("lets a build's own throw escape, building once #7699, paired with 'lands the row under the lock and leaves no lock behind'", () => {
		const build = vi.fn(() => {
			throw new Error("bad row");
		});
		expect(() => updateLedger(buildLedger(), build)).toThrow("bad row");
		expect(build).toHaveBeenCalledTimes(1);
	});

	it.skipIf(AS_ROOT)(
		"returns the landed row, building once, when releasing the lock throws #7699, paired with 'lands the row under the lock and leaves no lock behind'",
		() => {
			const build = vi.fn(() => {
				const pinned = path.join(lockPath(), "pinned");
				fs.mkdirSync(pinned);
				fs.writeFileSync(path.join(pinned, "x"), "");
				fs.chmodSync(pinned, 0o555);
				return { key: "a", n: 1 };
			});
			expect(updateLedger(buildLedger(), build)).toEqual({ key: "a", n: 1 });
			expect(build).toHaveBeenCalledTimes(1);
			expect(readRows()).toEqual({ a: { key: "a", n: 1 } });
		},
	);
});

describe("closeLedgerRow (#7730)", () => {
	interface Run {
		key: string;
		startedAt: string;
		finishedAt?: string;
	}
	const buildRunLedger = (): Ledger<Run> => ({
		file: path.join(dir, "runs.json"),
		isRow: (v): v is Run =>
			typeof v === "object" && v !== null && "key" in v && "startedAt" in v,
		keyOf: (row) => row.key,
		mkdir: false,
	});
	const readRuns = () =>
		JSON.parse(fs.readFileSync(buildRunLedger().file, "utf8")) as Record<
			string,
			Run
		>;
	const open = (startedAt: string) =>
		updateLedger(buildRunLedger(), () => ({ key: "a", startedAt }));

	it("closes the row its own open wrote", () => {
		const mine = open("t1");
		closeLedgerRow(buildRunLedger(), { ...mine, finishedAt: "t2" });
		expect(readRuns().a).toEqual({
			key: "a",
			startedAt: "t1",
			finishedAt: "t2",
		});
	});

	it("leaves a newer open of the same key intact, returning it", () => {
		const mine = open("t1");
		const newer = open("t2");
		expect(
			closeLedgerRow(buildRunLedger(), { ...mine, finishedAt: "t3" }),
		).toEqual(newer);
		expect(readRuns().a).toEqual(newer);
	});

	it("lands the close where the row is gone", () => {
		closeLedgerRow(buildRunLedger(), {
			key: "a",
			startedAt: "t1",
			finishedAt: "t2",
		});
		expect(readRuns().a).toEqual({
			key: "a",
			startedAt: "t1",
			finishedAt: "t2",
		});
	});
});
