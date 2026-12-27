#!/usr/bin/env node

const path = require("node:path");
const {
	buildBlockText,
	buildVerdict,
	readTicks,
} = require("./lib/concurrency.js");
const { spawnRaw } = require("./lib/child-spawn.js");
const { childFailure, childVerdict } = require("./lib/child-failure.js");
const { writeFd } = require("./lib/write-fd.js");
const {
	asObject,
	isNumberOrNull,
	isOptionalStringOrNull,
} = require("./lib/json-shape.mts");

// workflow-core#3496 guess, over ten times one ~5 s run
const ADMISSION_TIMEOUT_MS = 60_000;

/** @type {ReturnType<typeof spawnRaw> | undefined} */
let liveAdmission;
const readLiveAdmission = () => {
	liveAdmission ??= spawnRaw(
		process.execPath,
		[path.join(__dirname, "admission.js"), "--json", "--skip-allowance"],
		{ timeout: ADMISSION_TIMEOUT_MS },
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

/**
 * @param {unknown} v
 * @returns {v is import("./lib/concurrency.js").UnlistedRead}
 */
function isUnlistedRead(v) {
	const u = asObject(v);
	return (
		u !== null &&
		isNumberOrNull(u.count) &&
		isNumberOrNull(u.mb) &&
		isOptionalStringOrNull(u.unknown)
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
