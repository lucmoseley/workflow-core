// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { admissionFrom } from "./lib/admission.js";
import {
	dir,
	FLOOR,
	GROWN,
	GROWN_PSS,
	HELD,
	idleAt,
	mbKb,
	PAIR,
	run,
	rung,
} from "./lib/admission-machine-testkit.ts";
import { SELF } from "./lib/admission-testkit.ts";

describe("aggregate session draw (#2221)", () => {
	const repo = (name: string, config: Record<string, unknown> = {}) => {
		const root = path.join(dir, name);
		fs.mkdirSync(path.join(root, ".git"), { recursive: true });
		fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(root, ".claude", "workflow-core.json"),
			JSON.stringify(config),
		);
		return root;
	};

	const readDrawLine = (listed: [string, string, string?][], self = SELF) => {
		const agents: Record<string, string>[] = listed.map(
			([sessionId, cwd, state = "working"]) => ({ sessionId, state, cwd }),
		);
		if (self && !listed.some(([id]) => id === self))
			agents.push({ sessionId: self, state: "idle", cwd: "" });
		const { stdout } = run({
			json: false,
			self,
			agentsRaw: JSON.stringify(agents),
		});
		return /^live draw +(.*)$/m.exec(stdout)?.[1];
	};

	it("charges each live session its own repo's draw, a subdirectory cwd reading its repo's", () => {
		const heavy = repo("heavy", { sessionMeanMb: 1000, sessionSigmaMb: 300 });
		const light = repo("light", { sessionMeanMb: 400, sessionSigmaMb: 100 });
		fs.mkdirSync(path.join(heavy, "src"));
		expect(
			readDrawLine([
				["a", path.join(heavy, "src")],
				["b", light],
				["c", heavy],
			]),
		).toBe(
			"3 live session(s): mean 2000 MB + 1.645 × σ 424 MB + skew 137 MB − 0 MB they already hold; 2 with no process, charged in full, 1 more charged nothing until they wake",
		);
	});

	it("counts idle and waiting sessions, and leaves out ended ones and this run's own", () => {
		const light = repo("light", { sessionMeanMb: 400, sessionSigmaMb: 100 });
		expect(
			readDrawLine([
				[SELF, light],
				["a", light, "idle"],
				["b", light, "waiting"],
			]),
		).toMatch(/^2 live session\(s\): mean 800 MB/);
		const { stdout } = run({
			json: false,
			agentsRaw: JSON.stringify([
				{ sessionId: SELF, pid: 200 },
				{ sessionId: "c", pid: 203, kind: "background", state: "done" },
				{ sessionId: "d", pid: 204, kind: "background", state: "failed" },
			]),
		});
		expect(stdout).toMatch(/^live draw +0 live session\(s\): mean 0 MB/m);
	});

	it("charges a lone listed session where no session id names it as this one", () => {
		expect(readDrawLine([["only", repo("light")]], "")).toMatch(
			/^1 live session\(s\)/,
		);
	});

	it("charges the default and says so for a cwd in no repo", () => {
		const loose = path.join(dir, "loose");
		fs.mkdirSync(loose);
		expect(readDrawLine([["a", loose]])).toMatch(
			new RegExp(
				`; charged the default draw where a repo's went unread: ${loose} is in no repo$`,
			),
		);
	});

	it("charges the default and says so for a session with no cwd", () => {
		expect(readDrawLine([["a", ""]])).toMatch(
			/; charged the default draw where a repo's went unread: session a lists no cwd$/,
		);
	});

	it("charges the default and says why where a repo's declared draw will not read", () => {
		expect(
			readDrawLine([["a", repo("bad", { sessionMeanMb: "900" })]]),
		).toMatch(
			/charged the default draw where a repo's went unread: .*"sessionMeanMb" is not a positive integer/,
		);
	});

	it("charges a session whose memory cannot be read its whole draw", () => {
		const machine = {
			mb: 6000,
			sessions: [SELF, "a@201", "b@202"],
			pss: {},
		};
		expect(run(machine).json.drawNeedMb).toBe(1666);
		expect(run({ ...machine, json: false }).stdout).toMatch(
			/^live draw +2 live session\(s\): .*; 2 charged in full, memory unread$/m,
		);
	});

	it("charges a listed session with no pid, within the cap of two, its whole draw, and reads the live row without it (#2426, #5283)", () => {
		const { json, status } = run({
			mb: 6000,
			sessions: [SELF, "a", "b@202"],
			pss: { "202": mbKb(250) },
		});
		expect(status).toBe(0);
		expect(json.drawNeedMb).toBe(1416);
		expect(json.memory.live).toMatchObject({
			mb: 250,
			noProcess: 2,
			unknown: null,
		});
		const { stdout } = run({
			mb: 6000,
			sessions: [SELF, "a", "b@202"],
			pss: { "202": mbKb(250) },
			json: false,
		});
		expect(stdout).toMatch(
			/^live draw +2 live session\(s\): .* − 250 MB they already hold; 1 with no process, charged in full$/m,
		);
		expect(stdout).toMatch(
			/^ {2}live +3 session\(s\) \(2 with no process\), 250 MB PSS$/m,
		);
	});

	it("charges only two of five listed sessions with no pid, and says how many it charged (#5283, #5706)", () => {
		const machine = {
			mb: 6000,
			sessions: [SELF, "a", "b", "c", "d", "e"],
			pss: {},
		};
		expect(run(machine).json).toMatchObject({
			drawNeedMb: 1666,
			noProcessCharged: 2,
		});
		expect(run({ ...machine, json: false }).stdout).toMatch(
			/^live draw +5 live session\(s\): mean 1200 MB \+ 1\.645 × σ 283 MB \+ skew 0 MB − 0 MB they already hold; 2 with no process, charged in full, 3 more charged nothing until they wake$/m,
		);
	});

	it("credits a session's pair and every process it starts, but not a listed session among them", () => {
		const { json } = run({
			mb: 6000,
			sessions: [SELF, "a@201", "b@401"],
			psLines: [
				"201 400000 claude --bg-spare /tmp/x/spare/abc.claim.sock",
				"202 100000 claude bg-pty-host --bg-pty-host /tmp/x/spare/abc.pty.sock",
			],
			pss: {
				"201": mbKb(300),
				"202": mbKb(100),
				"301": mbKb(500),
				"302": mbKb(50),
				"401": mbKb(640),
			},
			parents: { "301": "201", "302": "301", "401": "201" },
		});
		expect(json.drawNeedMb).toBe(76);
	});

	it("holds the floor and margin off the budget, and names both", () => {
		const { json } = run({ mb: 6000, sessions: [SELF, GROWN], pss: GROWN_PSS });
		expect(json.floorMb).toBe(FLOOR);
		expect(json.marginMb).toBe(300);
		expect(json.budgetMb).toBe(6000 - HELD - PAIR);
		expect(json.reason).toMatch(
			/holding 794 \+ 300 MB above earlyoom's kill line/,
		);
	});

	it("still admits one with no other session running, whatever the floor takes", () => {
		const { json } = run({ mb: 700, sessions: [SELF] });
		expect(json.slots).toBe(1);
	});

	it("gives the admission verdict pick-next sizes a burst with the same answer", () => {
		const mem = { ok: true as const, mb: 4962 };
		const procs = { ok: true as const, sessions: 10 };
		const a = admissionFrom(mem, procs, {
			live: {
				sessions: 10,
				meanMb: 6000,
				varianceMb2: 10 * 200 ** 2,
				thirdMomentMb3: 0,
				pssMb: 3230,
				unread: 0,
				noProcessCharged: 0,
				noProcessUncharged: 0,
				problems: [],
			},
			host: {
				meanMb: 600,
				sigmaMb: 200,
				skew: 0,
				declared: true,
				skewDeclared: true,
			},
		});
		expect(a.drawNeedMb).toBe(3811);
		expect(a.freeSlots).toBe(0);
		expect(a.reason).toMatch(
			/under the 4462 MB the live sessions' draw and one more need at p95/,
		);
	});

	it("holds a burst's second launch that the first has not grown into (19 Oct 2026)", () => {
		const young = Array.from({ length: 10 }, (_, i) => ({
			sessionId: `s${i}`,
			pid: 300 + i,
			state: "working",
			cwd: path.join(dir, "host"),
		}));
		const { json } = run({
			mb: 4962,
			agentsRaw: JSON.stringify([{ sessionId: SELF }, ...young]),
			pss: Object.fromEntries(young.map((s) => [`${s.pid}`, mbKb(323)])),
		});
		expect(json.drawNeedMb).toBe(3811);
		expect(json.slots).toBe(0);
	});
});

describe("reclaimable pool (mantahostels#1288)", () => {
	it("credits the reaper's reaped PSS into the slot count, and names it in the reason", () => {
		const { json } = run({
			mb: 2000 + HELD + PAIR,
			reaped: [{ pss: 273 }, { pss: 236 }, { pss: 255 }, { pss: 313 }],
		});
		expect(json.reclaimedMb).toBe(1077);
		expect(json.slots).toBe(4);
		expect(json.reason).toMatch(/credited 1077 MB about to be reclaimed/);
	});

	it("names the credit in the guaranteed-slot reason too, when no session is running", () => {
		const { json } = run({
			mb: 100,
			sessions: [SELF],
			reaped: [{ pss: 300 }],
		});
		expect(json.reclaimedMb).toBe(300);
		expect(json.reason).toMatch(/credited 300 MB about to be reclaimed/);
		expect(json.reason).toMatch(/no session is running/);
	});

	it("never credits a suite gate above the one-suite rung", () => {
		const { json } = run({
			mb: rung(2) - 1,
			reaped: [{ pss: 500 }],
		});
		expect(json.reclaimedMb).toBe(500);
		expect(json.suites).toBe(1);
	});

	it("credits the reclaim below the one-suite rung, where a first suite's own reap really fires", () => {
		const { json } = run({
			mb: rung(1) - 300 + PAIR,
			reaped: [{ pss: 300 }],
		});
		expect(json.reclaimedMb).toBe(300);
		expect(json.suites).toBe(1);
	});

	it("still admits no suite where the reclaim cannot close the gap", () => {
		const { json } = run({ mb: rung(1) - 1100, reaped: [{ pss: 100 }] });
		expect(json.suites).toBe(0);
	});

	it("refuses the credit where only the reservation puts the machine under the rung", () => {
		const { json } = run({
			mb: rung(1) + 100,
			psLines: [
				"111 400000 claude bg-spare --bg-spare /tmp/x/spare/abc.claim.sock",
			],
			pss: { "111": 400_000 },
			cwds: idleAt("111"),
			reaped: [{ pss: 400 }],
		});
		expect(json.reservedMb).toBe(390);
		expect(json.reclaimedMb).toBe(400);
		expect(json.suites).toBe(0);
	});

	it("never lets the credit buy a SECOND suite from under the rung", () => {
		const mb = rung(1) - 700;
		const reaped = rung(2) - mb + 100;
		const { json } = run({ mb, reaped: [{ pss: reaped }] });
		expect(json.suites).toBe(1);
	});

	it("fails closed to 0 where the reap plan cannot be spawned", () => {
		const { json, status } = run({
			mb: 2000 + HELD,
			reapFails: true,
		});
		expect(status).toBe(0);
		expect(json.reclaimedMb).toBe(0);
		expect(json.slots).toBe(2);
	});

	it("buys no suite from an unreadable reap plan, at a figure the credit could reach", () => {
		const { json } = run({ mb: rung(1) - 800, reapFails: true });
		expect(json.reclaimedMb).toBe(0);
		expect(json.suites).toBe(0);
	});

	it("fails closed to 0 where the reap plan carries no reaped list", () => {
		const { json } = run({
			mb: 2000 + HELD,
			reapRaw: JSON.stringify({ kept: [] }),
		});
		expect(json.reclaimedMb).toBe(0);
		expect(json.slots).toBe(2);
	});

	it("fails closed to 0 where the reap plan's own JSON will not parse", () => {
		const { json } = run({
			mb: 2000 + HELD,
			reapRaw: "not json",
		});
		expect(json.reclaimedMb).toBe(0);
		expect(json.slots).toBe(2);
	});

	it("credits an entry with an unreadable pss as 0 rather than guessing", () => {
		const { json } = run({
			mb: 2000,
			reaped: [{ pss: 300 }, { pss: null }],
		});
		expect(json.reclaimedMb).toBe(300);
	});

	it("surfaces a broken reap plan as an error, never as silent zero", () => {
		const { json } = run({ mb: 2000, reapFails: true });
		expect(json.reclaimedMb).toBe(0);
		expect(json.reclaimableError).toBeTruthy();
	});

	it("carries no reclaimableError once the plan reads clean", () => {
		const { json } = run({ mb: 2000, reaped: [{ pss: 100 }] });
		expect(json.reclaimableError).toBeNull();
	});
});
