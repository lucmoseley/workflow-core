// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { noop } from "./noop.js";
import { queueAlertTender } from "./queue-alert.js";
import { queueCrossings } from "./queue-gauge.js";
import { queueBaseline } from "./queue-log.js";
import { QUEUE_ALERT_TITLES } from "./queue-tickets.js";

const MIN = 60_000;
const NOW = Date.parse("2026-11-06T12:00:00Z");
const A = "a".repeat(40);
const EMPTY = queueBaseline([], NOW);
const UP = { floor: 0, wakes: [] };

const buildGauge = (...ages: number[]) => ({
	now: NOW,
	waiting: ages.map((age, i) => ({
		name: `w${i}`,
		sha: A,
		since: NOW - age * MIN,
	})),
	baseline: EMPTY,
});

describe("queueAlertTender", () => {
	let markers: string;
	let open: Map<string, { number: number; body: string }>;
	let calls: string[];
	let next: number;
	let closed: string[];
	let comments: string[];

	beforeEach(() => {
		closed = [];
		comments = [];
		markers = fs.mkdtempSync(path.join(os.tmpdir(), "queue-alert-"));
		open = new Map();
		calls = [];
		next = 1;
	});
	afterEach(() => fs.rmSync(markers, { recursive: true, force: true }));

	const tend = () =>
		queueAlertTender(
			{
				openIssue: (title) => {
					calls.push(`read ${title}`);
					const f = open.get(title);
					return f ? { ...f, labels: [] } : null;
				},
				fileIssue: (args, body) => {
					const title = args[args.indexOf("--title") + 1] ?? "";
					calls.push(`file ${title}`);
					open.set(title, { number: next, body });
					return {
						status: 0,
						stdout: `Filed #${next}: https://x/${next++}\n`,
						stderr: "",
					};
				},
				refresh: (n, body) => {
					calls.push(`refresh #${n}`);
					for (const f of open.values()) if (f.number === n) f.body = body;
					return "refreshed";
				},
				addLabels: noop,
				close: (n, comment) => {
					calls.push(`close #${n}`);
					comments.push(comment);
					for (const [t, f] of open)
						if (f.number === n) {
							closed.push(f.body);
							open.delete(t);
						}
				},
			},
			markers,
		);

	const pass = (g: ReturnType<typeof buildGauge>, clock = UP) =>
		tend()(g, queueCrossings(g, clock));

	it("alerts the wait once per crossing, and again after a return below", () => {
		expect(pass(buildGauge(61))).toEqual(["Filed #1: https://x/1"]);
		expect(open.get(QUEUE_ALERT_TITLES.age)?.body).toContain(
			"queue/w0 has waited 1 h 1 min",
		);
		calls = [];
		expect(pass(buildGauge(90))).toEqual([]);
		expect(calls).toEqual([]);
		expect(pass(buildGauge(5))).toEqual(["queue alert: closed #1."]);
		expect(open.size).toBe(0);
		expect(closed[0]).toContain(
			"- [x] The cause is fixed, and the queue is back within its limit.",
		);
		expect(pass(buildGauge(5))).toEqual([]);
		expect(pass(buildGauge(70))).toEqual(["Filed #2: https://x/2"]);
	});

	it("files nothing for a wait the machine spent off, and holds an open alert until the wall-clock wait is within the limit (#7481)", () => {
		const booted = { floor: NOW - 5 * MIN, wakes: [] };
		expect(pass(buildGauge(7 * 60), booted)).toEqual([]);
		expect(pass(buildGauge(7 * 60))).toEqual(["Filed #1: https://x/1"]);
		expect(pass(buildGauge(7 * 60), booted)).toEqual([]);
		expect(open.size).toBe(1);
		expect(pass(buildGauge(30), booted)).toEqual(["queue alert: closed #1."]);
		expect(comments[0]).toContain(
			"has waited 0 h 5 min of up time, not counting 0 h 25 min before the machine clock last restarted, at boot or on a lost marker at",
		);
	});

	it("alerts the depth once per crossing, and again after a return below", () => {
		const deep = new Array(11).fill(1);
		expect(pass(buildGauge(...deep))).toEqual(["Filed #1: https://x/1"]);
		expect([...open.keys()]).toEqual([QUEUE_ALERT_TITLES.depth]);
		expect(pass(buildGauge(...deep, 1))).toEqual([]);
		expect(pass(buildGauge(...new Array(10).fill(1)))).toEqual([
			"queue alert: closed #1.",
		]);
		expect(pass(buildGauge(...deep))).toEqual(["Filed #2: https://x/2"]);
	});

	it("reads no tracker on a pass within both limits with nothing on record", () => {
		expect(pass(buildGauge(5, 6))).toEqual([]);
		expect(calls).toEqual([]);
	});

	it("names a torn record, drops it, and files again, refreshing the open ticket", () => {
		pass(buildGauge(61));
		const record = path.join(markers, ".queue-alert.json");
		fs.writeFileSync(record, "{torn");
		expect(pass(buildGauge(61))).toEqual([
			expect.stringMatching(/^queue alert: .* would not parse and is dropped/),
			expect.stringMatching(/^queue alert: refreshed/),
		]);
		expect(JSON.parse(fs.readFileSync(record, "utf8"))).toEqual({
			age: true,
			depth: false,
		});
	});

	it("throws where the record cannot be read for any reason but absence", () => {
		fs.mkdirSync(path.join(markers, ".queue-alert.json"));
		expect(() => pass(buildGauge(61))).toThrow(/EISDIR/);
		expect(calls).toEqual([]);
	});
});
