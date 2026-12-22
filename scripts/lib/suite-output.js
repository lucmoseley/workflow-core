const crypto = require("node:crypto");
const { stripVTControlCharacters } = require("node:util");
const {
	firstLineTerminator,
	hasLineTerminator,
	LINE_TERMINATORS,
	lastLineTerminator,
} = require("./line-terminators.js");
const { requiredGroup } = require("./regex-group.mts");
const { statusSignal } = require("./signal-status.js");
const { SHA_SHAPE } = require("./git.js");

const CLEARED = "retry-failed-files: cleared by one retry:";
const STILL_FAILING = "retry-failed-files: still failing after one retry:";
const EX_TEMPFAIL = 75;
const SUITE_NOT_RUN_EXIT = EX_TEMPFAIL;

const VITEST_FAIL = /^\s*FAIL\s+(\S+)/;
// `pytest` 9 prints a failing subtest as `SUBFAILED(<params>) <path>::<test>`
const PYTEST_HEAD = String.raw`^(?:(?:FAILED|ERROR)\s+|SUBFAILED\b.*?\s(?=[^\s:]+\.py::))([^\s:]+)`;
const PYTEST_FAIL = new RegExp(PYTEST_HEAD);
const VITEST_TEST = /^\s*FAIL\s+(\S+)(\s+)/;
const PYTEST_TEST = new RegExp(`${PYTEST_HEAD}::`);
const PYTEST_SUMMARY =
	/^=*\s*(\d+ [a-z ]+(?:, \d+ [a-z ]+)*) in \d+(?:\.\d+)?s\b/;
const PYTEST_COUNTED = /^(\d+) (?:(?:subtests )?failed|errors?)$/;
const VITEST_SUMMARY = /^\s*Test Files\s+(\d+) failed\b/;
const PYTEST_SUMMARY_HEAD = /^=+ short test summary info =+$/;
const VITEST_ARROW = /^>(\s+)/;
const VITEST_END = /^[✓×❯⎯↓]/;
const DIFF_LINE = /^[-+]\s/;
const DIFF_HEADER = /^(?:- Expected|\+ Received)\b/;
// guess: room for an assertion's first lines, workflow-core#4860
const MESSAGE_CHARS = 300;
// guess, workflow-core#4860
const SIGNATURE_HEX = 16;

/** @param {string} out @returns {string[]} */
const parsePlainLines = (out) => stripVTControlCharacters(out).split("\n");

/** @param {string} line @returns {number} */
function pytestCounted(line) {
	const m = line.match(PYTEST_SUMMARY);
	if (!m) return 0;
	return requiredGroup(m, 1, PYTEST_SUMMARY)
		.split(", ")
		.reduce((n, part) => {
			const counted = PYTEST_COUNTED.exec(part);
			return counted
				? n + Number(requiredGroup(counted, 1, PYTEST_COUNTED))
				: n;
		}, 0);
}

/** @param {string} line @returns {number} */
function vitestCounted(line) {
	const m = line.match(VITEST_SUMMARY);
	return m ? Number(requiredGroup(m, 1, VITEST_SUMMARY)) : 0;
}

/**
 * @param {readonly string[]} lines
 * @returns {string[]}
 */
function pytestSummaryLines(lines) {
	let inside = false;
	const kept = lines.filter((l) => {
		if (PYTEST_SUMMARY_HEAD.test(l)) inside = true;
		else if (PYTEST_SUMMARY.test(l)) inside = false;
		return inside;
	});
	return lines.some((l) => PYTEST_SUMMARY_HEAD.test(l)) ? kept : [...lines];
}

/**
 * @param {string} out
 * @returns {{files: string[], why: string | null}}
 */
function parseFailingRun(out) {
	const lines = parsePlainLines(out);
	/** @type {Set<string>} */
	const files = new Set();
	/** @type {Set<string>} */
	let vitestRun = new Set();
	const vitest = { named: 0, count: 0 };
	for (const l of lines) {
		const failed = l.match(VITEST_FAIL);
		if (failed) {
			const file = requiredGroup(failed, 1, VITEST_FAIL);
			files.add(file);
			vitestRun.add(file);
		}
		if (VITEST_SUMMARY.test(l)) {
			vitest.named += vitestRun.size;
			vitest.count += vitestCounted(l);
			vitestRun = new Set();
		}
	}
	vitest.named += vitestRun.size;
	const pytestNames = pytestSummaryLines(lines).flatMap((l) => {
		const m = l.match(PYTEST_FAIL);
		return m ? [requiredGroup(m, 1, PYTEST_FAIL)] : [];
	});
	for (const f of pytestNames) files.add(f);
	const pytestNamed = pytestNames.length;
	const pytestCount = lines.reduce((n, l) => n + pytestCounted(l), 0);
	let why = null;
	if (pytestNamed < pytestCount)
		why = `reporting ${pytestCount} failures but naming ${pytestNamed}`;
	else if (vitest.named < vitest.count)
		why = `reporting ${vitest.count} failed files but naming ${vitest.named}`;
	return { files: why === null ? [...files] : [], why };
}

/** @param {string} out @returns {string[]} */
const parseFailingFiles = (out) => parseFailingRun(out).files;

const TEMP_TAIL =
	/(?<=[A-Za-z0-9][-_])(?:(?=[A-Za-z0-9]{0,5}[A-Z0-9])[A-Za-z0-9]{6}|(?=[a-z0-9_]{0,7}[0-9_])[a-z0-9_]{8})\b|\btmp[a-z0-9_]{8}\b/g;

/** @param {string} text */
const buildSignature = (text) =>
	crypto
		.createHash("sha256")
		.update(
			text
				.replace(/(?<![\w.])(?:\/[^\s/:'"`]+)+\//g, "")
				.replace(TEMP_TAIL, "~")
				.replace(new RegExp(`\\b${SHA_SHAPE}\\b`, "g"), "#")
				.replace(/\d+/g, "#"),
		)
		.digest("hex")
		.slice(0, SIGNATURE_HEX);

/** @param {string} out @returns {import("./queue-lander.js").Failure[]} */
function parseFailingTests(out) {
	/** @type {Map<string, import("./queue-lander.js").Failure>} */
	const tests = new Map();
	/** @param {FailingTest} t */
	const named = ({ file, test }) => {
		const key = `${file}\0${test}`;
		const failure = tests.get(key) ?? { file, test };
		tests.set(key, failure);
		return failure;
	};
	/** @type {OpenError} */
	const open = { unread: [], lines: [] };
	for (const line of parsePlainLines(out)) {
		const v = parseVitestTest(line);
		const p = v ? null : parsePytestTest(line);
		if (v) {
			if (open.lines.length > 0) closeError(open);
			open.unread.push(named(v));
		} else if (p) {
			closeError(open);
			if (p.message) withError(named(p), p.message);
			else named(p);
		} else readErrorLine(open, line);
	}
	closeError(open);
	return [...tests.values()];
}

/** @typedef {{file: string, test: string, message?: string}} FailingTest */

const isSpace = (/** @type {string | undefined} */ c) =>
	c !== undefined && c.trim() === "";

/** @param {string} gap @param {string} after @returns {string | null} */
function nameAfter(gap, after) {
	if (after === "")
		return (
			[...gap.slice(1)].findLast((c) => !LINE_TERMINATORS.includes(c)) ?? null
		);
	const name = after.trimEnd();
	return hasLineTerminator(name) ? null : name;
}

/** @param {string} line @returns {FailingTest | null} */
function parseVitestTest(line) {
	const head = VITEST_TEST.exec(line);
	if (!head) return null;
	const rest = line.slice(head[0].length);
	const arrow = VITEST_ARROW.exec(rest);
	const test =
		(arrow &&
			nameAfter(
				requiredGroup(arrow, 1, VITEST_ARROW),
				rest.slice(arrow[0].length),
			)) ??
		nameAfter(requiredGroup(head, 2, VITEST_TEST), rest);
	return test === null
		? null
		: { file: requiredGroup(head, 1, VITEST_TEST), test };
}

/** @param {string} line @returns {FailingTest | null} */
function parsePytestTest(line) {
	const head = PYTEST_TEST.exec(line);
	if (!head) return null;
	const file = requiredGroup(head, 1, PYTEST_TEST);
	const rest = line.slice(head[0].length);
	const end = rest.trimEnd().length;
	const split = messageSplit(rest, end);
	if (split)
		return {
			file,
			test: rest.slice(0, split.testEnd),
			message: rest.slice(split.messageStart, end),
		};
	const test = rest.slice(0, Math.max(end, 1));
	return test === "" || hasLineTerminator(test)
		? null
		: { file, test, message: "" };
}

/**
 * @param {string} rest
 * @param {number} end
 * @returns {{testEnd: number, messageStart: number} | null}
 */
function messageSplit(rest, end) {
	const firstBreak = firstLineTerminator(rest);
	const lastBreak = lastLineTerminator(rest.slice(0, end));
	for (
		let dash = rest.indexOf("-", 2);
		dash !== -1;
		dash = rest.indexOf("-", dash + 1)
	) {
		if (!isSpace(rest[dash - 1]) || !isSpace(rest[dash + 1])) continue;
		let testEnd = dash - 1;
		while (testEnd > 1 && isSpace(rest[testEnd - 1])) testEnd--;
		if (testEnd > firstBreak) return null;
		let messageStart = dash + 1;
		while (isSpace(rest[messageStart])) messageStart++;
		if (lastBreak < messageStart) return { testEnd, messageStart };
	}
	return null;
}

/**
 * @typedef {{unread: import("./queue-lander.js").Failure[], lines: string[]}} OpenError
 */

/** @param {OpenError} open */
function closeError(open) {
	if (open.lines.length > 0)
		for (const failure of open.unread)
			withError(failure, open.lines.join(" / "));
	open.unread = [];
	open.lines = [];
}

/** @param {OpenError} open @param {string} line */
function readErrorLine(open, line) {
	const text = line.trim();
	if (text === "" || open.unread.length === 0) return;
	if (VITEST_END.test(text) || PYTEST_FAIL.test(line)) closeError(open);
	else if (
		open.lines.length === 0 ||
		(DIFF_LINE.test(text) && !DIFF_HEADER.test(text))
	)
		open.lines.push(text);
}

/**
 * @param {import("./queue-lander.js").Failure} failure
 * @param {string} text
 */
function withError(failure, text) {
	failure.message = text.slice(0, MESSAGE_CHARS);
	failure.signature = buildSignature(text);
}

/**
 * @param {number | null} code
 * @returns {string | null}
 */
function noVerdictWhy(code) {
	if (code === null) return "was killed or timed out before it ended";
	const signal = statusSignal(code);
	if (signal !== null) return `ended on signal ${signal} (exit ${code})`;
	if (code === SUITE_NOT_RUN_EXIT)
		return `exited ${SUITE_NOT_RUN_EXIT}, refused before the suite ran`;
	return null;
}

/**
 * @param {() => Promise<boolean>} hold
 * @param {() => Promise<number>} start
 * @returns {Promise<number>}
 */
const runPastLoadHold = (hold, start) =>
	hold().then((go) => (go ? start() : SUITE_NOT_RUN_EXIT));

module.exports = {
	CLEARED,
	noVerdictWhy,
	parseFailingFiles,
	parseFailingRun,
	parseFailingTests,
	parsePlainLines,
	runPastLoadHold,
	STILL_FAILING,
	SUITE_NOT_RUN_EXIT,
};
