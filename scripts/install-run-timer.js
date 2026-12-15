#!/usr/bin/env node
// #5857, #8142
const fs = require("node:fs");
const path = require("node:path");
const { parseOrCode, printExit, usageRefusal } = require("./lib/cli-args.js");
const { configDir } = require("./lib/config-dir.js");
const { hostRoot, sessionTree } = require("./lib/host-root.js");
const { relativeUnder } = require("./lib/is-under.mts");
const { runCommand } = require("./lib/run-command.js");
const { scriptPath } = require("./lib/script-path.js");
const { systemctl } = require("./lib/systemd-bins.js");
const {
	buildEnvironmentLine,
	enableUserUnits,
	unquotableFault,
	writeUserUnits,
} = require("./lib/systemd-user-units.js");
const { writeFd } = require("./lib/write-fd.js");

/** @type {Record<string, string>} */
const RUNS = {
	"stale-ticket-run": "stale-ticket-run.js",
	"none-reread": "reread-none-rulings.mts",
};
const USAGE = `usage: node ${scriptPath("install-run-timer.js")} <${Object.keys(RUNS).join("|")}>`;
// #4342 guess
const NICE = 10;

/** @param {string} run */
function runScript(run) {
	const own = path.join(__dirname, run);
	const tree = sessionTree({ cwd: __dirname });
	const rel = tree === null ? null : relativeUnder(tree, __dirname);
	if (!rel) return own;
	const checkout = path.join(hostRoot(), rel, run);
	return fs.existsSync(checkout) ? checkout : own;
}

/**
 * @param {string} template
 * @param {{script: string, root: string}} at
 */
function buildServiceText(template, { script, root }) {
	const environment = [
		buildEnvironmentLine("PATH", process.env.PATH ?? ""),
		buildEnvironmentLine("CLAUDE_CONFIG_DIR", configDir()),
	].join("\n");
	return template
		.replace("@ENVIRONMENT@", () => environment)
		.replace("@NICE@", String(NICE))
		.replace("@ROOT@", () => root)
		.replace("@SCRIPT@", () => script);
}

/** @param {string} unit @param {string} run */
function install(unit, run) {
	const service = `${unit}.service`;
	const timer = `${unit}.timer`;
	const script = runScript(run);
	const root = path.dirname(path.dirname(script));
	const fault = unquotableFault([script, root]);
	if (fault !== null) {
		writeFd(2, `${fault}\n`);
		return 2;
	}
	const readTemplate = (/** @type {string} */ name) =>
		fs.readFileSync(path.join(__dirname, `${name}.template`), "utf8");
	const dir = writeUserUnits({
		[service]: buildServiceText(readTemplate(service), { script, root }),
		[timer]: readTemplate(timer),
	});
	const enables = enableUserUnits([{ unit: timer, now: true }]);
	const enabled = runCommand(systemctl(), ["--user", "is-enabled", timer]);
	writeFd(
		1,
		`${path.join(dir, timer)}\n${timer} is-enabled: ${enabled.out}\nruns: ${script}\n`,
	);
	const errors = [...enables, enabled].flatMap((r) => r.error ?? []);
	for (const error of errors) writeFd(2, `${error}\n`);
	return errors.length === 0 && enabled.out === "enabled" ? 0 : 1;
}

function main(argv = process.argv.slice(2)) {
	const parsed = parseOrCode(argv, {
		usage: USAGE,
		flags: {},
		min: 1,
		max: 1,
	});
	if (typeof parsed === "number") {
		process.exitCode = parsed;
		return;
	}
	const unit = parsed.positionals[0] ?? "";
	const run = RUNS[unit];
	if (run === undefined) {
		process.exitCode = printExit(
			usageRefusal(USAGE, `'${unit}' is no timer this installs.`),
		);
		return;
	}
	process.exitCode = install(unit, run);
}

module.exports = { main };

if (require.main === module) main();
