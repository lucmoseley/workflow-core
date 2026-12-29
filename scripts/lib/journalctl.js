const { spawnRaw } = require("./child-spawn.js");
const { caught } = require("./caught.js");
const { asObject } = require("./json-shape.mts");

// measured 3.2 s slowest, half as much again and rounded up: an uncached earlyoom read at a load of 47's CPU share, workflow-core#8643
const READ_TIMEOUT_MS = 5000;

// measured 4.5 s slowest, doubled and rounded up, at a load of 47's CPU share, workflow-core#8643
const BOOT_LIST_TIMEOUT_MS = 10_000;

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {number} [timeout]
 * @returns {{stdout: string, why: string|null}}
 */
function runBoundedRead(cmd, args, timeout = READ_TIMEOUT_MS) {
	const r = spawnRaw(cmd, args, {
		timeout,
		stdio: ["ignore", "pipe", "pipe"],
	});
	if (r.error || r.status !== 0)
		return {
			stdout: "",
			why: r.error?.message ?? (r.stderr.trim() || `exit ${r.status}`),
		};
	return { stdout: r.stdout, why: null };
}

/**
 * @param {string[]} args
 * @param {number} [timeout]
 */
const runJournalctl = (args, timeout) =>
	runBoundedRead(
		process.env.WFC_JOURNALCTL || "journalctl",
		["--system", ...args],
		timeout,
	);

/** @param {number} ms */
const toSecond = (ms) => Math.floor(ms / 1000) * 1000;

/** @typedef {{id: string, from: number, to: number}} Boot */

/**
 * @returns {{boots: Boot[], why: string|null}}
 */
function readBoots() {
	const fail = (/** @type {string} */ reason) => ({
		boots: [],
		why: `journalctl --list-boots: ${reason}`,
	});
	const { stdout, why } = runJournalctl(
		["--list-boots", "--no-pager", "-o", "json"],
		BOOT_LIST_TIMEOUT_MS,
	);
	if (why !== null) return fail(why);
	/** @type {unknown} */
	let listed;
	try {
		listed = JSON.parse(stdout);
	} catch (err) {
		return fail(caught(err).message);
	}
	if (!Array.isArray(listed)) return fail("not a JSON array");
	/** @type {Boot[]} */
	const boots = [];
	for (const entry of listed) {
		const b = asObject(entry);
		if (
			typeof b?.boot_id !== "string" ||
			typeof b.first_entry !== "number" ||
			typeof b.last_entry !== "number"
		)
			return fail(`an entry not a boot: ${JSON.stringify(entry)}`);
		boots.push({
			id: b.boot_id,
			from: toSecond(b.first_entry / 1000),
			to: toSecond(b.last_entry / 1000),
		});
	}
	return { boots, why: null };
}

const bootKey = (/** @type {string} */ id) => id.replace(/-/g, "");

module.exports = {
	bootKey,
	readBoots,
	runBoundedRead,
	runJournalctl,
	toSecond,
};
