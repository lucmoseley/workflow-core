#!/usr/bin/env node
const { spawn } = require("node:child_process");
const { writeFd } = require("./lib/write-fd.js");
const path = require("node:path");
const {
	exitWith,
	flagValue,
	parseOrExit,
	usageRefusal,
} = require("./lib/cli-args.js");
const { scriptPath } = require("./lib/script-path.js");
const { hostRoot } = require("./lib/host-root.js");
const { caught } = require("./lib/caught.js");
const { pool } = require("./lib/pool.js");
const { render } = require("./lib/status-render.js");
const { loadStatusChecks } = require("./lib/workflow-core-config.js");
const { CHECKS, CORE_ROW_NAMES } = require("./lib/status-core-rows.js");

const CORE_SCRIPTS = __dirname;

// guess, origin untraced, workflow-core#5621
const POOL_WIDTH = 4;

const WRITERS = new Set(["band-drift", "history-trim", "orphaned-edits"]);

const USAGE =
	`usage: node ${scriptPath("status-report.js")} [--only <substring>] [--serial] [--write]\n` +
	`  e.g. \`node ${scriptPath("status-report.js")} --only gates\``;

/** @typedef {import("./lib/status-render.js").Result} Result */
/** @typedef {import("./lib/workflow-core-config.js").StatusCheck} StatusCheck */
/** @typedef {{entry: StatusCheck, dir: string, takesWrite: boolean}} Row */

/** @param {string} msg */
function fail(msg) {
	writeFd(2, `status-report: ${msg}\n`);
}

/**
 * @param {string} root
 * @returns {Row[]}
 */
function buildRows(root) {
	/** @type {Row[]} */
	const rows = CHECKS.map((entry) => ({
		entry,
		dir: CORE_SCRIPTS,
		takesWrite: WRITERS.has(entry[0]),
	}));
	let loaded;
	try {
		loaded = loadStatusChecks({ root, reserved: CORE_ROW_NAMES });
	} catch (err) {
		fail(`${caught(err).message} — no adopter rows run`);
		return rows;
	}
	for (const entry of loaded.statusChecks)
		rows.push({ entry, dir: root, takesWrite: false });
	return rows;
}

/**
 * @param {Row} row
 * @param {boolean} write
 * @returns {Promise<Result>}
 */
function run({ entry, dir, takesWrite }, write) {
	const [name, script, ...args] = entry;
	return new Promise((resolve) => {
		const child = spawn(
			process.execPath,
			[
				path.join(dir, script),
				...args,
				...(write && takesWrite ? ["--write"] : []),
			],
			{
				cwd: hostRoot(),
				env: process.env,
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		let out = "";
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (d) => {
			out += d;
		});
		child.stderr.on("data", (d) => {
			out += d;
		});
		child.on("error", (err) =>
			resolve({
				name,
				code: null,
				signal: null,
				out: `did not run: ${err.message}`,
			}),
		);
		child.on("close", (code, signal) =>
			resolve({ name, code, signal, out: out.trim() }),
		);
	});
}

async function main() {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: { "--only": "value", "--serial": "boolean", "--write": "boolean" },
	});
	const onlyValue = flagValue(flags, "--only") ?? null;
	const write = flags["--write"] === true;
	const rows = buildRows(hostRoot());
	const selected = onlyValue
		? rows.filter(({ entry: [name] }) => name.includes(onlyValue))
		: rows;
	if (selected.length === 0)
		exitWith(
			usageRefusal(USAGE, `no checker matches --only ${String(onlyValue)}`),
		);

	/** @type {Result[]} */
	const results = [];
	if (flags["--serial"] === true) {
		for (const c of selected) results.push(await run(c, write));
	} else {
		results.push(...(await pool(selected, POOL_WIDTH, (c) => run(c, write))));
	}
	writeFd(1, render(results));
}

module.exports = { main };
if (require.main === module)
	main().catch((/** @type {unknown} */ err) => {
		fail(caught(err).message);
		process.exitCode = 1;
	});
