#!/usr/bin/env node
/*
 * Usage:
 *   node scripts/lib/resolve-core.js scripts/lib/run-cost-report.js <timings.json>
 * where `<timings.json>` maps each test file the run timed, repo-relative or
 * absolute, to its seconds. It exits 0 on every path, malformed input included.
 */

const os = require("node:os");
const path = require("node:path");
const { WIDE_SHA, execProgram } = require("./git.js");
const { readDefaultChangedBase } = require("./changed-selection.js");
const { gitRead, readUntrackedFiles } = require("./dirty-tree.js");
const { ghJson, parseErrLine } = require("./gh.js");
const { asObject, isStrings, objectsOrThrow } = require("./json-shape.mts");
const { hostRoot } = require("./host-root.js");
const { scriptPath } = require("./script-path.js");
const { escapeRe } = require("./regex-group.mts");
const { latestTimings } = require("./latest-timings.js");
const { readJson, readText } = require("./file-read.js");
const { parseCsv } = require("./suite-timings.js");
const { writeFd } = require("./write-fd.js");
const { ignoreFailure } = require("./caught.js");
const { parsePointerLine } = require("./pointer-line.mts");
const { TITLE: ROLLING_TITLE } = require("./slow-test-ticket.mts");
const { SLOW_FILE_RULE } = require("./file-ci-time.js");
const { FILE_BUDGET_MS } = require("./suite-ceiling.js");

const BUDGET_SECONDS = FILE_BUDGET_MS / 1000;

// measured p90 spread 2.5x, workflow-core#4283
const GROWTH_BAND = 2.5;

// guess, workflow-core#4289
const TICKET_TIMEOUT_MS = 20_000;

const PREFIX = "RUN COST:";

const GB = 1024 ** 3;

/**
 * @typedef {object} ReportInput
 * @property {Readonly<Record<string, number>>} timings
 * @property {Readonly<Record<string, readonly string[]>>} notRun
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
 * @typedef {{ run: string, sha: string, seconds: Map<string, number>, notRun: Map<string, string[]|null> }} CiRecord
 * @typedef {Parameters<typeof latestTimings>[1]} TimingsSeams
 * @typedef {{ number: number, title: string }} OpenIssue
 * @typedef {(file: string) => { tickets: OpenIssue[], rolling: OpenIssue|null } | { failed: string }} TicketFinder
 */

/** @param {number} n */
const fixed1 = (n) => (Math.round(n * 10) / 10).toFixed(1);

/**
 * @param {OpenIssue|null} rolling
 * @param {boolean} swept
 */
function rollingText(rolling, swept) {
	const at = rolling
		? `#${rolling.number} (${rolling.title})`
		: `the one rolling ticket, "${ROLLING_TITLE}"`;
	if (!swept)
		return `none of its own: no CI sweep times a pytest file, so comment a line naming it on ${at} — file no ticket for it`;
	return rolling
		? `none of its own: it belongs on ${at}, which the daily repo-checks run rewrites from CI times — file no ticket for it`
		: `none of its own: the daily repo-checks run lists it on ${at} once ${SLOW_FILE_RULE.over} of its last ${SLOW_FILE_RULE.readings} CI runs are over budget, unless a comment there says why it needs the time — file no ticket for it`;
}

/**
 * @param {ReturnType<TicketFinder>} found
 * @param {boolean} swept
 */
function ticketText(found, swept) {
	if ("failed" in found)
		return `unknown: the open-ticket lookup failed (${found.failed})`;
	if (found.tickets.length === 0) return rollingText(found.rolling, swept);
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
 * @param {boolean} swept
 */
function keptText(found, cites, swept) {
	const open = ticketText(found, swept);
	if ("tickets" in found && found.tickets.length > 0) return open;
	return `${open}${citesText(cites)}`;
}

/**
 * @param {readonly string[]|null|undefined} ciNotRun
 * @param {readonly string[]|undefined} hereNotRun
 * @param {string} ciRun
 * @returns {string|null}
 */
function unlikeBecause(ciNotRun, hereNotRun, ciRun) {
	if (!ciNotRun)
		return `${ciRun} naming none of its cases that did not run, so the two may have timed different cases`;
	if (ciNotRun.length === 0) return null;
	if (hereNotRun === undefined)
		return `${ciRun} not running ${ciNotRun.length} of its cases and this run naming none of its own, so the two may have timed different cases`;
	const skippedHere = new Set(hereNotRun);
	const beyond = ciNotRun.filter((id) => !skippedHere.has(id)).length;
	if (beyond === 0) return null;
	return `this run running ${beyond} of the ${ciNotRun.length} cases ${ciRun} did not, so the two timed different cases`;
}

/**
 * @param {{ recorded: number, unlike: string|null, ciRun: string }} row
 */
function judgedAgainst({ recorded, unlike, ciRun }) {
	if (unlike === null)
		return `within ${GROWTH_BAND}x of its ${fixed1(recorded)} s on ${ciRun}, so base §X8 (5) excepts it`;
	return `unjudged, ${unlike}`;
}

/** @param {ReportInput} input */
function linesFor({
	timings,
	notRun,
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
	const ciRun = record
		? `CI run ${record.run} at ${record.sha.slice(0, WIDE_SHA)}`
		: "";
	const timed = changed.flatMap(({ file, atBase }) => {
		const seconds = timings[file];
		if (seconds === undefined) return [];
		const recorded = atBase ? record?.seconds.get(file) : undefined;
		const unlike = unlikeBecause(record?.notRun.get(file), notRun[file], ciRun);
		const grown =
			recorded !== undefined &&
			unlike === null &&
			seconds > BUDGET_SECONDS &&
			seconds > GROWTH_BAND * recorded;
		return [{ file, atBase, seconds, recorded, unlike, grown }];
	});
	if (timed.length === 0) return [];
	const label = unit === "worker-seconds" ? "worker-seconds" : "s";
	const over = timed
		.filter(({ seconds, grown }) => seconds > BUDGET_SECONDS && (grown || !ci))
		.sort((a, b) => b.seconds - a.seconds);
	const lines = over.map(
		({ file, atBase, seconds, recorded, unlike, grown }) => {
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
					: judgedAgainst({ recorded, unlike, ciRun });
			return `${took}, over the ${BUDGET_SECONDS} s budget — pre-existing at ${base}, ${judged}; its speed-up's open ticket: ${keptText(findTicket(file), cites, unit === "seconds")}.`;
		},
	);
	const grownCount = timed.filter((t) => t.grown).length;
	const unrecorded = timed.filter(
		(t) => t.atBase && t.recorded === undefined,
	).length;
	const unlikeCount = timed.filter(
		(t) => t.atBase && t.recorded !== undefined && t.unlike !== null,
	).length;
	const unlikeText =
		unlikeCount === 0
			? ""
			: ` and ${unlikeCount} not like for like with their CI row`;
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
	return `${PREFIX} the report failed and printed nothing else; the suite's verdict stands (workflow-core#1880): ${why}`;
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
	/** @type {Map<string, string[]|null>} */
	const notRun = new Map();
	for (const row of rows)
		if (row.seconds !== null) {
			seconds.set(row.file, row.seconds);
			notRun.set(row.file, row.notRun);
		}
	if (seconds.size === 0) return { record: null, stale: failed };
	return {
		record: {
			run: meta.run ?? "unknown",
			sha: meta.sha ?? "unknown",
			seconds,
			notRun,
		},
		stale: failed,
	};
}

// measured 23 open issues, x40, workflow-core#5294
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
			rolling: open.rows.find((r) => r.title === ROLLING_TITLE) ?? null,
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

/** @param {unknown} n @returns {n is number} */
const isFigure = (n) => typeof n === "number" && Number.isFinite(n);

/**
 * @template T
 * @param {unknown} parsed
 * @param {string} root
 * @param {{ what: string, each: string, is: (v: unknown) => v is T }} shape
 * @returns {{ figures: Record<string, T> } | { bad: string }}
 */
function figuresFrom(parsed, root, { what, each, is }) {
	const figuresIn = asObject(parsed);
	if (figuresIn === null)
		return { bad: `the ${what} are not a JSON object of file to ${each}` };
	/** @type {Record<string, T>} */
	const figures = {};
	for (const [file, v] of Object.entries(figuresIn)) {
		if (!is(v)) return { bad: `${file}'s ${what} are not a ${each}` };
		figures[path.isAbsolute(file) ? path.relative(root, file) : file] = v;
	}
	return { figures };
}

/**
 * @param {string} root
 * @param {unknown} rawSeconds
 * @param {{ notRun?: unknown, unit?: ReportInput["unit"], machine?: MachineSeams, findTicket?: TicketFinder, timings?: TimingsSeams }} [options]
 * @returns {string[]}
 */
function reportForRun(
	root,
	rawSeconds,
	{
		notRun: rawNotRun = {},
		unit = "seconds",
		machine = {},
		findTicket = openTicketFinder(root),
		timings = {},
	} = {},
) {
	try {
		const read = figuresFrom(rawSeconds, root, {
			what: "seconds",
			each: "number",
			is: isFigure,
		});
		if ("bad" in read) return [buildFailOpenLine(read.bad)];
		const notRun = figuresFrom(rawNotRun, root, {
			what: "cases not run",
			each: "list of case ids",
			is: isStrings,
		});
		if ("bad" in notRun) return [buildFailOpenLine(notRun.bad)];
		const base = readDefaultChangedBase(root, execProgram);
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
			notRun: notRun.figures,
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
function timingsAt(file) {
	const got = readJson(file);
	if (got.state === "read") return { parsed: got.data };
	if (got.state === "absent")
		return { failed: [buildFailOpenLine(`the timings at ${file} are absent`)] };
	const why =
		got.error instanceof SyntaxError
			? `the timings are not JSON (${String(got.error)})`
			: got.error;
	return { failed: [buildFailOpenLine(why)] };
}

/** @param {string} root @param {string} file @returns {string[]} */
function reportForFile(root, file) {
	const read = timingsAt(file);
	return "failed" in read ? read.failed : reportForRun(root, read.parsed);
}

/**
 * @param {string} root
 * @param {string} file
 * @returns {string[]}
 */
function reportForVitestTimings(root, file) {
	const read = timingsAt(file);
	if ("failed" in read) return read.failed;
	const vitestRecord = asObject(read.parsed);
	if (vitestRecord === null)
		return [
			buildFailOpenLine(
				"the timings are not a JSON object of seconds and cases not run",
			),
		];
	return reportForRun(root, vitestRecord.seconds, {
		notRun: vitestRecord.notRun,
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
