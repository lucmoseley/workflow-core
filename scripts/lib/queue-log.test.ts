// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { pendingSince, queueBaseline, readQueueRows } from "./queue-log.js";

const MIN = 60_000;
const NOW = Date.parse("2026-11-06T12:00:00Z");
const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

type Event = "enqueue" | "take" | "land" | "drop";
const buildRow = (min: number, event: Event, name: string, sha: string) => ({
	at: NOW - min * MIN,
	event,
	ref: `refs/heads/queue/${name}`,
	sha,
});

const minutes = (rows: ReturnType<typeof buildRow>[]) => {
	const b = queueBaseline(rows, NOW);
	const min = (ms: number | null) => (ms === null ? null : ms / MIN);
	return { ...b, p50Ms: min(b.p50Ms), p90Ms: min(b.p90Ms) };
};

describe("time in queue and depth", () => {
	it("times a land from the enqueue of the sha that landed", () => {
		expect(
			minutes([
				buildRow(50, "enqueue", "x", A),
				buildRow(40, "take", "x", A),
				buildRow(20, "land", "x", A),
			]),
		).toEqual({ spans: 1, p50Ms: 30, p90Ms: 30, depthP90: 1 });
	});

	it("keeps a push after the take pending, and times it on its own land", () => {
		expect(
			minutes([
				buildRow(60, "enqueue", "x", A),
				buildRow(50, "take", "x", A),
				buildRow(45, "enqueue", "x", B),
				buildRow(30, "land", "x", A),
				buildRow(10, "land", "x", B),
			]),
		).toEqual({ spans: 2, p50Ms: 30, p90Ms: 35, depthP90: 1 });
	});

	it("takes every pending push at or before the sha that left", () => {
		expect(
			minutes([
				buildRow(60, "enqueue", "x", A),
				buildRow(55, "enqueue", "x", B),
				buildRow(30, "drop", "x", B),
				buildRow(20, "enqueue", "x", C),
				buildRow(10, "land", "x", C),
			]),
		).toEqual(expect.objectContaining({ spans: 2, p50Ms: 10, p90Ms: 30 }));
	});

	it("times a land from the ref's oldest pending push, not the sha that landed", () => {
		expect(
			minutes([
				buildRow(60, "enqueue", "x", A),
				buildRow(40, "enqueue", "x", B),
				buildRow(10, "land", "x", B),
			]),
		).toEqual(expect.objectContaining({ spans: 1, p50Ms: 50 }));
	});

	it("falls back to the ref's earliest pending push where none names the sha", () => {
		expect(
			minutes([
				buildRow(60, "enqueue", "x", A),
				buildRow(40, "enqueue", "x", B),
				buildRow(10, "land", "x", C),
			]),
		).toEqual(expect.objectContaining({ spans: 1, p50Ms: 50 }));
	});

	it("gives no time for a land with no push pending", () => {
		expect(minutes([buildRow(10, "land", "x", A)])).toEqual({
			spans: 0,
			p50Ms: null,
			p90Ms: null,
			depthP90: 0,
		});
	});

	it("samples the depth at each land or drop alone, the ref leaving counted", () => {
		const names = Array.from({ length: 9 }, (_, i) => `r${i}`);
		const rows = [
			buildRow(100, "enqueue", "x", A),
			buildRow(90, "land", "x", A),
			...names.map((n, i) => buildRow(80 - i, "enqueue", n, A)),
			...names.map((n, i) => buildRow(50 - i, "take", n, A)),
		];
		expect(minutes(rows).depthP90).toBe(1);
	});
});

describe("percentiles", () => {
	it("are nearest-rank, each a value the log holds", () => {
		const rows = [7, 1, 4, 3].flatMap((wait, i) => [
			buildRow(100 - 10 * i, "enqueue", `r${i}`, A),
			buildRow(100 - 10 * i - wait, "land", `r${i}`, A),
		]);
		expect(minutes(rows)).toEqual(
			expect.objectContaining({ p50Ms: 3, p90Ms: 7 }),
		);
	});
});

describe("queueBaseline", () => {
	it("reads p50, p90 and the depth p90 exactly off a small log", () => {
		const rows = [10, 20, 30, 40, 50].flatMap((wait, i) => [
			buildRow(120 - i, "enqueue", `r${i}`, A),
			buildRow(120 - i - wait, "land", `r${i}`, A),
		]);
		const b = queueBaseline(
			rows.sort((x, y) => x.at - y.at),
			NOW,
		);
		expect(b).toEqual({
			spans: 5,
			p50Ms: 30 * MIN,
			p90Ms: 50 * MIN,
			depthP90: 5,
		});
	});

	it("reads only the 7 days before now, though the state before them counts", () => {
		const week = 7 * 24 * 60;
		const b = queueBaseline(
			[
				buildRow(week + 100, "enqueue", "old", A),
				buildRow(week + 10, "land", "old", A),
				buildRow(week + 5, "enqueue", "long", B),
				buildRow(30, "land", "long", B),
			],
			NOW,
		);
		expect(b.spans).toBe(1);
		expect(b.p90Ms).toBe((week + 5 - 30) * MIN);
		expect(b.depthP90).toBe(1);
	});

	it("is empty, every figure null, on an empty log", () => {
		expect(queueBaseline([], NOW)).toEqual({
			spans: 0,
			p50Ms: null,
			p90Ms: null,
			depthP90: null,
		});
	});
});

describe("pendingSince", () => {
	const x = "refs/heads/queue/x";

	it("dates a ref pushed again from its earliest pending push", () => {
		const since = pendingSince([
			buildRow(60, "enqueue", "x", A),
			buildRow(50, "take", "x", A),
			buildRow(40, "enqueue", "x", B),
		]);
		expect(since.get(x)).toBe(NOW - 60 * MIN);
	});

	it("dates a ref from the first push after its last land", () => {
		const since = pendingSince([
			buildRow(60, "enqueue", "x", A),
			buildRow(30, "land", "x", A),
			buildRow(20, "enqueue", "x", B),
			buildRow(10, "enqueue", "x", C),
		]);
		expect(since.get(x)).toBe(NOW - 20 * MIN);
	});

	it("keeps a push after the landed sha pending, and names no ref with none", () => {
		const since = pendingSince([
			buildRow(60, "enqueue", "x", A),
			buildRow(40, "enqueue", "x", B),
			buildRow(30, "land", "x", A),
			buildRow(20, "enqueue", "y", A),
			buildRow(10, "drop", "y", A),
		]);
		expect(since.get(x)).toBe(NOW - 40 * MIN);
		expect(since.has("refs/heads/queue/y")).toBe(false);
	});

	it.each(["land", "drop"] as const)(
		"clears every enqueue of the sha on a %s, a re-push of it included (#7848)",
		(leave) => {
			const rows = [
				buildRow(60, "enqueue", "x", A),
				buildRow(59, "enqueue", "x", A),
				buildRow(50, leave, "x", A),
			];
			expect(pendingSince(rows).has(x)).toBe(false);
			const since = pendingSince([...rows, buildRow(10, "enqueue", "x", B)]);
			expect(since.get(x)).toBe(NOW - 10 * MIN);
		},
	);
});

describe("readQueueRows", () => {
	it("reads a canned log oldest first, leaving out a torn or unknown row", () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "queue-log-"));
		try {
			const file = path.join(dir, ".queue-log.jsonl");
			const iso = (min: number) => new Date(NOW - min * MIN).toISOString();
			fs.writeFileSync(
				file,
				[
					JSON.stringify({
						at: iso(5),
						event: "land",
						ref: "refs/heads/queue/x",
						sha: A,
					}),
					"{torn",
					JSON.stringify({
						at: iso(6),
						event: "rename",
						ref: "refs/heads/queue/x",
						sha: A,
					}),
					JSON.stringify({
						at: iso(9),
						event: "enqueue",
						ref: "refs/heads/queue/x",
						sha: A,
					}),
					"",
				].join("\n"),
			);
			expect(readQueueRows(file).map((r) => r.event)).toEqual([
				"enqueue",
				"land",
			]);
			expect(queueBaseline(readQueueRows(file), NOW).p50Ms).toBe(4 * MIN);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("has no row where the log is absent", () => {
		expect(
			readQueueRows(path.join(os.tmpdir(), "no-such-queue-log.jsonl")),
		).toEqual([]);
	});
});
