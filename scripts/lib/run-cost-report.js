#!/usr/bin/env node
/*
 * Usage:
 *   node scripts/lib/resolve-core.js scripts/lib/run-cost-report.js <timings.json>
 * where `<timings.json>` maps each test file the run timed, repo-relative or
 * absolute, to its seconds. It exits 0 on every path, malformed input included.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { WIDE_SHA } = require("./git.js");
const { readDefaultChangedBase } = require("./changed-selection.js");
const { gitRead, readUntrackedFiles } = require("./dirty-tree.js");
const { ghJson, parseErrLine } = require("./gh.js");
const { asObject, objectsOrThrow } = require("./json-shape.mts");
const { hostRoot } = require("./host-root.js");
const { scriptPath } = require("./script-path.js");
const { escapeRe } = require("./regex-group.mts");
const { latestTimings } = require("./latest-timings.js");
const { readText } = require("./file-read.js");
const { parseCsv } = require("./suite-timings.js");
const { writeFd } = require("./write-fd.js");
const { ignoreFailure } = require("./caught.js");
const { parsePointerLine } = require("./pointer-line.js");

// guess, #1797
const BUDGET_SECONDS = 10;

// measured p90 spread 2.5x, #4283
const GROWTH_BAND = 2.5;

// guess, #4289
const TICKET_TIMEOUT_MS = 20_000;

const PREFIX = "RUN COST:";

const GB = 1024 ** 3;

/**
 * @typedef {object} ReportInput
 * @property {Readonly<Record<string, number>>} timings
 * @property {Readonly<Record<string, number>>} skipped
 * @property {readonly { file: string, atBase: boolean }[]} changed
 * @property {string} base
 * @property {number|null} load
 * @property {number|null} availableBytes
 * @property {"seconds"|"worker-seconds"} [unit]
 * @property {CiRecord|null} record
 * @property {string|null} [stale]
 * @property {boolean} ci
 * @property {TicketFinder} findTicket
 * @property {string} root
 */

/**
 * @typedef {{ run: string, sha: string, seconds: Map<string, number>, skipped: Map<string, number|null> }} CiRecord
 * @typedef {Parameters<typeof latestTimings>[1]} TimingsSeams
 * @typedef {(file: string) => { tickets: { number: number, title: string }[] } | { failed: string }} TicketFinder
 */

/** @param {number} n */
const fixed1 = (n) => (Math.round(n * 10) / 10).toFixed(1);

/**
 * @param {ReturnType<TicketFinder>} found
 */
function ticketText(found) {
	if ("failed" in found)
		return `unknown: the open-ticket lookup failed (${found.failed})`;
	if (found.tickets.length === 0) return "none: no open issue's title names it";
	return found.tickets.map((t) => `#${t.number} (${t.title})`).join(", ");
}

/**
 * @param {string} root
 * @param {string} file
 * @returns {string[]}
 */
function readHeaderCites(root, file) {
	const read = readText(path.join(root, file));
	if (read.state !== "read") return [];
	const lines = read.data.split("\n");
	if (lines[0]?.startsWith("#!")) lines.shift();
	/** @type {string[]} */
	const cites = [];
	for (const line of lines) {
		if (line.trim() === "") continue;
		const refs = parsePointerLine(line);
		if (refs === null) break;
		cites.push(...refs);
	}
	return cites;
}

/** @param {string[]} cites */
const citesText = (cites) =>
	cites.length === 0 ? "" : `; its header cites ${cites.join(", ")}`;

/**
 * @param {ReturnType<TicketFinder>} found
 * @param {string[]} cites
 */
function keptText(found, cites) {
	const open = ticketText(found);
	if ("tickets" in found && found.tickets.length > 0) return open;
	return `${open}${citesText(cites)}`;
}

/** @param {number|null|undefined} n @returns {n is number} */
const isCounted = (n) => n !== null && n !== undefined;

/**
 * @param {number|null|undefined} ciSkipped
 * @param {number|undefined} hereSkipped
 */
const isLikeForLike = (ciSkipped, hereSkipped) =>
	ciSkipped === 0 ||
	(isCounted(ciSkipped) && isCounted(hereSkipped) && hereSkipped >= ciSkipped);

/**
 * @param {{ recorded: number, like: boolean, ciSkipped: number|null|undefined, hereSkipped: number|undefined, ciRun: string }} row
 */
function judgedAgainst({ recorded, like, ciSkipped, hereSkipped, ciRun }) {
	if (like)
		return `within ${GROWTH_BAND}x of its ${fixed1(recorded)} s on ${ciRun}, so base §X8 (5) excepts it`;
	if (!isCounted(ciSkipped))
		return `unjudged, ${ciRun} counting none of its skipped cases, so the two may have timed different cases`;
	if (!isCounted(hereSkipped))
		return `unjudged, ${ciRun} skipping ${ciSkipped} of its cases and this run counting none of its own, so the two may have timed different cases`;
	return `unjudged, ${ciRun} skipping ${ciSkipped} of its cases to this run's ${hereSkipped}, so the two timed different cases`;
}

/** @param {ReportInput} input */
function linesFor({
	timings,
	skipped,
	changed,
	base,
	load,
	availableBytes,
	unit = "seconds",
	record,
	stale = null,
	ci,
	findTicket,
	root,
}) {
	const timed = changed.flatMap(({ file, atBase }) => {
		const seconds = timings[file];
		if (seconds === undefined) return [];
		const recorded = atBase ? record?.seconds.get(file) : undefined;
		const ciSkipped = record?.skipped.get(file);
		const hereSkipped = skipped[file];
		const like = isLikeForLike(ciSkipped, hereSkipped);
		const grown =
			recorded !== undefined &&
			like &&
			seconds > BUDGET_SECONDS &&
			seconds > GROWTH_BAND * recorded;
		return [
			{ file, atBase, seconds, recorded, like, ciSkipped, hereSkipped, grown },
		];
	});
	if (timed.length === 0) return [];
	const label = unit === "worker-seconds" ? "worker-seconds" : "s";
	const over = timed
		.filter(({ seconds, grown }) => seconds > BUDGET_SECONDS && (grown || !ci))
		.sort((a, b) => b.seconds - a.seconds);
	const ciRun = record
		? `CI run ${record.run} at ${record.sha.slice(0, WIDE_SHA)}`
		: "";
	const lines = over.map(
		({
			file,
			atBase,
			seconds,
			recorded,
			like,
			ciSkipped,
			hereSkipped,
			grown,
		}) => {
			const took = `${PREFIX} ${file} took ${fixed1(seconds)} ${label}`;
			const cites = readHeaderCites(root, file);
			const ask = `make it cheaper, or say why in its header (base §X8 (5))${citesText(cites)}.`;
			if (!atBase)
				return `${took}, over the ${BUDGET_SECONDS} s budget — new since ${base}: ${ask}`;
			if (grown && recorded !== undefined)
				return `${took}, ${(seconds / recorded).toFixed(2)}x its ${fixed1(recorded)} s on ${ciRun} — grown past the ${GROWTH_BAND}x noise band: ${ask}`;
			const judged =
				recorded === undefined
					? `unjudged, ${record ? `${ciRun} holding no row for it` : "no CI record read"}`
					: judgedAgainst({ recorded, like, ciSkipped, hereSkipped, ciRun });
			return `${took}, over the ${BUDGET_SECONDS} s budget — pre-existing at ${base}, ${judged}; its speed-up's open ticket: ${keptText(findTicket(file), cites)}.`;
		},
	);
	const grownCount = timed.filter((t) => t.grown).length;
	const unrecorded = timed.filter(
		(t) => t.atBase && t.recorded === undefined,
	).length;
	const unlike = timed.filter(
		(t) => t.atBase && t.recorded !== undefined && !t.like,
	).length;
	const unlikeText =
		unlike === 0 ? "" : ` and ${unlike} not like for like with their CI row`;
	const loadText = load === null ? "load unknown" : `load ${load.toFixed(2)}`;
	const memText =
		availableBytes === null
			? "available memory unknown"
			: `${fixed1(availableBytes / GB)} GB available`;
	const judgedText = ci
		? `${grownCount} of ${timed.length} test file(s) in ${ciRun || "no CI record"} grown past ${GROWTH_BAND}x their row, against ${base}`
		: `${over.length} of ${timed.length} new or changed test file(s) over the ${BUDGET_SECONDS} s budget, ${grownCount} grown past ${GROWTH_BAND}x their CI record and ${unrecorded} pre-existing without one${unlikeText}, against ${base}`;
	const staleText =
		stale === null ? "" : `; CI record not refreshed (${stale})`;
	lines.push(
		`${PREFIX} ${judgedText}${staleText}; ${loadText} (1 min), ${memText}. A report, never a refusal (mantahostels#2255).`,
	);
	return lines;
}

/** @param {unknown} error */
function buildFailOpenLine(error) {
	const why = error instanceof Error ? error.message : String(error);
	return `${PREFIX} the report failed and printed nothing else; the suite's verdict stands (#1880): ${why}`;
}

/**
 * @param {string} root
 * @param {string} base
 * @param {readonly string[]} files
 * @returns {{ file: string, atBase: boolean }[]|null}
 */
function readChangedAgainst(root, base, files) {
	const diff = gitRead(["diff", "--name-only", "-z", base], root);
	const untracked = readUntrackedFiles(root);
	if (diff === null || untracked === null) return null;
	const moved = new Set([...diff.split("\0"), ...untracked]);
	const candidates = files.filter((f) => moved.has(f));
	if (candidates.length === 0) return [];
	const present = gitRead(
		["ls-tree", "-r", "--name-only", "-z", base, "--", ...candidates],
		root,
	);
	if (present === null) return null;
	const atBase = new Set(present.split("\0"));
	return candidates.map((file) => ({ file, atBase: atBase.has(file) }));
}

/**
 * @param {string} root
 * @param {TimingsSeams} timings
 * @returns {{ record: CiRecord|null, stale: string|null }}
 */
function readCiRecord(root, timings) {
	const { file, failed } = latestTimings(root, timings);
	const read = file === null ? null : readText(file);
	if (read === null || read.state !== "read")
		return { record: null, stale: failed };
	const { meta, rows } = parseCsv(read.data);
	/** @type {Map<string, number>} */
	const seconds = new Map();
	/** @type {Map<string, number|null>} */
	const skipped = new Map();
	for (const row of rows)
		if (row.seconds !== null) {
			seconds.set(row.file, row.seconds);
			skipped.set(row.file, row.skipped);
		}
	if (seconds.size === 0) return { record: null, stale: failed };
	return {
		record: {
			run: meta.run ?? "unknown",
			sha: meta.sha ?? "unknown",
			seconds,
			skipped,
		},
		stale: failed,
	};
}

// measured 23 open issues, x40, #5294
const OPEN_ISSUE_LIMIT = 1000;

/** @param {string} root @returns {TicketFinder} */
const openTicketFinder = (root) => {
	/** @type {{ rows: { number: number, title: string }[] } | { failed: string } | undefined} */
	let open;
	return (file) => {
		open ??= listOpenIssues(root);
		if ("failed" in open) return open;
		const name = path.basename(file);
		const named = new RegExp(
			`(?:^|[^\\w.-])${escapeRe(name)}(?![\\w-]|\\.\\w)`,
		);
		return {
			tickets: open.rows
				.filter((r) => named.test(r.title))
				.sort((a, b) => a.number - b.number),
		};
	};
};

/**
 * @param {string} root
 * @returns {{ rows: { number: number, title: string }[] } | { failed: string }}
 */
function listOpenIssues(root) {
	try {
		return {
			rows: objectsOrThrow(
				ghJson(
					[
						"issue",
						"list",
						"--state",
						"open",
						"--limit",
						String(OPEN_ISSUE_LIMIT),
						"--json",
						"number,title",
					],
					{ cwd: root, timeout: TICKET_TIMEOUT_MS },
				),
				"open issues",
				{ number: "number", title: "string" },
			).map(({ number, title }) => ({ number, title })),
		};
	} catch (error) {
		return { failed: parseErrLine(error) };
	}
}

/**
 * @typedef {{ platform?: string, loadavg?: () => number[], freemem?: () => number }} MachineSeams
 */

/** @param {MachineSeams} seams */
function machineState({
	platform = process.platform,
	loadavg = os.loadavg,
	freemem = os.freemem,
}) {
	const load = platform === "win32" ? null : (loadavg()[0] ?? null);
	const bytes = freemem();
	return {
		load,
		availableBytes: Number.isFinite(bytes) && bytes > 0 ? bytes : null,
	};
}

/**
 * @param {unknown} parsed
 * @param {string} root
 * @param {string} what
 * @returns {{ figures: Record<string, number> } | { bad: string }}
 */
function figuresFrom(parsed, root, what) {
	const figuresIn = asObject(parsed);
	if (figuresIn === null)
		return { bad: `the ${what} are not a JSON object of file to number` };
	/** @type {Record<string, number>} */
	const figures = {};
	for (const [file, n] of Object.entries(figuresIn)) {
		if (typeof n !== "number" || !Number.isFinite(n))
			return { bad: `${file}'s ${what} are not a number` };
		figures[path.isAbsolute(file) ? path.relative(root, file) : file] = n;
	}
	return { figures };
}

/**
 * @param {string} root
 * @param {unknown} rawSeconds
 * @param {{ skipped?: unknown, unit?: ReportInput["unit"], machine?: MachineSeams, findTicket?: TicketFinder, timings?: TimingsSeams }} [options]
 * @returns {string[]}
 */
function reportForRun(
	root,
	rawSeconds,
	{
		skipped: rawSkipped = {},
		unit = "seconds",
		machine = {},
		findTicket = openTicketFinder(root),
		timings = {},
	} = {},
) {
	try {
		const read = figuresFrom(rawSeconds, root, "seconds");
		if ("bad" in read) return [buildFailOpenLine(read.bad)];
		const skipped = figuresFrom(rawSkipped, root, "skipped cases");
		if ("bad" in skipped) return [buildFailOpenLine(skipped.bad)];
		const base = readDefaultChangedBase(root, execFileSync);
		const { record, stale } = readCiRecord(root, timings);
		const ci = Boolean(process.env.CI);
		const changed = ci
			? Object.keys(read.figures)
					.filter((file) => record?.seconds.has(file))
					.map((file) => ({ file, atBase: true }))
			: readChangedAgainst(root, base, Object.keys(read.figures));
		if (changed === null)
			return [buildFailOpenLine(`git could not diff the tree against ${base}`)];
		return linesFor({
			timings: read.figures,
			skipped: skipped.figures,
			changed,
			base,
			unit,
			record,
			stale,
			ci,
			findTicket,
			root,
			...machineState(machine),
		});
	} catch (error) {
		return [buildFailOpenLine(error)];
	}
}

/**
 * @param {string} file
 * @returns {{ parsed: unknown } | { failed: string[] }}
 */
function readTimingsJson(file) {
	let text;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (error) {
		return { failed: [buildFailOpenLine(error)] };
	}
	try {
		return { parsed: JSON.parse(text) };
	} catch (error) {
		return {
			failed: [
				buildFailOpenLine(`the timings are not JSON (${String(error)})`),
			],
		};
	}
}

/** @param {string} root @param {string} file @returns {string[]} */
function reportForFile(root, file) {
	const read = readTimingsJson(file);
	return "failed" in read ? read.failed : reportForRun(root, read.parsed);
}

/**
 * @param {string} root
 * @param {string} file
 * @returns {string[]}
 */
function reportForVitestTimings(root, file) {
	const read = readTimingsJson(file);
	if ("failed" in read) return read.failed;
	const vitestRecord = asObject(read.parsed);
	if (vitestRecord === null)
		return [
			buildFailOpenLine(
				"the timings are not a JSON object of seconds and skipped cases",
			),
		];
	return reportForRun(root, vitestRecord.seconds, {
		skipped: vitestRecord.skipped,
	});
}

/** @param {string[]} argv @returns {string[]} */
function readProgramLines(argv) {
	const [file] = argv;
	if (argv.length !== 1 || file === undefined)
		return [
			buildFailOpenLine(
				`usage: node ${scriptPath("lib/run-cost-report.js")} <timings.json>`,
			),
		];
	return reportForFile(hostRoot(), file);
}

if (require.main === module) {
	const lines = readProgramLines(process.argv.slice(2));
	ignoreFailure(() => {
		if (lines.length > 0) writeFd(1, `${lines.join("\n")}\n`);
	});
}

module.exports = { reportForRun, reportForVitestTimings };
