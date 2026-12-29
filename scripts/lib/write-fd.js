/*
 * Usage:
 *   const { writeFd } = require("./lib/write-fd.js");
 *   writeFd(1, text);
 *
 * A script that ends in process.exit loses whatever node still has buffered
 * for a pipe, so its report goes out through fs.writeSync. A bare writeSync
 * has two gaps this closes: it drops the tail of a partial write without
 * saying so, and it throws EAGAIN on a full pipe that is non-blocking — which
 * a module the process loads makes it by touching process.stdout, as can a
 * non-node parent. A caller's fail-open catch then loses the text and the
 * exit code.
 *
 * writeTerminal is the same writer, named for a path only a person at a
 * terminal reads.
 */
const fs = require("node:fs");
const { caught } = require("./caught.js");

// workflow-core#1641 guess
const EAGAIN_PAUSE_MS = 10;
// workflow-core#1641 guess
const EAGAIN_CEILING_MS = 10_000;

const writeStall = { ms: 0 };

/** @param {{ ms: number }} stall @param {unknown} fault */
function pauseOrThrow(stall, fault) {
	if (stall.ms >= EAGAIN_CEILING_MS) throw fault;
	require("./sleep-sync.mts").sleepSync(EAGAIN_PAUSE_MS);
	stall.ms += EAGAIN_PAUSE_MS;
}

/**
 * Write all of `text` to `fd` before returning, waiting out EAGAIN — and a
 * write that takes no bytes — until the process has stalled for the ceiling.
 * A reader that has gone (EPIPE) gets none of the rest, and nothing is thrown.
 * @param {number} fd
 * @param {string} text
 * @returns {boolean} false where the write met EPIPE, its reader gone
 */
function writeFd(fd, text) {
	const bytes = Buffer.from(text);
	let done = 0;
	while (done < bytes.length) {
		let wrote;
		try {
			wrote = fs.writeSync(fd, bytes, done);
		} catch (e) {
			const { code } = caught(e);
			if (code === "EPIPE") return false;
			if (code !== "EAGAIN") throw e;
			pauseOrThrow(writeStall, e);
			continue;
		}
		if (wrote > 0) {
			done += wrote;
			writeStall.ms = 0;
		} else {
			pauseOrThrow(
				writeStall,
				new Error(`fd ${fd} took no bytes for ${EAGAIN_CEILING_MS} ms`),
			);
		}
	}
	return true;
}

/**
 * @param {number} fd
 * @param {string} text
 */
function writeTerminal(fd, text) {
	writeFd(fd, text);
}

/** @typedef {(fd: number, text: string) => void} Write */

module.exports = { pauseOrThrow, writeFd, writeTerminal };
