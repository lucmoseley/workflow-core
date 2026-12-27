#!/usr/bin/env node

const fs = require("node:fs");
const { scriptPath } = require("./lib/script-path.js");
const path = require("node:path");
const { flagValue, parseOrExit } = require("./lib/cli-args");
const { buildStateFile, newBuildState } = require("./lib/build-state.js");
const { writeFileAtomic } = require("./lib/atomic-write.js");
const { caught } = require("./lib/caught.js");
const { dataOrThrow, readText } = require("./lib/file-read.js");
const { now } = require("./lib/check.js");
const { COMPACTIONS_MARKER } = require("./lib/compaction-set.js");
const { parseIssueNumber } = require("./lib/issue-number.js");

const USAGE = `usage: node ${scriptPath("build-state.js")} <n> [--spec <parent>]`;

/** @param {string[]} argv */
function main(argv) {
	const { flags, positionals } = parseOrExit(argv, {
		usage: USAGE,
		flags: { "--spec": "value" },
		min: 1,
		max: 1,
	});
	const issue = parseIssueNumber(positionals[0]);
	const specArg = flagValue(flags, "--spec");
	const spec = specArg === undefined ? null : parseIssueNumber(specArg);
	if (!issue || (specArg !== undefined && !spec)) {
		process.stderr.write(`${USAGE}\n`);
		return 2;
	}
	const file = buildStateFile(issue);
	try {
		const text = dataOrThrow(readText(file));
		if (text !== null) {
			JSON.parse(text);
			process.stdout.write(
				`Resumed ${file}\n${text.trimEnd()}\nA predecessor that stopped at the backstop left its unfinished state in the newest comment on #${issue} carrying a **${COMPACTIONS_MARKER}:** line; read it before resuming.\n`,
			);
			return 0;
		}
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const fresh = `${JSON.stringify(newBuildState(issue, spec, now()), null, "\t")}\n`;
		writeFileAtomic(file, fresh);
		process.stdout.write(`Created ${file}\n${fresh}`);
		return 0;
	} catch (e) {
		process.stderr.write(`${file}: ${caught(e).message}\n`);
		return 1;
	}
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { main };
