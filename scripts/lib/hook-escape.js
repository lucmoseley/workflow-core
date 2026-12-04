const { denyText, ruleOrFallback } = require("./guard-verdict.js");
const { parseCommand, walkCommands } = require("./shell-parse.js");
const {
	isAssignment,
	literal,
	SHELLS,
	settledText,
} = require("./shell-words.js");

const ESCAPE_NAMES = "WFC_ALLOW_BRANCH|WFC_ALLOW_GATE_INPUT_DELETE";

const MENTION_RE = new RegExp(
	`(^|[^A-Za-z0-9_])(${ESCAPE_NAMES})([^A-Za-z0-9_]|$)`,
);
const EVAL_RE = /(^|[^A-Za-z0-9_])eval([^A-Za-z0-9_]|$)/;
const SCRIPT_RUNNER_RE = new RegExp(
	`(^|[^A-Za-z0-9_.-])(${[...SHELLS, "flock", "watch"].join("|")})(\\s|$)`,
);
const QUOTE_MARKS_RE = /\\\n|\$(?=['"])|['"\\]/g;
const ASSIGNS_RE = new RegExp(`^(${ESCAPE_NAMES})\\+?=`);
const NAMES_RE = new RegExp(`^(${ESCAPE_NAMES})(\\+?=|$)`);
const RAW_QUOTE_RE = /(^|[^\\])(\\\\)*['"]/;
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
	const unmarked = command.replace(QUOTE_MARKS_RE, "");
	if (
		!MENTION_RE.test(command) &&
		!MENTION_RE.test(unmarked) &&
		!EVAL_RE.test(unmarked) &&
		!SCRIPT_RUNNER_RE.test(unmarked)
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
	const firstUnbalanced = parsed.segments.findIndex((s) =>
		RAW_QUOTE_RE.test(s),
	);
	/** @param {import("./shell-parse.js").Command} cmd */
	const isJudged = (cmd) =>
		bare ||
		parsed.lifted[cmd.segIdx] === true ||
		firstUnbalanced < 0 ||
		cmd.segIdx < firstUnbalanced;
	/** @type {Echoed | null} */
	let refused = null;
	/** @param {import("./shell-parse.js").Command} cmd @param {string | null} text */
	const isEscapingText = (cmd, text) => {
		if (text !== null) return escapeSetter(text, parsed.spans, ctx) !== null;
		ctx.log(
			"hook-escape: an eval's text, a -c script, or a command name that may be eval, could not be read — whether it sets a WFC_ALLOW_* escape went unjudged",
			cmd.segment,
		);
		return false;
	};
	/** @param {import("./shell-parse.js").Command} cmd @param {import("./shell-parse.js").CommandRun} run */
	const isSettingRun = (cmd, run) => {
		const read = evalText(run.words, cmd, parsed.spans);
		const script = scriptInVariable(run, cmd, parsed.spans);
		return (
			((isJudged(cmd) || run.scriptText !== null) &&
				isEscapeRun(run, (w) => settledWordText(w, cmd, parsed.spans) ?? w)) ||
			(read !== NOT_EVAL && isEscapingText(cmd, read)) ||
			(script !== NOT_IN_VARIABLE && isEscapingText(cmd, script))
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

/**
 * @param {{ words: string[], wrapperWords: string[] }} run
 * @param {(w: string) => string} text
 */
const isEscapeRun = ({ words: run, wrapperWords }, text) =>
	wrapperWords.some((w) => ASSIGNS_RE.test(text(w))) ||
	(run.length > 0 && (leadingSets(run) || exportsEscape(run.map(text))));

/**
 * @param {string} w
 * @param {import("./shell-parse.js").Command} cmd
 * @param {string[]} spans
 * @returns {string | null}
 */
function settledWordText(w, cmd, spans) {
	const { text, known } = literal(w, spans);
	return settledText(cmd.settleWord(w)) ?? (known ? text : null);
}

/** @param {(string | null)[]} texts */
const joinedOrNull = (texts) =>
	texts.some((t) => t === null) ? null : texts.join(" ");

const NOT_EVAL = Symbol("not eval");
const NOT_IN_VARIABLE = Symbol("not in a variable");

/**
 * @param {import("./shell-parse.js").CommandRun} run
 * @param {import("./shell-parse.js").Command} cmd
 * @param {string[]} spans
 * @returns {string | null | typeof NOT_IN_VARIABLE}
 */
function scriptInVariable(run, cmd, spans) {
	const at = run.scriptWords ?? [];
	const words = cmd.words.filter((_, i) => at.includes(i));
	if (words.length === 0 || words.every((w) => literal(w, spans).known))
		return NOT_IN_VARIABLE;
	return joinedOrNull(words.map((w) => settledWordText(w, cmd, spans)));
}

/**
 * @param {string[]} words
 * @param {import("./shell-parse.js").Command} cmd
 * @param {string[]} spans
 * @returns {string | null | typeof NOT_EVAL}
 */
function evalText(words, cmd, spans) {
	const texts = words.map((w) => settledWordText(w, cmd, spans));
	const [head, ...args] = texts;
	if (head === undefined) return NOT_EVAL;
	if (head !== "eval") return head === null ? null : NOT_EVAL;
	if (args[0] === "--") args.shift();
	return joinedOrNull(args);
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
