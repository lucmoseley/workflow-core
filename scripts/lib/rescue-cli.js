const { parseOrExit } = require("./cli-args");
const { LIST_USAGE, SNAPSHOT_USAGE, STOP_USAGE } = require("./rescue-jobs.js");
const { HAND_OFF_USAGE } = require("./rescue-takeover.js");
const { PROBE_USAGE, TAKEOVER_USAGE } = require("./rescue-probe.js");

/** @typedef {import("./rescue-jobs.js").ParsedArgs} ParsedArgs */

/** @type {Record<string, import("./cli-args").CommandSpec>} */
const SUBCOMMANDS = {
	list: {
		usage: LIST_USAGE,
		flags: { "--from": "value", "--state": "value" },
	},
	snapshot: {
		usage: SNAPSHOT_USAGE,
		flags: { "--from": "value", "--out": "value", "--ids": "value" },
	},
	stop: {
		usage: STOP_USAGE,
		flags: { "--from": "value", "--ids": "value" },
	},
	probe: {
		usage: PROBE_USAGE,
		flags: { "--issue": "value", "--session": "value", "--interval": "value" },
	},
	takeover: {
		usage: TAKEOVER_USAGE,
		flags: {
			"--issue": "value",
			"--session": "value",
			"--interval": "value",
			"--confirm-within": "value",
			"--despite": "value",
			"--reason": "value",
		},
	},
	"hand-off": {
		usage: HAND_OFF_USAGE,
		flags: {
			"--from": "value",
			"--job": "value",
			"--session": "value",
			"--issue": "list",
		},
	},
};

/** @type {import("./cli-args").CliSpec} */
const CLI = {
	usage: Object.values(SUBCOMMANDS)
		.map((c) => c.usage)
		.join("\n"),
	commands: SUBCOMMANDS,
};

/**
 * @param {string[]} argv
 * @returns {ParsedArgs}
 */
function parseArgs(argv) {
	const { command, flags, lists } = parseOrExit(argv, CLI);
	/** @type {ParsedArgs} */
	const out = { _: command ? [command] : [] };
	for (const [flag, value] of Object.entries({ ...flags, ...lists }))
		out[flag.slice(2)] = value;
	return out;
}

const ENTRIES = {
	list: () => require("./rescue-jobs.js").list,
	snapshot: () => require("./rescue-jobs.js").snapshot,
	stop: () => require("./rescue-jobs.js").stop,
	probe: () => require("./rescue-probe.js").probe,
	takeover: () => require("./rescue-takeover.js").takeover,
	"hand-off": () => require("./rescue-takeover.js").handOff,
};

module.exports = { ENTRIES, parseArgs };
