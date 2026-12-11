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
 * @param {WalkPorts & PathPorts & RulePorts} ctx
 * @returns {Decision | null | undefined}
 */
function walkVerdict(parsed, judge, ctx) {
	try {
		const refused = walkCommands(parsed, judge, ctx);
		return refused === null ? undefined : fallbackDeny(ctx, refused);
	} catch (e) {
		if (!(e instanceof Stop)) throw e;
		return e.decision;
	}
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

/** @type {Record<import("./shell-parse.js").FallbackPath, string>} */
const FALLBACK_READS = {
	"line-split": "it reads a multi-line command one line at a time",
	"script-join":
		"it rejoins a shell script that spans lines, given by -c or a here-string",
	"nested-backtick": "it reads a backtick inside a backtick",
};

const FALLBACK_LEAD =
	"The parser could read this part only by guessing, where ";

/**
 * @param {string} text
 * @returns {import("./shell-parse.js").FallbackPath | null}
 */
function fallbackPathOf(text) {
	if (!text.startsWith(FALLBACK_LEAD)) return null;
	const rest = text.slice(FALLBACK_LEAD.length);
	const found = Object.entries(FALLBACK_READS).find(([, how]) =>
		rest.startsWith(`${how} (rule:parse-fallback)`),
	);
	return found
		? /** @type {import("./shell-parse.js").FallbackPath} */ (found[0])
		: null;
}

/**
 * @param {PathPorts & RulePorts} ctx
 * @param {Echoed & { fallback: import("./shell-parse.js").FallbackPath }} refused
 * @returns {{ deny: string }}
 */
function fallbackDeny(ctx, refused) {
	const rule = ruleOrFallback(
		ctx,
		"parse-fallback",
		"A guard refuses a command it could read only through a fallback that guesses",
	);
	const how = FALLBACK_READS[refused.fallback];
	return {
		deny: denyText(
			ctx,
			refused,
			`${FALLBACK_LEAD}${how} (rule:parse-fallback): @CMD@\n\n${rule}`,
		),
	};
}

module.exports = {
	deny,
	denyText,
	fallbackDeny,
	fallbackPathOf,
	open,
	ruleOrFallback,
	shown,
	spliceCmd,
	walkVerdict,
};
