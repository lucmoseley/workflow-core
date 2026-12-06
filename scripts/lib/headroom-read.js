const { fallbackDeny } = require("./guard-verdict.js");
const { parseCommand, walkCommands } = require("./shell-parse.js");

const NO_READING = new Set(["--help", "-V", "--version"]);

/** @param {string[]} words */
function isMemoryRead(words) {
	const [head, ...args] = words;
	if (head === "free") return !args.some((a) => NO_READING.has(a));
	return words.some((w) => w.endsWith("/proc/meminfo"));
}

/**
 * @param {string} command
 * @param {import("./kit-context.js").KitContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(command, ctx) {
	let reads = false;
	const refused = walkCommands(
		parseCommand(command),
		(cmd) => {
			if (isMemoryRead(cmd.words)) reads = true;
		},
		{ ...ctx, judged: (cmd) => isMemoryRead(cmd.words) },
	);
	if (refused !== null) return fallbackDeny(ctx, refused);
	return reads ? { injectRules: ["headroom-reap"] } : null;
}

module.exports = { field: "command", noun: "command", decide };
