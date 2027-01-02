// @vitest-environment node

import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { readTreePssKb } from "./admission.js";
import { readProcCwd } from "./claude-sessions.js";
import { sample } from "./cpu-sample.js";
import { mkScratchDir } from "./git-fixture.ts";
import {
	buildLaunchEntry,
	buildLoadavgLine,
	buildSmapsRollup,
	buildStatLine,
	buildUptimeLine,
	makeProcRoot,
	USER_HZ,
	writeCwd,
	writeEnviron,
	writeGuestDisk,
} from "./proc-fake.ts";
import { FIELD, parseStatFields } from "./proc-stat.js";
import {
	ageSeconds,
	readArgv,
	readCgroup,
	readProcTable,
	readUptime,
} from "./proc-table.js";
import { readCarriedWeight } from "./suite-handoff.js";
import { readGuestDisk } from "./wsl-disk-host.js";

const PATH = `PATH=${process.env.PATH ?? "/bin"}`;

const CASES: [string, string[]][] = [
	[
		"a part-suite",
		[PATH, buildLaunchEntry({ resolvedFiles: 7, wholeSlot: false })],
	],
	[
		"a whole run",
		[PATH, buildLaunchEntry({ resolvedFiles: null, wholeSlot: true })],
	],
	["no record", [PATH]],
	["a record carrying no weight", [PATH, buildLaunchEntry({ isolated: true })]],
];

const hasProc = fs.existsSync("/proc/self/environ");

describe.skipIf(!hasProc)(
	"the fake /proc against a real process's (needs Linux /proc)",
	() => {
		const fake = mkScratchDir("proc-");
		const children: ChildProcess[] = [];
		afterEach(() => {
			for (const child of children.splice(0)) child.kill();
		});
		afterAll(() => fs.rmSync(fake, { recursive: true, force: true }));

		it.each(CASES)("reads %s the same off both", async (_what, entries) => {
			const env = Object.fromEntries(
				entries.map((e) => [
					e.slice(0, e.indexOf("=")),
					e.slice(e.indexOf("=") + 1),
				]),
			);
			const child = spawn("sleep", ["30"], { env, stdio: "ignore" });
			children.push(child);
			const pid = child.pid as number;
			// `spawn` can fire before the kernel shows the new image's environ (#8765).
			await vi.waitFor(() =>
				expect(fs.readFileSync(`/proc/${pid}/environ`, "utf8")).toContain(PATH),
			);
			expect(readCarriedWeight(writeEnviron(fake, pid, entries), fake)).toEqual(
				readCarriedWeight(pid, "/proc"),
			);
		});
	},
);

describe.skipIf(!hasProc)("a fake cwd link (needs Linux /proc)", () => {
	it("reads back through readProcCwd as a real process's does", () => {
		const fake = mkScratchDir("proc-cwd-");
		try {
			const pid = String(process.pid);
			writeCwd(fake, pid, process.cwd());
			expect(readProcCwd(pid, fake)).toBe(readProcCwd(pid));
			expect(readProcCwd(pid)).toBe(fs.realpathSync(process.cwd()));
		} finally {
			fs.rmSync(fake, { recursive: true, force: true });
		}
	});
});

const realStat = hasProc
	? fs.readFileSync(`/proc/${process.pid}/stat`, "utf8")
	: "";
const comm = realStat.slice(
	realStat.indexOf("(") + 1,
	realStat.lastIndexOf(")"),
);

function readLive() {
	const live = readProcTable("/proc")?.procs.get(process.pid);
	const uptime = readUptime("/proc");
	if (!live || uptime === null) throw new Error("/proc did not read");
	return { live, uptime };
}

describe.skipIf(!hasProc)("a fake /proc entry for this process", () => {
	let fake: ReturnType<typeof makeProcRoot>;
	afterEach(() => fake.remove());

	it("reads its parent and age from the fields Node reports", () => {
		fake = makeProcRoot();
		const { live, uptime } = readLive();

		expect(live.ppid).toBe(process.ppid);
		expect(Math.abs(ageSeconds(live, uptime) - process.uptime())).toBeLessThan(
			2,
		);
	});

	it("writes stat and uptime lines shaped as the kernel writes them", () => {
		fake = makeProcRoot();
		const { live } = readLive();
		const realUptime = fs.readFileSync("/proc/uptime", "utf8");

		expect(
			parseStatFields(buildStatLine(process.pid, { comm, ...live })),
		).toHaveLength(parseStatFields(realStat)?.length ?? -1);
		expect(buildUptimeLine(Number.parseFloat(realUptime))).toMatch(
			/^\d+\.\d\d \d+\.\d\d\n$/,
		);
		expect(realUptime).toMatch(/^\d+\.\d\d \d+\.\d\d\n$/);
	});

	it("writes user CPU ticks in the field the kernel spends them in", () => {
		const fields = parseStatFields(
			fs.readFileSync(`/proc/${process.pid}/stat`, "utf8"),
		);
		const ticks = (process.cpuUsage().user / 1e6) * USER_HZ;
		const real = Number(fields?.[FIELD.utime]);

		// guess, #5157
		expect(Math.abs(real - ticks)).toBeLessThan(Math.max(5, ticks * 0.05));
		const built = parseStatFields(
			buildStatLine(process.pid, { comm, utime: real, startTicks: 1 }),
		);
		expect(Number(built?.[FIELD.utime])).toBe(real);
		expect(Number(built?.[FIELD.stime])).toBe(0);
	});

	it("reads back through readProcTable as it reads from /proc", () => {
		const { live, uptime } = readLive();
		fake = makeProcRoot(uptime);
		const { ppid, pgid, argv } = live;
		fake.proc(process.pid, {
			ppid,
			pgid,
			comm,
			argv,
			ageS: ageSeconds(live, uptime),
		});

		expect(readProcTable(fake.root)?.procs.get(process.pid)).toEqual(live);
		expect(readUptime(fake.root)).toBe(uptime);
	});

	it("writes comm as the kernel writes it (#8575)", () => {
		fake = makeProcRoot();
		fake.proc(process.pid, { comm });

		expect(fs.readFileSync(`${fake.root}/${process.pid}/comm`, "utf8")).toBe(
			fs.readFileSync(`/proc/${process.pid}/comm`, "utf8"),
		);
	});

	it("reads its cgroup through readCgroup as from /proc (#7860)", () => {
		const real = readCgroup(process.pid);
		expect(real).toMatch(/^\//);
		fake = makeProcRoot();
		fake.proc(process.pid, { cgroup: real ?? "" });

		expect(readCgroup(process.pid, fake.root)).toBe(real);
	});

	it("reads one pid's argv through readArgv as from /proc, and null for a pid with no entry (#5973)", () => {
		const { live, uptime } = readLive();
		fake = makeProcRoot(uptime);
		const { ppid, pgid, argv } = live;
		fake.proc(process.pid, {
			ppid,
			pgid,
			comm,
			argv,
			ageS: ageSeconds(live, uptime),
		});

		expect(readArgv(process.pid, fake.root)).toEqual(argv);
		expect(readArgv(process.pid)).toEqual(argv);
		expect(readArgv(2 ** 31 - 1, fake.root)).toBeNull();
	});
});

describe.skipIf(!hasProc)("a fake smaps_rollup (needs Linux /proc)", () => {
	it("writes its lines as the real rollup holds them, in order, and reads back", () => {
		const real = fs.readFileSync(`/proc/${process.pid}/smaps_rollup`, "utf8");
		const kb = (key: string) =>
			Number(real.match(new RegExp(`^${key}:\\s+(\\d+) kB$`, "m"))?.[1]);
		const built = buildSmapsRollup({
			rssKb: kb("Rss"),
			pssKb: kb("Pss"),
			pssDirtyKb: kb("Pss_Dirty"),
			sharedCleanKb: kb("Shared_Clean"),
		});
		const realLines = real.split("\n");
		const [header, ...lines] = built.split("\n").filter(Boolean);
		const rollupHeader = /^[0-9a-f]+-[0-9a-f]+ ---p 0+ 00:00 0 +\[rollup\]$/;

		expect(realLines[0]).toMatch(rollupHeader);
		expect(header).toMatch(rollupHeader);
		const at = lines.map((line) => realLines.indexOf(line));
		expect(at).not.toContain(-1);
		expect(at).toEqual([...at].sort((a, b) => a - b));

		const fake = mkScratchDir("proc-smaps-");
		try {
			fs.mkdirSync(`${fake}/${process.pid}`);
			fs.writeFileSync(`${fake}/${process.pid}/smaps_rollup`, built);
			vi.stubEnv("WFC_PROC", fake);
			expect(readTreePssKb(process.pid)).toBe(kb("Pss"));
		} finally {
			fs.rmSync(fake, { recursive: true, force: true });
		}
	});
});

describe.skipIf(!hasProc)("a fake loadavg line (needs Linux /proc)", () => {
	it("has the real line's shape, and reads back as the real one does", () => {
		const shape = /^\d+\.\d\d \d+\.\d\d \d+\.\d\d \d+\/\d+ \d+\n$/;
		expect(fs.readFileSync("/proc/loadavg", "utf8")).toMatch(shape);
		expect(buildLoadavgLine(3.5)).toMatch(shape);
		vi.stubEnv("WFC_LOADAVG", "");
		expect(Number.isFinite(sample()?.load1)).toBe(true);

		const fake = mkScratchDir("proc-loadavg-");
		try {
			fs.writeFileSync(`${fake}/loadavg`, buildLoadavgLine(3.5));
			vi.stubEnv("WFC_LOADAVG", `${fake}/loadavg`);
			expect(sample()?.load1).toBe(3.5);
		} finally {
			fs.rmSync(fake, { recursive: true, force: true });
		}
	});
});

const realGuest = hasProc ? readGuestDisk() : { why: "no /proc" };
describe.skipIf("why" in realGuest)(
	"a fake guest disk (needs / on a named disk)",
	() => {
		it("reads back as the real one does, its size matching sysfs's", () => {
			const source = fs
				.readFileSync("/proc/self/mountinfo", "utf8")
				.split("\n")
				.filter((l) => l.split(" ")[4] === "/")
				.map((l) => l.split(" - ")[1]?.split(" ")[1] ?? "")
				.at(-1) as string;
			const device = source.replace("/dev/", "");
			const sectors = Number(
				fs.readFileSync(`/sys/class/block/${device}/size`, "utf8"),
			);
			expect(realGuest).toMatchObject({ sizeBytes: sectors * 512 });

			const fake = mkScratchDir("proc-guest-");
			try {
				writeGuestDisk(fake, sectors * 512, device);
				vi.stubEnv("WFC_PROC", fake);
				expect(readGuestDisk()).toMatchObject({ sizeBytes: sectors * 512 });
			} finally {
				fs.rmSync(fake, { recursive: true, force: true });
			}
		});
	},
);
