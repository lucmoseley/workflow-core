#!/usr/bin/env node
const { writeFd } = require("./lib/write-fd.js");
const { parseOrCode } = require("./lib/cli-args");
const { worktreeRoot } = require("./lib/host-root.js");
const {
	readStepsOwed,
	clearStepOwed,
	declineStepOwed,
} = require("./lib/steps-owed.js");
const { caught } = require("./lib/caught.js");

const DECLINE_USAGE =
	'usage: steps-owed.js decline <tag> "<text>" [--revisit <figure> --over <number> --source <ruling>]';
const USAGE = `usage: steps-owed.js list | clear <tag> <act|choice|notice> "<text>" | ${DECLINE_USAGE.slice("usage: steps-owed.js ".length)}`;

/** @type {import("./lib/cli-args").CliSpec} */
const CLI = {
	usage: USAGE,
	commands: {
		list: { usage: "usage: steps-owed.js list" },
		clear: {
			usage: 'usage: steps-owed.js clear <tag> <act|choice|notice> "<text>"',
			min: 3,
		},
		decline: {
			usage: DECLINE_USAGE,
			min: 2,
			flags: { "--revisit": "value", "--over": "value", "--source": "value" },
		},
	},
};

/** @param {string[]} argv */
function main(argv) {
	const parsed = parseOrCode(argv, CLI);
	if (typeof parsed === "number") return parsed;
	const { command: cmd, positionals: rest } = parsed;
	const root = worktreeRoot();

	if (cmd === "list") {
		writeFd(1, `${JSON.stringify(readStepsOwed(root), null, "\t")}\n`);
		return 0;
	}

	if (cmd === "clear") return runClear(root, rest);
	if (cmd === "decline") return runDecline(root, rest, parsed.flags);

	throw new Error(`parse let through an unhandled command: ${cmd}`);
}

/**
 * @param {string} root
 * @param {string[]} rest
 * @returns {number}
 */
function runClear(root, rest) {
	const [tag, type, text] = rest;
	if (tag === undefined || type === undefined || text === undefined)
		throw new Error("parse passed clear too few arguments despite min: 3");
	try {
		const ok = clearStepOwed(root, { tag, type, text });
		writeFd(1, ok ? `cleared ${tag} [${type}]\n` : "no matching entry\n");
		return ok ? 0 : 1;
	} catch (err) {
		writeFd(2, `steps-owed: ${caught(err).message}\n`);
		return 2;
	}
}

/**
 * @param {Record<string, string | true>} flags
 * @returns {import("./lib/steps-owed.js").Revisit | undefined}
 */
function readRevisitFlags(flags) {
	const given = ["--revisit", "--over", "--source"].filter((f) => f in flags);
	if (given.length === 0) return;
	if (given.length < 3)
		throw new Error("--revisit, --over and --source go together, all three");
	const over = String(flags["--over"]);
	return {
		figure: String(flags["--revisit"]),
		over: /^-?\d+(\.\d+)?$/.test(over) ? Number(over) : Number.NaN,
		source: String(flags["--source"]),
	};
}

/**
 * @param {string} root
 * @param {string[]} rest
 * @param {Record<string, string | true>} flags
 * @returns {number}
 */
function runDecline(root, rest, flags) {
	const [tag, text] = rest;
	if (tag === undefined || text === undefined)
		throw new Error("parse passed decline too few arguments despite min: 2");
	try {
		const ok = declineStepOwed(root, {
			tag,
			text,
			revisit: readRevisitFlags(flags),
		});
		writeFd(1, ok ? `declined ${tag} [choice]\n` : "no matching entry\n");
		return ok ? 0 : 1;
	} catch (err) {
		writeFd(2, `steps-owed: ${caught(err).message}\n`);
		return 2;
	}
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
