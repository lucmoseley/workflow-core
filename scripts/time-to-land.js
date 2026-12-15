#!/usr/bin/env node
const { now } = require("./lib/clock.js");
const { parseOrCode } = require("./lib/cli-args.js");
const { landerLog } = require("./lib/lander-start.js");
const {
	percentile,
	prunedWindow,
	QUEUE_LOG_RETAIN_MS,
	queueLogFile,
	readQueueRows,
} = require("./lib/queue-log.js");
const { DAY_MS } = require("./lib/retained-jsonl.js");
const { scriptPath } = require("./lib/script-path.js");
const { repoRoot } = require("./lib/git.js");
const {
	BASELINE_DAYS,
	TARGET_MULTIPLE,
	greenSuiteSpans,
	isSpanIn,
	memberStays,
	parseLanderLog,
	readLogSince,
	replayBatches,
	secs,
} = require("./lib/time-to-land.js");
const { parseWindow } = require("./lib/window-arg.mts");
const { writeFd } = require("./lib/write-fd.js");

// #4951 guess: a day is ~30x the measured 46 min take-to-land p90
const BATCH_LEAD_MS = DAY_MS;

/** @typedef {import("./lib/time-to-land.js").ReplayedBatch} ReplayedBatch */

/**
 * @param {string} label
 * @param {number[]} spans
 */
const buildRow = (label, spans) =>
	`${label.padEnd(46)} n=${String(spans.length).padStart(4)}  p50=${secs(percentile(spans, 50)).padStart(5)}  p90=${secs(percentile(spans, 90)).padStart(6)}  max=${secs(percentile(spans, 100)).padStart(6)}  sum=${Math.round(spans.reduce((a, b) => a + b, 0) / 60_000)} min`;

/**
 * @param {readonly string[]} keys
 * @returns {string}
 */
function buildTally(keys) {
	/** @type {Map<string, number>} */
	const counts = new Map();
	for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
	return [...counts]
		.sort((a, b) => b[1] - a[1])
		.map(([k, n]) => `${k} ${n}`)
		.join(", ");
}

/**
 * @param {ReplayedBatch[]} batches
 * @returns {string[]}
 */
function buildBatchLines(batches) {
	const ended = batches.filter((b) => b.end !== null);
	const green = ended.filter((b) => b.outcome === "green");
	const red = ended.filter((b) => b.detach !== null);
	/** @param {ReplayedBatch} b */
	const span = (b) => (b.end ?? b.take) - b.take;
	/** @param {ReplayedBatch} b */
	const path = (b) => (b.end ?? b.take) - (b.detach ?? b.take);
	/** @type {Map<string, number[]>} */
	const steps = new Map();
	for (const b of red)
		for (const st of b.steps)
			if (st.end !== null)
				steps.set(st.kind, [...(steps.get(st.kind) ?? []), st.end - st.t]);
	/** @param {ReplayedBatch[]} of */
	const first = (of) =>
		of.flatMap((b) => (b.tests[0] ? [b.tests[0].t - b.take] : []));
	return [
		`batches taken ${batches.length}: green ${green.length}, red path ${red.length}, other ${ended.length - green.length - red.length}, not ended ${batches.length - ended.length}`,
		`  every outcome: ${buildTally(ended.map((b) => String(b.outcome)))}`,
		`  red batches by size: ${buildTally(red.map((b) => `${b.members.length}-member`))}`,
		"",
		"whole batch",
		buildRow("green: take -> fast-forward", green.map(span)),
		buildRow("green: take -> first test-sha (merge, gates)", first(green)),
		buildRow(
			"green: last test-sha -> fast-forward",
			green.flatMap((b) => {
				const last = b.tests.at(-1);
				return last && b.end !== null ? [b.end - last.t] : [];
			}),
		),
		buildRow("red: take -> end", red.map(span)),
		buildRow("red: take -> first test-sha (merge, gates)", first(red)),
		buildRow(
			"red: last test-sha -> detach (the red run)",
			red.flatMap((b) => {
				const last = b.tests.at(-1);
				return last && b.detach !== null && b.detach >= last.t
					? [b.detach - last.t]
					: [];
			}),
		),
		buildRow("red: detach -> end (the red path)", red.map(path)),
		"",
		"red path, each step to the search's next line",
		...[...steps].map(([kind, spans]) => buildRow(kind, spans)),
		"",
		"red path by batch size",
		...[1, 2, 3].flatMap((n) => {
			const of = red.filter((b) =>
				n === 3 ? b.members.length >= 3 : b.members.length === n,
			);
			return [
				buildRow(`${n === 3 ? "3+" : n}-member: detach -> end`, of.map(path)),
				`  outcomes: ${buildTally(of.map((b) => String(b.outcome))) || "none"}; drops ${of.reduce((a, b) => a + b.drops.length, 0)}`,
			];
		}),
	];
}

/**
 * @param {import("./lib/time-to-land.js").Stay[]} stays
 * @param {number[]} greens
 * @returns {string[]}
 */
function buildMemberLines(stays, greens) {
	/** @param {typeof stays} of */
	const spans = (of) => of.map((x) => x.at - x.take);
	const landed = stays.filter((x) => x.event === "land");
	const p50 = percentile(greens, 50);
	return [
		`queue refs landed or dropped ${stays.length}, dropped ${stays.length - landed.length}`,
		buildRow("first take -> land or drop", spans(stays)),
		buildRow("first take -> land", spans(landed)),
		buildRow(
			"first take -> land, taken once",
			spans(landed.filter((x) => x.takes === 1)),
		),
		buildRow(
			"first take -> land, taken again",
			spans(landed.filter((x) => x.takes > 1)),
		),
		buildRow(
			"first take -> drop",
			spans(stays.filter((x) => x.event === "drop")),
		),
		"",
		buildRow("green suite: test-sha -> fast-forward", greens),
		`target: p90 first take -> land or drop at or under ${TARGET_MULTIPLE} x the green suite's p50 = ${p50 === null ? "no reading" : `${secs(TARGET_MULTIPLE * p50)} s`}`,
	];
}

/**
 * @param {import("./lib/queue-log.js").LoggedRow[]} rows
 * @param {number} since
 * @param {number} at
 * @returns {string[]}
 */
function buildPartialLines(rows, since, at) {
	const cut = prunedWindow(rows, since, at);
	if (cut === null) return [];
	const keep = `the queue log keeps ${QUEUE_LOG_RETAIN_MS / DAY_MS} days`;
	return [
		cut.oldest === null
			? `PARTIAL WINDOW — ${keep} and holds no rows, so the queue refs below miss any the window held`
			: `PARTIAL WINDOW — ${keep} and its oldest row is ${new Date(cut.oldest).toISOString()}, so the queue refs below miss any the window held before then`,
	];
}

/** @param {string[]} [argv] @returns {number} */
function main(argv = process.argv.slice(2)) {
	const usage = `usage: node ${scriptPath("time-to-land.js")} [--since <time|date|Nd>] [--until <time|date|Nd>]`;
	const parsed = parseOrCode(argv, {
		usage,
		flags: { "--since": "value", "--until": "value" },
	});
	if (typeof parsed === "number") return parsed;
	/** @param {string} flag */
	const time = (flag) => {
		const v = parsed.flags[flag];
		return v === undefined ? null : String(v);
	};
	const at = now();
	const w = parseWindow({
		since: time("--since"),
		until: time("--until"),
		now: at,
		defaultSince: `${BASELINE_DAYS}d`,
	});
	if (typeof w === "string") {
		writeFd(2, `${w}\n${usage}\n`);
		return 2;
	}
	const since = w.since;
	const { until } = w;
	const root = repoRoot() ?? process.cwd();
	const events = parseLanderLog(
		readLogSince(landerLog(root), since - BATCH_LEAD_MS),
	).filter((e) => e.t < until);
	const rows = readQueueRows(queueLogFile(root));
	const lines = [
		`window ${new Date(since).toISOString()} to ${new Date(until).toISOString()}`,
		...buildPartialLines(rows, since, at),
		"",
		...buildBatchLines(
			replayBatches(events).filter((b) => b.take >= since && b.take < until),
		),
		"",
		...buildMemberLines(
			memberStays(rows).filter((x) => isSpanIn(w, x.take, x.at)),
			greenSuiteSpans(events)
				.filter((g) => isSpanIn(w, g.from, g.at))
				.map((g) => g.at - g.from),
		),
	];
	writeFd(1, `${lines.join("\n")}\n`);
	return 0;
}

if (require.main === module) process.exitCode = main();

module.exports = { main };
