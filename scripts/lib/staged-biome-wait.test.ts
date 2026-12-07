// @vitest-environment node

import { describe, expect, it } from "vitest";
import { chargeMb } from "./launch-charge.js";
import { awaitStagedBiomeRoom } from "./staged-biome-wait.mts";
import { EARLYOOM_FLOOR_MB, rungMb } from "./suite-ladder.js";

const RUNG = rungMb(chargeMb({ kind: "staged-biome" }));
const TOTAL = 9924;

function buildClockedPorts(readings: number[], climb = 0) {
	let t = 0;
	const lines: string[] = [];
	const slept: number[] = [];
	let i = 0;
	return {
		lines,
		slept,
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
			onWait: (line: string) => lines.push(line),
		},
	};
}

describe("the staged Biome check's wait for its rung (#7304)", () => {
	it("launches at once where MemAvailable reaches the rung", async () => {
		const c = buildClockedPorts([RUNG]);
		expect(await awaitStagedBiomeRoom(c.ports)).toEqual({ ok: true });
		expect(c.slept).toEqual([]);
		expect(c.lines).toEqual([]);
	});

	it("waits while short, saying so once, and launches when memory returns", async () => {
		const c = buildClockedPorts([RUNG - 1, RUNG - 1, RUNG - 1, RUNG]);
		expect(await awaitStagedBiomeRoom(c.ports)).toEqual({ ok: true });
		expect(c.slept).toEqual([1000, 1000, 1000]);
		expect(c.lines).toHaveLength(1);
		expect(c.lines[0]).toMatch(
			new RegExp(`waiting up to 5 s to launch Biome: ${RUNG - 1} MB available`),
		);
	});

	it("deducts what other launches have yet to draw", async () => {
		const c = buildClockedPorts([RUNG + 400], 500);
		const outcome = await awaitStagedBiomeRoom({ ...c.ports, timeoutMs: 0 });
		expect(outcome.ok).toBe(false);
		expect(outcome.ok || outcome.reason).toMatch(
			new RegExp(
				`${RUNG + 400} MB available, less 500 MB other launches have yet to draw, against the staged check's ~${RUNG} MB rung`,
			),
		);
	});

	it("gives up at its bound, naming the wait, the memory and the rung", async () => {
		const c = buildClockedPorts([RUNG - 1]);
		const outcome = await awaitStagedBiomeRoom(c.ports);
		expect(c.slept.reduce((a, b) => a + b, 0)).toBe(5000);
		expect(outcome).toEqual({
			ok: false,
			reason: expect.stringMatching(
				/^waited 5 s for memory and Biome never launched: .*machine load, not the commit's content/,
			),
		});
	});

	it("launches where MemAvailable will not read, as the type-check slot does, and says so", async () => {
		const c = buildClockedPorts([]);
		expect(
			await awaitStagedBiomeRoom({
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
			await awaitStagedBiomeRoom({
				...c.ports,
				totalMb: () => 1000 + EARLYOOM_FLOOR_MB,
			}),
		).toEqual({ ok: true });
	});
});

describe("which staged checks one leaves out of its climb (#7304)", () => {
	const Line = "node /plug/scripts/biome-staged.js";
	const starts: Record<number, number> = { 10: 500, 20: 400, 30: 600, 40: 500 };
	const rows = [
		{ pid: 10, args: Line },
		{ pid: 20, args: Line },
		{ pid: 30, args: Line },
		{ pid: 40, args: Line },
		{ pid: 50, args: "node ./scripts/precommit-dispatch.js" },
	];

	async function chargedBy(pid: number): Promise<number[]> {
		let charged: number[] = [];
		await awaitStagedBiomeRoom({
			...buildClockedPorts([RUNG]).ports,
			self: { pid, startTime: (p) => starts[p] ?? 0 },
			climbMb: (uncharged) => {
				charged = rows.filter((r) => !uncharged(r)).map((r) => r.pid);
				return 0;
			},
		});
		return charged;
	}

	it("charges only the checks that started before it, and every other runner, so the earliest launches and none deadlock", async () => {
		expect(await chargedBy(10)).toEqual([20, 50]);
		expect(await chargedBy(40)).toEqual([10, 20, 50]);
		expect(await chargedBy(20)).toEqual([50]);
	});
});
