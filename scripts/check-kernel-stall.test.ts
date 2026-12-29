// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildDmesgLine, writeDmesg } from "./lib/dmesg-fake.ts";
import {
	buildKernelLine,
	writeFailingJournalctl,
	writeJournalctl,
} from "./lib/journalctl-fake.ts";
import {
	stallBootLines,
	writeKernelConfig,
} from "./lib/kernel-stall-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { writeSchedClock } from "./lib/sched-clock-fake.ts";
import { writeWevtutil } from "./lib/wevtutil-fake.ts";

const SCRIPT = path.join(__dirname, "check-kernel-stall.js");

const CLEAN = [
	buildKernelLine(
		Date.parse("2026-10-07T15:18:35+00:00"),
		"Booting Linux on physical CPU 0x0000000000",
	),
	buildKernelLine(
		Date.parse("2026-10-08T01:12:01+00:00"),
		"hv_balloon: Max. dynamic memory size: 10240 MB",
	),
];
const STALL_STAMP = "2026-10-07T14:43:24+00:00";
const STALL_MSG = "rcu: INFO: rcu_preempt detected stalls on CPUs/tasks:";
const STALL_LINE = buildKernelLine(Date.parse(STALL_STAMP), STALL_MSG);
const DMESG_STALL = buildDmesgLine(
	Date.parse("2026-10-07T22:43:24Z"),
	STALL_MSG,
);
const STALLED = [
	...CLEAN,
	STALL_LINE,
	buildKernelLine(
		Date.parse(STALL_STAMP),
		"rcu: rcu_preempt kthread timer wakeup did not happen for 2502 jiffies",
	),
	buildKernelLine(Date.parse("2026-10-07T14:45:13+00:00"), STALL_MSG),
];

const TWO_BOOTS = [
	{
		id: "a".repeat(32),
		from: Date.parse("2026-11-12T12:16:57Z"),
		to: Date.parse("2026-11-16T10:37:36Z"),
	},
	{
		id: "b".repeat(32),
		from: Date.parse("2026-11-16T10:38:08Z"),
		to: Date.parse("2026-11-16T15:53:28Z"),
	},
];

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "kernel-stall-"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

function logFile(lines: string[]): string {
	const at = path.join(dir, "kernel.log");
	fs.writeFileSync(at, `${lines.join("\n")}\n`);
	return at;
}

const absent = () => path.join(dir, "no-such-reader");

const kernelConfig = (hz: number) =>
	writeKernelConfig(path.join(dir, `config-${hz}.gz`), hz);

const clock = (move: { runtime: number; busy: number }) =>
	writeSchedClock(path.join(dir, `clock-${move.runtime}-${move.busy}`), move);
const RUNNING = { runtime: 2.05, busy: 2 };
const FROZEN = { runtime: 0, busy: 2 };

function run(args: string[], env: Record<string, string>) {
	const base: NodeJS.ProcessEnv = { ...process.env, GITHUB_ACTIONS: "" };
	delete base.WFC_KERNEL_LOG;
	delete base.WFC_JOURNALCTL;
	delete base.WFC_DMESG;
	return runInProcess(SCRIPT, args, {
		env: {
			...base,
			WFC_SCHED_CLOCK: clock(RUNNING),
			WFC_KERNEL_CONFIG: kernelConfig(250),
			WFC_WEVTUTIL: absent(),
			...env,
		},
	});
}

describe("at session start (--notify)", () => {
	it("prints the warning and the recovery steps on a stalled boot", () => {
		const r = run(["--notify"], { WFC_KERNEL_LOG: logFile(STALLED) });
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("KERNEL-STALL");
		expect(r.stdout).toContain(STALL_STAMP);
		expect(r.stdout).toContain("(2 so far)");
		expect(r.stdout).toContain("sync");
		expect(r.stdout).toContain("wsl --shutdown");
	});

	it("prints nothing on a clean boot", () => {
		const r = run(["--notify"], { WFC_KERNEL_LOG: logFile(CLEAN) });
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
	});

	it("keys on the self-detected form too", () => {
		const r = run(["--notify"], {
			WFC_KERNEL_LOG: logFile([
				...CLEAN,
				"2026-09-27T13:10:19+08:00 Luctop kernel: rcu: INFO: rcu_preempt self-detected stall on CPU",
			]),
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("2026-09-27T13:10:19+08:00");
	});

	it("does not key on clock-change lines, which healthy boots carry too", () => {
		const r = run(["--notify"], {
			WFC_KERNEL_LOG: logFile([
				...CLEAN,
				"2026-10-08T10:00:00+08:00 Luctop systemd-resolved[1]: Clock change detected. Flushing caches.",
			]),
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
	});
});

describe("a plain run, which scripts/dispatch-sessions.js refuses on", () => {
	it("exits 1 on a stall, naming the first stall's time, its count and the recovery", () => {
		const r = run([], { WFC_KERNEL_LOG: logFile(STALLED) });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(STALL_STAMP);
		expect(r.stderr).toContain("FAIL: 2 RCU stall(s)");
		expect(r.stderr).toContain("wsl --shutdown");
	});

	it("exits 0 on a clean boot, saying how much it read", () => {
		const r = run([], { WFC_KERNEL_LOG: logFile(CLEAN) });
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(
			"OK: no RCU stall in 2 kernel log line(s) on boot 0, of the journal's its oldest and its error lines; the scheduler clock is running",
		);
	});
});

describe("the scheduler clock (#2779)", () => {
	it("warns at session start on a frozen clock, with the recovery steps", () => {
		const r = run(["--notify"], {
			WFC_KERNEL_LOG: logFile(CLEAN),
			WFC_SCHED_CLOCK: clock(FROZEN),
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("SCHED-CLOCK-FROZEN");
		expect(r.stdout).toContain("not sharing CPU fairly");
		expect(r.stdout).toContain("busy for 2.0 CPU-s");
		expect(r.stdout).toContain("Commit what you can, then at your next chance");
		expect(r.stdout).toContain("sync");
		expect(r.stdout).toContain("wsl --shutdown");
		expect(r.stdout).toContain("Nothing was shut down");
		expect(r.stdout).not.toContain("KERNEL-STALL");
	});

	it("exits 1 on a plain run, naming the signal", () => {
		const r = run([], {
			WFC_KERNEL_LOG: logFile(CLEAN),
			WFC_SCHED_CLOCK: clock(FROZEN),
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("FAIL: 1 frozen scheduler clock");
	});

	it("fails on a freeze even where the kernel log cannot be read", () => {
		const r = run([], {
			WFC_KERNEL_LOG: path.join(dir, "absent"),
			WFC_SCHED_CLOCK: clock(FROZEN),
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("SCHED-CLOCK-FROZEN");
	});

	it("counts a clock that moved under a tenth of the busy time as frozen", () => {
		const r = run([], {
			WFC_KERNEL_LOG: logFile(CLEAN),
			WFC_SCHED_CLOCK: clock({ runtime: 0.19, busy: 2 }),
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("SCHED-CLOCK-FROZEN");
	});

	it("reads nothing into a still clock under the busy floor: kernel work no cgroup is charged for", () => {
		const r = run([], {
			WFC_KERNEL_LOG: logFile(CLEAN),
			WFC_SCHED_CLOCK: clock({ runtime: 0, busy: 1.9 }),
		});
		expect(r.status).toBe(0);
	});

	it("names both signals, with one set of recovery steps, where both fire", () => {
		const r = run(["--notify"], {
			WFC_KERNEL_LOG: logFile(STALLED),
			WFC_SCHED_CLOCK: clock(FROZEN),
		});
		expect(r.stdout).toContain("KERNEL-STALL");
		expect(r.stdout).toContain("SCHED-CLOCK-FROZEN");
		expect(r.stdout.match(/wsl --shutdown {2}/g)).toHaveLength(1);
		const plain = run([], {
			WFC_KERNEL_LOG: logFile(STALLED),
			WFC_SCHED_CLOCK: clock(FROZEN),
		});
		expect(plain.stderr).toContain(
			"FAIL: 2 RCU stall(s) and a frozen scheduler clock",
		);
	});

	it("reads nothing into a move below zero: a child cgroup left with its total", () => {
		const r = run([], {
			WFC_KERNEL_LOG: logFile(CLEAN),
			WFC_SCHED_CLOCK: clock({ runtime: -100, busy: 2 }),
		});
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("OK:");
	});

	it("reads the children, never the root's own figure, which moves with the ticks", () => {
		const at = clock(FROZEN);
		expect(
			fs.readFileSync(path.join(at, "after/cgroup/cpu.stat"), "utf8"),
		).not.toBe(
			fs.readFileSync(path.join(at, "before/cgroup/cpu.stat"), "utf8"),
		);
		const r = run([], {
			WFC_KERNEL_LOG: logFile(CLEAN),
			WFC_SCHED_CLOCK: at,
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("SCHED-CLOCK-FROZEN");
	});

	it("sums a child that reads and skips one that does not", () => {
		const at = writeSchedClock(path.join(dir, "one-child-gone"), RUNNING);
		fs.rmSync(path.join(at, "after/cgroup/system.slice/cpu.stat"));
		const r = run(["--json"], {
			WFC_KERNEL_LOG: logFile(CLEAN),
			WFC_SCHED_CLOCK: at,
		});
		expect(JSON.parse(r.stdout).clock.runtime).toBeCloseTo(2501.025 - 5000, 3);
		expect(r.status).toBe(0);
	});

	describe("that cannot be read (#4092)", () => {
		const buildBlind = () => ({
			WFC_KERNEL_LOG: logFile(CLEAN),
			WFC_SCHED_CLOCK: path.join(dir, "absent"),
		});

		it("is a WARN on a plain run, exiting 0", () => {
			const r = run([], buildBlind());
			expect(r.status).toBe(0);
			expect(r.stderr).toContain("SCHED-CLOCK-UNREADABLE");
			expect(r.stderr).toContain("WARN: 1 unreadable scheduler clock");
			expect(r.stderr).toContain("environment.md §8");
		});

		it("carries a null clock in the --json envelope", () => {
			const r = run(["--json"], buildBlind());
			expect(JSON.parse(r.stdout)).toMatchObject({
				outcome: "WARN",
				clock: null,
			});
		});

		it("stays silent at session start, the log read or not", () => {
			const r = run(["--notify"], buildBlind());
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("");
			const neither = run(["--notify"], {
				...buildBlind(),
				WFC_KERNEL_LOG: path.join(dir, "absent-log"),
			});
			expect(neither.stdout).toBe("");
		});

		it("is a WARN where a child holds no usage_usec line", () => {
			const at = writeSchedClock(path.join(dir, "no-usage-line"), RUNNING);
			for (const child of ["user.slice", "system.slice"])
				fs.writeFileSync(
					path.join(at, "before/cgroup", child, "cpu.stat"),
					"nr_periods 0\n",
				);
			const r = run([], {
				WFC_KERNEL_LOG: logFile(CLEAN),
				WFC_SCHED_CLOCK: at,
			});
			expect(r.status).toBe(0);
			expect(r.stderr).toContain("SCHED-CLOCK-UNREADABLE");
		});

		it("is still a WARN, not a SKIP status-report hides, where the log cannot be read either", () => {
			const r = run([], {
				WFC_KERNEL_LOG: path.join(dir, "absent-log"),
				WFC_SCHED_CLOCK: path.join(dir, "absent"),
			});
			expect(r.status).toBe(0);
			expect(r.stderr).toContain("WARN: 1 unreadable scheduler clock");
			expect(r.stderr).toContain("no reader returned the kernel log either");
		});
	});

	it("counts nothing in the --json envelope of a healthy run", () => {
		const r = run(["--json"], { WFC_KERNEL_LOG: logFile(CLEAN) });
		expect(JSON.parse(r.stdout)).toMatchObject({ outcome: "OK", count: 0 });
	});

	it("reads no clock for an earlier boot", () => {
		const r = run(["--boot", "-1"], {
			WFC_JOURNALCTL: writeJournalctl(dir, [CLEAN[0]]),
			WFC_SCHED_CLOCK: clock(FROZEN),
		});
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain("scheduler clock");
	});
});

describe("fails open, silently, where the kernel log cannot be read", () => {
	it("with neither reader present", () => {
		const env = { WFC_JOURNALCTL: absent(), WFC_DMESG: absent() };
		const notify = run(["--notify"], env);
		expect(notify.status).toBe(0);
		expect(notify.stdout).toBe("");
		const plain = run([], env);
		expect(plain.status).toBe(0);
		expect(plain.stderr).toContain("SKIP:");
		expect(plain.stderr).toContain("unknown — not no");
	});

	it("where journalctl lacks permission and dmesg is restricted", () => {
		const env = {
			WFC_JOURNALCTL: writeJournalctl(dir, []),
			WFC_DMESG: writeDmesg(dir, [DMESG_STALL], { restricted: true }),
		};
		const notify = run(["--notify"], env);
		expect(notify.status).toBe(0);
		expect(notify.stdout).toBe("");
		const plain = run([], env);
		expect(plain.status).toBe(0);
		expect(plain.stderr).toContain("SKIP:");
	});

	it("where the fixture file is missing", () => {
		const r = run([], { WFC_KERNEL_LOG: path.join(dir, "absent") });
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("SKIP:");
	});
});

describe("the readers", () => {
	it("names the time from journalctl's stamp where both hold the stall", () => {
		const r = run([], {
			WFC_JOURNALCTL: writeJournalctl(dir, [STALL_LINE]),
			WFC_DMESG: writeDmesg(dir, [
				buildDmesgLine(Date.parse("2026-10-01T00:00:00Z"), STALL_MSG),
			]),
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(STALL_STAMP);
	});

	it("finds a stall dmesg holds and a journal with lines in it missed", () => {
		const r = run([], {
			WFC_JOURNALCTL: writeJournalctl(dir, [CLEAN[0]]),
			WFC_DMESG: writeDmesg(dir, [DMESG_STALL]),
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("Wed Oct 7 22:43:24 2026");
	});

	it("reads the journal's oldest line and its error lines, not the whole boot (#8643)", () => {
		const boot = Date.parse("2026-10-07T14:40:00Z");
		const lines = stallBootLines(boot, boot + 60_000, 15_000);
		const r = run(["--json"], {
			WFC_JOURNALCTL: writeJournalctl(dir, [...lines, ...CLEAN]),
			WFC_DMESG: path.join(dir, "no-dmesg"),
			WFC_KERNEL_CONFIG: writeKernelConfig(path.join(dir, "config.gz"), 250),
		});
		expect(r.status).toBe(1);
		const out = JSON.parse(r.stdout);
		expect(out.lines).toBe(3);
		expect(out.stallFigures).toMatchObject([{ tS: 60, vmAgeS: 60 }]);
	});

	it("counts a stall once where it is the oldest line kept", () => {
		const r = run(["--json"], {
			WFC_JOURNALCTL: writeJournalctl(dir, [STALL_LINE, ...CLEAN]),
			WFC_DMESG: path.join(dir, "no-dmesg"),
		});
		expect(r.status).toBe(1);
		expect(JSON.parse(r.stdout)).toMatchObject({ lines: 1, stalls: 1 });
	});

	it("skips where the error lines cannot be read, though the oldest line can", () => {
		const r = run([], {
			WFC_JOURNALCTL: writeJournalctl(dir, CLEAN, undefined, {
				refuses: "-p err",
			}),
			WFC_DMESG: path.join(dir, "no-dmesg"),
		});
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("SKIP:");
		expect(r.stderr).toContain("unknown — not no");
	});

	it("reads a clean boot whose oldest line alone cannot be read as clean", () => {
		const r = run(["--boot", "-1"], {
			WFC_JOURNALCTL: writeJournalctl(dir, CLEAN, undefined, {
				refuses: "-n +1",
			}),
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("OK: no RCU stall in 0 kernel log line(s)");
	});

	it("says why a large t names no leap where the oldest line cannot be read", () => {
		const boot = Date.parse("2026-10-07T14:40:00Z");
		const r = run(["--boot", "-1"], {
			WFC_JOURNALCTL: writeJournalctl(
				dir,
				stallBootLines(boot, boot + 60_000, 9_435_698),
				undefined,
				{ refuses: "-n +1" },
			),
			WFC_KERNEL_CONFIG: writeKernelConfig(path.join(dir, "config.gz"), 250),
			WFC_WEVTUTIL: path.join(dir, "no-wevtutil"),
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("LARGE-T");
		expect(r.stderr).toContain("oldest kernel line could not be read (denied)");
	});

	it("runs nothing but the two readers, and only to read", () => {
		const calls = path.join(dir, "calls");
		const r = run(["--notify"], {
			WFC_JOURNALCTL: writeJournalctl(dir, [STALL_LINE]),
			WFC_DMESG: writeDmesg(dir, [DMESG_STALL]),
		});
		expect(r.stdout).toContain("Nothing was shut down");
		expect(fs.readFileSync(calls, "utf8").trim().split("\n")).toEqual([
			"journalctl --system -k -b 0 --no-pager -o short-iso -p err",
			"journalctl --system -k -b 0 --no-pager -o short-iso -n +1",
			"dmesg -T",
		]);
	});
});

describe("--boot <n>, for the boot that already died", () => {
	it("hands journalctl the offset and never reads dmesg", () => {
		const r = run(["--boot", "-1"], {
			WFC_JOURNALCTL: writeJournalctl(dir, [STALL_LINE]),
			WFC_DMESG: writeDmesg(dir, [DMESG_STALL]),
		});
		expect(fs.readFileSync(path.join(dir, "calls"), "utf8")).toBe(
			"journalctl --system -k -b -1 --no-pager -o short-iso -p err\n" +
				"journalctl --system -k -b -1 --no-pager -o short-iso -n +1\n",
		);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("boot -1 reported 1 RCU stall(s)");
		expect(r.stderr).not.toContain("wsl --shutdown");
	});

	it("skips rather than reading the current boot from dmesg", () => {
		const r = run(["--boot", "-1"], {
			WFC_JOURNALCTL: writeFailingJournalctl(dir),
			WFC_DMESG: writeDmesg(dir, [DMESG_STALL]),
		});
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("SKIP: no reader would return boot -1");
	});

	it.each(["-5", "-2", "3"])(
		"names boot %s as outside the readable journal, never as quiet (#5299)",
		(boot) => {
			const r = run(["--boot", boot], {
				WFC_JOURNALCTL: writeJournalctl(dir, [], TWO_BOOTS),
			});
			expect(r.status).toBe(0);
			expect(r.stderr).toContain(
				`SKIP: boot ${boot} is not in the readable journal: journalctl lists 2 boot(s) to this user, the oldest from 2026-11-12T12:16:57.000Z.`,
			);
			expect(r.stderr).toContain("systemd-journal membership");
		},
	);

	it.each([
		["a listed boot that read empty", TWO_BOOTS, "-1"],
		["a boot list journalctl refuses", null, "-5"],
	])("gives the plain skip for %s", (_, boots, boot) => {
		const r = run(["--boot", boot], {
			WFC_JOURNALCTL: writeJournalctl(dir, [], boots),
		});
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(`SKIP: no reader would return boot ${boot}`);
		expect(r.stderr).not.toContain("readable journal");
	});

	it("refuses an offset that is not one, naming the shape it takes", () => {
		const r = run(["--boot", "yesterday"], {});
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--boot takes journalctl's boot offset");
	});
});

describe("each stall's t figure (#4081)", () => {
	const WindowsBoots = [
		"2026-09-14T20:47:22Z",
		"2026-10-04T13:35:35Z",
		"2026-11-02T17:52:54Z",
	].map(Date.parse);
	const windows = () => writeWevtutil(path.join(dir, "win"), WindowsBoots);
	const windowsCalls = () => path.join(dir, "win", "calls");
	const Leap = {
		vmStart: "2026-11-03T12:19:37+08:00",
		stalled: "2026-11-03T12:21:48+08:00",
		jiffies: 9_435_698,
	};

	function stalledBoot({
		vmStart,
		stalled,
		jiffies,
	}: {
		vmStart: string;
		stalled: string;
		jiffies: number;
	}) {
		return logFile(
			stallBootLines(Date.parse(vmStart), Date.parse(stalled), jiffies),
		);
	}

	const figures = (stdout: string) => JSON.parse(stdout).stallFigures;

	it.each([
		{
			when: "17 Sep",
			vmStart: "2026-09-17T16:59:16+08:00",
			stalled: "2026-09-17T17:04:34+08:00",
			jiffies: 54_174_601,
			tS: 216_698,
			vmAgeS: 318,
			windowsUptimeS: 217_032,
		},
		{
			when: "22 Sep",
			vmStart: "2026-09-22T16:20:35+08:00",
			stalled: "2026-09-22T16:24:21+08:00",
			jiffies: 158_995_772,
			tS: 635_983,
			vmAgeS: 226,
			windowsUptimeS: 646_619,
		},
		{
			when: "3 Nov",
			...Leap,
			tS: 37_743,
			vmAgeS: 131,
			windowsUptimeS: 37_734,
		},
	])("names the $when stall a CLOCK-LEAP, with its three figures", (c) => {
		const env = {
			WFC_KERNEL_LOG: stalledBoot(c),
			WFC_WEVTUTIL: windows(),
		};
		const plain = run(["--boot", "-1"], env);
		expect(plain.status).toBe(1);
		expect(plain.stderr).toContain("CLOCK-LEAP");
		expect(plain.stderr).toContain(`t=${c.jiffies} jiffies, ${c.tS} s`);
		expect(plain.stderr).toContain(`VM age ${c.vmAgeS} s`);
		expect(plain.stderr).toContain(`Windows uptime ${c.windowsUptimeS} s`);
		expect(figures(run(["--boot", "-1", "--json"], env).stdout)).toEqual([
			{
				at: expect.any(String),
				jiffies: c.jiffies,
				tS: c.tS,
				vmAgeS: c.vmAgeS,
				windowsUptimeS: c.windowsUptimeS,
				kind: "clock-leap",
			},
		]);
	});

	it.each([
		{
			boot: "-24",
			vmStart: "2026-09-18T13:25:48+08:00",
			stalled: "2026-09-22T15:56:56+08:00",
			jiffies: 98_670_506,
			vmAgeS: 354_668,
			windowsUptimeS: 644_974,
		},
		{
			boot: "-18",
			vmStart: "2026-10-04T21:47:11+08:00",
			stalled: "2026-10-07T22:51:51+08:00",
			jiffies: 39_758_081,
			vmAgeS: 263_080,
			windowsUptimeS: 263_776,
		},
	])("names boot $boot's large t on its own line, with no cause", (c) => {
		const r = run(["--boot", c.boot], {
			WFC_KERNEL_LOG: stalledBoot(c),
			WFC_WEVTUTIL: windows(),
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/^LARGE-T — t=\d+ jiffies/m);
		expect(r.stderr).not.toContain("CLOCK-LEAP");
		expect(r.stderr).toContain(`VM age ${c.vmAgeS} s`);
		expect(r.stderr).toContain(`Windows uptime ${c.windowsUptimeS} s`);
	});

	it("says neither of an ordinary 15,000 jiffies, and never reads Windows for one", () => {
		const r = run([], {
			WFC_KERNEL_LOG: stalledBoot({ ...Leap, jiffies: 15_002 }),
			WFC_WEVTUTIL: windows(),
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("KERNEL-STALL");
		expect(r.stderr).not.toContain("CLOCK-LEAP");
		expect(r.stderr).not.toContain("LARGE-T");
		expect(fs.existsSync(windowsCalls())).toBe(false);
	});

	it("spawns no Windows process on a clean run", () => {
		const r = run(["--notify"], {
			WFC_KERNEL_LOG: logFile(CLEAN),
			WFC_WEVTUTIL: windows(),
		});
		expect(r.stdout).toBe("");
		expect(fs.existsSync(windowsCalls())).toBe(false);
	});

	it("reads Windows once however many large figures the boot holds", () => {
		const log = stalledBoot(Leap);
		const later = Date.parse("2026-11-03T12:22:48+08:00");
		fs.appendFileSync(
			log,
			`${buildKernelLine(later, STALL_MSG)}\n${buildKernelLine(later, "rcu: \t(detected by 1, t=9450698 jiffies, g=1, q=1 ncpus=8)")}\n`,
		);
		const r = run(["--json"], {
			WFC_KERNEL_LOG: log,
			WFC_WEVTUTIL: windows(),
		});
		expect(figures(r.stdout).map((f: { tS: number }) => f.tS)).toEqual([
			37_743, 37_803,
		]);
		expect(fs.readFileSync(windowsCalls(), "utf8").trim().split("\n")).toEqual([
			"wevtutil qe System /q:*[System[Provider[@Name='Microsoft-Windows-Kernel-General'] and EventID=12]] /f:xml",
		]);
	});

	it.each([
		{ state: "absent", bin: absent },
		{
			state: "failing",
			bin: () => writeWevtutil(path.join(dir, "win"), [], { fails: true }),
		},
		{
			state: "holding no boot before the stall",
			bin: () =>
				writeWevtutil(path.join(dir, "win"), [
					Date.parse("2026-12-01T00:00:00Z"),
				]),
		},
	])(
		"still reports the stall, uptime unknown, with Windows $state",
		({ bin }) => {
			const env = { WFC_KERNEL_LOG: stalledBoot(Leap), WFC_WEVTUTIL: bin() };
			const r = run([], env);
			expect(r.status).toBe(1);
			expect(r.stderr).toContain("KERNEL-STALL");
			expect(r.stderr).toContain("LARGE-T");
			expect(r.stderr).toContain("Windows uptime unknown");
			const notify = run(["--notify"], env);
			expect(notify.status).toBe(0);
			expect(notify.stdout).toContain("Windows uptime unknown");
		},
	);

	it("converts at the kernel's CONFIG_HZ, assuming none", () => {
		const r = run(["--json"], {
			WFC_KERNEL_LOG: stalledBoot(Leap),
			WFC_KERNEL_CONFIG: kernelConfig(1000),
			WFC_WEVTUTIL: windows(),
		});
		expect(figures(r.stdout)[0]).toMatchObject({ tS: 9436, kind: "large-t" });
	});

	it("says so where CONFIG_HZ is unreadable, and still reports the stall", () => {
		const r = run([], {
			WFC_KERNEL_LOG: stalledBoot(Leap),
			WFC_KERNEL_CONFIG: absent(),
			WFC_WEVTUTIL: windows(),
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("could not be converted");
		expect(fs.existsSync(windowsCalls())).toBe(false);
	});

	it("leaves VM age unknown, and names no leap, on a log not starting at the boot", () => {
		const at = Date.parse(Leap.stalled);
		const r = run([], {
			WFC_KERNEL_LOG: logFile([
				buildKernelLine(at, STALL_MSG),
				buildKernelLine(
					at,
					"rcu: \t(detected by 1, t=9435698 jiffies, g=1, q=1 ncpus=8)",
				),
			]),
			WFC_WEVTUTIL: windows(),
		});
		expect(r.stderr).toContain("VM age unknown");
		expect(r.stderr).toContain("LARGE-T");
		expect(r.stderr).not.toContain("CLOCK-LEAP");
	});

	it("names no leap on an old VM whose t matches Windows uptime", () => {
		const r = run([], {
			WFC_KERNEL_LOG: stalledBoot({
				...Leap,
				vmStart: "2026-11-03T12:09:00+08:00",
			}),
			WFC_WEVTUTIL: windows(),
		});
		expect(r.stderr).toContain("LARGE-T");
		expect(r.stderr).not.toContain("CLOCK-LEAP");
	});

	it("gives the hung-shutdown escalation with the recovery, on the running boot alone", () => {
		const log = logFile(STALLED);
		const now = run(["--notify"], { WFC_KERNEL_LOG: log });
		const hang = now.stdout.indexOf("`wsl --shutdown` itself hangs");
		expect(hang).toBeGreaterThan(now.stdout.indexOf("wsl --shutdown  "));
		expect(now.stdout.indexOf("hcsdiag list")).toBeGreaterThan(hang);
		expect(now.stdout.indexOf("hcsdiag kill <GUID>")).toBeGreaterThan(hang);
		expect(now.stdout).toContain("restart Windows only if that fails");
		expect(now.stdout).toContain("unmeasured");
		expect(run(["--boot", "-1"], { WFC_KERNEL_LOG: log }).stderr).not.toContain(
			"hcsdiag",
		);
	});
});
