// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	dropTried,
	GATE_SWEEP_MS,
	gateSweeper,
	readGateStore,
	runCheckGates,
	runNamedGates,
	runReleaseDue,
} from "./gate-sweep.js";
import { SINCE_SKEW_MS } from "./gh.js";
import { noop } from "./noop.js";
import { launchBatch } from "./refill-batch.js";
import { decideTick, type Launch } from "./refill-decide.js";
import { buildSizedSeat, ticked } from "./refill-loop-fixture.ts";

const WFC = "/home/u/workflow-core";
const NOW = Date.parse("2026-10-21T17:00:00Z");
const hour = 60 * 60 * 1000;
const day = 24 * hour;

let dir: string;
let file: string;

const noCloses = async () => ({ stdout: JSON.stringify({ closes: [] }) });

const throwOnLog = (line: string) => {
	throw new Error(`unexpected log: ${line}`);
};

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "gate-sweep-"));
	file = path.join(dir, "gates.json");
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const buildRow = (number: number, reading: string, state = "READING") => ({
	number,
	state,
	reading,
	detail: null,
});

const envelope = (rows: unknown[]) => JSON.stringify({ rows, outcome: "OK" });

const seed = (store: Record<string, unknown>) =>
	fs.writeFileSync(file, JSON.stringify(store));

async function sweepOnce(stdout: string, now = NOW) {
	const lines: string[] = [];
	const sweeper = gateSweeper({
		file,
		runCloses: noCloses,
		runRoot: async () => ({ stdout }),
		log: (l: string) => lines.push(l),
		cadenceMs: GATE_SWEEP_MS,
	});
	await sweeper.startIfDue([WFC], now);
	return { store: readGateStore(file, throwOnLog), lines };
}

describe("which readings queue a judgement", () => {
	it("queues none on a met gate naming a Duet thread's ref, which the dispatch settles (#8314)", async () => {
		const buildMetRow = (number: number, condition: string) => ({
			...buildRow(number, "met: landed"),
			condition,
		});
		const { store } = await sweepOnce(
			envelope([
				buildMetRow(1, "the Duet thread's ref queue/duet-1 lands on main"),
				buildMetRow(2, "the ref queue/implement-2 lands on main"),
			]),
		);
		expect(store.pending.map((j) => j.number)).toEqual([2]);
	});

	it("queues exactly one /triage <n> on a reading that differs from the stored one", async () => {
		seed({ readings: { [`${WFC}#2046`]: "3 of 4 runs ended" } });
		const { store, lines } = await sweepOnce(
			envelope([buildRow(2046, "every pair started and every run ended")]),
		);
		expect(store.pending).toHaveLength(1);
		expect(store.pending[0]).toMatchObject({ root: WFC, number: 2046 });
		expect(store.pending[0].prompt).toMatch(
			/^\/triage 2046 .*check-gates\.js --issue 2046/,
		);
		expect(store.readings[`${WFC}#2046`]).toBe(
			"every pair started and every run ended",
		);
		expect(lines).toContain(
			`gate sweep in ${WFC}: reading or repair state changed, or an unchecked gate came due, on #2046; judgement queued`,
		);
	});

	it("queues none on an unchanged reading", async () => {
		seed({ readings: { [`${WFC}#2046`]: "3 of 4 runs ended" } });
		const { store } = await sweepOnce(
			envelope([buildRow(2046, "3 of 4 runs ended")]),
		);
		expect(store.pending).toEqual([]);
	});

	it("queues a reading that changes every sweep once per 6 hours, the first sweep past the bound seeing the change (#3092)", async () => {
		const queuedOn = [];
		for (let i = 0; i <= 13; i++) {
			const at = NOW + i * GATE_SWEEP_MS;
			const { store } = await sweepOnce(
				envelope([buildRow(2906, `load ${i}`)]),
				at,
			);
			if (store.pending.length > 0) queuedOn.push(i);
			dropTried(file, [{ root: WFC, issues: [2906] }], throwOnLog);
		}
		expect(queuedOn).toEqual([0, 12]);
	});

	it("keeps the stored reading through the bound, so a reading that changed once inside it is queued after it", async () => {
		await sweepOnce(envelope([buildRow(2906, "load 30")]));
		dropTried(file, [{ root: WFC, issues: [2906] }], throwOnLog);
		const held = await sweepOnce(
			envelope([buildRow(2906, "load 2")]),
			NOW + GATE_SWEEP_MS,
		);
		expect(held.store.pending).toEqual([]);
		expect(held.store.readings[`${WFC}#2906`]).toBe("load 30");
		const past = await sweepOnce(
			envelope([buildRow(2906, "load 2")]),
			NOW + 6 * 60 * 60 * 1000,
		);
		expect(past.store.pending).toHaveLength(1);
	});

	it("queues one on a first sighting", async () => {
		const { store } = await sweepOnce(envelope([buildRow(7, "v1.3.15")]));
		expect(store.pending.map((j: { number: number }) => j.number)).toEqual([7]);
	});

	it.each([
		["NO-OUTPUT", "exit 0, nothing on stdout"],
		["NOT-A-COMMAND", "carries a second pair of backticks inside the first"],
	])(
		"queues one judgement on a first %s sighting, and none on the same state next sweep (#3487)",
		async (state, reading) => {
			const first = await sweepOnce(envelope([buildRow(3223, reading, state)]));
			expect(first.store.pending).toHaveLength(1);
			expect(first.store.pending[0].prompt).toMatch(
				new RegExp(`^/triage 3223 .*reads ${state}.*by hand.*prints`),
			);
			dropTried(file, [{ root: WFC, issues: [3223] }], throwOnLog);
			const next = await sweepOnce(
				envelope([buildRow(3223, reading, state)]),
				NOW + 24 * 60 * 60 * 1000,
			);
			expect(next.store.pending).toEqual([]);
		},
	);

	it("queues one judgement where a reading turns to a repair state, under the same bound", async () => {
		seed({ readings: { [`${WFC}#2491`]: "41 runs" } });
		const { store } = await sweepOnce(
			envelope([
				buildRow(2491, "killed at 60s — run it by hand", "OVER-BUDGET"),
				buildRow(9, "exit 127, nothing on stdout", "DEAD"),
			]),
		);
		expect(store.pending.map((j: { number: number }) => j.number)).toEqual([
			2491, 9,
		]);
		expect(store.readings).toEqual({
			[`${WFC}#2491`]: "[OVER-BUDGET]",
			[`${WFC}#9`]: "[DEAD]",
		});
	});

	it("queues none for a marker that gates nothing", async () => {
		const { store } = await sweepOnce(
			envelope([buildRow(6, "malformed marker", "GATES-NOTHING")]),
		);
		expect(store.pending).toEqual([]);
		expect(store.readings).toEqual({});
	});

	it("moves nothing for a checkout whose envelope carries no rows", async () => {
		const stored = { [`${WFC}#1`]: "a" };
		seed({ readings: stored });
		for (const stdout of ["not json", JSON.stringify({ outcome: "SKIP" })]) {
			const { store, lines } = await sweepOnce(stdout, NOW);
			expect(store.readings).toEqual(stored);
			expect(lines.join("\n")).toContain("readings kept");
			seed({ readings: stored });
		}
	});

	it("drops an issue no longer gated from the store and the queue, leaving other checkouts", async () => {
		seed({
			readings: { [`${WFC}#1`]: "a", "/home/u/dv#1": "b" },
			pending: [{ root: WFC, number: 1, prompt: "/triage 1" }],
		});
		const { store } = await sweepOnce(envelope([]));
		expect(store.readings).toEqual({ "/home/u/dv#1": "b" });
		expect(store.pending).toEqual([]);
	});

	it("counts a non-zero exit that printed as a reading, never as a verdict", async () => {
		const script = path.join(dir, "exit-1.js");
		fs.writeFileSync(
			script,
			`process.stdout.write(${JSON.stringify(envelope([{ ...buildRow(5, "no match"), detail: "exit 1" }]))}); process.exitCode = 1;`,
		);
		const out = await runCheckGates(dir, { env: process.env, script });
		if (!("stdout" in out)) throw new Error(out.error);
		const { store } = await sweepOnce(out.stdout);
		expect(store.readings[`${WFC}#5`]).toBe("no match");
		expect(store.pending).toHaveLength(1);
	});
});

describe("a reading's printed verdict orders its judging (#5696)", () => {
	async function queuedAcross(n: number, steps: [number, string][]) {
		const queuedOn: number[] = [];
		for (const [at, reading] of steps) {
			const { store } = await sweepOnce(
				envelope([buildRow(n, reading)]),
				NOW + at,
			);
			if (store.pending.length > 0) queuedOn.push(at);
			dropTried(file, [{ root: WFC, issues: [n] }], throwOnLog);
		}
		return queuedOn;
	}

	it("queues a reading turned met inside the 6-hour window at once", async () => {
		expect(
			await queuedAcross(5525, [
				[0, "unmet: fantasy-books pins v3.2.0"],
				[GATE_SWEEP_MS, "met: fantasy-books pins v3.2.1"],
			]),
		).toEqual([0, GATE_SWEEP_MS]);
	});

	it("queues none on a count that moves below its threshold, and one the sweep it reaches it", async () => {
		expect(
			await queuedAcross(5024, [
				[0, "12 of 423 lander batches since f8203cdf0 reached main\nunmet"],
				[
					GATE_SWEEP_MS,
					"13 of 423 lander batches since f8203cdf0 reached main\nunmet",
				],
				[
					7 * hour,
					"200 of 423 lander batches since f8203cdf0 reached main\nunmet",
				],
				[
					7 * hour + GATE_SWEEP_MS,
					"423 of 423 lander batches since f8203cdf0 reached main\nmet",
				],
			]),
		).toEqual([0, 7 * hour + GATE_SWEEP_MS]);
	});

	it("queues none for 14 days on a count printed against its threshold that moves daily below it (#5756)", async () => {
		const daily: [number, string][] = Array.from({ length: 14 }, (_, d) => [
			d * day,
			`${d} of 25 logged days in 22 Nov-16 Dec`,
		]);
		expect(await queuedAcross(225, daily)).toEqual([0]);
		expect(
			await queuedAcross(225, [
				[14 * day, "14 of 25 logged days in 22 Nov-16 Dec"],
			]),
		).toEqual([14 * day]);
	});

	it("keeps the 6-hour bound for a met reading that changes again, the judge having ruled", async () => {
		expect(
			await queuedAcross(5346, [
				[0, "unmet: 1200 of 1308 precondition minutes"],
				[GATE_SWEEP_MS, "met (clean): 1308 of 1308 precondition minutes"],
				[2 * GATE_SWEEP_MS, "met (clean): 1309 of 1308 precondition minutes"],
				[
					GATE_SWEEP_MS + 6 * hour,
					"met (clean): 1320 of 1308 precondition minutes",
				],
			]),
		).toEqual([0, GATE_SWEEP_MS, GATE_SWEEP_MS + 6 * hour]);
	});

	it("reads a reading as met only where no line opens unmet and every count reaches its threshold", async () => {
		expect(
			await queuedAcross(3425, [
				[0, "#3576 OPEN\n#3423 counts 0 of 15 adopter commits"],
				[
					GATE_SWEEP_MS,
					"#3576 1 of 1 closed\n#3423 counts 4 of 15 adopter commits",
				],
				[2 * GATE_SWEEP_MS, "met: 15 of 15\nunmet: #3576 open"],
			]),
		).toEqual([0]);
	});

	it("reads a count with no verdict line by its threshold", async () => {
		expect(
			await queuedAcross(3425, [
				[0, "#3576 CLOSED\n#3423 counts 0 of 15 adopter commits"],
				[7 * hour, "#3576 CLOSED\n#3423 counts 4 of 15 adopter commits"],
				[
					7 * hour + GATE_SWEEP_MS,
					"#3576 CLOSED\n#3423 counts 15 of 15 adopter commits",
				],
			]),
		).toEqual([0, 7 * hour + GATE_SWEEP_MS]);
	});

	it("still judges a changed reading that reads unmet once 14 days pass, the judge deciding met", async () => {
		expect(
			await queuedAcross(5715, [
				[0, "unmet: no release holds 6da0d8f18"],
				[13 * day, "unmet: v3.2.3 lacks 6da0d8f18"],
				[14 * day, "unmet: v3.2.4 lacks 6da0d8f18"],
			]),
		).toEqual([0, 14 * day]);
	});

	it("keeps the 6-hour bound for a changed reading that prints no verdict", async () => {
		expect(
			await queuedAcross(285, [
				[0, "7"],
				[GATE_SWEEP_MS, "8"],
				[6 * hour, "9"],
			]),
		).toEqual([0, 6 * hour]);
	});
});

describe("a waived check whose runs-by date has come (#8022)", () => {
	it("queues a triage that runs the check or hands the waiver back, never a met judgement", async () => {
		const { store } = await sweepOnce(
			envelope([buildRow(365, "its runs-by date 2026-12-15 has come", "DUE")]),
		);
		expect(store.pending).toHaveLength(1);
		expect(store.pending[0].prompt).toMatch(
			/^\/triage 365 .*runs-by date has come.*Run its check now.*put the waiver or the gate back to the founder/,
		);
		expect(store.readings[`${WFC}#365`]).toBe("[DUE]");
	});
});

describe("a gate with no check: (lucmoseley/mantahostels#3869)", () => {
	const unchecked = (n: number) =>
		buildRow(n, "no `check:` — judge the condition by hand", "NOT-STATED");

	it("queues a by-hand judgement on its first sweep", async () => {
		const { store, lines } = await sweepOnce(envelope([unchecked(1551)]));
		expect(lines).toEqual([
			`gate sweep in ${WFC}: reading or repair state changed, or an unchecked gate came due, on #1551; judgement queued`,
		]);
		expect(store.pending).toHaveLength(1);
		expect(store.pending[0].prompt).toMatch(
			/^\/triage 1551 .*no check:.*by hand.*add it as the line's check:/,
		);
		expect(store.readings[`${WFC}#1551`]).toBe("[NOT-STATED]");
	});

	it("re-queues it only once its last queuing is 14 days old, across a restart", async () => {
		const queuedOn = [];
		for (const d of [0, 1, 7, 13, 14, 15, 27, 28]) {
			const { store } = await sweepOnce(
				envelope([unchecked(1551)]),
				NOW + d * day,
			);
			if (store.pending.length > 0) queuedOn.push(d);
			dropTried(file, [{ root: WFC, issues: [1551] }], throwOnLog);
		}
		expect(queuedOn).toEqual([0, 14, 28]);
	});

	it("leaves the cadence once it gains a check:, following reading-change judging", async () => {
		await sweepOnce(envelope([unchecked(2723)]));
		dropTried(file, [{ root: WFC, issues: [2723] }], throwOnLog);
		const gained = await sweepOnce(
			envelope([buildRow(2723, "3 hostels signed")]),
			NOW + day,
		);
		expect(gained.store.pending).toHaveLength(1);
		expect(gained.store.pending[0].prompt).toMatch(/reading changed/);
		dropTried(file, [{ root: WFC, issues: [2723] }], throwOnLog);
		const later = await sweepOnce(
			envelope([buildRow(2723, "3 hostels signed")]),
			NOW + 15 * day,
		);
		expect(later.store.pending).toEqual([]);
	});

	it("replaces a judgement still queued at the 14-day mark rather than queuing a second", async () => {
		await sweepOnce(envelope([unchecked(1551)]));
		const { store } = await sweepOnce(
			envelope([unchecked(1551)]),
			NOW + 14 * day,
		);
		expect(store.pending).toHaveLength(1);
		expect(store.queuedAt[`${WFC}#1551`]).toBe(NOW + 14 * day);
	});

	it("queues a gate losing its check: as a changed reading, under the 6-hour bound", async () => {
		await sweepOnce(envelope([buildRow(2988, "2 of 5 signed")]));
		dropTried(file, [{ root: WFC, issues: [2988] }], throwOnLog);
		const inside = await sweepOnce(
			envelope([unchecked(2988)]),
			NOW + GATE_SWEEP_MS,
		);
		expect(inside.store.pending).toEqual([]);
		const past = await sweepOnce(
			envelope([unchecked(2988)]),
			NOW + 6 * 60 * 60 * 1000,
		);
		expect(past.store.pending[0].prompt).toMatch(/no check:/);
	});

	it("leaves a check-carrying gate's unchanged reading unqueued past 14 days", async () => {
		await sweepOnce(envelope([buildRow(2046, "3 of 4 runs ended")]));
		dropTried(file, [{ root: WFC, issues: [2046] }], throwOnLog);
		const { store } = await sweepOnce(
			envelope([buildRow(2046, "3 of 4 runs ended")]),
			NOW + 30 * day,
		);
		expect(store.pending).toEqual([]);
	});
});

describe("the store across ticks and restarts", () => {
	it("drops each judgement a tick tried, launched or refused, and keeps the rest", () => {
		seed({
			pending: [
				{ root: WFC, number: 1, prompt: "/triage 1" },
				{ root: WFC, number: 2, prompt: "/triage 2" },
			],
		});
		dropTried(file, [{ root: WFC, issues: [1] }], throwOnLog);
		expect(
			readGateStore(file, throwOnLog).pending.map(
				(j: { number: number }) => j.number,
			),
		).toEqual([2]);
	});

	it("reads a damaged store as empty, logging its path (#3380)", () => {
		fs.writeFileSync(file, "{ not json");
		const lines: string[] = [];
		expect(readGateStore(file, (l: string) => lines.push(l)).pending).toEqual(
			[],
		);
		expect(lines).toEqual([expect.stringContaining(`${file} is damaged`)]);
	});

	it("queues a judgement for every gated issue where the store is damaged, as on a first sweep", async () => {
		fs.writeFileSync(file, "{ not json");
		const lines: string[] = [];
		const sweeper = gateSweeper({
			file,
			runCloses: noCloses,
			runRoot: async () => ({
				stdout: envelope([buildRow(7, "v1.3.15"), buildRow(8, "open")]),
			}),
			log: (l: string) => lines.push(l),
			cadenceMs: GATE_SWEEP_MS,
		});
		await sweeper.startIfDue([WFC], NOW);
		const store = readGateStore(file, throwOnLog);
		expect(store.pending.map((j: { number: number }) => j.number)).toEqual([
			7, 8,
		]);
	});

	it("keeps readings and the last sweep's start, so a restarted loop sweeps on cadence and queues nothing on an unchanged reading", async () => {
		const stdout = envelope([buildRow(2046, "3 of 4 runs ended")]);
		await sweepOnce(stdout);
		dropTried(file, [{ root: WFC, issues: [2046] }], throwOnLog);

		const restarted = gateSweeper({
			file,
			runCloses: noCloses,
			runRoot: async () => ({ stdout }),
			log: noop,
			cadenceMs: GATE_SWEEP_MS,
		});
		expect(restarted.startIfDue([WFC], NOW + GATE_SWEEP_MS - 1)).toBeNull();
		await restarted.startIfDue([WFC], NOW + GATE_SWEEP_MS);
		const store = readGateStore(file, throwOnLog);
		expect(store.pending).toEqual([]);
		expect(store.readings[`${WFC}#2046`]).toBe("3 of 4 runs ended");
		expect(store.lastSweepAt).toBe(NOW + GATE_SWEEP_MS);
	});
});

describe("never inside a tick", () => {
	it("returns while its child still runs, so ticks run beside it, reading busy, and starts no second sweep", async () => {
		const release = path.join(dir, "release");
		const script = path.join(dir, "held.js");
		fs.writeFileSync(
			script,
			`const fs = require("node:fs");
			const t = setInterval(() => {
				if (!fs.existsSync(${JSON.stringify(release)})) return;
				clearInterval(t);
				process.stdout.write(${JSON.stringify(envelope([buildRow(3, "x")]))});
			}, 20);`,
		);
		const sweeper = gateSweeper({
			file,
			runCloses: noCloses,
			runRoot: (root: string) =>
				runCheckGates(root, { env: process.env, script }),
			log: noop,
			cadenceMs: GATE_SWEEP_MS,
		});
		let done = false;
		const sweep = sweeper.startIfDue([dir], NOW);
		if (!sweep) throw new Error("the first sweep did not start");
		sweep.then(() => {
			done = true;
		});
		for (let tick = 0; tick < 2; tick++) {
			await new Promise((r) => setImmediate(r));
			expect(done).toBe(false);
			expect(readGateStore(file, throwOnLog).pending).toEqual([]);
		}
		expect(sweeper.startIfDue([dir], NOW + GATE_SWEEP_MS)).toBeNull();
		expect(sweeper.busy()).toBe(true);
		fs.writeFileSync(release, "");
		await sweep;
		expect(sweeper.busy()).toBe(false);
		expect(readGateStore(file, throwOnLog).pending).toHaveLength(1);
	});
});

describe("the decision core launches a queued judgement", () => {
	const judgement = { root: WFC, number: 2046, prompt: "/triage 2046 — judge" };
	const tick = (over: Record<string, unknown>) =>
		ticked(
			decideTick({
				now: NOW,
				mode: "away",
				runFrom: NOW - 1000,
				stopRequested: false,
				frontier: [],
				retroBundles: [],
				running: [],
				freeSlots: 2,
				seats: [buildSizedSeat("~/.claude3", 40, 20)],
				history: [],
				lastActAt: {},
				judgements: [judgement],
				...over,
			}),
		);

	it("launches it, once, ahead of the ranking", () => {
		const d = tick({
			frontier: [
				{
					root: WFC,
					number: 1,
					urgent: false,
					goal: false,
					stallDays: 0,
					asksQuestions: false,
					reach: 0,
					collision: "comment-only",
					takes: ["implement"],
					labels: ["takes:implement"],
				},
			],
			freeSlots: 1,
		});
		expect(d.launches).toEqual([
			expect.objectContaining({
				root: WFC,
				issues: [2046],
				prompt: judgement.prompt,
				gate: true,
			}),
		]);
	});

	it("launches none while a session runs on its issue", () => {
		const d = tick({ running: [{ root: WFC, issues: [2046] }] });
		expect(d.launches).toEqual([]);
	});

	it("launches /triage on a closed watch's queued judgement, its issue in no open frontier (#5801)", async () => {
		const closed = { ...buildRow(3996, "met: the page changed"), closed: true };
		const { store } = await sweepOnce(envelope([closed]));
		const d = tick({ frontier: [], judgements: store.pending });
		expect(d.launches).toEqual([
			expect.objectContaining({
				root: WFC,
				issues: [3996],
				prompt: expect.stringMatching(
					/^\/triage 3996 .*judge it unclaimed.*met, reopen it \(gh issue reopen 3996\), claim it, remove its watch:closed label/,
				),
				gate: true,
			}),
		]);
	});
});

describe("a closed watch (#5801)", () => {
	it("asks a met judgement to reopen the issue and strip watch:closed, an unmet one to leave it", async () => {
		const { store } = await sweepOnce(
			envelope([{ ...buildRow(4093, "unmet: no leap"), closed: true }]),
		);
		expect(store.pending[0].prompt).toMatch(
			/closed under watch:closed, so judge it unclaimed: claim-issue\.js refuses a closed issue\. .*met, reopen it \(gh issue reopen 4093\), claim it, remove its watch:closed label, comment the evidence and strip the marker; unmet, leave the gate and end\./,
		);
	});

	it("queues a repair judge for a closed watch's broken check", async () => {
		const { store } = await sweepOnce(
			envelope([{ ...buildRow(4093, "", "DEAD"), closed: true }]),
		);
		expect(store.pending[0].prompt).toMatch(
			/^\/triage 4093 — its Gated on: check reads DEAD, the issue closed under watch:closed, so judge it unclaimed.*met, reopen it .*; unmet, rewrite the check:/,
		);
	});

	it("sends a release-ancestry repair to its check-gates.js reading, which names the fix its repo can run, not the printing fix (#6616)", async () => {
		const { store } = await sweepOnce(
			envelope([buildRow(5509, "", "RELEASE-ANCESTRY")]),
		);
		expect(store.pending[0].prompt).toContain(
			"unmet, rewrite the check: as its check-gates.js reading names, run check-gates.js --issue 5509",
		);
		expect(store.pending[0].prompt).not.toContain("for example");
	});

	it("words an open issue's prompt without a reopen", async () => {
		const { store } = await sweepOnce(envelope([buildRow(7, "met: done")]));
		expect(store.pending[0].prompt).not.toMatch(/reopen|watch:closed/);
	});
});

describe("a judgement refused on admission stays queued (#5125)", () => {
	const judgement = { root: WFC, number: 4962, prompt: "/triage 4962 — judge" };
	const tick = (freeSlots: number) =>
		ticked(
			decideTick({
				now: NOW,
				mode: "away",
				runFrom: NOW - 1000,
				stopRequested: false,
				frontier: [],
				retroBundles: [],
				running: [],
				freeSlots,
				seats: [buildSizedSeat("~/.claude3", 40, 20)],
				history: [],
				lastActAt: {},
				judgements: readGateStore(file, throwOnLog).pending,
			}),
		).launches;
	const refuse = (launches: Launch[], out: string) => {
		const r = launchBatch(launches, {
			dispatcher: "/unused",
			env: {},
			run: () => ({ failed: null, out }),
			entriesOf: () => [],
			sessionOf: noop,
			now: () => NOW,
		});
		dropTried(file, r.tried, throwOnLog);
	};

	it("launches on the next tick with a free slot after a HOLD", () => {
		seed({ pending: [judgement] });
		refuse(
			tick(1),
			`REFUSED: ${judgement.prompt} — not launching this member.\n  slots              0 — HOLD: 1869 MB available`,
		);
		expect(tick(1)).toEqual([
			expect.objectContaining({ issues: [4962], prompt: judgement.prompt }),
		]);
	});

	it("drops one refused for any other reason", () => {
		seed({ pending: [judgement] });
		refuse(
			tick(1),
			`DROPPING 1 issue(s) in this set are already dispatched or claimed:\n  dropped: ${judgement.prompt}`,
		);
		expect(tick(1)).toEqual([]);
	});
});

describe("the release-due run each sweep makes (#5435)", () => {
	const stub = (body: string) => {
		const script = path.join(dir, "release-due.js");
		fs.writeFileSync(script, body);
		return script;
	};

	it("is silent where the reporter filed nothing, and passes the checkout as its root", async () => {
		const script = stub(
			"const fs = require('node:fs'); if (fs.realpathSync(process.env.WFC_REPO_ROOT) !== fs.realpathSync(process.cwd())) process.exit(1); process.stdout.write('under the cadence: nothing filed.\\n');",
		);
		expect(await runReleaseDue(dir, { env: process.env, script })).toBeNull();
	});

	it("names a filing and a failure for the loop's log", async () => {
		const filed = stub(
			"process.stdout.write('due. Filed https://x/issues/9\\n');",
		);
		expect(await runReleaseDue(dir, { env: process.env, script: filed })).toBe(
			`release-due in ${dir}: due. Filed https://x/issues/9`,
		);
		const broken = stub(
			"process.stderr.write('BROKEN: no origin/main\\n'); process.exit(2);",
		);
		expect(await runReleaseDue(dir, { env: process.env, script: broken })).toBe(
			`release-due in ${dir}: BROKEN: no origin/main`,
		);
	});
});

describe("a close that names a gated issue (#6539)", () => {
	const closes = (
		pairs: [number, number[], string?][],
		unread: number[] = [],
	) =>
		JSON.stringify({
			unread: unread.map((closing) => ({ closing, why: "HTTP 404" })),
			closes: pairs.map(([closing, gated, closedAt]) => ({
				closing,
				closedAt: closedAt ?? "2026-10-21T16:50:00Z",
				gated: gated.map((number) => ({
					number,
					title: "",
					gateLine: "**Gated until:** 2026-12-06",
				})),
			})),
		});

	async function sweepCloses(
		stdout: string | { error: string },
		now = NOW,
		rows = envelope([]),
	) {
		const lines: string[] = [];
		const since: number[] = [];
		const sweeper = gateSweeper({
			file,
			runRoot: async () => ({ stdout: rows }),
			runCloses: async (_root: string, from: number) => {
				since.push(from);
				return typeof stdout === "string" ? { stdout } : stdout;
			},
			log: (l: string) => lines.push(l),
			cadenceMs: GATE_SWEEP_MS,
		});
		await sweeper.startIfDue([WFC], now);
		return { store: readGateStore(file, throwOnLog), lines, since };
	}

	it("queues /triage once per (close, gated issue) pair, and a later sweep over the same close queues nothing", async () => {
		const first = await sweepCloses(closes([[516, [385, 390]]]));
		expect(first.store.pending.map((j) => [j.number, j.prompt])).toEqual([
			[385, expect.stringMatching(/^\/triage 385 — #516 closed and named it/)],
			[390, expect.stringMatching(/^\/triage 390 — #516 closed/)],
		]);
		expect(first.lines).toEqual([
			expect.stringContaining("names gated #385, #390; judgement queued"),
		]);
		dropTried(file, [{ root: WFC, issues: [385, 390] }], throwOnLog);
		const again = await sweepCloses(
			closes([[516, [385, 390]]]),
			NOW + GATE_SWEEP_MS,
		);
		expect(again.store.pending).toEqual([]);
	});

	it("queues none on a ticket gated on a Duet thread's ref, its reading moved or not (#8314)", async () => {
		const stdout = JSON.stringify({
			unread: [],
			closes: [
				{
					closing: 516,
					closedAt: "2026-10-21T16:50:00Z",
					gated: [
						{
							number: 385,
							title: "",
							gateLine:
								"**Gated on:** the Duet thread's ref queue/duet-385 lands on main",
						},
						{ number: 390, title: "", gateLine: "**Gated until:** 2026-12-06" },
					],
				},
			],
		});
		const { store } = await sweepCloses(stdout);
		expect(store.pending.map((j) => j.number)).toEqual([390]);
	});

	it("queues again for a second close of the same issue", async () => {
		await sweepCloses(closes([[516, [385]]]));
		dropTried(file, [{ root: WFC, issues: [385] }], throwOnLog);
		const reclosed = await sweepCloses(
			closes([[516, [385], "2026-10-21T17:20:00Z"]]),
			NOW + GATE_SWEEP_MS,
		);
		expect(reclosed.store.pending.map((j) => j.number)).toEqual([385]);
	});

	const buildCloseUnderSpec = (
		closing: number,
		dateByParentOnly: boolean,
		gateLine = "**Gated until:** 2027-09-01",
	) =>
		JSON.stringify({
			unread: [],
			closes: [
				{
					closing,
					closedAt: "2026-10-21T16:50:00Z",
					gated: [
						{ number: 227, title: "", gateLine, parent: 258, dateByParentOnly },
					],
				},
			],
		});

	it.each([
		["only the parent's body names", true],
		["a sibling itself cites", false],
	])(
		"queues no date gate that only a parent's body names once an earlier close under that parent had it re-read, the first being one %s (#8696)",
		async (_why, firstByParentOnly) => {
			const first = await sweepCloses(
				buildCloseUnderSpec(971, firstByParentOnly),
			);
			expect(first.store.pending.map((j) => j.closes)).toEqual([[971]]);
			dropTried(file, [{ root: WFC, issues: [227] }], throwOnLog);
			const next = await sweepCloses(
				buildCloseUnderSpec(988, true),
				NOW + 8 * day,
			);
			expect(next.store.pending).toEqual([]);
		},
	);

	it("adds a sibling's close to a re-read under that parent still waiting to launch (#8696)", async () => {
		await sweepCloses(buildCloseUnderSpec(971, true));
		const next = await sweepCloses(
			buildCloseUnderSpec(988, true),
			NOW + GATE_SWEEP_MS,
		);
		expect(next.store.pending.map((j) => j.closes)).toEqual([[971, 988]]);
	});

	it("queues it again where the closing issue cites it itself, or its gate line has changed (#8696)", async () => {
		await sweepCloses(buildCloseUnderSpec(971, true));
		dropTried(file, [{ root: WFC, issues: [227] }], throwOnLog);
		const cited = await sweepCloses(
			buildCloseUnderSpec(972, false),
			NOW + GATE_SWEEP_MS,
		);
		expect(cited.store.pending.map((j) => j.closes)).toEqual([[972]]);
		dropTried(file, [{ root: WFC, issues: [227] }], throwOnLog);
		const moved = await sweepCloses(
			buildCloseUnderSpec(988, true, "**Gated until:** 2027-10-01"),
			NOW + 2 * GATE_SWEEP_MS,
		);
		expect(moved.store.pending.map((j) => j.closes)).toEqual([[988]]);
	});

	it("logs a close it could not read and still moves its start on", async () => {
		const { lines, store } = await sweepCloses(closes([], [9]));
		expect(lines).toEqual([
			expect.stringContaining("closed #9 could not be read"),
		]);
		expect(store.closesSince[WFC]).toBe(NOW);
	});

	it("reads closes from the last close sweep, less the skew, and from one cadence back on the first", async () => {
		const first = await sweepCloses(closes([]));
		expect(first.since).toEqual([NOW - GATE_SWEEP_MS - SINCE_SKEW_MS]);
		const next = await sweepCloses(closes([]), NOW + GATE_SWEEP_MS);
		expect(next.since).toEqual([NOW - SINCE_SKEW_MS]);
	});

	it("keeps a date gate's judgement through the next sweep, which check-gates.js never lists", async () => {
		await sweepCloses(closes([[516, [385]]]));
		const next = await sweepCloses(closes([]), NOW + GATE_SWEEP_MS);
		expect(next.store.pending.map((j) => j.number)).toEqual([385]);
	});

	it("joins a close to a queued Gated on: judgement, and keeps the close when the reading's judgement is pruned", async () => {
		const { store } = await sweepCloses(
			closes([[516, [2046]]]),
			NOW,
			envelope([buildRow(2046, "3 of 4 runs ended")]),
		);
		expect(store.pending).toHaveLength(1);
		expect(store.pending[0]?.prompt).toMatch(
			/^\/triage 2046 — its Gated on: reading changed.* Also, #516 closed and named it/,
		);
		const pruned = await sweepCloses(closes([]), NOW + GATE_SWEEP_MS);
		expect(pruned.store.pending.map((j) => j.prompt)).toEqual([
			expect.stringMatching(/^\/triage 2046 — #516 closed/),
		]);
	});

	it("queues no close on a Gated on: check whose reading is unchanged since its last judgement, and the reading sweep queues it once the reading moves (#7473)", async () => {
		seed({ readings: { [`${WFC}#108`]: "first step-1 session None" } });
		const unmoved = await sweepCloses(
			closes([[744, [108]]]),
			NOW,
			envelope([buildRow(108, "first step-1 session None")]),
		);
		expect(unmoved.store.pending).toEqual([]);
		expect(unmoved.lines).toEqual([]);
		const moved = await sweepCloses(
			closes([]),
			NOW + GATE_SWEEP_MS,
			envelope([buildRow(108, "first step-1 session 2026-12-10")]),
		);
		expect(moved.store.pending.map((j) => j.prompt)).toEqual([
			expect.stringMatching(/^\/triage 108 — its Gated on: reading changed/),
		]);
	});

	it("queues a close on a stored reading where check-gates.js returns no rows, the reading unknown", async () => {
		seed({ readings: { [`${WFC}#108`]: "first step-1 session None" } });
		const { store } = await sweepCloses(
			closes([[744, [108]]]),
			NOW,
			"not json",
		);
		expect(store.pending.map((j) => [j.number, j.closes])).toEqual([
			[108, [744]],
		]);
	});

	it("still queues a close on a Gated on: gate in an unchanged repair state or with no check:", async () => {
		seed({
			readings: { [`${WFC}#108`]: "[DEAD]", [`${WFC}#109`]: "[NOT-STATED]" },
			queuedAt: { [`${WFC}#108`]: NOW, [`${WFC}#109`]: NOW },
		});
		const { store } = await sweepCloses(
			closes([[744, [108, 109]]]),
			NOW,
			envelope([buildRow(108, "", "DEAD"), buildRow(109, "", "NOT-STATED")]),
		);
		expect(store.pending.map((j) => [j.number, j.closes])).toEqual([
			[108, [744]],
			[109, [744]],
		]);
	});

	it("logs a failed read and keeps where the next sweep reads from", async () => {
		await sweepCloses(closes([]));
		const failed = await sweepCloses(
			{ error: "exited 1" },
			NOW + GATE_SWEEP_MS,
		);
		expect(failed.lines).toEqual([
			expect.stringContaining(`close sweep in ${WFC}: exited 1`),
		]);
		expect(failed.store.closesSince[WFC]).toBe(NOW);
	});

	it("runs named-gates.js with --since, and reads its non-zero exit as a failure", async () => {
		const script = path.join(dir, "named.js");
		fs.writeFileSync(
			script,
			"process.stdout.write(JSON.stringify({ argv: process.argv.slice(2) })); process.exitCode = Number(process.env.EXIT);",
		);
		const ok = await runNamedGates(dir, {
			env: { ...process.env, EXIT: "0" },
			since: NOW,
			script,
		});
		expect(ok).toEqual({
			stdout: JSON.stringify({
				argv: ["--since", new Date(NOW).toISOString()],
			}),
		});
		const failed = await runNamedGates(dir, {
			env: { ...process.env, EXIT: "1" },
			since: NOW,
			script,
		});
		expect(failed).toEqual({ error: "exited 1" });
	});
});
