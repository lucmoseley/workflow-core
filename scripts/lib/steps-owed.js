const fs = require("node:fs");
const path = require("node:path");
const { STEP_TYPES } = require("./migration-note.js");
const { formatConfigJson } = require("./config-json.js");
const { caught } = require("./caught.js");
const { asObject } = require("./json-shape.mts");
const { CONFIG_PATH } = require("./workflow-core-config.js");
const { FIGURES, isRevisitFigure } = require("./revisit-figures.js");

/** @typedef {{figure: string, over: number, source: string}} Revisit */
/** @typedef {{tag: string, type: "act"|"choice"|"notice", text: string, declined?: boolean, revisit?: Revisit}} StepOwed */

/** @param {unknown} v @returns {v is Revisit} */
function isRevisit(v) {
	if (typeof v !== "object" || v === null) return false;
	const r = /** @type {Record<string, unknown>} */ (v);
	return (
		typeof r.figure === "string" &&
		r.figure.length > 0 &&
		typeof r.over === "number" &&
		Number.isFinite(r.over) &&
		typeof r.source === "string" &&
		r.source.length > 0
	);
}

/** @param {unknown} e @returns {e is StepOwed} */
function isValidEntry(e) {
	if (typeof e !== "object" || e === null) return false;
	const r = /** @type {Record<string, unknown>} */ (e);
	return (
		typeof r.tag === "string" &&
		r.tag.length > 0 &&
		STEP_TYPES.includes(/** @type {any} */ (r.type)) &&
		typeof r.text === "string" &&
		r.text.length > 0 &&
		(!("declined" in r) || typeof r.declined === "boolean") &&
		(!("revisit" in r) || isRevisit(r.revisit))
	);
}

/** @param {string} root */
function configPath(root) {
	return path.join(root, CONFIG_PATH);
}

/**
 * @param {string} root
 * @returns {{path: string, config: Record<string, unknown>}}
 */
function readConfigRaw(root) {
	const at = configPath(root);
	try {
		const config = asObject(JSON.parse(fs.readFileSync(at, "utf8")));
		if (!config) throw new Error("not a JSON object");
		return { path: at, config };
	} catch (err) {
		if (caught(err).code === "ENOENT") return { path: at, config: {} };
		throw new Error(`${at} does not parse: ${caught(err).message}`, {
			cause: err,
		});
	}
}

/**
 * @param {string} at
 * @param {Record<string, unknown>} config
 * @param {StepOwed[]} steps
 */
function writeStepsOwed(at, config, steps) {
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, formatConfigJson({ ...config, stepsOwed: steps }));
}

/** @param {string} root @returns {StepOwed[]} */
function readStepsOwed(root) {
	const { config } = readConfigRaw(root);
	const raw = Array.isArray(config.stepsOwed) ? config.stepsOwed : [];
	return raw.filter(isValidEntry);
}

/**
 * @param {string} root
 * @param {string} tag
 * @param {{type: "act"|"choice"|"notice", text: string}[]} entries
 */
function appendStepsOwed(root, tag, entries) {
	if (entries.length === 0) return;
	const { path: at, config } = readConfigRaw(root);
	const existing = Array.isArray(config.stepsOwed) ? config.stepsOwed : [];
	const additions = entries.map((e) => ({ tag, type: e.type, text: e.text }));
	writeStepsOwed(at, config, [...existing, ...additions]);
}

/**
 * @param {string} root
 * @param {{tag: string, type: string, text: string}} at
 */
function clearStepOwed(root, { tag, type, text }) {
	if (!tag || !STEP_TYPES.includes(/** @type {any} */ (type)) || !text)
		throw new Error(
			`clear needs a tag, one of ${STEP_TYPES.join("/")}, and the step's exact text`,
		);
	const { path: file, config } = readConfigRaw(root);
	const raw = Array.isArray(config.stepsOwed) ? config.stepsOwed : [];
	const i = raw.findIndex(
		(e) =>
			isValidEntry(e) && e.tag === tag && e.type === type && e.text === text,
	);
	if (i === -1) return false;
	writeStepsOwed(file, config, [...raw.slice(0, i), ...raw.slice(i + 1)]);
	return true;
}

/**
 * @param {string} root
 * @param {{tag: string, text: string, revisit?: Revisit}} at
 */
function declineStepOwed(root, { tag, text, revisit }) {
	if (!tag || !text)
		throw new Error("decline needs a tag and the choice's exact text");
	if (revisit !== undefined) {
		if (!isRevisitFigure(revisit.figure))
			throw new Error(
				`unknown revisit figure ${JSON.stringify(revisit.figure)}; one of: ${Object.keys(FIGURES).join(", ")}`,
			);
		if (!isRevisit(revisit))
			throw new Error(
				"a revisit needs a figure, a finite number to be over, and the ruling that set it",
			);
	}
	const { path: file, config } = readConfigRaw(root);
	const raw = Array.isArray(config.stepsOwed) ? config.stepsOwed : [];
	const i = raw.findIndex(
		(e) =>
			isValidEntry(e) &&
			e.tag === tag &&
			e.type === "choice" &&
			e.text === text,
	);
	if (i === -1) return false;
	const next = raw.slice();
	const { revisit: _dropped, ...entry } = next[i];
	next[i] = revisit
		? { ...entry, declined: true, revisit }
		: { ...entry, declined: true };
	writeStepsOwed(file, config, next);
	return true;
}

module.exports = {
	readStepsOwed,
	appendStepsOwed,
	clearStepOwed,
	declineStepOwed,
};
