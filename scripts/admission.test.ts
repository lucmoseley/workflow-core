// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	admissionFrom,
	buildMemoryBreakdownLines,
	readRunningVitestSuites,
	selectionAdmission,
	WHOLE_SUITE_WORKERS,
} from "./lib/admission.js";
import {
	claude,
	dir,
	FLOOR,
	GROWN,
	GROWN_PSS,
	HELD,
	HOST_DRAW,
	idleAt,
	type Machine,
	machineEnv,
	mbKb,
	meminfo,
	PAIR,
	ps,
	run,
	SCRIPT,
} from "./lib/admission-machine-testkit.ts";
import {
	buildIsolatedEnv,
	SELF,
	writeHostRepo,
	writeReapScript,
} from "./lib/admission-testkit.ts";
import { admissionSessionIds } from "./lib/agent-liveness.js";
import { writeCache } from "./lib/dispatch-sessions-testkit.ts";
import { readLiveLanders } from "./lib/local-tester.js";
import { okOf } from "./lib/present-testkit.ts";
import { carrying } from "./lib/proc-fake.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { readLiveGateSeats, readLiveTypechecks } from "./lib/suite-queue.js";

describe("slot arithmetic", () => {
	it("admits the most sessions whose aggregate draw fits the budget (#2221)", () => {
		const { json, status } = run({
			mb: 2000 + HELD + PAIR,
			sessions: [SELF, GROWN],
			pss: GROWN_PSS,
		});
		expect(json.budgetMb).toBe(2000);
		expect(json.drawNeedMb).toBe(289);
		expect(json.slots).toBe(2);
		expect(json.nextNeedMb).toBe(2418);
		expect(json.admit).toBe(true);
		expect(status).toBe(0);
	});

	it("holds — exit 1 — where the headroom is under one slot and a session is running", () => {
		const { json, status } = run({ mb: 500, sessions: [SELF, "other"] });
		expect(json.slots).toBe(0);
		expect(json.admit).toBe(false);
		expect(status).toBe(1);
	});

	it("admits one whatever the headroom when no session but this one is running", () => {
		const { json, status } = run({ mb: 100, sessions: [SELF] });
		expect(json.slots).toBe(1);
		expect(json.reason).toMatch(/no session is running/);
		expect(status).toBe(0);
	});

	it("prices the host's sessions at its declared draw, its skew shifting the p95 by (z² − 1)·γ·σ/6 (#2139, #5967)", () => {
		const declared = {
			sessionMeanMb: 1000,
			sessionSigmaMb: 100,
			sessionSkew: 1.5,
		};
		const { json } = run({
			mb: 2000 + HELD,
			sessions: [SELF, "other@701"],
			pss: { "701": mbKb(1000) },
			hostConfig: declared,
		});
		expect(json.slots).toBe(1);
		expect(json.reason).toMatch(
			/; the live sessions' draw and 1 more need 1276 MB at p95/,
		);
		expect(run({ json: false, hostConfig: declared }).stdout).toMatch(
			/^session draw +mean 1000 MB, σ 100 MB, skewness 1\.5 — this repo's declared sessionMeanMb, sessionSigmaMb and sessionSkew/m,
		);
	});

	it("reads the pooled skewness where a repo declares its mean and σ alone (#5967)", () => {
		const { stdout } = run({
			json: false,
			hostConfig: { sessionMeanMb: 1000, sessionSigmaMb: 100 },
		});
		expect(stdout).toMatch(
			/^session draw +mean 1000 MB, σ 100 MB, skewness 1\.61 — this repo's declared sessionMeanMb and sessionSigmaMb, its sessions' tools included, and the pooled skewness/m,
		);
	});

	it("prints why a malformed declared draw went unread, rather than a silent default (#2139)", () => {
		const { stdout } = run({
			json: false,
			hostConfig: {
				sessionMeanMb: "1000",
				sessionSigmaMb: 100,
				sessionSkew: -1,
			},
		});
		expect(stdout).toMatch(
			/^session draw +mean \d+ MB, σ 100 MB, skewness 1\.61 — one working session's draw.*a declared figure went unread: "sessionMeanMb" is not a positive integer.*"sessionSkew" is not a non-negative number/m,
		);
	});

	it("subtracts this run's own session from the count", () => {
		const { json } = run({ mb: 4000, sessions: [SELF, "a", "b"] });
		expect(json.sessions).toBe(2);
	});
});

describe("test-suite bands", () => {
	const suites = (mb: number) => run({ mb: mb + PAIR }).json.suites;

	it("never allows four, which nothing has measured on this suite", () => {
		expect(suites(3000)).toBe(1);
		expect(suites(100_000)).toBe(3);
	});

	it("walks the 2.7 / 3.65 / 4.7 GB resting bands", () => {
		expect(suites(4700)).toBe(3);
		expect(suites(4699)).toBe(2);
		expect(suites(3650)).toBe(2);
		expect(suites(3649)).toBe(1);
		expect(suites(2700)).toBe(1);
		expect(suites(2699)).toBe(0);
	});
});

const readSuitesWithPs = (p: string) => {
	vi.stubEnv("WFC_PS", p);
	return readRunningVitestSuites();
};

describe("the running vitest suite count", () => {
	const read = (lines: string[]) => okOf(readSuitesWithPs(ps(lines)));
	const wholeRuns = (lines: string[]) => read(lines).whole;

	it("counts one whole run per runner line, never the npm wrapper or a worker", () => {
		const listing = [
			"sh -c NODE_OPTIONS=--max-old-space-size=2048 vitest run",
			"node /repo/node_modules/.bin/vitest run",
			"node /repo/node_modules/vitest/dist/workers/forks.js",
			"node /repo/node_modules/vitest/dist/workers/forks.js",
		];
		expect(wholeRuns(listing)).toBe(1);
	});

	it("counts a watcher, which holds a rung, beside a one-shot", () => {
		const listing = [
			"node /a/node_modules/.bin/vitest",
			"node /b/node_modules/.bin/vitest --watch",
			"node /c/node_modules/.bin/vitest --silent --run",
		];
		expect(wholeRuns(listing)).toBe(3);
	});

	it("leaves non-vitest runners and look-alike binaries uncounted", () => {
		const listing = [
			"node --test scripts/foo.test.js",
			"python3 -m pytest scripts",
			"node /repo/node_modules/.bin/vitest-something run",
			"claude /usr/bin/claude",
		];
		expect(wholeRuns(listing)).toBe(0);
	});

	it("counts a wrapped direct launch once, skipping its shell and timeout lines (#1127)", () => {
		const command = "node_modules/.bin/vitest run scripts/a.test.ts";
		const listing = [
			`/bin/bash -c source /snap.sh && eval 'timeout 300 ${command}'`,
			`timeout 300 ${command}`,
			`node ${command}`,
			`-bash ${command}`,
			`/usr/bin/nohup ${command}`,
			`env FOO=1 ${command}`,
		];
		expect(read(listing)).toMatchObject({ workers: 1, whole: 0 });
	});

	it("leaves a `vitest list` selection probe uncounted (#1180)", () => {
		const listing = [
			"node /r/node_modules/.bin/vitest run",
			"node /r/node_modules/.bin/vitest run",
			"node /r/node_modules/.bin/vitest list --changed HEAD --filesOnly",
		];
		expect(wholeRuns(listing)).toBe(2);
	});

	it("still counts a run whose `-t` filter is the word list", () => {
		expect(wholeRuns(["node /r/node_modules/.bin/vitest run -t list"])).toBe(1);
	});
});

describe("readRunningVitestSuites", () => {
	it("counts the suites a real `ps` spawn lists", () => {
		const r = readSuitesWithPs(
			ps(["node /a/node_modules/.bin/vitest run", "ps -eo args="]),
		);
		expect(r).toEqual({ ok: true, workers: WHOLE_SUITE_WORKERS, whole: 1 });
	});

	it("reads an empty listing as unread, not as zero suites", () => {
		expect(readSuitesWithPs(ps([]))).toEqual({
			ok: false,
			error: "ps listed nothing",
		});
	});

	it("reads a failed `ps` as unread", () => {
		expect(readSuitesWithPs(ps([], { fails: true }))).toEqual({
			ok: false,
			error: "ps: cannot read /proc",
		});
	});

	describe("weighs a runner by the weight its launch record carries, not its argv (#2931)", () => {
		const procDirOf = (pid: number, launch: object | null) => {
			const procDir = path.join(dir, "procDir");
			carrying(procDir, pid, launch);
			return procDir;
		};
		const readWithProc = (procDir: string, lines: string[]) => {
			vi.stubEnv("WFC_PROC", procDir);
			return readSuitesWithPs(ps(lines));
		};
		const runner = "node /a/node_modules/.bin/vitest run";

		it("reads a run carrying a part-suite's weight as no whole suite", () => {
			const procDir = procDirOf(31, { resolvedFiles: 40, wholeSlot: false });
			expect(readWithProc(procDir, [`31 ${runner}`])).toEqual({
				ok: true,
				workers: WHOLE_SUITE_WORKERS,
				whole: 0,
			});
		});

		it("reads a run carrying a 2-file weight at 2 workers", () => {
			const procDir = procDirOf(32, { resolvedFiles: 2, wholeSlot: false });
			expect(readWithProc(procDir, [`32 ${runner}`])).toEqual({
				ok: true,
				workers: 2,
				whole: 0,
			});
		});

		it("reads a run carrying the whole slot as whole, whatever its argv names", () => {
			const procDir = procDirOf(33, { resolvedFiles: 200, wholeSlot: true });
			expect(readWithProc(procDir, [`33 ${runner} a.test.ts`])).toEqual({
				ok: true,
				workers: WHOLE_SUITE_WORKERS,
				whole: 1,
			});
		});

		it("falls back to the argv for a run carrying no record", () => {
			const procDir = procDirOf(34, null);
			expect(
				readWithProc(procDir, [`34 ${runner}`, `35 ${runner} a.test.ts`]),
			).toEqual({ ok: true, workers: WHOLE_SUITE_WORKERS + 1, whole: 1 });
		});
	});
});

describe("admissionFrom's own fallback and wording", () => {
	const host = {
		meanMb: 600,
		sigmaMb: 200,
		skew: 0,
		declared: true,
		skewDeclared: true,
	};
	const roomy = { ok: true as const, mb: 4000 + FLOOR };
	const tight = { ok: true as const, mb: 1300 + HELD };
	const one = { ok: true as const, sessions: 1 };
	const three = { ok: true as const, sessions: 3 };
	const over = { overloaded: true, load1: 60, ceiling: 48 };
	const capped = {
		ceiling: 3,
		sessions: 2,
		idleSpares: 0,
		slots: 1,
		full: false,
		unknown: null,
	};

	it("admits on unread memory, naming the headroom unmeasured, its slots unknown", () => {
		const a = admissionFrom({ ok: false, error: "x" }, three, { host });
		expect(a.freeSlots).toBeNull();
		expect(a.admit).toBe(true);
		expect(a.reason).toMatch(/^headroom unmeasured/);
	});

	it("names the load over the ceiling, holding even unread memory and the guarantee", () => {
		const a = admissionFrom(roomy, one, { host, load: over });
		expect(a.freeSlots).toBe(0);
		expect(a.admit).toBe(false);
		expect(a.reason).toMatch(/load1 60 is at or above the 48 ceiling/);
		expect(
			admissionFrom(roomy, { ok: true, sessions: 0 }, { host, load: over })
				.admit,
		).toBe(false);
		const unread = admissionFrom({ ok: false, error: "x" }, one, {
			host,
			load: over,
		});
		expect(unread.freeSlots).toBeNull();
		expect(unread.admit).toBe(false);
	});

	it("holds on a queued test run the Windows hold is holding, and names what the budget held back (#4956)", () => {
		const held = admissionFrom(roomy, one, { host, testsHeld: 2 });
		expect(held.admit).toBe(false);
		expect(held.freeSlots).toBe(0);
		expect(held.reason).toBe(
			"2 queued test run(s) are held on Windows memory, so no session is added until they run (#4956)",
		);
		const charged = admissionFrom(roomy, one, {
			host,
			typecheckChargeMb: 1958,
			windows: { state: "fresh", mb: 1250, ageS: 30 },
			guestFreeMb: 900,
		});
		expect(charged.reason).toMatch(
			/, holding 1958 MB for a type-check, less 400 MB of guest free memory Windows cannot back, holding 794 \+ 300 MB/,
		);
	});

	it("names the CPU cap, and the full ceiling", () => {
		const a = admissionFrom(roomy, one, { host, cpu: capped });
		expect(a.freeSlots).toBe(1);
		expect(a.reason).toMatch(/; capped by the CPU: 2 session\(s\) running/);
		const full = { ...capped, sessions: 3, slots: 0, full: true };
		const held = admissionFrom(
			roomy,
			{ ok: true, sessions: 0 },
			{ host, cpu: full },
		);
		expect(held.freeSlots).toBe(0);
		expect(held.admit).toBe(false);
		expect(held.reason).toMatch(/3-session CPU ceiling \(#2141\)/);
	});

	it("names a single free slot in the singular", () => {
		const a = admissionFrom(tight, three, { host });
		expect(a.freeSlots).toBe(1);
		expect(a.reason).toMatch(/^1 free slot on the live sessions' draw/);
	});

	it("clamps memory less a reserve larger than it at 0", () => {
		const a = admissionFrom({ ok: true, mb: 500 }, one, {
			host,
			overhead: { ok: true, mb: 800 },
		});
		expect(a.budgetMb).toBe(-HELD);
		expect(a.reason).toMatch(
			new RegExp(
				`^-${HELD} MB available after reserving 800 MB for the spare pool`,
			),
		);
	});

	it("reports freeSlots before the guarantee, which admits on its own branch", () => {
		const a = admissionFrom(
			{ ok: true, mb: 100 },
			{ ok: true, sessions: 0 },
			{ host },
		);
		expect(a.freeSlots).toBe(0);
		expect(a.admit).toBe(true);
		expect(a.reason).toMatch(/^no session is running, so one is admitted/);
	});
});

describe("selectionAdmission, pick-next.js's readings and verdict", () => {
	afterEach(() => vi.unstubAllEnvs());

	const machine = (
		m: Machine,
		heldRuns: { pid: number; chargeMb: number; rungMb?: number }[] = [],
	) => {
		for (const [k, v] of Object.entries({
			...machineEnv(m),
			WFC_ORACLE_CACHE: "0",
		}))
			vi.stubEnv(k, v);
		const r = selectionAdmission({
			listed: admissionSessionIds(),
			reclaimable: { ok: true, count: 0 },
			reserves: {
				landers: readLiveLanders(),
				gates: readLiveGateSeats(),
				heldRuns,
				typechecks: readLiveTypechecks({ unreadMb: () => 0 }),
				precommits: { live: [], unread: null },
				testsHeld: 0,
			},
		});
		return r;
	};
	const idleSpare =
		"111 605000 claude bg-spare --bg-spare /tmp/x/spare/abc.claim.sock";

	it("holds one held-run reserve, the largest of each run's charge and its rung less the floor and margin, never a sum (#5555)", () => {
		const without = machine({ mb: 9000 }).admission;
		const { admission } = machine({ mb: 9000 }, [
			{ pid: 1, chargeMb: 1929, rungMb: 3350 },
			{ pid: 2, chargeMb: 1200 },
		]);
		expect(Number(without.budgetMb) - Number(admission.budgetMb)).toBe(
			3350 - HELD,
		);
	});

	it("counts live sessions off the listing, never an orphaned host `ps` still shows", () => {
		const host = (id: string) =>
			`claude /home/u/.local/bin/claude bg-pty-host --session ${id}`;
		const { procs } = machine({
			sessions: [SELF, "a"],
			psLines: [host("a"), host("gone-1"), host("gone-2"), host("gone-3")],
		});
		expect(procs).toMatchObject({ ok: true, sessions: 1, processes: 4 });
	});

	it("subtracts this run's own session, so with no other session and a daemon and host running it admits one however tight the memory", () => {
		const { procs, admission } = machine({
			mb: 50,
			sessions: [SELF],
			psLines: [
				"claude claude daemon run --origin transient",
				"claude /home/lucmo/.local/bin/claude agents",
			],
		});
		expect(procs).toMatchObject({ ok: true, sessions: 0 });
		expect(admission.admit).toBe(true);
		expect(admission.reason).toMatch(/^no session is running/);
	});

	it("counts the bare-name, `claude.exe`, launcher-path and resumed versioned-binary shapes, and nothing else", () => {
		const { procs } = machine({
			psLines: [
				"claude claude",
				"claude.exe /usr/bin/claude.exe",
				"2.1.233 /home/lucmo/.local/bin/claude daemon run",
				"2.1.234 /home/lucmo/.local/share/claude/versions/2.1.234 --resume /home/lucmo/.claude/projects/p/s.jsonl",
				"2.1.234 /opt/acme/versions/2.1.234 --resume nothing-of-ours",
				"node node scripts/pick-next.js",
				"clauded clauded --not-ours",
			],
		});
		expect(procs.processes).toBe(4);
	});

	it("takes a lone listed session for this one where no session id is set, and admits one", () => {
		const { procs, admission } = machine({
			mb: 50,
			self: "",
			sessions: ["whoever"],
		});
		expect(procs).toMatchObject({ ok: true, sessions: 0 });
		expect(admission.admit).toBe(true);
		expect(admission.reason).toMatch(/^no session is running/);
	});

	it("subtracts nothing from several listed sessions where no session id is set", () => {
		const { procs } = machine({ self: "", sessions: ["a", "b", "c"] });
		expect(procs).toMatchObject({ ok: true, sessions: 3 });
	});

	it("charges a young neighbour the draw it has yet to reach (#2221)", () => {
		const { admission } = machine({
			sessions: [SELF, "a@601"],
			pss: { "601": mbKb(300) },
		});
		expect(admission.drawNeedMb).toBe(629);
	});

	it("reserves one idle spare pair, shrinking the free slots, and says so", () => {
		const bare = machine({ mb: 4000, sessions: [SELF, "a"] });
		const { admission } = machine({
			mb: 4000,
			sessions: [SELF, "a"],
			psLines: [idleSpare],
			cwds: idleAt("111"),
		});
		expect(admission.reservedMb).toBe(590);
		expect(admission.reservedError).toBeNull();
		expect(admission.freeSlots).toBeLessThan(Number(bare.admission.freeSlots));
		expect(admission.reason).toMatch(/reserving 590 MB for the spare pool/);
	});

	it("reserves no claimed spare, a live session's own, falling back to the measured pair", () => {
		const { admission } = machine({
			mb: 4000,
			sessions: [SELF, "other@111"],
			psLines: [idleSpare],
		});
		expect(admission.reservedMb).toBe(PAIR);
	});

	it("names the reservation in the always-admit-one reason too", () => {
		const { admission } = machine({
			mb: 4000,
			sessions: [SELF],
			psLines: [idleSpare],
			cwds: idleAt("111"),
		});
		expect(admission.freeSlots).toBe(2);
		expect(admission.reason).toMatch(
			/no session is running, so one is admitted whatever the headroom after reserving 590 MB for the spare pool/,
		);
	});

	it("reports the reservation unreadable, never silently zero, where the overhead scan fails", () => {
		const { admission } = machine({ sessions: [SELF, "a"], psFails: true });
		expect(admission.reservedMb).toBe(0);
		expect(admission.reservedError).toEqual(expect.any(String));
	});

	it("prints an unreadable session reading in the breakdown as unknown, and the remainder with it, never 0", () => {
		const { memory } = machine({
			sessions: [SELF, "a@301"],
			states: { a: "working" },
		});
		const lines = buildMemoryBreakdownLines(memory).join("\n");
		expect(lines).toMatch(
			/^ {2}live {13}unknown \(pid 301's smaps_rollup unreadable\)/m,
		);
		expect(lines).toMatch(
			/^ {2}everything else {2}unknown \(a row above it is unknown\)/m,
		);
	});
});

describe("hungJobs (mantahostels#2598)", () => {
	it("includes hungJobs in --json even when empty", () => {
		const r = run({});
		expect(r.json.hungJobs).toEqual([]);
	});
});

describe("text output stays a handful of figures", () => {
	it("prints seven lines plus the allowance warning line, and no other prose", () => {
		const r = runInProcess(SCRIPT, [], {
			env: {
				...process.env,
				...buildIsolatedEnv(dir),
				WFC_MEMINFO: meminfo(4000),
				WFC_PS: ps(["claude /usr/bin/claude"]),
				WFC_CLAUDE_BIN: claude([SELF, "other"], {
					cwd: writeHostRepo(dir, HOST_DRAW),
				}),
				CLAUDE_PROJECT_DIR: writeHostRepo(dir, HOST_DRAW),
			},
		});
		const [figures, memory] = r.stdout.split("\n\n");
		const lines = figures.split("\n");
		expect(lines).toHaveLength(8);
		expect(memory.trim().split("\n")).toHaveLength(9);
		expect(lines[0]).toMatch(/^available memory\s+4000 MB$/);
		expect(lines[2]).toMatch(
			/^session draw\s+mean 600 MB, σ 200 MB, skewness 0 — /,
		);
		expect(lines[3]).toMatch(
			/^live draw\s+1 live session\(s\): mean 600 MB \+ 1\.645 × σ 200 MB \+ skew 0 MB − 0 MB they already hold; 1 with no process, charged in full$/,
		);
		expect(lines[4]).toMatch(/^reclaimable\s+0 MB about to be reaped$/);
		expect(lines[5]).toMatch(/^slots\s+2 — ADMIT/);
		expect(lines[7]).toMatch(/^allowance\s+.*absent — admitting anyway/);
	});

	it("says REFUSED on stderr, with nothing on stdout to misread as a slot count", () => {
		const r = runInProcess(SCRIPT, [], {
			env: {
				...process.env,
				...buildIsolatedEnv(dir),
				WFC_MEMINFO: meminfo(null),
				WFC_PS: ps(["claude /usr/bin/claude"]),
				WFC_CLAUDE_BIN: claude([SELF]),
			},
		});
		expect(r.status).toBe(2);
		expect(r.stdout).toBe("");
		expect(r.stderr).toMatch(/ADMISSION REFUSED/);
	});
});

describe("the allowance re-read (#293, #294)", () => {
	const cacheDir = () => {
		const d = path.join(dir, "config");
		fs.mkdirSync(d, { recursive: true });
		return d;
	};

	const runWithConfig = (configDir: string, m: Machine = {}) => {
		const {
			mb = 4000,
			sessions = [SELF],
			psLines = ["claude /usr/bin/claude"],
			reaped = [],
		} = m;
		const r = runInProcess(SCRIPT, ["--json"], {
			env: {
				...process.env,
				...buildIsolatedEnv(dir, { configDir }),
				WFC_MEMINFO: meminfo(mb),
				WFC_PS: ps(psLines),
				WFC_CLAUDE_BIN: claude(sessions),
				WFC_REAP_SCRIPT: writeReapScript(dir, reaped),
			},
		});
		return {
			status: r.status,
			json: r.stdout.trim().startsWith("{") ? JSON.parse(r.stdout) : null,
		};
	};

	it("turns an ADMIT into a HOLD on a fresh session reading at the 100% backstop", () => {
		const configDir = cacheDir();
		writeCache(configDir, { session: 100, weeklyAll: 3 });
		const { json, status } = runWithConfig(configDir);
		expect(json.admit).toBe(false);
		expect(json.reason).toMatch(
			/session allowance 100% used \(backstop 100%\)/,
		);
		expect(status).toBe(1);
	});

	it("turns an ADMIT into a HOLD on a fresh weekly reading at the 100% backstop", () => {
		const configDir = cacheDir();
		writeCache(configDir, { session: 5, weeklyAll: 100 });
		const { json, status } = runWithConfig(configDir);
		expect(json.admit).toBe(false);
		expect(json.reason).toMatch(/weekly allowance 100% used \(backstop 100%\)/);
		expect(status).toBe(1);
	});

	it("admits past the launcher's thresholds, and carries no allowance warning", () => {
		const configDir = cacheDir();
		writeCache(configDir, { session: 99, weeklyAll: 99 });
		const { json } = runWithConfig(configDir);
		expect(json.admit).toBe(true);
		expect(json.allowanceWarning).toBeNull();
	});

	it("warns rather than refuses on an absent reading, and still admits", () => {
		const { json, status } = runWithConfig(path.join(dir, "no-such-config"));
		expect(json.allowanceWarning).toMatch(/absent — admitting anyway/);
		expect(json.admit).toBe(true);
		expect(status).toBe(0);
	});

	it("warns rather than refuses on a stale reading, even at the backstop", () => {
		const configDir = cacheDir();
		writeCache(
			configDir,
			{ session: 100, weeklyAll: 100 },
			Date.now() - 10 * 60 * 1000,
		);
		const { json } = runWithConfig(configDir);
		expect(json.allowanceWarning).toMatch(/stale — admitting anyway/);
		expect(json.admit).toBe(true);
	});

	it("--skip-allowance admits past a fresh breach, but still holds on memory", () => {
		const configDir = cacheDir();
		writeCache(configDir, { session: 100, weeklyAll: 100 });
		const buildEnv = (mb: number) => ({
			...process.env,
			...buildIsolatedEnv(dir, { configDir }),
			WFC_MEMINFO: meminfo(mb),
			WFC_PS: ps(["claude /usr/bin/claude"]),
			WFC_CLAUDE_BIN: claude([SELF, "a-neighbour"]),
		});
		const ok = runInProcess(SCRIPT, ["--json", "--skip-allowance"], {
			env: buildEnv(20_000),
		});
		expect(ok.status).toBe(0);
		expect(JSON.parse(ok.stdout).allowanceWarning).toBeNull();

		const low = runInProcess(SCRIPT, ["--json", "--skip-allowance"], {
			env: buildEnv(1),
		});
		expect(low.status).toBe(1);
		expect(JSON.parse(low.stdout).reason).toMatch(
			/, under the \d+ MB the live sessions' draw and one more need/,
		);
	});

	it("ignores WFC_DISPATCH_*_CEILING, which size the launcher's cap only", () => {
		const configDir = cacheDir();
		writeCache(configDir, { session: 80, weeklyAll: 3 });
		const r = runInProcess(SCRIPT, ["--json"], {
			env: {
				...process.env,
				...buildIsolatedEnv(dir, { configDir }),
				WFC_MEMINFO: meminfo(4000),
				WFC_PS: ps(["claude /usr/bin/claude"]),
				WFC_CLAUDE_BIN: claude([SELF]),
				WFC_DISPATCH_SESSION_CEILING: "75",
			},
		});
		expect(JSON.parse(r.stdout).admit).toBe(true);
	});
});
