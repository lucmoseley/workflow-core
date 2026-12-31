const { spawnSync } = require("node:child_process");
const { CHILD_MAX_BUFFER } = require("./child-buffer.mts");
const { childVerdict, withoutLateEpipe } = require("./child-failure.js");

// guess, workflow-core#5529
const CHILD_TIMEOUT_MS = 120 * 1000;

// spawnSync arms its kill timer only above 0: https://github.com/nodejs/node/blob/main/src/spawn_sync.cc
const NO_TIMEOUT = 0;

// 91 s a page measured, workflow-core#5529
const CHROME_TIMEOUT_MS_A_PAGE = 300_000;

// pick-next.js measured 208.7 s and 276.9 s under load, workflow-core#2677
const PICK_NEXT_TIMEOUT_MS = 300 * 1000;

/**
 * @typedef {{status: number|null, signal: NodeJS.Signals|null, pid?: number, output?: (string|null)[], stdout: string, stderr: string, error: Error|undefined}} SpawnResult
 */

/**
 * @param {string} file
 * @param {string[]} args
 * @param {import("node:child_process").SpawnSyncOptions & {timeout: number}} opts
 * @returns {SpawnResult}
 */
function spawnUncaught(file, args, opts) {
	const r = withoutLateEpipe(
		spawnSync(file, args, {
			encoding: "utf8",
			maxBuffer: CHILD_MAX_BUFFER,
			...opts,
		}),
	);
	return {
		status: r.status,
		signal: r.signal,
		pid: r.pid,
		output: (r.output ?? []).map((o) => (o == null ? null : String(o))),
		stdout: String(r.stdout ?? ""),
		stderr: String(r.stderr ?? ""),
		error: r.error,
	};
}

/**
 * @param {string} file
 * @param {string[]} args
 * @param {import("node:child_process").SpawnSyncOptions & {timeout: number}} opts
 * @returns {SpawnResult}
 */
function spawnRaw(file, args, opts) {
	try {
		return spawnUncaught(file, args, opts);
	} catch (e) {
		const error = e instanceof Error ? e : new Error(String(e));
		return {
			status: null,
			signal: null,
			stdout: "",
			stderr: "",
			error,
		};
	}
}

/**
 * @param {string} file
 * @param {string[]} args
 * @param {import("node:child_process").SpawnSyncOptions & {timeout: number}} opts
 */
function spawnChild(file, args, opts) {
	const child = spawnRaw(file, args, opts);
	return { ...child, ...childVerdict(child) };
}

/**
 * @param {string} file
 * @param {string[]} args
 * @param {import("node:child_process").SpawnSyncOptions & {timeout: number}} opts
 * @returns {string}
 */
function spawnOrThrow(file, args, opts) {
	const { error, ...r } = spawnUncaught(file, args, opts);
	if (error) throw Object.assign(error, r);
	if (r.status !== 0)
		throw Object.assign(
			new Error(
				`Command failed: ${[file, ...args].join(" ")}${r.stderr ? `\n${r.stderr}` : ""}`,
			),
			r,
		);
	return r.stdout;
}

/**
 * @param {string} file
 * @param {string[]} args
 * @param {import("node:child_process").SpawnSyncOptions} [opts]
 */
const runTickChild = (file, args, opts = {}) =>
	spawnChild(file, args, { timeout: CHILD_TIMEOUT_MS, ...opts });

module.exports = {
	CHILD_TIMEOUT_MS,
	CHROME_TIMEOUT_MS_A_PAGE,
	NO_TIMEOUT,
	PICK_NEXT_TIMEOUT_MS,
	runTickChild,
	spawnChild,
	spawnOrThrow,
	spawnRaw,
};
