// @vitest-environment node

import { describe, expect, it } from "vitest";
import { awaitBiomeRoom } from "./biome-wait.mts";
import type { BiomeWait } from "./biome-wait-log.mts";
import { chargeMb } from "./launch-charge.js";
import { EARLYOOM_FLOOR_MB, rungMb } from "./suite-ladder.js";

const RUNG = rungMb(chargeMb({ kind: "biome" }));
const TOTAL = 9924;

function buildClockedPorts(readings: number[], climb = 0) {
	let t = 0;
	const lines: string[] = [];
	const slept: number[] = [];
	const recorded: BiomeWait[] = [];
	let i = 0;
	return {
		lines,
		slept,
		recorded,
		ports: {
			memory: () => ({
				ok: true as const,
				mb: readings[Math.min(i++, readings.length - 1)] ?? 0,
			}),
			self: { pid: 1, startTime: () => 0 },
			climbMb: () => climb,
			totalMb: () => TOTAL,
			timeoutMs: 5000,
			pollMs: 1000,
			now: () => t,
			sleep: async (ms: number) => {
				slept.push(ms);
				t += ms;
			},
			record: (row: BiomeWait) => {
				recorded.push(row);
				return null;
			},
			route: "staged" as const,
			onWait: (line: string) => lines.push(line),
			retry: "retry later",
		},
	};
}

describe("the staged Biome check's wait for its rung (#7304)", () => {
	it("launches at once where MemAvailable reaches the rung", async () => {
		const c = buildClockedPorts([RUNG]);
		expect(await awaitBiomeRoom(c.ports)).toEqual({ ok: true });
		expect(c.slept).toEqual([]);
		expect(c.lines).toEqual([]);
	});

	it("waits while short, saying so once, and launches when memory returns", async () => {
		const c = buildClockedPorts([RUNG - 1, RUNG - 1, RUNG - 1, RUNG]);
		expect(await awaitBiomeRoom(c.ports)).toEqual({ ok: true });
		expect(c.slept).toEqual([1000, 1000, 1000]);
		expect(c.lines).toHaveLength(1);
		expect(c.lines[0]).toMatch(
			new RegExp(`waiting up to 5 s to launch Biome: ${RUNG - 1} MB available`),
		);
	});

	it("deducts what other launches have yet to draw", async () => {
		const c = buildClockedPorts([RUNG + 400], 500);
		const outcome = await awaitBiomeRoom({ ...c.ports, timeoutMs: 0 });
		expect(outcome.ok).toBe(false);
		expect(outcome.ok || outcome.reason).toMatch(
			new RegExp(
				`${RUNG + 400} MB available, less 500 MB other launches have yet to draw, against Biome's ~${RUNG} MB rung`,
			),
		);
	});

	it("gives up at its bound, naming the wait, the memory and the rung", async () => {
		const c = buildClockedPorts([RUNG - 1]);
		const outcome = await awaitBiomeRoom(c.ports);
		expect(c.slept.reduce((a, b) => a + b, 0)).toBe(5000);
		expect(outcome).toEqual({
			ok: false,
			reason: expect.stringMatching(
				/^waited 5 s for memory and Biome never launched: .*; this is machine load, retry later$/,
			),
		});
	});

	it("launches where MemAvailable will not read, as the type-check slot does, and says so", async () => {
		const c = buildClockedPorts([]);
		expect(
			await awaitBiomeRoom({
				...c.ports,
				memory: () => ({ ok: false as const, error: "no /proc" }),
			}),
		).toEqual({ ok: true });
		expect(c.lines).toEqual([
			"launching Biome unwaited: MemAvailable would not read (no /proc)",
		]);
	});

	it("clamps the rung to what the machine can reach", async () => {
		const c = buildClockedPorts([1000]);
		expect(
			await awaitBiomeRoom({
				...c.ports,
				totalMb: () => 1000 + EARLYOOM_FLOOR_MB,
			}),
		).toEqual({ ok: true });
	});
});

describe("the record each wait leaves (#7307)", () => {
	it("records a wait that launched, with the memory and climb at each end", async () => {
		const c = buildClockedPorts([RUNG - 5, RUNG + 100], 50);
		await awaitBiomeRoom(c.ports);
		expect(c.recorded).toEqual([
			expect.objectContaining({
				route: "staged",
				outcome: "launched",
				waitedMs: 1000,
				boundMs: 5000,
				rungMb: RUNG,
				start: { mb: RUNG - 5, climbMb: 50 },
				end: { mb: RUNG + 100, climbMb: 50 },
			}),
		]);
	});

	it("records a launch that never waited, so the tail counts it", async () => {
		const c = buildClockedPorts([RUNG]);
		await awaitBiomeRoom(c.ports);
		expect(c.recorded).toEqual([
			expect.objectContaining({ outcome: "launched", waitedMs: 0 }),
		]);
	});

	it("records a refusal at the bound", async () => {
		const c = buildClockedPorts([RUNG - 1]);
		await awaitBiomeRoom(c.ports);
		expect(c.recorded).toEqual([
			expect.objectContaining({
				outcome: "refused",
				waitedMs: 5000,
				end: { mb: RUNG - 1, climbMb: 0 },
			}),
		]);
	});

	it("records a launch whose MemAvailable would not read", async () => {
		const c = buildClockedPorts([]);
		await awaitBiomeRoom({
			...c.ports,
			memory: () => ({ ok: false as const, error: "no /proc" }),
		});
		expect(c.recorded).toEqual([
			expect.objectContaining({ outcome: "unread", start: null, end: null }),
		]);
	});

	it("still launches where the record will not land, and says so", async () => {
		const c = buildClockedPorts([RUNG]);
		expect(
			await awaitBiomeRoom({
				...c.ports,
				record: () => "this wait went unrecorded: disk full",
			}),
		).toEqual({ ok: true });
		expect(c.lines).toEqual(["this wait went unrecorded: disk full"]);
	});
});

describe("which Biome launches one leaves out of its climb (#7304, #7313)", () => {
	const Line = "node /plug/scripts/biome-staged.js";
	const starts: Record<number, number> = {
		10: 500,
		20: 400,
		30: 600,
		40: 500,
		60: 700,
		70: 800,
	};
	const rows = [
		{ pid: 10, args: Line },
		{ pid: 20, args: Line },
		{ pid: 30, args: Line },
		{ pid: 40, args: Line },
		{ pid: 50, args: "node ./scripts/precommit-dispatch.js" },
		{ pid: 60, args: "node scripts/biome-run.mts check a.js" },
		{
			pid: 70,
			args: "/r/node_modules/@biomejs/cli-linux-arm64/biome check a.js",
		},
	];

	async function chargedBy(pid: number): Promise<number[]> {
		let charged: number[] = [];
		await awaitBiomeRoom({
			...buildClockedPorts([RUNG]).ports,
			self: { pid, startTime: (p) => starts[p] ?? 0 },
			climbMb: (uncharged) => {
				charged = rows.filter((r) => !uncharged(r)).map((r) => r.pid);
				return 0;
			},
		});
		return charged;
	}

	it("charges only the waiting launches that started before it, and every other runner, a bare binary included, so the earliest launches and none deadlock", async () => {
		expect(await chargedBy(10)).toEqual([20, 50, 70]);
		expect(await chargedBy(40)).toEqual([10, 20, 50, 70]);
		expect(await chargedBy(20)).toEqual([50, 70]);
		expect(await chargedBy(60)).toEqual([10, 20, 30, 40, 50, 70]);
	});
});
