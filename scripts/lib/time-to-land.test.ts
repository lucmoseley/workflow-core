// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	greenSuiteSpans,
	judgeTimeToLand,
	memberStays,
	parseLanderLog,
	readLogSince,
	replayBatches,
	TARGET_MULTIPLE,
	windowOf,
} from "./time-to-land.js";

const NOW = Date.parse("2026-11-10T12:00:00Z");
const S = 1000;
const A = "a".repeat(40);
const B = "b".repeat(40);

type Event = "enqueue" | "take" | "land" | "drop";
const buildRow = (s: number, event: Event, name: string, sha = A) => ({
	at: NOW + s * S,
	event,
	ref: `refs/heads/queue/${name}`,
	sha,
});

const line = (s: number, text: string) =>
	`${new Date(NOW + s * S).toISOString()} ${text}`;

describe("a queue ref's stay", () => {
	it("runs from its first take to its land, through a take again", () => {
		const stays = memberStays([
			buildRow(0, "enqueue", "x"),
			buildRow(10, "take", "x"),
			buildRow(300, "take", "x"),
			buildRow(500, "land", "x"),
		]);

		expect(stays).toEqual([
			{
				ref: "refs/heads/queue/x",
				sha: A,
				event: "land",
				take: NOW + 10 * S,
				at: NOW + 500 * S,
				takes: 2,
			},
		]);
	});

	it("starts a ref's next stay afresh, and gives none to a drop never taken", () => {
		const stays = memberStays([
			buildRow(0, "take", "x"),
			buildRow(100, "drop", "x"),
			buildRow(200, "take", "x", B),
			buildRow(260, "land", "x", B),
			buildRow(300, "drop", "y"),
		]);

		expect(stays.map((s) => [s.event, s.at - s.take, s.takes])).toEqual([
			["drop", 100 * S, 1],
			["land", 60 * S, 1],
		]);
	});
});

describe("the lander log", () => {
	let tmp: string;
	beforeEach(() => {
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), "time-to-land-"));
	});
	afterEach(() => {
		fs.rmSync(tmp, { recursive: true, force: true });
	});

	it("pairs each green run by its sha where two batches are under test at once, leaving out a sha the red path reran", () => {
		const events = parseLanderLog(
			[
				line(0, "test-sha aaa"),
				line(20, "test-sha bbb"),
				"a child's line, unstamped",
				line(180, "fast-forward-main aaa"),
				line(260, "fast-forward-main bbb"),
				line(300, "test-sha ccc"),
				line(310, "test-sha ddd"),
				line(400, "rerun-files ddd pass 2: "),
				line(500, "fast-forward-main ddd"),
			].join("\n"),
		);

		expect(greenSuiteSpans(events).map((g) => [g.sha, g.at - g.from])).toEqual([
			["aaa", 180 * S],
			["bbb", 240 * S],
		]);
	});

	it("reads an absent log as empty, and a log's tail back past the time asked", () => {
		const file = path.join(tmp, "lander.log");
		expect(readLogSince(file, NOW)).toBe("");
		fs.writeFileSync(
			file,
			`${line(-900, "exit old")}\n${line(-10, "test-sha aaa")}\n`,
		);

		expect(parseLanderLog(readLogSince(file, NOW - 60 * S)).at(-1)).toEqual({
			t: NOW - 10 * S,
			kind: "test-sha",
			rest: "aaa",
		});
	});

	it("widens its window past the first until it reaches back past the time asked", () => {
		const file = path.join(tmp, "lander.log");
		const recent = `${line(-10, "test-sha aaa")}\n`;
		fs.writeFileSync(
			file,
			`${line(-900, "exit old")}\n${recent.repeat(Math.ceil((5 * 1024 * 1024) / recent.length))}`,
		);

		expect(parseLanderLog(readLogSince(file, NOW - 60 * S))[0]).toEqual({
			t: NOW - 900 * S,
			kind: "exit",
			rest: "old",
		});
	});

	it("reads back into the rotated generation only when the live log starts after the time asked (#6404)", () => {
		const file = path.join(tmp, "lander.log");
		fs.writeFileSync(
			`${file}.1`,
			`${line(-900, "exit older")}\n${line(-300, "exit old")}\n`,
		);
		fs.writeFileSync(file, `${line(-10, "test-sha aaa")}\n`);

		expect(
			parseLanderLog(readLogSince(file, NOW - 5 * S)).map((e) => e.rest),
		).toEqual(["aaa"]);
		expect(
			parseLanderLog(readLogSince(file, NOW - 600 * S)).map((e) => e.rest),
		).toEqual(["older", "old", "aaa"]);
		fs.rmSync(file);
		expect(
			parseLanderLog(readLogSince(file, NOW - 600 * S)).map((e) => e.rest),
		).toEqual(["older", "old"]);
	});

	it("puts a line a writer left in the rotated generation in time order among the live log's (#6404)", () => {
		const file = path.join(tmp, "lander.log");
		fs.writeFileSync(
			`${file}.1`,
			`${line(-20, "exit a")}\n${line(-5, "exit c")}\n`,
		);
		fs.writeFileSync(file, `${line(-10, "exit b")}\n`);

		expect(
			parseLanderLog(readLogSince(file, NOW - 60 * S)).map((e) => e.rest),
		).toEqual(["a", "b", "c"]);
	});

	it("charges a red batch's steps to it, each to its next line, while the batch behind lands", () => {
		const batches = replayBatches(
			parseLanderLog(
				[
					line(
						0,
						"take-batch onto m0 as lander/batch-0: queue/a@a1, queue/b@b1",
					),
					line(1, "merge-members onto m0: queue/a, queue/b"),
					line(5, "test-sha ab"),
					line(200, "detach lander/batch-0"),
					line(201, "start-isolation queue/a, queue/b on x.test.ts"),
					line(202, "merge-iso onto m0: queue/a"),
					line(205, "isolate-members alone 0@ia, alone 1@ib"),
					line(206, "take-batch onto m0 as lander/batch-1: queue/c@c1"),
					line(207, "merge-members onto m0: queue/c"),
					line(210, "test-sha c1"),
					line(275, "confirm-members alone 1@ib"),
					line(340, "drop-member queue/b@b1 as dropped/b"),
					line(341, "rebatch-passers queue/a"),
					line(400, "fast-forward-main c1"),
				].join("\n"),
			),
		);

		const [red, green] = batches;
		expect(red?.outcome).toBe("rebatched");
		expect(red?.drops).toEqual(["b"]);
		expect(
			red?.steps.map((st) => [st.kind, ((st.end ?? 0) - st.t) / S]),
		).toEqual([
			["start-isolation", 1],
			["merge-iso", 3],
			["isolate-members", 70],
			["confirm-members", 65],
			["rebatch-passers", 0],
		]);
		expect([green?.outcome, green?.detach, green?.end]).toEqual([
			"green",
			null,
			NOW + 400 * S,
		]);
	});

	it("reads a take-batch repeating its slot's members as the same batch, and a lone member's drop as its end", () => {
		const batches = replayBatches(
			parseLanderLog(
				[
					line(0, "take-batch onto m0 as lander/batch-0: queue/a@a1"),
					line(9, "take-batch onto m0 as lander/batch-0: queue/a@a1"),
					line(10, "merge-members onto m0: queue/a"),
					line(12, "test-sha a1"),
					line(200, "detach lander/batch-0"),
					line(201, "isolate-members alone 0@a1"),
					line(260, "drop-member queue/a@a1 as dropped/a"),
				].join("\n"),
			),
		);

		expect(batches).toHaveLength(1);
		expect([batches[0]?.take, batches[0]?.outcome, batches[0]?.end]).toEqual([
			NOW,
			"dropped",
			NOW + 260 * S,
		]);
	});
});

describe("the reading against the target", () => {
	const stays = (n: number, over: number, slow: number) =>
		Array.from({ length: n }, (_, k) => ({
			ref: `r${k}`,
			sha: A,
			event: "land" as const,
			take: NOW - 60 * S - (k < over ? slow : 200) * S,
			at: NOW - 60 * S,
			takes: 1,
		}));
	const greens = [{ from: NOW - 400 * S, at: NOW - 220 * S }];
	const target = TARGET_MULTIPLE * 180;
	const week = (at = NOW) => {
		const w = windowOf({}, at);
		if (typeof w === "string") throw new Error(w);
		return w;
	};

	it("needs the fewest stays over the time that a tenth's chance reaches at most 5% of the time", () => {
		const needed = (n: number) =>
			judgeTimeToLand(stays(n, 0, 200), greens, week()).overNeeded;

		expect([0, 1, 5, 10, 100, 10_000].map(needed)).toEqual([
			1, 2, 3, 4, 16, 1051,
		]);
	});

	it("is over where the stays over the time reach the count needed, and not one short of it", () => {
		const over = judgeTimeToLand(stays(100, 16, target + 1), greens, week());
		const short = judgeTimeToLand(stays(100, 15, target + 1), greens, week());

		expect(over).toMatchObject({
			judged: true,
			over: true,
			overTarget: 16,
			overNeeded: 16,
			p90Ms: (target + 1) * S,
			targetMs: target * S,
		});
		expect([short.p90Ms, short.overTarget, short.over]).toEqual([
			(target + 1) * S,
			15,
			false,
		]);
	});

	it("counts only stays past the time, and calls a few stays over where enough are", () => {
		const at = judgeTimeToLand(stays(100, 100, target), greens, week());
		const few = judgeTimeToLand(stays(5, 3, 9000), greens, week());
		const one = judgeTimeToLand(stays(1, 1, 9000), greens, week());

		expect([at.overTarget, at.over]).toEqual([0, false]);
		expect([few.overNeeded, few.over]).toEqual([3, true]);
		expect([one.overNeeded, one.overTarget, one.over]).toEqual([2, 1, false]);
	});

	it("counts no stay before a window start it is given", () => {
		const later = judgeTimeToLand(stays(100, 16, target + 1), greens, {
			...week(),
			since: NOW - 30 * S,
		});

		expect([later.stays, later.overTarget, later.judged]).toEqual([
			0,
			null,
			false,
		]);
	});

	it("takes only an ISO time with its zone, a start before its end and an end no later than now", () => {
		const iso = (t: number) => new Date(t).toISOString();

		expect(windowOf({ since: iso(NOW - 60 * S) }, NOW)).toMatchObject({
			since: NOW - 60 * S,
			until: NOW,
			label: `from ${iso(NOW - 60 * S)} to ${iso(NOW)}`,
		});
		expect(week().label).toBe("in 7 days");
		for (const since of ["2026-11-10", "2026-11-10T11:00:00", "Nov 10 2026"])
			expect(windowOf({ since }, NOW)).toMatch(
				/takes an ISO time with its zone/,
			);
		expect(windowOf({ since: iso(NOW + S) }, NOW)).toMatch(/must fall before/);
		expect(windowOf({ until: iso(NOW + S) }, NOW)).toMatch(/no later than now/);
	});

	it("judges nothing on no green run, or on stays older than the week", () => {
		const noGreen = judgeTimeToLand(stays(100, 100, 9000), [], week());
		const old = judgeTimeToLand(
			stays(100, 100, 9000),
			greens,
			week(NOW + 8 * 24 * 3600 * S),
		);

		expect([noGreen.judged, noGreen.targetMs, noGreen.over]).toEqual([
			false,
			null,
			false,
		]);
		expect([old.stays, old.judged, old.over]).toEqual([0, false, false]);
	});
});
