// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDB, PDB_KEY, writeCdb } from "./cdb-fake.ts";
import { readFlagged, scanAndReport } from "./pfn-scan-host.js";
import { writePowershell } from "./powershell-fake.ts";
import { writeWslpath } from "./wslpath-fake.ts";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "pfn-scan-host-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("readFlagged", () => {
	it("reads a scan's flagged PFNs, and null for one absent or torn", () => {
		const file = path.join(dir, "live.dmp.pfnscan.json");
		expect(readFlagged(file)).toBeNull();
		fs.writeFileSync(file, "{");
		expect(readFlagged(file)).toBeNull();
		fs.writeFileSync(file, JSON.stringify({ flagged: [{ pfn: "0x953de" }] }));
		expect(readFlagged(file)).toEqual(["0x953de"]);
	});
});

describe("scanAndReport", () => {
	const scanWith = (cdb: { exit?: number; reads?: boolean }) => {
		const diag = path.join(dir, "diag");
		fs.mkdirSync(path.join(diag, "sym", PDB, PDB_KEY), { recursive: true });
		fs.writeFileSync(path.join(diag, "sym", PDB, PDB_KEY, PDB), "");
		vi.stubEnv("WFC_DIAG_DIR", diag);
		vi.stubEnv("WFC_WSLPATH", writeWslpath(path.join(dir, "bin")));
		vi.stubEnv("WFC_CDB", writeCdb(path.join(dir, "bin"), cdb));
		vi.stubEnv("WFC_POWERSHELL", writePowershell(path.join(dir, "bin")).bin);
		const dump = path.join(dir, "live.dmp");
		fs.writeFileSync(dump, "");
		return () => {
			const r = scanAndReport(dump, undefined);
			return {
				...r,
				json: JSON.parse(fs.readFileSync(`${dump}.pfnscan.json`, "utf8")),
			};
		};
	};

	it("reads every entry the dump's RAM run holds into the scan's JSON, then clears its work directory", () => {
		const { flagged, json } = scanWith({})();
		expect(flagged).toBe(0);
		expect(json.read).toBe("16");
		expect(json.ptes.unread).toBe("the dump is not a bitmap dump");
		expect(fs.readdirSync(path.join(dir, "diag"))).toEqual(["sym"]);
	});

	it("throws on a non-zero cdb exit", () => {
		expect(scanWith({ exit: 3 })).toThrow(
			/^cdb exited \d+: The system cannot find the file specified\.$/,
		);
	});

	it("throws where the scan read no entry", () => {
		expect(scanWith({ reads: false })).toThrow(
			"no PFN entry could be read from the dump",
		);
	});
});
