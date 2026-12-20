// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	buildWindowsLine,
	readSwapHold,
	SWAP_HOLD_AVAILABLE_MB,
} from "./lib/admission.js";
import {
	claude,
	dir,
	HOST_DRAW,
	idleAt,
	type Machine,
	meminfo,
	ps,
	run,
	SCRIPT,
} from "./lib/admission-machine-testkit.ts";
import {
	buildIsolatedEnv,
	SELF,
	writeHostRepo,
	writeProcRoot,
	writeReapScript,
} from "./lib/admission-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("the CPU limb (#830)", () => {
	const ceiling = 3 * os.cpus().length;

	it("holds at the load ceiling, naming the load, however much memory is free", () => {
		const r = run({ load: ceiling });
		expect(r.status).toBe(1);
		expect(r.json.admit).toBe(false);
		expect(r.json.reason).toMatch(/at or above the \d+ ceiling \(#830\)/);
	});

	it("admits just under it", () => {
		const r = run({ load: ceiling - 0.01 });
		expect(r.status).toBe(0);
		expect(r.json.admit).toBe(true);
	});

	it("fails open where the load cannot be read", () => {
		expect(run({ load: null }).status).toBe(0);
	});

	it("holds the guaranteed slot too, keeping the memory figure in byMemory", () => {
		const r = run({ load: ceiling, mb: 100, sessions: [SELF] });
		expect(r.status).toBe(1);
		expect(r.json.slots).toBe(0);
		expect(r.json.cpuIsSoleHold).toBe(true);
		expect(r.json.load).toMatchObject({ overloaded: true, load1: ceiling });
	});

	it("is not the only hold where memory holds as well", () => {
		const r = run({ load: ceiling, mb: 500, sessions: [SELF, "other"] });
		expect(r.status).toBe(1);
		expect(r.json.cpuIsSoleHold).toBe(false);
		expect(r.json.reason).toMatch(
			/\(#830\).*; were it not for the load, .*, under the \d+ MB the live sessions' draw and one more need/,
		);
	});

	const text = (m: Machine) =>
		run({
			sessions: [SELF, "other"],
			mb: 4000,
			...m,
			json: false,
		});

	it("names the load on a `cpu load` line, saying when it is the only hold", () => {
		const sole = text({ load: ceiling });
		expect(sole.status).toBe(1);
		expect(sole.stdout).toMatch(
			/^cpu load\s+load1 \d+(\.\d+)? is at or above the \d+ ceiling \(#830\) — the only hold$/m,
		);
		const both = text({ load: ceiling, mb: 500 });
		expect(both.status).toBe(1);
		expect(both.stdout).toMatch(/^cpu load\s+.*\(#830\)$/m);
		expect(both.stdout).not.toMatch(/the only hold/);
		const calm = text({});
		expect(calm.status).toBe(0);
		expect(calm.stdout).not.toMatch(/^cpu load/m);
	});

	it("says the load is unknown rather than staying silent", () => {
		const r = text({ load: null });
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^cpu load\s+unknown/m);
	});

	it("names an overload on a memory refusal too", () => {
		const r = text({ load: ceiling, mb: null });
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/ADMISSION REFUSED/);
		expect(r.stderr).toMatch(/^cpu load\s+.*\(#830\)$/m);
	});

	it("judges the load alone under --load-only", () => {
		const held = text({ load: ceiling, mb: null, args: ["--load-only"] });
		expect(held.status).toBe(1);
		expect(held.stdout).toMatch(/^cpu load\s+.*— the only hold$/m);
		const calm = text({ mb: null, args: ["--load-only"] });
		expect(calm.status).toBe(0);
		expect(calm.stdout).toBe("");
		const unknown = text({ load: null, mb: null, args: ["--load-only"] });
		expect(unknown.status).toBe(0);
		expect(unknown.stdout).toMatch(/^cpu load\s+unknown/m);
	});
});

describe("the Windows limbs, read off the machine (#4956)", () => {
	const GuestFree = 541;

	it("charges the guest free memory a fresh Windows reading cannot back, and prints it", () => {
		const m = { mb: 4000, windowsMb: 950 };
		const { json } = run(m);
		expect(json.windowsChargeMb).toBe(GuestFree - 200);
		expect(json.guestFreeMb).toBe(GuestFree);
		expect(json.budgetMb).toBe(run({ mb: 4000 }).json.budgetMb - 341);
		expect(run({ ...m, json: false }).stdout).toMatch(
			/windows memory {5}950 MB free on Windows \(memwatch, \d+ s old\), 200 MB above its 750 MB floor, against 541 MB free in the guest that it does not yet back, so 341 MB comes off the budget \(#4956\)/,
		);
	});

	it("charges nothing with no memwatch, or with Windows backing all the guest's free memory", () => {
		expect(run({ mb: 4000 }).json.windowsChargeMb).toBe(0);
		expect(run({ mb: 4000, windowsMb: 3000 }).json.windowsChargeMb).toBe(0);
	});

	it("holds every slot while a queued test run is held on Windows memory", () => {
		const q = path.join(dir, "tmp", "wfc-suite-queue");
		fs.mkdirSync(q, { recursive: true });
		fs.writeFileSync(
			path.join(q, `wfc-suite-queue-${process.pid}.json`),
			JSON.stringify({ pid: process.pid, at: Date.now(), windowsHeld: true }),
		);
		const { json, status } = run({ mb: 6000, sessions: [SELF, "other"] });
		expect(json.testsHeld).toBe(1);
		expect(json.slots).toBe(0);
		expect(json.memorySlots).toBeGreaterThan(0);
		expect(json.admit).toBe(false);
		expect(status).toBe(1);
	});
});

describe("fails closed", () => {
	it("refuses — exit 2 — where MemAvailable cannot be read, and grants no slots", () => {
		const r = run({ mb: null });
		expect(r.status).toBe(2);
		expect(r.json.ok).toBe(false);
		expect(r.json.error).toMatch(/memory unreadable/);
		expect(r.json.slots).toBeUndefined();
	});

	it("holds at 0 slots — exit 1 — under 10% free disk, naming the space and its floor (#7836)", () => {
		const r = run({ diskFreeGb: 19 });
		expect(r.status).toBe(1);
		expect(r.json.slots).toBe(0);
		expect(r.json.reason).toMatch(
			/^disk low: 19\.0 GB free on .+'s filesystem, under its 20\.0 GB floor \(10% of 200\.0 GB\)/,
		);
	});

	it("admits at 10% free disk and over (#7836)", () => {
		const r = run({ diskFreeGb: 20 });
		expect(r.status).toBe(0);
		expect(r.json.reason).not.toMatch(/disk low/);
	});

	it("refuses — exit 2 — where the disk cannot be read (#7836)", () => {
		const r = run({ diskFree: "unreadable" });
		expect(r.status).toBe(2);
		expect(r.json.error).toMatch(
			/^disk unreadable: .+: WFC_DISK_FREE is unreadable, not <free bytes>\/<size bytes>/,
		);
	});

	it("refuses — exit 2 — where the session oracle will not answer", () => {
		const r = run({ sessions: null });
		expect(r.status).toBe(2);
		expect(r.json.error).toMatch(/session count unreadable/);
	});

	it("refuses an empty listing inside a session, where it must name at least this one", () => {
		const r = run({ sessions: [] });
		expect(r.status).toBe(2);
		expect(r.json.error).toMatch(/listed no agents at all/);
	});

	it("counts an empty listing outside a session as nothing live, so a session-less loop is not held at 0 slots (#2180)", () => {
		const r = run({ sessions: [], self: "" });
		expect(r.status).toBe(0);
		expect(r.json.ok).toBe(true);
		expect(r.json.sessions).toBe(0);
		expect(r.json.slots).toBe(r.json.byMemory);
		expect(r.json.slots).toBeGreaterThan(0);
	});

	it("never grants the no-session guarantee on an empty listing outside a session, only memory's slots (#2180)", () => {
		const r = run({ sessions: [], self: "", mb: 300 });
		expect(r.json.byMemory).toBe(0);
		expect(r.json.slots).toBe(0);
	});

	it("refuses at exit 2 rather than guessing when the oracle omits this session, reporting the session count unreadable", () => {
		const r = run({ sessions: ["someone-else", "another"] });
		expect(r.status).toBe(2);
		expect(r.json.error).toMatch(/session count unreadable/);
	});
});

describe("the swap hold (#2690)", () => {
	const holdAt = (
		mb: number,
		swap: { totalMb: number; freeMb: number } | null,
	) => {
		vi.stubEnv("WFC_MEMINFO", meminfo(mb, swap));
		return readSwapHold();
	};

	it("binds while swap is under 25% free and memory under 2600 MB", () => {
		expect(holdAt(2100, { totalMb: 2048, freeMb: 245 })).toEqual({
			held: true,
			swapFreeMb: 245,
			swapTotalMb: 2048,
			availableMb: 2100,
		});
	});

	it("holds its memory line equal to the shell-start warning's default floor", () => {
		const shell = fs.readFileSync(
			path.join(__dirname, "shell-start-warn.sh"),
			"utf8",
		);
		expect(shell).toContain(
			`\${WFC_HEADROOM_FLOOR_MB:-${SWAP_HOLD_AVAILABLE_MB}}`,
		);
	});

	it.each([
		["swap a quarter free", 2100, { totalMb: 2048, freeMb: 512 }],
		["2600 MB available", 2600, { totalMb: 2048, freeMb: 0 }],
		["no swap", 2100, { totalMb: 0, freeMb: 0 }],
		["no swap lines", 2100, null],
	])("holds nothing at %s", (_, mb, swap) => {
		expect(holdAt(mb, swap)).toEqual({ held: false });
	});
});

describe("buildWindowsLine (#4956)", () => {
	const fresh = { state: "fresh" as const, mb: 550, ageS: 30 };

	it("words Windows under its floor as a shortfall", () => {
		expect(
			buildWindowsLine({
				windows: fresh,
				guestFreeMb: 300,
				windowsChargeMb: 300,
			}),
		).toBe(
			"550 MB free on Windows (memwatch, 30 s old), 200 MB under its 750 MB floor, against 300 MB free in the guest that it does not yet back, so 300 MB comes off the budget (#4956)",
		);
	});

	it("names an unread guest and a stale reading, and is silent with no memwatch", () => {
		expect(
			buildWindowsLine({
				windows: fresh,
				guestFreeMb: null,
				windowsChargeMb: 0,
			}),
		).toBe(
			"550 MB free on Windows, the guest's free memory unread, so nothing is charged against it",
		);
		expect(
			buildWindowsLine({
				windows: { state: "stale", why: "old" },
				guestFreeMb: 300,
				windowsChargeMb: 0,
			}),
		).toBe("Windows memory unread — old; sessions not held on it (#4557)");
		expect(
			buildWindowsLine({
				windows: { state: "absent" },
				guestFreeMb: 300,
				windowsChargeMb: 0,
			}),
		).toBeNull();
	});
});

describe("the memory breakdown (#589)", () => {
	interface Scenario {
		args: string[];
		meminfo: string;
		agents: object[];
		ps: string[];
		pss: Record<string, number>;
		reaped: Array<{ pss: number }>;
		expected: { status: number; stdout: string; stderr: string };
	}
	const scenarios: Record<string, Scenario> = JSON.parse(
		fs.readFileSync(
			path.join(__dirname, "fixtures", "admission-pre-589.json"),
			"utf8",
		),
	);

	const runScenario = (
		s: Scenario,
		{ json = false, reapFails = false } = {},
	) => {
		const meminfoPath = path.join(dir, "meminfo");
		fs.writeFileSync(meminfoPath, s.meminfo);
		const host = writeHostRepo(dir, HOST_DRAW);
		const agents = s.agents.map((a) => ({ cwd: host, ...a }));
		const r = runInProcess(SCRIPT, [...(json ? ["--json"] : []), ...s.args], {
			cwd: host,
			env: {
				PATH: process.env.PATH,
				HOME: dir,
				...buildIsolatedEnv(dir),
				WFC_MEMINFO: meminfoPath,
				WFC_PS: ps(s.ps),
				WFC_CLAUDE_BIN: claude(null, { raw: JSON.stringify(agents) }),
				WFC_PROC: writeProcRoot(dir, { pss: s.pss, cwds: idleAt("112") }),
				WFC_REAP_SCRIPT: writeReapScript(dir, s.reaped, { fails: reapFails }),
				CLAUDE_PROJECT_DIR: host,
			},
		});
		const norm = (t: string) => t.split(dir).join("<dir>");
		return { ...r, stdout: norm(r.stdout), stderr: norm(r.stderr) };
	};
	const withoutBreakdown = (t: string) =>
		t.replace(/\n\nmemory {13}[\s\S]*?(?=\n\nhung job|\n$)/, "");

	for (const name of ["admit", "hold", "refused"])
		it(`leaves the ${name} case's existing lines and exit code byte-identical`, () => {
			const s = scenarios[name];
			const r = runScenario(s);
			expect(r.status).toBe(s.expected.status);
			expect(withoutBreakdown(r.stdout)).toBe(s.expected.stdout);
			expect(withoutBreakdown(r.stderr)).toBe(s.expected.stderr);
			expect(`${r.stdout}${r.stderr}`).toMatch(/\n\nmemory {13}of /);
		});

	it("carries a memory object in --json whose rows reconcile to MemTotal", () => {
		const m = JSON.parse(
			runScenario(scenarios.admit, { json: true }).stdout,
		).memory;
		expect(m.totalMb).toBe(10_000);
		expect(m.free).toEqual({ mb: 6000, unknown: null });
		expect(m.live).toEqual({ count: 2, mb: 957, unknown: null });
		expect(m.finished).toMatchObject({ count: 1, mb: 410, reapable: 1 });
		expect(m.pool).toEqual({ mb: 400, unknown: null, drift: [] });
		expect(m.other.mb).toBe(10_000 - 6000 - 957 - 410 - 400);
		expect(m.free.mb + m.live.mb + m.finished.mb + m.pool.mb + m.other.mb).toBe(
			m.totalMb,
		);
	});

	it("names the three largest processes that are neither a session nor the pool", () => {
		const m = JSON.parse(
			runScenario(scenarios.admit, { json: true }).stdout,
		).memory;
		expect(m.other.largest).toEqual([
			{ pid: "900", rssMb: 878, command: "node node_modules/.bin/vitest run" },
			{ pid: "901", rssMb: 292, command: "node next dev" },
			{ pid: "902", rssMb: 195, command: "/usr/bin/python3 pipeline.py" },
		]);
	});

	it("prints the slot arithmetic from free memory to the slot count", () => {
		const r = runScenario(scenarios.admit);
		expect(r.stdout).toMatch(
			/ {2}slot arithmetic {2}6000 free − 253 pool − 794 floor − 300 margin \+ 420 reclaim = 5073 MB; the live sessions' draw needs 441 MB of it, and with 7 more 5243 MB, so 6 slot\(s\)\n/,
		);
	});

	it("prints an unreadable session PSS as unknown, and the remainder with it, never 0", () => {
		const s = scenarios.admit;
		const { "301": _, ...pss } = s.pss;
		const r = runScenario({ ...s, pss });
		expect(r.status).toBe(s.expected.status);
		expect(r.stdout).toMatch(
			/ {2}live {13}unknown \(pid 301's smaps_rollup unreadable\)/,
		);
		expect(r.stdout).toMatch(
			/ {2}everything else {2}unknown \(a row above it is unknown\)/,
		);
	});

	it("prints how many the next reap takes as unknown where the reap plan fails", () => {
		const r = runScenario(scenarios.admit, { reapFails: true });
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/410 MB PSS, unknown \(reap plan: /);
	});

	it("prints every memory row as unknown on a refused read, with the reason", () => {
		const r = runScenario(scenarios.refused);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(
			/ {2}free {13}unknown \(memory unreadable: <dir>\/meminfo carries no MemAvailable line\)/,
		);
		expect(r.stderr).toMatch(
			/ {2}slot arithmetic {2}unknown \(memory unreadable/,
		);
	});

	it("prints the verdict's own slot figures where the pool reserve exceeds free memory", () => {
		const s = {
			...scenarios.admit,
			meminfo: scenarios.admit.meminfo.replace(
				/MemAvailable: +\d+/,
				"MemAvailable:     204800",
			),
		};
		const reaped = [{ pss: 3000 }];
		const r = runScenario({ ...s, reaped }, { json: true });
		const out = JSON.parse(r.stdout);
		expect(out.memory.slots).toMatchObject({
			budgetMb: out.budgetMb,
			byMemory: 2,
			slots: out.slots,
		});
		const text = runScenario({ ...s, reaped }).stdout;
		expect(text).toMatch(
			/[=] 1906 MB; .*, so 2 slot\(s\), the pool reserve exceeding free memory so the rest counting from 0\n/,
		);
	});

	it("names the overlap rather than printing everything else negative", () => {
		const s = scenarios.admit;
		const r = runScenario(
			{ ...s, pss: { ...s.pss, "201": 5_000_000 } },
			{ json: true },
		);
		const m = JSON.parse(r.stdout).memory;
		expect(m.other.mb).toBe(0);
		expect(m.other.overlapMb).toBeGreaterThan(0);
		expect(m.free.mb + m.live.mb + m.finished.mb + m.pool.mb).toBe(
			m.totalMb + m.other.overlapMb,
		);
	});

	it("splits the finished sessions by how many the next reap takes", () => {
		const s = scenarios.admit;
		const r = runScenario(
			{
				...s,
				agents: [
					...s.agents,
					{
						sessionId: "second-done",
						pid: 501,
						kind: "background",
						state: "done",
					},
				],
				ps: [
					...s.ps,
					"501 400000 claude bg-spare --bg-spare /tmp/x/spare/eee.claim.sock",
				],
				pss: { ...s.pss, "501": 102_400 },
			},
			{ json: true },
		);
		expect(JSON.parse(r.stdout).memory.finished).toMatchObject({
			count: 2,
			mb: 510,
			reapable: 1,
		});
	});
});
