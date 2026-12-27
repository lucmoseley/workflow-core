const {
	denyText,
	fallbackDeny,
	ruleOrFallback,
} = require("./guard-verdict.js");
const { perCommand } = require("./per-command.mts");
const {
	asWritten,
	parseCommand,
	settledWordText,
	walkCommands,
} = require("./shell-parse.js");
const { escapeRe } = require("./regex-group.mts");
const {
	isAssignment,
	SHELLS,
	UNKNOWN_IN_SCRIPT,
	WRAPPERS,
} = require("./shell-words.js");

const ESCAPES = [
	"WFC_ALLOW_BRANCH",
	"WFC_ALLOW_GATE_INPUT_DELETE",
	"WFC_RULING_EDIT",
];
const ESCAPE_NAMES = ESCAPES.map(escapeRe).join("|");

const MENTION_RE = new RegExp(
	`(^|[^A-Za-z0-9_])(${ESCAPE_NAMES})([^A-Za-z0-9_]|$)`,
);
const SAME_SHELL_RUNNER_RE =
	/(^|[^A-Za-z0-9_])(eval|mapfile|readarray|trap|source)([^A-Za-z0-9_]|$)|(^|[\s;&|(){}])\.(?=\s)/;
const SCRIPT_WRAPPERS = [...WRAPPERS]
	.filter(([, grammar]) => "command" in grammar)
	.map(([name]) => name);
const SCRIPT_RUNNER_RE = new RegExp(
	`(^|[^A-Za-z0-9_.-])(${[...SHELLS, ...SCRIPT_WRAPPERS].map(escapeRe).join("|")})(?![A-Za-z0-9_.-])`,
);
const QUOTE_MARKS_RE = /\\\n|\$(?=['"])|['"\\]/g;
const OUTER_UNKNOWN = escapeRe(UNKNOWN_IN_SCRIPT);
const NAME_PART_RE = new RegExp(
	`^(?:[A-Za-z_]|${OUTER_UNKNOWN})(?:[A-Za-z0-9_]|${OUTER_UNKNOWN})*`,
);
const ASSIGN_TAIL_RE = /^\+?=/;
const EXPORT_TAIL_RE = /^(\+?=|$)/;
const RAW_QUOTE_RE = /(^|[^\\])(\\\\)*['"]/;
const QUOTED_OR_ESCAPED_RE =
	/\$\$|\$'(?:\\[\s\S]?|[^'\\])*'?|'[^']*'?|"(?:\\[\s\S]?|[^"\\])*"?|\\[\s\S]?/g;
const EXPORTERS = ["export", "declare", "typeset"];

const FRAMING = "This command sets a git-hook escape: @CMD@";

/**
 * @typedef {import("./guard-verdict.js").Echoed} Echoed
 * @typedef {import("./shell-parse.js").Command} Command
 * @typedef {import("./kit-context.js").KitContext} HookEscapeContext
 * @typedef {{ setter: Echoed } | import("./shell-parse.js").Fell} Refusal
 */

/** @param {string} text */
const isNamed = (text) =>
	MENTION_RE.test(text) || MENTION_RE.test(text.replace(QUOTE_MARKS_RE, ""));

/** @param {string} text */
function isTrigger(text) {
	const unmarked = text.replace(QUOTE_MARKS_RE, "");
	return (
		isNamed(text) ||
		SAME_SHELL_RUNNER_RE.test(unmarked) ||
		SCRIPT_RUNNER_RE.test(unmarked)
	);
}

/**
 * @param {string} command
 * @param {HookEscapeContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(command, ctx) {
	if (!isTrigger(command)) return null;
	const refused = escapeSetter(command, ctx);
	if (refused === null) return null;
	return "fell" in refused
		? fallbackDeny(ctx, refused.fell)
		: { deny: refusalText(refused.setter, ctx) };
}

/**
 * workflow-core#6785
 * @param {string} command
 * @param {HookEscapeContext} ctx
 * @returns {Refusal | null}
 */
function escapeSetter(command, ctx) {
	const bare = MENTION_RE.test(unquotedText(command));
	const parsed = parseCommand(command, ctx.vars);
	const firstUnbalanced = parsed.segments.findIndex(
		(s, i) => parsed.fallbacks[i] === "line-split" && RAW_QUOTE_RE.test(s),
	);
	/** @param {Command} cmd */
	const isJudged = (cmd) =>
		bare ||
		cmd.nest !== null ||
		parsed.lifted[cmd.segIdx] === true ||
		firstUnbalanced < 0 ||
		cmd.segIdx < firstUnbalanced;
	/** @type {Refusal | null} */
	let refused = null;
	/** @param {Command} cmd @param {import("./shell-parse.js").CommandRun} run */
	const isSettingRun = (cmd, run) =>
		(isJudged(cmd) || run.launched !== null) &&
		isEscapeRun(
			run,
			(w) => settledWordText(w, cmd.spans, cmd.settleWord) ?? w,
			cmd.keyword,
		);
	/** @param {Command} cmd @returns {Refusal | null} */
	const settingVerdict = (cmd) => {
		const sets =
			(isJudged(cmd) &&
				cmd.leading.some((w) => namesEscape(w, ASSIGN_TAIL_RE))) ||
			cmd.runs().some((run) => isSettingRun(cmd, run));
		return sets ? { setter: cmd.nest?.outer ?? cmd } : null;
	};
	const verdictOf = perCommand(settingVerdict);
	/** @param {Command} cmd */
	const isNamedTrigger = (cmd) =>
		isNamed(asWritten(cmd.segment, cmd.spans)) &&
		(isJudged(cmd) || cmd.runs().some((run) => run.launched !== null));
	const fell = walkCommands(
		parsed,
		(cmd) => {
			refused ??= verdictOf(cmd);
		},
		{
			...ctx,
			everyPass: {
				onSpent: () =>
					ctx.log(
						"hook-escape: a loop or function body ran past the replay budget — its later passes went unjudged",
						command,
					),
			},
			descend: {
				onUnread: (cmd) =>
					ctx.log(
						"hook-escape: a script's text, an alias body, a command name that may be eval, or the state a trap action runs in could not be read in full — whether its unread part sets a git-hook escape went unjudged",
						asWritten(cmd.segment, cmd.spans).trim(),
					),
			},
			judged: (cmd) => isNamedTrigger(cmd) || verdictOf(cmd) !== null,
		},
	);
	return fell === null ? refused : { fell };
}

/** @param {string} s */
function unquotedText(s) {
	return s.replace(QUOTED_OR_ESCAPED_RE, " ");
}

/**
 * @param {{ words: string[], wrapperWords: string[] }} run
 * @param {(w: string) => string} text
 * @param {boolean} keyword
 */
const isEscapeRun = ({ words: run, wrapperWords }, text, keyword) =>
	wrapperWords.some((w) => namesEscape(text(w), ASSIGN_TAIL_RE)) ||
	(run.length > 0 &&
		(assignedSets(run, keyword) || exportsEscape(run.map(text))));

/**
 * workflow-core#7357
 * @param {string[]} words @param {boolean} keyword
 */
function assignedSets(words, keyword) {
	let sets = false;
	let commanded = false;
	for (const w of words) {
		const name = namePart(w, ASSIGN_TAIL_RE);
		if (!isAssignment(w) && !name?.includes(UNKNOWN_IN_SCRIPT)) {
			if (!keyword) return sets;
			commanded = true;
		} else if (name !== null && mayBeEscape(name)) sets = true;
	}
	return sets && commanded;
}

/**
 * @param {string} word @param {RegExp} after
 * @returns {string | null}
 */
function namePart(word, after) {
	const name = NAME_PART_RE.exec(word)?.[0];
	if (name === undefined) return null;
	const opensUnknown =
		name.endsWith(UNKNOWN_IN_SCRIPT) &&
		name.replaceAll(UNKNOWN_IN_SCRIPT, "") !== "";
	return opensUnknown || after.test(word.slice(name.length)) ? name : null;
}

/** @param {string} word @param {RegExp} after */
function namesEscape(word, after) {
	const name = namePart(word, after);
	return name !== null && mayBeEscape(name);
}

/** workflow-core#7531 @param {string} name */
function mayBeEscape(name) {
	const pieces = name.split(UNKNOWN_IN_SCRIPT).map(escapeRe);
	const shape = new RegExp(`^${pieces.join(".*")}$`);
	return ESCAPES.some((n) => shape.test(n));
}

/** @param {string[]} run */
function exportsEscape(run) {
	const head = run[0] ?? "";
	const cmd = head.slice(head.lastIndexOf("/") + 1);
	if (!EXPORTERS.includes(cmd)) return false;
	let exporting = cmd === "export";
	for (const w of run.slice(1))
		if (w.startsWith("-")) exporting = flagExports(w, exporting);
		else if (exporting && namesEscape(w, EXPORT_TAIL_RE)) return true;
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
		"A git-hook escape, WFC_ALLOW_* or WFC_RULING_EDIT, is the founder's to set, never an agent's (workflow-core#916)", // ruling:R7738-277
	);
	return denyText(ctx, echoed, `${FRAMING}\n\n${rule}`);
}

module.exports = { field: "command", noun: "command", decide };
