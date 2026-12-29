const fs = require("node:fs");
const { caught } = require("./caught.js");
const { parseJsonlRow } = require("./jsonl.js");
const {
	LEVELS,
	aliasOf,
	buildSessionRow,
	launchSpelling,
	loadRouting,
	relaunchFlags,
	settingsEffort,
} = require("./model-table.js");
const { readWholeLines } = require("./session-transcript.js");
const { parseContentText } = require("./transcript.js");

const BUILD_PROMPT = /^\s*\/(?:[\w-]+:)?implement(?:\s|$)/;
const BUILD_COMMAND =
	/<command-name>\s*\/?(?:[\w-]+:)?implement\s*<\/command-name>/;

/**
 * @typedef {{type?: unknown, isMeta?: unknown, timestamp?: unknown,
 *   effort?: unknown, message?: {id?: unknown, model?: unknown,
 *   content?: unknown}}} Row
 * @typedef {{alias: string, model: string, effort: string, messageId: string,
 *   startedAt: number}} BuildStart
 */

/**
 * @param {string} alias
 * @param {string} effort
 */
const modelArgs = (alias, effort) => [
	"--model",
	launchSpelling(alias),
	...(effort ? ["--effort", effort] : []),
];

/**
 * @param {string} prompt
 * @param {boolean} burn
 * @returns {string[]}
 */
function routedBuildArgs(prompt, burn) {
	if (!BUILD_PROMPT.test(prompt)) return [];
	const row = buildSessionRow(burn);
	return row ? modelArgs(row.to, row.effort) : [];
}

/** @param {number} fd */
function* readRows(fd) {
	for (const chunk of readWholeLines(fd))
		for (const line of chunk.toString("utf8").split("\n")) {
			const row = parseJsonlRow(line);
			if (row) yield/** @type {Row} */ (row);
		}
}

/** @param {Row} row */
const promptOf = (row) =>
	row.type === "user" && row.isMeta !== true
		? parseContentText(row.message?.content).trim()
		: "";

/** @param {string} text */
const isBuild = (text) => BUILD_COMMAND.test(text) || BUILD_PROMPT.test(text);

/**
 * @param {Row} row
 * @param {number} startedAt
 * @returns {BuildStart | null}
 */
function parseStart({ type, effort, message }, startedAt) {
	const model = message?.model;
	if (type !== "assistant" || typeof model !== "string") return null;
	const alias = aliasOf(model);
	if (!alias) return null;
	const level = String(effort);
	return {
		alias,
		model,
		effort: LEVELS.includes(level) ? level : "",
		messageId: String(message?.id),
		startedAt,
	};
}

/** @param {Iterable<Row>} rows */
function findBuildStart(rows) {
	let startedAt = null;
	for (const row of rows) {
		if (startedAt !== null) {
			const start = parseStart(row, startedAt);
			if (start) return start;
			continue;
		}
		const prompt = promptOf(row);
		if (prompt === "") continue;
		if (!isBuild(prompt)) return null;
		startedAt = Date.parse(String(row.timestamp));
	}
	return null;
}

/**
 * @param {string} file
 * @returns {BuildStart | null}
 */
function readBuildStart(file) {
	let fd;
	try {
		fd = fs.openSync(file, "r");
	} catch (e) {
		if (caught(e).code === "ENOENT") return null;
		throw e;
	}
	try {
		return findBuildStart(readRows(fd));
	} finally {
		fs.closeSync(fd);
	}
}

/**
 * @param {string} file
 * @returns {string[]}
 */
function readBuildArgs(file) {
	const start = readBuildStart(file);
	if (!start || start.alias === loadRouting().session) return [];
	const { alias, effort } = start;
	return relaunchFlags(
		modelArgs(alias, effort || settingsEffort(false, alias)),
	);
}

module.exports = { readBuildArgs, readBuildStart, routedBuildArgs };
