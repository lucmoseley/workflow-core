#!/usr/bin/env node
/*
 * Usage, from an adopter's own test script:
 *   node scripts/lib/resolve-core.js scripts/pytest-cost.js <command> [args...]
 * e.g. `... scripts/pytest-cost.js python3 -m pytest -q -n 2 tests`.
 *
 * Runs the command with `pytest_pass_plugin` loaded into every pytest it
 * starts, then prints the per-file test-cost report (R7738-605) for the
 * files that run timed. Exits as the command did.
 */

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { worktreeRoot } = require("./lib/host-root.js");
const { reportForRun } = require("./lib/run-cost-report.js");
const { readJson } = require("./lib/file-read.js");
const { asObject } = require("./lib/json-shape.mts");
const { writeFd } = require("./lib/write-fd.js");

const FORWARDED = /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"]);

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {string} handOff
 * @returns {NodeJS.ProcessEnv}
 */
function pluginEnv(env, handOff) {
	return {
		...env,
		WFC_PYTEST_SCOPE_OUT: handOff,
		PYTEST_ADDOPTS: [env.PYTEST_ADDOPTS, "-p pytest_pass_plugin"]
			.filter(Boolean)
			.join(" "),
		PYTHONPATH: [__dirname, env.PYTHONPATH]
			.filter(Boolean)
			.join(path.delimiter),
	};
}

/**
 * @param {string} root
 * @param {string} handOff
 * @returns {string[]}
 */
function reportFromHandOff(root, handOff) {
	const got = readJson(handOff);
	if (got.state !== "read") return [];
	const result = asObject(got.data);
	if (result === null || result.fileSeconds === undefined) return [];
	return reportForRun(root, result.fileSeconds, {
		unit: result.unit === "worker-seconds" ? "worker-seconds" : "seconds",
	});
}

/**
 * @param {string[]} argv
 * @param {string} root
 * @returns {Promise<number>}
 */
function main(argv, root) {
	const [command, ...args] = argv;
	if (command === undefined) {
		writeFd(2, "usage: node scripts/pytest-cost.js <command> [args...]\n");
		return Promise.resolve(2);
	}
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pytest-cost-"));
	const handOff = path.join(dir, "scope.json");
	return new Promise((resolve) => {
		const child = spawn(command, args, {
			stdio: "inherit",
			env: pluginEnv(process.env, handOff),
		});
		const forward = (/** @type {NodeJS.Signals} */ signal) => {
			child.kill(signal);
		};
		for (const signal of FORWARDED) process.on(signal, forward);
		/** @param {number} status */
		const settle = (status) => {
			for (const signal of FORWARDED) process.off(signal, forward);
			const lines = reportFromHandOff(root, handOff);
			fs.rmSync(dir, { recursive: true, force: true });
			if (lines.length > 0) writeFd(1, `${lines.join("\n")}\n`);
			resolve(status);
		};
		child.on("error", (error) => {
			writeFd(2, `pytest-cost: ${command} did not start: ${error.message}\n`);
			settle(127);
		});
		child.on("close", (status) => settle(status ?? 1));
	});
}

module.exports = { main, pluginEnv };

if (require.main === module)
	main(process.argv.slice(2), worktreeRoot()).then(
		(status) => {
			process.exitCode = status;
		},
		(/** @type {unknown} */ e) => {
			writeFd(
				2,
				`pytest-cost: ${e instanceof Error && e.stack ? e.stack : String(e)}\n`,
			);
			process.exitCode = 1;
		},
	);
