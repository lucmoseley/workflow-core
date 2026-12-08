// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import { chargeMb } from "./launch-charge.js";
import {
	buildMeasuredArgv,
	capKills,
	hasScratchOperand,
	oomKillsOf,
	outgrown,
	peakMbOf,
	readTscPeaks,
} from "./tsc-peak.js";
import { managerAnswersOnce } from "./user-scope.js";

const WARM_CAP = chargeMb({ kind: "tsc", major: 7, warm: true });

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-peak-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const wrapper = (words: string[]) => {
	const argv = buildMeasuredArgv(words);
	return argv.slice(argv.indexOf("--") + 1);
};

interface Stall {
	syscalls: string;
	from?: number;
	sendIn: string;
}

// guess, #6510
const STALL_US = 300_000;
// guess, #6510
const SEND_POLLS = 200;
// guess, #6510
const SEND_POLL_MS = 10;

const buildStalledArgv = (
	{ syscalls, from = 1 }: Pick<Stall, "syscalls" | "from">,
	argv: string[],
) => [
	"strace",
	"-o",
	"/dev/null",
	"-e",
	`trace=${syscalls}`,
	"-e",
	`inject=${syscalls}:delay_exit=${STALL_US}:when=${from}+`,
	...argv,
];

let straceStalls: boolean | null = null;
const straceStallsOnce = () => {
	straceStalls ??=
		keptSpawn("boundary").spawnSync(
			"strace",
			buildStalledArgv({ syscalls: "kill" }, ["true"]),
			{ stdio: "ignore" },
		).status === 0;
	return straceStalls;
};
// #6609
const isStraceCaseSkipped = () =>
	process.env.GITHUB_ACTIONS !== "true" && !straceStallsOnce();

const sendStalled = async (
	stracePid: number,
	{ sendIn }: Stall,
	sig: NodeJS.Signals,
) => {
	const pid = Number(
		fs.readFileSync(`/proc/${stracePid}/task/${stracePid}/children`, "utf8"),
	);
	for (let i = 0; i < SEND_POLLS; i++) {
		if (fs.readFileSync(`/proc/${pid}/wchan`, "utf8").startsWith(sendIn)) {
			process.kill(pid, sig);
			return;
		}
		await new Promise((r) => setTimeout(r, SEND_POLL_MS));
	}
	process.kill(pid, "SIGKILL");
	throw new Error(`the wrapper never sat in ${sendIn}`);
};

const TRAPS_TERM = [
	"sh",
	"-c",
	'trap "echo got-term; exit 9" TERM; echo ready; sleep 5 >/dev/null & wait',
];

const runWrapped = (
	words: string[],
	{
		signal,
		scoped = false,
		capMb = null,
		stall,
	}: {
		signal?: NodeJS.Signals;
		scoped?: boolean;
		capMb?: number | null;
		stall?: Stall;
	} = {},
) =>
	new Promise<{ code: number | null; peak: string; out: string }>(
		(resolve, reject) => {
			const argv = scoped ? buildMeasuredArgv(words, capMb) : wrapper(words);
			const [cmd = "", ...args] = stall ? buildStalledArgv(stall, argv) : argv;
			const child = keptSpawn(signal ? "signal" : "fd").spawn(cmd, args, {
				stdio: ["ignore", "pipe", "ignore", "pipe"],
			});
			const send = async (sig: NodeJS.Signals) => {
				if (stall) await sendStalled(child.pid ?? 0, stall, sig);
				else child.kill(sig);
			};
			let peak = "";
			let out = "";
			child.stdio[3]?.on("data", (d) => {
				peak += String(d);
			});
			child.stdout?.on("data", (d) => {
				out += String(d);
				if (signal && out === "ready\n")
					send(signal).catch((e) => {
						child.kill("SIGKILL");
						reject(e);
					});
			});
			child.on("close", (code) => resolve({ code, peak, out }));
		},
	);

describe("the in-scope wrapper", () => {
	it("passes the command's exit status through and keeps fd 3 from it", async () => {
		const r = await runWrapped([
			"sh",
			"-c",
			"[ -e /proc/self/fd/3 ] && echo fd3-open; exit 5",
		]);
		expect(r.code).toBe(5);
		expect(r.out).toBe("");
		expect(r.peak).toMatch(/^(\d+\n)?(oom_kill \d+\n)?$/);
	});

	it("forwards SIGTERM to the command and exits on its status", async () => {
		const r = await runWrapped(TRAPS_TERM, { signal: "SIGTERM" });
		expect(r.out).toBe("ready\ngot-term\n");
		expect(r.code).toBe(9);
	});

	it("stops the command on SIGINT, which a background job of sh ignores, by sending it SIGTERM", async () => {
		const r = await runWrapped(TRAPS_TERM, { signal: "SIGINT" });
		expect(r.out).toBe("ready\ngot-term\n");
		expect(r.code).toBe(9);
	});

	it.skipIf(isStraceCaseSkipped())(
		'holds a signal that lands while the command is still being started, unlike "forwards SIGTERM to the command and exits on its status" (#6510; skipped off CI without strace)',
		async () => {
			const r = await runWrapped(TRAPS_TERM, {
				signal: "SIGTERM",
				stall: { syscalls: "clone,clone3", sendIn: "ptrace_stop" },
			});
			expect(r.out).toBe("ready\ngot-term\n");
			expect(r.code).toBe(9);
		},
	);

	it.skipIf(isStraceCaseSkipped())(
		'exits on the command\'s status where the command exits during the forwarding trap, unlike "forwards SIGTERM to the command and exits on its status" (#6510; skipped off CI without strace)',
		async () => {
			const r = await runWrapped(TRAPS_TERM, {
				signal: "SIGTERM",
				stall: { syscalls: "kill", from: 2, sendIn: "sigsuspend" },
			});
			expect(r.out).toBe("ready\ngot-term\n");
			expect(r.code).toBe(9);
		},
	);

	it.skipIf(!managerAnswersOnce())(
		"reads a positive memory.peak from a real user scope (skipped where no user manager answers)",
		async () => {
			const r = await runWrapped(["sh", "-c", "exit 4"], { scoped: true });
			expect(r.code).toBe(4);
			expect(peakMbOf(r.peak) ?? 0).toBeGreaterThan(0);
			expect(oomKillsOf(r.peak)).toBe(0);
		},
	);

	it.skipIf(!managerAnswersOnce())(
		"kills a command past its cap inside the scope, and still hands back the peak and the kill (skipped where no user manager answers)",
		async () => {
			const r = await runWrapped(
				[
					process.execPath,
					"-e",
					"const a = []; for (let i = 0; i < 20; i++) a.push(Buffer.alloc(10 * 1024 * 1024, 1));",
				],
				{ scoped: true, capMb: 60 },
			);
			expect(r.code).toBe(137);
			expect(peakMbOf(r.peak)).toBe(60);
			expect(oomKillsOf(r.peak)).toBeGreaterThan(0);
		},
	);
});

describe("peakMbOf", () => {
	it("reads memory.peak's bytes as MiB, rounded", () => {
		expect(peakMbOf("1938911232\n")).toBe(1849);
	});

	it.each(["", "\n", "max\n", "-1", "12.5"])("reads %j as no peak", (t) => {
		expect(peakMbOf(t)).toBeNull();
	});
});

describe("buildMeasuredArgv's cap (#6090)", () => {
	const scopeProps = (argv: string[]) => argv.slice(1, argv.indexOf("--"));

	it("holds a warm launch to its charge as a hard cap, with no swap, and keeps the wrapper alive past a kill", () => {
		expect(scopeProps(buildMeasuredArgv(["tsc"], 1600))).toEqual([
			"--user",
			"--scope",
			"--quiet",
			"--collect",
			"-p",
			"MemoryAccounting=yes",
			"-p",
			"MemoryMax=1600M",
			"-p",
			"MemorySwapMax=0",
			"-p",
			"OOMPolicy=continue",
		]);
	});

	it("caps nothing for a cold launch", () => {
		expect(scopeProps(buildMeasuredArgv(["tsc"]))).not.toContain(
			"MemorySwapMax=0",
		);
		expect(scopeProps(buildMeasuredArgv(["tsc"], null)).join(" ")).not.toMatch(
			/MemoryMax/,
		);
	});
});

describe("oomKillsOf", () => {
	it("reads memory.events' oom_kill count from after the peak, 0 where absent", () => {
		expect(oomKillsOf("62914560\noom_kill 1\n")).toBe(1);
		expect(oomKillsOf("62914560\noom_kill 0\n")).toBe(0);
		expect(oomKillsOf("62914560\n")).toBe(0);
		expect(peakMbOf("62914560\noom_kill 1\n")).toBe(60);
	});
});

const buildRow = (peakMb: number, cold: boolean, major: number | null = 7) => ({
	at: "2026-11-30T00:00:00.000Z",
	session: "s1",
	peakMb,
	cold,
	major,
	chargeMb: 1849,
	code: 0,
	wallS: 12,
	command: "sh -c tsc",
});

describe("outgrown", () => {
	it("flags any run whose peak is above its own charge today, capped or not", () => {
		const buildCappedRow = (peakMb: number) => ({
			...buildRow(peakMb, false),
			capMb: WARM_CAP,
		});
		const cold = chargeMb({ kind: "tsc", major: 7 });
		const rows = [
			buildRow(cold + 1, true),
			buildRow(cold, true),
			buildCappedRow(WARM_CAP + 1),
			buildCappedRow(WARM_CAP),
			buildRow(2000, true, 5),
		];
		expect(outgrown(rows)).toEqual([
			{ ...rows[0], nowMb: cold },
			{ ...rows[2], nowMb: WARM_CAP },
		]);
	});

	it("judges a warm-labelled run that ran uncapped against the cold charge", () => {
		expect(outgrown([buildRow(1700, false)])).toEqual([]);
	});

	it("leaves out a run its cap killed, whose peak is the cap", () => {
		expect(outgrown([{ ...buildRow(1700, false), capKilled: true }])).toEqual(
			[],
		);
	});
});

describe("capKills", () => {
	it("counts only the runs under the cap in force, and those it killed (#6377)", () => {
		const capped = {
			...buildRow(900, false),
			capMb: WARM_CAP,
			capKilled: false,
		};
		const retired = {
			...capped,
			peakMb: WARM_CAP - 150,
			capMb: WARM_CAP - 150,
		};
		expect(
			capKills([
				buildRow(900, false),
				buildRow(1800, true),
				capped,
				{ ...capped, peakMb: WARM_CAP, capKilled: true },
				{ ...retired, capKilled: true },
				{ ...capped, major: null, capKilled: true },
			]),
		).toEqual({ capped: 2, killed: 1 });
	});
});

describe("readTscPeaks", () => {
	it("is null where no log exists, and counts rows without a peak as bad", () => {
		const file = path.join(dir, "peaks.jsonl");
		expect(readTscPeaks(file)).toBeNull();
		fs.writeFileSync(
			file,
			`${JSON.stringify(buildRow(1, true))}\n{"at":"x"}\nnot json\n`,
		);
		expect(readTscPeaks(file)).toEqual({ rows: [buildRow(1, true)], bad: 2 });
	});
});

describe("hasScratchOperand: a run of a scratch project or script (#6091)", () => {
	it.each([
		["tsc", "-p", ".claude/tmp/tsconfig-probe-1.json"],
		["/r/node_modules/.bin/tsc", "--noEmit", "--project=.claude/tmp/t.json"],
		["npx", "tsc", "-p", "/r/.claude/tmp/t.json"],
		["sh", "-c", "cd .claude/tmp && tsc --noEmit"],
		["/usr/bin/time", "-f", "%M", "node", ".claude/tmp/s1/verify.js", "a.js"],
		["sh", "-c", "tsc --noEmit; node .claude/tmp/s1/verify.js"],
	])("is true for %s", (...words) => {
		expect(hasScratchOperand(words)).toBe(true);
	});

	it.each([
		["sh", "-c", "tsc --noEmit && tsc -p tsconfig.strict.json --noEmit"],
		["sh", "-c", "tsc --noEmit > .claude/tmp/s1/out.txt"],
		["tsc", "-p", "x.claude/tmp/t.json"],
		["node", "/r/.claude/worktrees/isolated-1/scripts/queue-run.js"],
		["node", "-e", "process.exit(7)"],
	])("is false for %s", (...words) => {
		expect(hasScratchOperand(words)).toBe(false);
	});
});
