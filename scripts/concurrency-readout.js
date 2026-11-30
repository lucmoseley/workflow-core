#!/usr/bin/env node

const { spawnSync } = require("node:child_process");
const path = require("node:path");
const {
	buildBlockText,
	buildVerdict,
	readTicks,
} = require("./lib/concurrency.js");
const { CHILD_MAX_BUFFER } = require("./lib/child-buffer.js");
const { childFailure, childVerdict } = require("./lib/child-failure.js");
const { writeFd } = require("./lib/write-fd.js");
const { asObject } = require("./lib/json-shape.js");

// #3496 guess, over ten times one ~5 s run
const ADMISSION_TIMEOUT_MS = 60_000;

/** @type {import("node:child_process").SpawnSyncReturns<string> | undefined} */
let liveAdmission;
const readLiveAdmission = () => {
	liveAdmission ??= spawnSync(
		process.execPath,
		[path.join(__dirname, "admission.js"), "--json", "--skip-allowance"],
		{
			encoding: "utf8",
			timeout: ADMISSION_TIMEOUT_MS,
			maxBuffer: CHILD_MAX_BUFFER,
		},
	);
	return liveAdmission;
};

/** @returns {number | null} */
function readLiveHeldRun() {
	try {
		const heldRunMb = asObject(
			JSON.parse(readLiveAdmission().stdout),
		)?.heldRunMb;
		return typeof heldRunMb === "number" && Number.isFinite(heldRunMb)
			? heldRunMb
			: null;
	} catch {
		return null;
	}
}

/** @param {unknown} v */
const isCountOrNull = (v) => v === null || typeof v === "number";

/**
 * @param {unknown} v
 * @returns {v is import("./lib/concurrency.js").UnlistedRead}
 */
function isUnlistedRead(v) {
	const u = asObject(v);
	return (
		u !== null &&
		isCountOrNull(u.count) &&
		isCountOrNull(u.mb) &&
		(u.unknown === undefined ||
			u.unknown === null ||
			typeof u.unknown === "string")
	);
}

/**
 * @returns {import("./lib/concurrency.js").UnlistedRead}
 */
function readLiveUnlisted() {
	const r = readLiveAdmission();
	/** @type {import("./lib/concurrency.js").UnlistedRead | null} */
	let row = null;
	try {
		/** @type {unknown} */
		const verdict = JSON.parse(r.stdout);
		const unlisted = asObject(asObject(verdict)?.memory)?.unlisted;
		row = isUnlistedRead(unlisted) ? unlisted : null;
	} catch {
		row = null;
	}
	return (
		row ?? {
			count: null,
			mb: null,
			unknown: `admission gave no unlisted row: ${childFailure(childVerdict(r)) || "exit 0"}`,
		}
	);
}

/** @returns {number} */
function main() {
	const r = buildVerdict({ ...readTicks(), now: Date.now() });
	writeFd(1, `${buildBlockText(r, readLiveUnlisted, readLiveHeldRun)}\n`);
	return 0;
}

if (require.main === module) process.exit(main());

module.exports = { main };
