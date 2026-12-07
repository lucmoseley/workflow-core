const {
	denyText,
	fallbackDeny,
	ruleOrFallback,
} = require("./guard-verdict.js");
const { noop } = require("./noop.js");
const {
	asWritten,
	parseCommand,
	runScripts,
	settledWordText,
	walkCommands,
} = require("./shell-parse.js");
const { escapeRe } = require("./regex-group.mts");
const { isAssignment, SHELLS, WRAPPERS } = require("./shell-words.js");

const ESCAPE_NAMES = "WFC_ALLOW_BRANCH|WFC_ALLOW_GATE_INPUT_DELETE";

const MENTION_RE = new RegExp(
	`(^|[^A-Za-z0-9_])(${ESCAPE_NAMES})([^A-Za-z0-9_]|$)`,
);
const EVAL_RE = /(^|[^A-Za-z0-9_])eval([^A-Za-z0-9_]|$)/;
const SCRIPT_WRAPPERS = [...WRAPPERS]
	.filter(([, grammar]) => "command" in grammar)
	.map(([name]) => name);
const SCRIPT_RUNNER_RE = new RegExp(
	`(^|[^A-Za-z0-9_.-])(${[...SHELLS, ...SCRIPT_WRAPPERS].map(escapeRe).join("|")})(?![A-Za-z0-9_.-])`,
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
		isNamed(text) || EVAL_RE.test(unmarked) || SCRIPT_RUNNER_RE.test(unmarked)
	);
}

/**
 * @param {string} command
 * @param {HookEscapeContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(command, ctx) {
	if (!isTrigger(command)) return null;
	const refused = escapeSetter(command, [], ctx);
	if (refused === null) return null;
	return "fell" in refused
		? fallbackDeny(ctx, refused.fell)
		: { deny: refusalText(refused.setter, ctx) };
}

/**
 * #6785
 * @param {string} command
 * @param {string[]} spans
 * @param {HookEscapeContext} ctx
 * @returns {Refusal | null}
 */
function escapeSetter(command, spans, ctx) {
	const bare = MENTION_RE.test(unquotedText(command));
	const parsed = parseCommand(command, spans);
	const firstUnbalanced = parsed.segments.findIndex(
		(s, i) => parsed.fallbacks[i] === "line-split" && RAW_QUOTE_RE.test(s),
	);
	/** @param {import("./shell-parse.js").Command} cmd */
	const isJudged = (cmd) =>
		bare ||
		parsed.lifted[cmd.segIdx] === true ||
		firstUnbalanced < 0 ||
		cmd.segIdx < firstUnbalanced;
	/** @type {Refusal | null} */
	let refused = null;
	/** @type {Refusal | null} */
	let inner = null;
	/**
	 * @param {Command} cmd
	 * @param {import("./shell-parse.js").CommandRun} run
	 */
	const isEscapingScript = (cmd, run) => {
		const scripts = runScripts(run, cmd);
		const unread = scripts.some((script) => script.unread);
		if (unread)
			ctx.log(
				"hook-escape: a script's text, or a command name that may be eval, could not be read in full — whether its unread part sets a WFC_ALLOW_* escape went unjudged",
				asWritten(cmd.segment, parsed.spans).trim(),
			);
		const log = unread ? noop : ctx.log;
		return scripts.some(({ text, callerScope, fallback }) => {
			if (text === null) return false;
			inner = escapeSetter(text, parsed.spans, {
				...ctx,
				callerScope,
				fallback,
				log,
			});
			return inner !== null;
		});
	};
	/** @param {import("./shell-parse.js").Command} cmd @param {import("./shell-parse.js").CommandRun} run */
	const isSettingRun = (cmd, run) =>
		((isJudged(cmd) || run.scriptText !== null) &&
			isEscapeRun(
				run,
				(w) => settledWordText(w, parsed.spans, cmd.settleWord) ?? w,
			)) ||
		isEscapingScript(cmd, run);
	/** @param {Command} cmd @returns {Refusal | null} */
	const settingVerdict = (cmd) => {
		inner = null;
		const sets =
			(isJudged(cmd) && cmd.leading.some((w) => ASSIGNS_RE.test(w))) ||
			cmd.runs().some((run) => isSettingRun(cmd, run));
		if (!sets) return null;
		return inner !== null && "fell" in inner ? inner : { setter: cmd };
	};
	/** @type {WeakMap<Command, Refusal | null>} */
	const verdicts = new WeakMap();
	/** @param {Command} cmd */
	const verdictOf = (cmd) => {
		if (!verdicts.has(cmd)) verdicts.set(cmd, settingVerdict(cmd));
		return verdicts.get(cmd) ?? null;
	};
	/** @param {Command} cmd */
	const isNamedTrigger = (cmd) => {
		const named = isNamed(asWritten(cmd.segment, cmd.spans));
		return (
			(named && isJudged(cmd)) ||
			cmd
				.runs()
				.some(
					(run) =>
						runScripts(run, cmd).length > 0 ||
						(named && run.scriptText !== null),
				)
		);
	};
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
 */
const isEscapeRun = ({ words: run, wrapperWords }, text) =>
	wrapperWords.some((w) => ASSIGNS_RE.test(text(w))) ||
	(run.length > 0 && (leadingSets(run) || exportsEscape(run.map(text))));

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
