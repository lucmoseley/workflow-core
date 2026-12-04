const { denyText, ruleOrFallback } = require("./guard-verdict.js");
const { parseCommand, walkCommands } = require("./shell-parse.js");
const { isAssignment, literal, settledText } = require("./shell-words.js");

const ESCAPE_NAMES = "WFC_ALLOW_BRANCH|WFC_ALLOW_GATE_INPUT_DELETE";

const MENTION_RE = new RegExp(
	`(^|[^A-Za-z0-9_])(${ESCAPE_NAMES})([^A-Za-z0-9_]|$)`,
);
const EVAL_RE = /(^|[^A-Za-z0-9_])eval([^A-Za-z0-9_]|$)/;
const QUOTE_MARKS_RE = /\\\n|\$(?=['"])|['"\\]/g;
const ASSIGNS_RE = new RegExp(`^(${ESCAPE_NAMES})\\+?=`);
const NAMES_RE = new RegExp(`^(${ESCAPE_NAMES})(\\+?=|$)`);
const QUOTED_OR_ESCAPED_RE =
	/\$\$|\$'(?:\\[\s\S]?|[^'\\])*'?|'[^']*'?|"(?:\\[\s\S]?|[^"\\])*"?|\\[\s\S]?/g;
const EXPORTERS = ["export", "declare", "typeset"];

const FRAMING = "This command sets a git-hook escape: @CMD@";

/**
 * @typedef {import("./guard-verdict.js").Echoed} Echoed
 * @typedef {import("./kit-context.js").KitContext} HookEscapeContext
 */

/**
 * @param {string} command
 * @param {HookEscapeContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(command, ctx) {
	if (
		!MENTION_RE.test(command) &&
		!EVAL_RE.test(command.replace(QUOTE_MARKS_RE, ""))
	)
		return null;
	const refused = escapeSetter(command, [], ctx);
	return refused === null ? null : { deny: refusalText(refused, ctx) };
}

/**
 * #6785
 * @param {string} command
 * @param {string[]} spans
 * @param {HookEscapeContext} ctx
 * @returns {Echoed | null}
 */
function escapeSetter(command, spans, ctx) {
	const bare = MENTION_RE.test(unquotedText(command));
	const parsed = parseCommand(command, spans);
	/** @param {import("./shell-parse.js").Command} cmd */
	const isJudged = (cmd) => bare || parsed.lifted[cmd.segIdx] === true;
	/** @type {Echoed | null} */
	let refused = null;
	/** @param {import("./shell-parse.js").Command} cmd @param {string | null} text */
	const isEscapingEval = (cmd, text) => {
		if (text !== null) return escapeSetter(text, parsed.spans, ctx) !== null;
		ctx.log(
			"hook-escape: an eval's text, or a command name that may be eval, could not be read — whether it sets a WFC_ALLOW_* escape went unjudged",
			cmd.segment,
		);
		return false;
	};
	/** @param {import("./shell-parse.js").Command} cmd @param {import("./shell-parse.js").CommandRun} run */
	const isSettingRun = (cmd, run) => {
		const read = evalText(run.words, cmd, parsed.spans);
		return (
			((isJudged(cmd) || run.scriptText !== null) && isEscapeRun(run)) ||
			(read !== NOT_EVAL && isEscapingEval(cmd, read))
		);
	};
	walkCommands(
		parsed,
		(cmd) => {
			if (
				refused === null &&
				((isJudged(cmd) && cmd.leading.some((w) => ASSIGNS_RE.test(w))) ||
					cmd.runs().some((run) => isSettingRun(cmd, run)))
			)
				refused = cmd;
		},
		ctx,
	);
	return refused;
}

/** @param {string} s */
function unquotedText(s) {
	return s.replace(QUOTED_OR_ESCAPED_RE, " ");
}

/** @param {{ words: string[], wrapperWords: string[] }} run */
const isEscapeRun = ({ words: run, wrapperWords }) =>
	wrapperWords.some((w) => ASSIGNS_RE.test(w)) ||
	(run.length > 0 && (leadingSets(run) || exportsEscape(run)));

const NOT_EVAL = Symbol("not eval");

/**
 * @param {string[]} words
 * @param {import("./shell-parse.js").Command} cmd
 * @param {string[]} spans
 * @returns {string | null | typeof NOT_EVAL}
 */
function evalText(words, cmd, spans) {
	const texts = words.map((w) => {
		const { text, known } = literal(w, spans);
		return settledText(cmd.settleWord(w)) ?? (known ? text : null);
	});
	const [head, ...args] = texts;
	if (head === undefined) return NOT_EVAL;
	if (head !== "eval") return head === null ? null : NOT_EVAL;
	if (args[0] === "--") args.shift();
	return args.some((t) => t === null) ? null : args.join(" ");
}

/** @param {string[]} words */
function leadingSets(words) {
	for (const w of words) {
		if (!isAssignment(w)) return false;
		if (ASSIGNS_RE.test(w)) return true;
	}
	return false;
}

/** @param {string[]} run */
function exportsEscape(run) {
	const head = run[0] ?? "";
	const cmd = head.slice(head.lastIndexOf("/") + 1);
	if (!EXPORTERS.includes(cmd)) return false;
	let exporting = cmd === "export";
	for (const w of run.slice(1))
		if (w.startsWith("-")) exporting = flagExports(w, exporting);
		else if (exporting && NAMES_RE.test(w)) return true;
	return false;
}

/**
 * @param {string} w
 * @param {boolean} exporting
 */
const flagExports = (w, exporting) =>
	w.includes("x") || (exporting && !w.includes("n"));

/**
 * @param {Echoed} echoed
 * @param {HookEscapeContext} ctx
 */
function refusalText(echoed, ctx) {
	const rule = ruleOrFallback(
		ctx,
		"hook-escape",
		"A git-hook WFC_ALLOW_* escape is the founder's to set, never an agent's (#916)",
	);
	return denyText(ctx, echoed, `${FRAMING}\n\n${rule}`);
}

module.exports = { field: "command", noun: "command", decide };
