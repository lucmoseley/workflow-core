// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDB, PDB_KEY, writeCdb } from "./lib/cdb-fake.ts";
import { writeFakeBin } from "./lib/fake-bin.ts";
import { buildPrintedAnswer, stubGhRoutes } from "./lib/gh-stub.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { writePowershell } from "./lib/powershell-fake.ts";
import { writeWevtutil } from "./lib/wevtutil-fake.ts";
import { writeWslpath } from "./lib/wslpath-fake.ts";

const WATCH = path.join(__dirname, "pfn-watch.mts");
const TRACKER = "o/tracker";
const COMMENT = `issue comment 4264 --repo ${TRACKER} --body-file -`;
const NEW_DUMP = "watch-261211-120000.dmp";

let dir: string;
const at = (...p: string[]) => path.join(dir, ...p);
const write = (file: string, body = "", mtime?: number) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, body);
	if (mtime !== undefined) fs.utimesSync(file, mtime / 1000, mtime / 1000);
};
const clean = JSON.stringify({ flagged: [] });

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "pfn-watch-"));
	write(at("diag", "sym", PDB, PDB_KEY, PDB));
	fs.mkdirSync(at("diag", "dumps"));
	write(
		at(".claude", "workflow-core.json"),
		JSON.stringify({ tracker: TRACKER }),
	);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const watch = ({ cdbExit = 0, args = [] as string[] } = {}) => {
	const bin = at("bin");
	const r = keptSpawn("boundary").spawnSync(
		process.execPath,
		[WATCH, ...args],
		{
			encoding: "utf8",
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: dir,
				WFC_DIAG_DIR: at("diag"),
				WFC_WSLPATH: writeWslpath(bin),
				WFC_CDB: writeCdb(bin, { exit: cdbExit }),
				WFC_POWERSHELL: writePowershell(bin).bin,
				WFC_WEVTUTIL: writeWevtutil(bin, [Date.now() - 3_600_000]),
				WFC_SCHTASKS: writeFakeBin(
					bin,
					"schtasks.exe",
					`[ "$3" = "PFN watch live dump" ] || exit 1
: > ${at("diag", "dumps", NEW_DUMP)}
printf '2026-12-11T12:00:00 ok path=C:\\\\x bytes=9\\r\\n' >> ${at("diag", "dumps.log")}`,
				),
				WFC_GH: stubGhRoutes(
					dir,
					{ [COMMENT]: buildPrintedAnswer("https://x/1#issuecomment-1\n") },
					{ log: at("gh.log"), bodies: at("gh.bodies") },
				).gh,
			},
		},
	);
	const read = (f: string) =>
		fs.existsSync(at(f)) ? fs.readFileSync(at(f), "utf8") : "";
	return { ...r, gh: read("gh.log"), bodies: read("gh.bodies") };
};

describe("pfn-watch", () => {
	it("exits 2 on an argument, printing the usage", () => {
		const r = watch({ args: ["extra"] });
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("usage: node scripts/pfn-watch.mts");
	});

	it("dumps, scans the new dump clean, prunes to three clean dumps and posts nothing", () => {
		for (const t of ["060000", "080000", "100000"]) {
			write(at("diag", "dumps", `watch-261211-${t}.dmp`));
			write(
				at("diag", "dumps", `watch-261211-${t}.dmp${".pfnscan.json"}`),
				clean,
			);
		}
		const r = watch();
		expect(r.stderr).toContain(`${NEW_DUMP}: 0 flagged (clean)`);
		expect(r.status).toBe(0);
		expect(fs.readdirSync(at("diag", "dumps")).sort()).toEqual([
			"watch-261211-060000.dmp.pfnscan.json",
			"watch-261211-080000.dmp",
			"watch-261211-080000.dmp.pfnscan.json",
			"watch-261211-100000.dmp",
			"watch-261211-100000.dmp.pfnscan.json",
			NEW_DUMP,
			`${NEW_DUMP}.pfnscan.json`,
		]);
		expect(fs.readFileSync(at("diag", "pfn-watch.log"), "utf8")).toMatch(
			/^\S+ clean\n$/,
		);
		expect(r.gh).toBe("");
	});

	it("marks a failed scan, posts once on #4264, and on the next failing run only logs", () => {
		const first = watch({ cdbExit: 3 });
		expect(first.status).toBe(1);
		expect(
			fs.existsSync(at("diag", "dumps", `${NEW_DUMP}.pfnscan.failed`)),
		).toBe(true);
		expect(first.gh).toBe(`${COMMENT}\n`);
		expect(first.bodies).toContain(
			`**The PFN watch run failed** (#7712): the PFN scan of ${NEW_DUMP} failed: cdb exited`,
		);
		const again = watch({ cdbExit: 3 });
		expect(again.status).toBe(1);
		expect(again.gh).toBe(`${COMMENT}\n`);
		expect(
			fs
				.readFileSync(at("diag", "pfn-watch.log"), "utf8")
				.split("\n")
				.filter((l) => / failed /.test(l)),
		).toHaveLength(2);
	});
});

describe("the host's dump folder and evidence", () => {
	const boot = Date.now() - 3_600_000;
	beforeEach(() => {
		vi.stubEnv("WFC_DIAG_DIR", at("diag"));
		vi.stubEnv("WFC_WEVTUTIL", writeWevtutil(at("bin"), [boot]));
	});
	afterEach(() => vi.unstubAllEnvs());

	it("reads each watch dump's state oldest first: a flag no earlier scan raised is dirty, a flag raised before is a repeat", async () => {
		const dumps = at("diag", "dumps");
		const scan = (name: string, body: string) =>
			write(path.join(dumps, `${name}.pfnscan.json`), body);
		const flagged = (pfn: string) => JSON.stringify({ flagged: [{ pfn }] });
		scan("live-261204-070010.dmp", flagged("0x1"));
		for (const t of ["02", "04", "06", "08", "10", "12"])
			write(path.join(dumps, `watch-261211-${t}0000.dmp`));
		scan("watch-261211-020000.dmp", flagged("0x1"));
		scan("watch-261211-040000.dmp", flagged("0x2"));
		scan("watch-261211-060000.dmp", clean);
		write(path.join(dumps, "watch-261211-080000.dmp.pfnscan.failed"), "x");
		scan("watch-261211-100000.dmp", "{");
		const { ports } = await import("./lib/pfn-watch-host.mts");
		expect(ports.listDumps()).toEqual([
			{ name: "watch-261211-020000.dmp", state: "repeat" },
			{ name: "watch-261211-040000.dmp", state: "dirty" },
			{ name: "watch-261211-060000.dmp", state: "clean" },
			{ name: "watch-261211-080000.dmp", state: "failed" },
			{ name: "watch-261211-100000.dmp", state: "unscanned" },
			{ name: "watch-261211-120000.dmp", state: "unscanned" },
		]);
	});

	it("copies only the trace and counter files written since the last Windows boot, and none for a dump older than it", async () => {
		write(at("etw", "WdDiag.etl.001"), "old", boot - 1000);
		write(at("etw", "WdDiag.etl.002"), "now", boot + 1000);
		write(at("perf", "WdPerf_old.csv"), "old", boot - 1000);
		write(at("perf", "WdPerf_now.csv"), "now", boot + 1000);
		write(at("diag", "dumps", NEW_DUMP));
		const { ports } = await import("./lib/pfn-watch-host.mts");
		expect(ports.saveEvidence(NEW_DUMP)).toBe(
			`Copied beside the dump, as \`${NEW_DUMP}.evidence\\\`: etw\\WdDiag.etl.002, perf\\WdPerf_now.csv.`,
		);
		write(at("diag", "dumps", "watch-261210-000000.dmp"), "", boot - 5000);
		expect(ports.saveEvidence("watch-261210-000000.dmp")).toBe(
			"Boot trace and counters not copied: the dump predates the latest Windows boot.",
		);
	});
});
