import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Ledger, updateLedger } from "./keyed-ledger.mts";

interface Row {
	key: string;
	n: number;
}

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-keyed-ledger-"));
});
afterEach(() => {
	vi.restoreAllMocks();
	fs.rmSync(dir, { recursive: true, force: true });
});

const buildLedger = (): Ledger<Row> => ({
	file: path.join(dir, "ledger.json"),
	isRow: (v): v is Row =>
		typeof v === "object" && v !== null && "key" in v && "n" in v,
	keyOf: (row) => row.key,
	mkdir: false,
});
const readRows = () =>
	JSON.parse(fs.readFileSync(buildLedger().file, "utf8")) as Record<
		string,
		Row
	>;

describe("updateLedger's unlocked fallback", () => {
	it("lets a build's own throw escape, building once", () => {
		const build = vi.fn(() => {
			throw new Error("bad row");
		});
		expect(() => updateLedger(buildLedger(), build)).toThrow("bad row");
		expect(build).toHaveBeenCalledTimes(1);
	});

	it("returns the landed row, building once, when releasing the lock throws", () => {
		const lock = `${buildLedger().file}.dlock`;
		const rmSync = fs.rmSync;
		vi.spyOn(fs, "rmSync").mockImplementation(((
			p: fs.PathLike,
			o?: fs.RmOptions,
		) => {
			if (p === lock)
				throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
			return rmSync(p, o);
		}) as typeof fs.rmSync);
		const build = vi.fn(() => ({ key: "a", n: 1 }));
		expect(updateLedger(buildLedger(), build)).toEqual({ key: "a", n: 1 });
		expect(build).toHaveBeenCalledTimes(1);
		expect(readRows()).toEqual({ a: { key: "a", n: 1 } });
	});
});
