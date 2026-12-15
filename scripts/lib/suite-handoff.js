const { readEnvironVar } = require("./proc-environ.js");
const { procRoot } = require("./proc-root.mts");
const { orFallback } = require("./caught.js");
const { asObject, stringsOrNull } = require("./json-shape.mts");
const { FULL_CAUSES, TOUCHED_BASES } = require("./test-pass-marker.js");
const { validPrep } = require("./run-prep.mts");

const LAUNCH_ENV = "WFC_SUITE_LAUNCH";

/**
 * @typedef {{
 *   admissible: boolean,
 *   isolated: boolean,
 *   viaChanged: boolean,
 *   touched: boolean,
 *   full: boolean,
 *   fullCause: string|null,
 *   argv: string[]|null,
 *   narrowedFrom: string[]|null,
 *   resolvedFiles: number|null,
 *   wholeSlot: boolean,
 *   leftOut: string[]|null,
 *   boundedFrom: number|null,
 *   touchedBase: import("./test-pass-marker.js").TouchedBase|null,
 *   changedPaths: string[]|null,
 *   base: string|null,
 *   prep: import("./run-prep.mts").RunPrep|null,
 * }} Launch
 * @typedef {import("./test-pass-marker.js").Scope} Scope
 */

/** @param {readonly string[]} vocabulary @param {unknown} v @returns {string|null} */
const oneOf = (vocabulary, v) =>
	typeof v === "string" && vocabulary.includes(v) ? v : null;

/** @param {Record<string, unknown>} raw @returns {Launch} */
function validLaunch(raw) {
	return {
		admissible: raw.admissible === true,
		isolated: raw.isolated === true,
		viaChanged: raw.viaChanged === true,
		touched: raw.touched === true,
		full: raw.full === true,
		fullCause: oneOf(FULL_CAUSES, raw.fullCause),
		argv: stringsOrNull(raw.argv),
		narrowedFrom: stringsOrNull(raw.narrowedFrom),
		resolvedFiles:
			Number.isInteger(raw.resolvedFiles) && Number(raw.resolvedFiles) >= 0
				? Number(raw.resolvedFiles)
				: null,
		wholeSlot: raw.wholeSlot === true,
		leftOut: stringsOrNull(raw.leftOut),
		boundedFrom:
			Number.isInteger(raw.boundedFrom) && Number(raw.boundedFrom) > 0
				? Number(raw.boundedFrom)
				: null,
		touchedBase: /** @type {Launch["touchedBase"]} */ (
			oneOf(TOUCHED_BASES, raw.touchedBase)
		),
		changedPaths: stringsOrNull(raw.changedPaths),
		base:
			typeof raw.base === "string" && raw.base.trim() ? raw.base.trim() : null,
		prep: validPrep(raw.prep),
	};
}

/** @param {Partial<Launch>} launch @returns {Record<string, string>} */
function launchEnv(launch) {
	return { [LAUNCH_ENV]: JSON.stringify(validLaunch(launch)) };
}

/** @param {Record<string, string|undefined>} [env] @returns {Launch} */
function readLaunch(env = process.env) {
	const raw = orFallback(
		/** @returns {unknown} */ () => JSON.parse(env[LAUNCH_ENV] ?? ""),
		null,
	);
	return validLaunch(asObject(raw) ?? {});
}

/**
 * @param {Launch} launch
 * @returns {Partial<Scope>}
 */
const buildLaunchScope = (launch) => ({
	...(launch.admissible ? { admissible: true } : {}),
	...(launch.viaChanged ? { viaChanged: true } : {}),
	...(launch.touched ? { touched: true } : {}),
	...(launch.resolvedFiles === null
		? {}
		: { resolvedFiles: launch.resolvedFiles }),
	...(launch.wholeSlot ? { wholeSlot: true } : {}),
	...(launch.leftOut ? { leftOut: launch.leftOut } : {}),
	...(launch.boundedFrom ? { boundedFrom: launch.boundedFrom } : {}),
	...(launch.touchedBase ? { touchedBase: launch.touchedBase } : {}),
	...(launch.prep ? { prep: launch.prep } : {}),
	...(launch.full
		? /** @type {Pick<Scope, "full"|"fullCause">} */ ({
				full: true,
				fullCause: launch.fullCause,
			})
		: {}),
});

/** @typedef {Pick<Launch, "resolvedFiles"|"wholeSlot">} CarriedWeight */

/**
 * @param {number | null} pid
 * @param {string} [proc]
 * @returns {CarriedWeight | null}
 */
function readCarriedWeight(pid, proc = procRoot()) {
	if (pid === null) return null;
	const record = readEnvironVar(pid, LAUNCH_ENV, proc);
	if (!record.ok || record.value === null) return null;
	const { resolvedFiles, wholeSlot } = readLaunch({
		[LAUNCH_ENV]: record.value,
	});
	return resolvedFiles === null && !wholeSlot
		? null
		: { resolvedFiles, wholeSlot };
}

/**
 * @typedef {{
 *   outcome: boolean|null,
 *   scope: import("./test-pass-marker.js").Scope|null,
 *   attestation: import("./test-pass-marker.js").Attestation|null,
 *   startedAtMs: number|null,
 *   elapsedMs: number|null,
 *   machineStart: import("./cpu-sample.js").CpuSample|null,
 *   machineEnd: import("./cpu-sample.js").CpuSample|null,
 *   endedAtMs: number|null,
 *   slowest: import("./test-file-timings.js").SlowFile[]|null,
 *   files: {results: import("./pass-store.js").FileResult[], shared: string[],
 *     clean: boolean}|null,
 * }} RunReport
 */

/** @returns {RunReport} */
const buildEmptyReport = () => ({
	outcome: null,
	scope: null,
	attestation: null,
	startedAtMs: null,
	elapsedMs: null,
	machineStart: null,
	machineEnd: null,
	endedAtMs: null,
	slowest: null,
	files: null,
});

let report = buildEmptyReport();

/** @param {Partial<RunReport>} fields */
function fillRunReport(fields) {
	for (const key of Object.keys(fields))
		if (!(key in report)) throw new Error(`no run report field ${key}`);
	report = { ...report, ...fields };
}

/** @returns {RunReport} */
function takeRunReport() {
	const taken = report;
	report = buildEmptyReport();
	return taken;
}

module.exports = {
	launchEnv,
	buildLaunchScope,
	readLaunch,
	readCarriedWeight,
	fillRunReport,
	takeRunReport,
};
