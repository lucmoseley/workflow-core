const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");
const { asObject, isOptionalString, isStrings } = require("./json-shape.mts");
const { isPattern } = require("./regex-group.mts");

const DISPATCH_ENTRY = "scripts/guard-dispatch.js";

const MANIFEST_REL = "scripts/lib/guard-cores.json";

const MANIFEST = path.join(__dirname, "guard-cores.json");

/**
 * @typedef {import("./workflow-core-config.js").Module} Module
 * @typedef {{ name: string, core: string, tools: string,
 *   failure: "open" | "closed", tree?: "session" | "host" | "both",
 *   module?: Module, host?: string,
 *   if?: string[], launches?: import("./launch-spellings.mts").LaunchForm[],
 *   denyTiming?: "delayed" }} CoreRow
 * @typedef {Record<string, CoreRow[]>} Manifest
 */

/**
 * @param {unknown} v
 * @returns {v is CoreRow}
 */
function isCoreRow(v) {
	const o = asObject(v);
	return (
		o !== null &&
		typeof o.name === "string" &&
		typeof o.core === "string" &&
		isPattern(o.tools) &&
		(o.failure === "open" || o.failure === "closed") &&
		(o.tree === undefined ||
			o.tree === "session" ||
			o.tree === "host" ||
			o.tree === "both") &&
		(o.module === undefined ||
			require("./workflow-core-config.js").MODULES.some(
				(/** @type {string} */ m) => m === o.module,
			)) &&
		isOptionalString(o.host) &&
		(o.if === undefined || isStrings(o.if)) &&
		(o.launches === undefined ||
			(Array.isArray(o.launches) &&
				o.launches.every(require("./launch-spellings.mts").isLaunchForm))) &&
		(o.denyTiming === undefined || o.denyTiming === "delayed")
	);
}

/**
 * @param {unknown} raw
 * @returns {Manifest}
 */
function parseManifest(raw) {
	const groups = asObject(raw);
	if (groups === null)
		throw new Error("the guard-core manifest is not an object");
	/** @type {Manifest} */
	const manifest = {};
	for (const [group, rows] of Object.entries(groups)) {
		if (!Array.isArray(rows) || !rows.every(isCoreRow))
			throw new Error(
				`the guard-core manifest's ${group} is not a list of core rows`,
			);
		manifest[group] = rows;
	}
	return manifest;
}

/**
 * @param {string} [file]
 * @returns {Manifest}
 */
function readManifest(file = MANIFEST) {
	return parseManifest(JSON.parse(fs.readFileSync(file, "utf8")));
}

/**
 * @param {string} [file]
 * @returns {CoreRow[]}
 */
const readManifestRows = (file = MANIFEST) =>
	Object.values(readManifest(file)).flat();

/**
 * @param {string} root
 * @returns {string}
 */
function manifestAt(root) {
	const own = path.join(root, MANIFEST_REL);
	return fs.existsSync(own) ? own : MANIFEST;
}

/**
 * @param {string} module
 */
const modulePath = (module) => path.join("scripts", "lib", module);

/**
 * @param {string} module
 * @param {string} [dir]
 */
const corePath = (module, dir = __dirname) => path.join(dir, module);

/**
 * @param {Pick<CoreRow, "tools">} row
 * @param {string | undefined} tool
 */
const isCoreFor = (row, tool) =>
	tool !== undefined && new RegExp(`^(?:${row.tools})$`).test(tool);

/**
 * @param {Record<string, unknown>} payload
 * @returns {string | undefined}
 */
const toolOf = (payload) =>
	typeof payload.tool_name === "string" ? payload.tool_name : undefined;

/**
 * @typedef {{ log?: (what: string) => void, runners?: () => string[] }} AdmitReads
 */

/**
 * @param {Pick<CoreRow, "if" | "launches">} row
 * @param {() => string[]} [runners]
 * @returns {string[]}
 */
const rowClauses = (row, runners = () => []) => [
	...(row.if ?? []),
	...(row.launches
		? require("./launch-spellings.mts").launchClauses(row.launches, runners)
		: []),
];

/**
 * @param {Pick<CoreRow, "if" | "launches">} row
 * @param {Record<string, unknown>} payload
 * @param {AdmitReads} [reads]
 */
function isAdmitted(row, payload, { log, runners } = {}) {
	if (!row.if && !row.launches) return true;
	const input = /** @type {Record<string, unknown> | undefined} */ (
		payload.tool_input
	);
	const command = typeof input?.command === "string" ? input.command : "";
	try {
		return require("./if-clause.js").clausesAdmit(
			rowClauses(row, runners),
			toolOf(payload),
			command,
		);
	} catch (e) {
		log?.(`if clause threw — core admitted unfiltered: ${caught(e).message}`);
		return true;
	}
}

/**
 * @param {Pick<CoreRow, "tools" | "if" | "launches">} row
 * @param {Record<string, unknown>} payload
 * @param {AdmitReads} [reads]
 */
const isAdmittedTo = (row, payload, reads) =>
	isCoreFor(row, toolOf(payload)) && isAdmitted(row, payload, reads);

/**
 * @typedef {{ disabled: (name: string) => boolean,
 *   moduleOn: (module: Module) => boolean, runners: () => string[] }} DispatchHost
 */

/**
 * @param {Pick<CoreRow, "name" | "module">} row
 * @param {Pick<DispatchHost, "disabled" | "moduleOn">} host
 */
const isEnabledOn = (row, { disabled, moduleOn }) =>
	!disabled(row.name) && !(row.module && !moduleOn(row.module));

/**
 * @param {CoreRow} row
 * @param {Record<string, unknown>} payload
 * @param {DispatchHost} host
 */
const isDispatchedOn = (row, payload, host) =>
	isAdmittedTo(row, payload, { runners: host.runners }) &&
	isEnabledOn(row, host);

/**
 * @param {Record<string, unknown>} payload
 * @param {DispatchHost} host
 * @returns {string[]}
 */
function denyingCoresOn(payload, host) {
	const { isDenyingCore } = require("./deny-capable.js");
	return readDispatchRows("PreToolUse")
		.filter(
			(row) =>
				isDispatchedOn(row, payload, host) && isDenyingCore(corePath(row.core)),
		)
		.map((row) => row.name);
}

/**
 * @param {string} event
 * @param {string} [file]
 * @returns {CoreRow[]}
 */
function readDispatchRows(event, file = MANIFEST) {
	return readManifest(file)[event] ?? [];
}

/**
 * @param {string} [file]
 * @returns {string[]}
 */
function readDispatchedCores(file = MANIFEST) {
	return coresOf(readManifest(file));
}

/**
 * @param {Manifest} manifest
 * @returns {string[]}
 */
function coresOf(manifest) {
	return [
		...new Set(
			Object.values(manifest)
				.flat()
				.flatMap((r) => [r.core, ...(r.host ? [r.host] : [])])
				.map(modulePath),
		),
	];
}

/**
 * @param {Manifest} manifest
 * @param {string} rel
 * @returns {string | null}
 */
function hostOf(manifest, rel) {
	const row = Object.values(manifest)
		.flat()
		.find((r) => r.host && modulePath(r.core) === rel);
	return row?.host ? modulePath(row.host) : null;
}

/**
 * @template {{ matcher?: string, commandLine: string }} R
 * @param {string} event
 * @param {R[]} regs
 * @param {Manifest} [manifest]
 * @returns {(R & { core?: string })[]}
 */
function expandDispatched(event, regs, manifest = readManifest()) {
	return regs.flatMap((reg) =>
		reg.commandLine.includes(DISPATCH_ENTRY)
			? (manifest[event] ?? []).map((row) => ({
					...reg,
					matcher: row.tools,
					commandLine: modulePath(row.core),
					core: row.name,
				}))
			: [reg],
	);
}

module.exports = {
	DISPATCH_ENTRY,
	MANIFEST,
	MANIFEST_REL,
	isAdmittedTo,
	corePath,
	coresOf,
	denyingCoresOn,
	hostOf,
	readDispatchedCores,
	expandDispatched,
	isAdmitted,
	isEnabledOn,
	manifestAt,
	readManifestRows,
	modulePath,
	parseManifest,
	readDispatchRows,
	readManifest,
	rowClauses,
	toolOf,
};
