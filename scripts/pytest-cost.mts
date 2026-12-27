#!/usr/bin/env node
// cli-args-exempt: workflow-core#8388
/*
 * Usage, from an adopter's own test script:
 *   node scripts/lib/resolve-core.js scripts/pytest-cost.mts <command> [args...]
 * e.g. `... scripts/pytest-cost.mts python3 -m pytest -q -n 2 tests`.
 *
 * Runs the command, then prints the per-file test-cost report for the files
 * that run timed. Exits as the command did.
 */

import { spawn } from "node:child_process";
import path from "node:path";

import { worktreeRoot } from "./lib/host-root.js";
import { makeHandOff, takeHandOff } from "./lib/pytest-hand-off.mts";
import { reportForRun } from "./lib/run-cost-report.js";
import { scriptPath } from "./lib/script-path.js";
import { childStatus } from "./lib/signal-status.js";
import { killGroup } from "./lib/suite-ceiling.js";
import { writeFd } from "./lib/write-fd.js";

const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

// https://pubs.opengroup.org/onlinepubs/9699919799/utilities/V3_chap02.html#tag_18_08_02
const NOT_STARTED = 127;

function pluginEnv(handOff: string | null): NodeJS.ProcessEnv {
	const env = process.env;
	return {
		...env,
		...(handOff ? { WFC_PYTEST_SCOPE_OUT: handOff } : {}),
		PYTEST_ADDOPTS: [env.PYTEST_ADDOPTS, "-p pytest_pass_plugin"]
			.filter(Boolean)
			.join(" "),
		PYTHONPATH: [import.meta.dirname, env.PYTHONPATH]
			.filter(Boolean)
			.join(path.delimiter),
	};
}

function report(root: string, handOff: string | null): void {
	if (handOff === null) {
		writeFd(
			2,
			"pytest-cost: no temp directory for the timings, so no report\n",
		);
		return;
	}
	const read = takeHandOff(handOff);
	if (read.state === "absent") return;
	if (read.state === "unreadable") {
		writeFd(
			2,
			`pytest-cost: the timings at ${handOff} are unreadable, so no report: ${read.why}\n`,
		);
		return;
	}
	const { fileSeconds, unit } = read.handOff;
	if (fileSeconds === undefined) return;
	const lines = reportForRun(root, fileSeconds, { unit });
	if (lines.length > 0) writeFd(1, `${lines.join("\n")}\n`);
}

function main(argv: string[], root: string): Promise<number> {
	const [command, ...args] = argv;
	if (command === undefined) {
		writeFd(
			2,
			`usage: node ${scriptPath("pytest-cost.mts")} <command> [args...]\n`,
		);
		return Promise.resolve(2);
	}
	const handOff = makeHandOff();
	return new Promise((resolve) => {
		// workflow-core#8388
		const child = spawn(command, args, {
			stdio: "inherit",
			detached: true,
			env: pluginEnv(handOff),
		});
		const forward = (signal: NodeJS.Signals) => {
			const unreached = child.pid ? killGroup(child.pid, signal) : null;
			if (unreached)
				writeFd(
					2,
					`pytest-cost: ${signal} did not reach ${command}: ${unreached}\n`,
				);
		};
		for (const signal of FORWARDED) process.on(signal, forward);
		const settle = (status: number) => {
			for (const signal of FORWARDED) process.off(signal, forward);
			report(root, handOff);
			resolve(status);
		};
		child.on("error", (error) => {
			writeFd(2, `pytest-cost: ${command} did not start: ${error.message}\n`);
			settle(NOT_STARTED);
		});
		child.on("close", (code, signal) => settle(childStatus(code, signal, 1)));
	});
}

if (import.meta.main)
	main(process.argv.slice(2), worktreeRoot()).then(
		(status) => {
			process.exitCode = status;
		},
		(e: unknown) => {
			writeFd(
				2,
				`pytest-cost: ${e instanceof Error && e.stack ? e.stack : String(e)}\n`,
			);
			process.exitCode = 1;
		},
	);
