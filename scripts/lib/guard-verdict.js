const { unmask, walkCommands } = require("./shell-parse.js");

/**
 * @typedef {import("./guard-entry.js").Decision} Decision
 * @typedef {import("./shell-parse.js").Command} Command
 * @typedef {Pick<Command, "segment" | "spans">} Echoed
 * @typedef {import("./shell-parse.js").Parsed} Parsed
 * @typedef {import("./shell-parse.js").WalkPorts} WalkPorts
 * @typedef {{ corePaths: (text: string) => string }} PathPorts
 * @typedef {{
 *   ruleText: (id: string) => string,
 *   docPath: (name: string) => string,
 * }} RulePorts
 */

class Stop {
	/** @param {Decision | null} decision */
	constructor(decision) {
		this.decision = decision;
	}
}

/**
 * @param {Parsed} parsed
 * @param {(cmd: Command) => void} judge
 * @param {WalkPorts} ctx
 * @returns {Decision | null | undefined}
 */
function walkVerdict(parsed, judge, ctx) {
	/** @type {Decision | null | undefined} */
	let stopped;
	try {
		walkCommands(parsed, judge, ctx);
	} catch (e) {
		if (!(e instanceof Stop)) throw e;
		stopped = e.decision;
	}
	return stopped;
}

/** @param {Echoed} echoed */
const shown = ({ segment, spans }) => unmask(segment, spans);

/**
 * @param {Echoed} echoed
 * @param {string} text
 */
const spliceCmd = (echoed, text) => text.split("@CMD@").join(shown(echoed));

/**
 * @param {PathPorts} ctx
 * @param {Echoed} echoed
 * @param {string} reason
 * @param {string} [verbatim]
 */
const denyText = (ctx, echoed, reason, verbatim = "") =>
	ctx
		.corePaths(reason)
		.replace(/@CMD@|@VERBATIM@/g, (marker) =>
			marker === "@CMD@" ? shown(echoed) : verbatim,
		);

/**
 * @param {PathPorts} ctx
 * @param {Echoed} echoed
 * @param {string} reason
 * @param {string} [verbatim]
 * @returns {never}
 */
function deny(ctx, echoed, reason, verbatim) {
	throw new Stop({ deny: denyText(ctx, echoed, reason, verbatim) });
}

/**
 * @param {{ log: (what: string) => void }} ctx
 * @param {string} what
 * @returns {never}
 */
function open(ctx, what) {
	ctx.log(what);
	throw new Stop(null);
}

/**
 * @param {RulePorts} ctx
 * @param {string} id
 * @param {string} lead
 * @param {() => void} [onFault]
 */
function ruleOrFallback(ctx, id, lead, onFault) {
	try {
		return ctx.ruleText(id);
	} catch {
		onFault?.();
		return `${lead}; the rule could not be read from ${ctx.docPath(`agents/rules/${id}.txt`)}. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.`;
	}
}

module.exports = {
	deny,
	denyText,
	open,
	ruleOrFallback,
	shown,
	spliceCmd,
	walkVerdict,
};
