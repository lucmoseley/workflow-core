#!/usr/bin/env node

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const { loadPerCore } = require("./cpu-sample.js");
const { killGroup } = require("./grouped-child.js");
const { splitRunArgv } = require("./run-budgeted-argv.js");
const { caught } = require("./caught.js");
const { writeFd } = require("./write-fd.js");
const { noop } = require("./noop.js");
const { envNumber } = require("./env-number.mts");
const { KILLED_EXIT, TIMEOUT_EXIT } = require("./budget-exit.mts");

// guess, workflow-core#3923
const HOOK_GRACE_MS = 10_000;
const APPARATUS_EXIT = 125;
const APPARATUS_PREFIX = "run-budgeted: ";
const FORWARDED = /** @type {const} */ (["SIGTERM", "SIGINT", "SIGHUP"]);

// measured 52 s, precommit-dispatch.js on a 302-path merge at load 7-8 on 8 cores, workflow-core#7832
const HOOK_SLOWEST_MS = 52_000;
// guess, workflow-core#5213
const HOOK_LIMIT_FACTOR = 6;
const HOOK_LIMIT_MS = HOOK_SLOWEST_MS * HOOK_LIMIT_FACTOR;
// measured to fit up to load 42-56, workflow-core#3913
const GATED_COMMIT_TIMEOUT_MS = 600 * 1000;
const HOOK_CEILING_MS = GATED_COMMIT_TIMEOUT_MS - HOOK_GRACE_MS;
const SCRIPT = /\.(?:[cm]?js|sh)$/;
const HOOK_STDERR_FD = 8;
const PAUSE_FD = 3;
const PAUSE_FD_ENV = "WFC_HOOK_PAUSE_FD";
const PAUSE = "p";
const RESUME = "r";

function hookStderr() {
	try {
		fs.fstatSync(HOOK_STDERR_FD);
		return HOOK_STDERR_FD;
	} catch {
		return 2;
	}
}

/** @param {string} why */
function sayApparatus(why) {
	writeFd(2, `${APPARATUS_PREFIX}${why}\n`);
}

/** @param {string} why @returns {never} */
function apparatusFailed(why) {
	sayApparatus(why);
	process.exit(APPARATUS_EXIT);
}

function dieBy(/** @type {NodeJS.Signals} */ signal) {
	process.removeAllListeners(signal);
	process.on(signal, noop);
	process.removeListener(signal, noop);
	process.kill(process.pid, signal);
}

/** @param {string} command @param {string[]} args */
function checkerOf(command, args) {
	const script = args.find((a) => SCRIPT.test(a));
	return script ? script.replace(/^\.\//, "") : command;
}

// workflow-core#7832
/** @param {number} baseMs @param {number} ratio */
function hookLimitMs(baseMs, ratio) {
	return Math.min(
		baseMs * Math.max(ratio, 1),
		Math.max(baseMs, HOOK_CEILING_MS),
	);
}

/** @param {string[]} argv */
function parseRun(argv) {
	const { budgetRaw, killAfterRaw, ...run } = splitRunArgv(argv);
	if (run.hook === undefined)
		return {
			...run,
			budgetMs: Number(budgetRaw),
			killAfterMs: Number(killAfterRaw),
		};
	return {
		...run,
		budgetMs: envNumber("WFC_HOOK_LIMIT_S", HOOK_LIMIT_MS / 1000) * 1000,
		killAfterMs: HOOK_GRACE_MS,
	};
}

/** @param {string[]} argv @returns {Promise<number>} */
async function main(argv) {
	const { hook, pausable, budgetMs, killAfterMs, command, args } =
		parseRun(argv);
	if (!command || !(budgetMs > 0) || !(killAfterMs > 0))
		apparatusFailed(
			"usage: run-budgeted.js <budget-ms> <kill-after-ms> <command> [args…] | --hook <hook> [--pausable] <command> [args…], WFC_HOOK_LIMIT_S a positive number where set",
		);

	/** @type {"TERM"|"KILL"|null} */
	let sent = null;
	/** @type {number|undefined} */
	let pgid;
	/** @param {NodeJS.Signals} signal */
	const signalGroup = (signal) => {
		if (pgid !== undefined) killGroup(pgid, signal);
	};

	/** @type {NodeJS.Signals | null} */
	let stopping = null;
	/** @param {NodeJS.Signals} signal */
	const stop = (signal) => {
		if (stopping) {
			signalGroup("SIGKILL");
			dieBy(stopping);
			return;
		}
		stopping = signal;
		signalGroup(signal);
		setTimeout(() => stop(signal), killAfterMs);
	};
	for (const signal of FORWARDED) process.on(signal, stop);

	const child = spawn(command, args, {
		detached: true,
		stdio: [
			hook ? "inherit" : "ignore",
			"inherit",
			"inherit",
			...(pausable ? /** @type {const} */ (["pipe"]) : []),
		],
		...(pausable && {
			env: { ...process.env, [PAUSE_FD_ENV]: String(PAUSE_FD) },
		}),
	});
	pgid = child.pid;

	let peakRatio = hook ? (loadPerCore() ?? 1) : 1;
	const limitNow = () => {
		if (!hook) return budgetMs;
		peakRatio = Math.max(peakRatio, loadPerCore() ?? 1);
		return hookLimitMs(budgetMs, peakRatio);
	};
	/** @param {number} limitMs */
	const expire = (limitMs) => {
		sent = "TERM";
		if (hook)
			writeFd(
				hookStderr(),
				`${hook}: ${checkerOf(command, args)} ran past its ${+(limitMs / 1000).toFixed(1)} s limit${limitMs > budgetMs ? ` (${budgetMs / 1000} s, stretched for a load of ${peakRatio.toFixed(1)} per core)` : ""}, so it and every process it started are killed (workflow-core#4187).\n`,
			);
		signalGroup("SIGTERM");
		setTimeout(() => {
			sent = "KILL";
			signalGroup("SIGKILL");
		}, killAfterMs);
	};
	let used = 0;
	let since = performance.now();
	/** @type {NodeJS.Timeout | undefined} */
	let budget;
	const check = () => {
		const limitMs = limitNow();
		const spent = used + (performance.now() - since);
		if (spent < limitMs) budget = setTimeout(check, limitMs - spent);
		else expire(limitMs);
	};
	budget = setTimeout(check, budgetMs);
	const pausePipe = child.stdio[PAUSE_FD];
	pausePipe?.on("error", noop);
	pausePipe?.on("data", (/** @type {Buffer} */ bytes) => {
		for (const byte of bytes.toString("latin1")) {
			if (byte === PAUSE && budget && !sent) {
				clearTimeout(budget);
				budget = undefined;
				used += performance.now() - since;
			} else if (byte === RESUME && !budget && !sent) {
				since = performance.now();
				check();
			}
		}
	});

	return new Promise((resolve) => {
		child.on("error", (e) => {
			clearTimeout(budget);
			sayApparatus(`${command} would not start: ${caught(e).code ?? ""}`);
			resolve(APPARATUS_EXIT);
		});
		child.on("exit", (code, signal) => {
			clearTimeout(budget);
			if (stopping) {
				signalGroup("SIGKILL");
				dieBy(stopping);
			} else if (sent) {
				signalGroup("SIGKILL");
				resolve(sent === "KILL" ? KILLED_EXIT : TIMEOUT_EXIT);
			} else if (signal) dieBy(signal);
			else resolve(code ?? 1);
		});
	});
}

/** @param {NodeJS.ProcessEnv} env */
function takeHookPause(env) {
	const { [PAUSE_FD_ENV]: named, ...rest } = env;
	const piped = named === String(PAUSE_FD);
	/** @param {string} byte */
	const send = (byte) => {
		try {
			fs.writeSync(PAUSE_FD, byte);
			return true;
		} catch (e) {
			const code = caught(e).code ?? "unknown";
			writeFd(
				2,
				byte === PAUSE
					? `${APPARATUS_PREFIX}the hook limit's clock would not pause (${code}), so this stretch runs on it (workflow-core#5213).\n`
					: `${APPARATUS_PREFIX}the hook limit's clock would not resume (${code}), so the rest of this run is unbounded (workflow-core#5213).\n`,
			);
			return false;
		}
	};
	return {
		env: rest,
		/**
		 * @template T
		 * @param {() => T} run
		 * @returns {T}
		 */
		outside(run) {
			if (!piped || !send(PAUSE)) return run();
			try {
				return run();
			} finally {
				send(RESUME);
			}
		},
	};
}

/** @param {{ status: number | null, stderr: string | null }} r */
function isRunnerFailure(r) {
	return (
		r.status === APPARATUS_EXIT &&
		(r.stderr ?? "").trimStart().startsWith(APPARATUS_PREFIX)
	);
}

if (require.main === module)
	main(process.argv.slice(2)).then(
		(code) => process.exit(code),
		(e) => apparatusFailed(caught(e).message),
	);

module.exports = {
	GATED_COMMIT_TIMEOUT_MS,
	HOOK_GRACE_MS,
	main,
	RUN_BUDGETED: __filename,
	TIMEOUT_EXIT,
	KILLED_EXIT,
	isRunnerFailure,
	takeHookPause,
};
