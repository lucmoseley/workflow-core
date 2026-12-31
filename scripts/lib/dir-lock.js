const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");
const { sleepSync } = require("./sleep-sync.mts");

// guess, workflow-core#5529
const LOCK_WAIT_MS = 2000;

// guess, workflow-core#5529
const LOCK_STALE_MS = 10_000;

// guess, workflow-core#5529
const POLL_MS = 5;

/**
 * @template T
 * @param {string} lock
 * @param {(held: boolean) => T} fn
 * @param {() => number} [now]
 * @returns {T}
 */
function withDirLock(lock, fn, now = Date.now) {
	const deadline = now() + LOCK_WAIT_MS;
	let held = false;
	while (true) {
		try {
			fs.mkdirSync(lock);
			held = true;
			break;
		} catch (e) {
			if (caught(e).code !== "EEXIST") break;
		}
		const age =
			now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? now());
		if (age > LOCK_STALE_MS) fs.rmSync(lock, { recursive: true, force: true });
		else if (now() > deadline) break;
		else sleepSync(POLL_MS);
	}
	try {
		return fn(held);
	} finally {
		if (held) fs.rmSync(lock, { recursive: true, force: true });
	}
}

/**
 * @param {string} dir
 * @param {number} ageMs
 */
function sweepFiles(dir, ageMs) {
	const cutoff = Date.now() - ageMs;
	for (const name of fs.readdirSync(dir)) {
		const p = path.join(dir, name);
		const st = fs.statSync(p, { throwIfNoEntry: false });
		if (st?.isFile() && st.mtimeMs < cutoff) fs.rmSync(p, { force: true });
	}
}

// guess, two idle days outlasts the use of a mark, workflow-core#8664
const SWEEP_AGE_MS = 2 * 24 * 60 * 60 * 1000; // ruling:R8664-1

module.exports = { SWEEP_AGE_MS, sweepFiles, withDirLock };
