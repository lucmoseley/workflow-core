const fs = require("node:fs");
const path = require("node:path");
const { dataOrThrow, readText } = require("./file-read.js");

// ruling:R8461-5
const AUDIT_SESSION_STOP = 100;
const LEDGER = "launches.jsonl";
const AGREED = /^(\d+)@(\S+)$/;

/** @typedef {{ dir: string, stop: number }} Audit */

/** @param {string} dir */
const ledgerOf = (dir) => path.join(dir, LEDGER);

/** @param {string} dir */
const sessionsUsed = (dir) =>
	(dataOrThrow(readText(ledgerOf(dir))) ?? "")
		.split("\n")
		.filter((line) => line.trim()).length;

/**
 * @param {Audit} audit
 * @param {number} size
 * @returns {string | null}
 */
function auditRefusal({ dir, stop }, size) {
	const used = sessionsUsed(dir);
	if (used + size <= stop) return null;
	return `the audit in ${dir} has launched ${used} of its ${stop} sessions, so ${size} more would pass its stop. Report on the runs there are; only the founder agrees more, in a ruling a new plan names with --agreed <sessions>@<ruling id>`;
}

/**
 * @param {string} dir
 * @param {{ id: string, root: string, at: string }} launch
 */
function recordLaunch(dir, launch) {
	fs.mkdirSync(dir, { recursive: true });
	fs.appendFileSync(ledgerOf(dir), `${JSON.stringify(launch)}\n`);
}

/**
 * @param {string | null} spec
 * @param {string} root
 * @returns {number | string}
 */
function readAuditStop(spec, root) {
	if (spec === null) return AUDIT_SESSION_STOP;
	const m = AGREED.exec(spec);
	if (!m) return `--agreed takes <sessions>@<ruling id>, got ${spec}`;
	const [, sessions = "", id = ""] = m;
	const { byId, loadRegister } = require("./rulings.mts");
	const ruling = byId(loadRegister(root), id);
	if (!ruling) return `--agreed names ${id}, which the rulings register lacks`;
	return new RegExp(`\\b${sessions}\\b`).test(ruling.statement)
		? Number(sessions)
		: `--agreed names ${id}, which does not say ${sessions}: ${ruling.statement}`;
}

module.exports = { auditRefusal, readAuditStop, recordLaunch, sessionsUsed };
