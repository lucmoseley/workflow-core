const { caught } = require("./caught.js");
const { asObject } = require("./json-shape.mts");

/** @typedef {import("./refill-decide.js").HeldBy} HeldBy */
/**
 * @typedef {import("./frontier-order.js").FrontierRow & {takes: string[],
 *   labels: string[], parkedAt?: string|null}} ShortlistRow
 */

/**
 * @param {ShortlistRow[]} rows
 * @param {{candidates: {number: number, writeSet: string[]}[],
 *   inFlight: ({candidate: number} & HeldBy)[]}} graph
 */
function withWriteSets(rows, graph) {
	const writeSetOf = new Map(
		graph.candidates.map((c) => [c.number, c.writeSet]),
	);
	const heldOf = new Map(graph.inFlight.map((h) => [h.candidate, h]));
	return rows.map((r) => {
		const held = heldOf.get(r.number);
		return {
			...r,
			writeSet: writeSetOf.get(r.number) ?? [],
			...(held
				? {
						heldBy: {
							paths: held.paths,
							session: held.session,
							sessionId: held.sessionId,
						},
					}
				: {}),
		};
	});
}

/**
 * @typedef {Omit<import("./refill-frontier.js").Shortlist, "rows" | "resumeOnly"> & {
 *   frontier: ShortlistRow[],
 *   resumeOnly: ShortlistRow[],
 *   conflictGraph: Parameters<typeof withWriteSets>[1],
 *   resumeOnlyGraph: Parameters<typeof withWriteSets>[1]}} ShortlistJson
 */

/** @param {unknown} value */
function isShortlistRow(value) {
	const row = asObject(value);
	return (
		typeof row?.number === "number" &&
		Array.isArray(row.takes) &&
		Array.isArray(row.labels)
	);
}

/** @param {unknown} value */
const isRowList = (value) =>
	Array.isArray(value) && value.every(isShortlistRow);

/** @param {unknown} value */
function isGraph(value) {
	const graph = asObject(value);
	return Array.isArray(graph?.candidates) && Array.isArray(graph.inFlight);
}

/**
 * @param {unknown} value
 * @returns {value is ShortlistJson}
 */
function isShortlistJson(value) {
	const out = asObject(value);
	return (
		out !== null &&
		isRowList(out.frontier) &&
		isRowList(out.resumeOnly) &&
		isGraph(out.resumeOnlyGraph) &&
		Array.isArray(out.pulledIn) &&
		Array.isArray(out.pulledInUnread) &&
		isGraph(out.conflictGraph)
	);
}

/**
 * @param {string} stdout
 * @returns {import("./refill-frontier.js").Shortlist | {error: string}}
 */
function parseShortlist(stdout) {
	try {
		/** @type {unknown} */
		const out = JSON.parse(stdout);
		const fields = asObject(out);
		if (
			!Array.isArray(fields?.pulledIn) ||
			!Array.isArray(fields.pulledInUnread)
		)
			throw new Error("no pulledIn or pulledInUnread list");
		if (!isGraph(fields.conflictGraph))
			throw new Error("no conflictGraph candidates or inFlight list");
		if (!isRowList(fields.resumeOnly) || !isGraph(fields.resumeOnlyGraph))
			throw new Error("no resumeOnly rows or resumeOnlyGraph lists");
		if (!isShortlistJson(out))
			throw new Error(
				"no frontier list, or a row without number, takes or labels",
			);
		return {
			rows: withWriteSets(out.frontier, out.conflictGraph),
			resumeOnly: withWriteSets(out.resumeOnly, out.resumeOnlyGraph),
			retroBundles: out.retroBundles,
			pulledIn: out.pulledIn,
			pulledInUnread: out.pulledInUnread,
			ownRepo: out.ownRepo,
			goalSet: out.goalSet,
			running: out.running,
		};
	} catch (parseErr) {
		return { error: `unparseable --json: ${caught(parseErr).message}` };
	}
}

module.exports = { parseShortlist };
