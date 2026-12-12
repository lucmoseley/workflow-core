const { posix } = require("node:path");
const { entryAt, lastEntry } = require("./list-entry.mts");
const {
	QUOTED,
	SENTINEL_BYTE,
	buildSpanWord,
	hasExpansion,
	isBareSpan,
	BARE_BODY,
	backtickEscapes,
	DOUBLE_ESCAPES,
	parseEscapeRuns,
	unescapeAmong,
	isProcessSubstitution,
	isExtglobGroup,
	EXTGLOB_SIGILS,
	isEscapeSpan,
	heldSpan,
	expansionOpenLength,
	EXPANSION_PAIRS,
	scanSentinels,
	decodeDollarQuote,
	literal,
	decodedWords,
	hasBraceExpansion,
	fansOut,
	isVanishable,
	UNKNOWN_IN_SCRIPT,
	typedWord,
	commandName,
	stepGitOptions,
	isGlobPattern,
	isAssignment,
	WRAPPERS,
	afterSlash,
	scanWrapperFlag,
	splitEnvString,
	gitRunWords,
	dispatchingGhCall,
	ghCall,
	runText,
	nodeScriptArgs,
	shellStringAt,
	isShellStringAwaited,
	isLastpipeMaybeFlagged,
	allexportFlagged,
	keywordFlagged,
	UNREAD_EXPANSION,
	SHELLS,
	programSource,
	STDIN_PATHS,
	SCOPE_MARK,
	OP_MARK,
	CHILD_SHELL_MARK,
	WORD_BREAK,
	settledText,
	holdRedirectOps,
	releaseRedirectOps,
	parseArithmeticCommand,
	beforeFirst,
	nestRun,
	NO_RUN_ENV,
	clearsName,
	PARALLEL_NAMES,
	REDIRECT_OPERATORS,
	REDIRECT_OPERATOR_KINDS,
	REDIRECT_FD,
	redirectOperatorAt,
	redirectStartIn,
	operatorAt,
	findStartRange,
	SPACE,
	WORD_START_AFTER,
} = require("./shell-words.js");
const {
	NAME,
	NAME_CHAR,
	NAME_PREFIX,
	isName,
	parseAssignment,
} = require("./assignment-word.js");
const { expandTildeWord } = require("./home-path.js");
const { decodeAnsiC } = require("./ansi-c.js");
const { memoScriptParse } = require("./script-parse-memo.mts");
const {
	dirsAfter,
	isSureStep,
	moveDir,
	openChainScope,
	settleDirs,
	startDirs,
	stepDirs,
	widenDirs,
} = require("./shell-dirs.js");
const { dollarBrace, shellQuoteAlways } = require("./sh-quote.mts");
const { endRun, trimEndRun, trimStartRun } = require("./trim-run.mts");
const { escapeRe, requiredGroup } = require("./regex-group.mts");
const { isArrayAssignEnd } = require("./shell-top-scopes.mts");
const {
	Lexer,
	METACHARACTERS,
	backtickEnd,
	backtickLevel,
	escapeRun,
	escapedBacktickEnd,
	isExpandingDelimiter,
	parseHeredocDelimiter,
	heredocEnd,
} = require("./shell-lexer.js");
const {
	BodyWords,
	COMMAND_OPENING_WORDS,
	buildCommandOpenerAlternation,
	NAMED_COPROC_SOURCE,
	VARIABLE_LOOPS,
	LOOP_BODIES,
	TIME_OPTIONS,
} = require("./shell-body-words.mts");
const gitAlias = require("./git-alias.js");
const {
	CONFIG_FILE_VARS,
	UNREAD_ALIAS,
	emptyAliasTable,
	isAliasKey,
	expandAlias,
	defineFromEnv,
	defineFromConfigEnvWord,
	defineFromConfigWord,
} = gitAlias;

const SCOPE_OPEN = `${SCOPE_MARK}(`;
const SCOPE_CLOSE = `${SCOPE_MARK})`;

/**
 * #6814, #6978, #6995
 * @typedef {object} LaunchEnv
 * @property {string[]} words
 * @property {EnvClear[]} clears
 * @property {number} prefixEnd
 * @property {boolean | null} allexport
 */

/** @typedef {"at-launch" | "whole-command"} InheritedReading */

/** @type {LaunchEnv} */
const NO_LAUNCH_ENV = { words: [], clears: [], prefixEnd: 0, allexport: null };

/** @type {EnvClear} */
const CLEAR_ALL = { at: 0, only: null, except: [] };

/**
 * #6995
 * @param {string[]} leading @param {RunEnv} run
 * @param {{ execClearsEnv: boolean, unplacedReset: boolean, allexport: boolean | null }} how
 * @returns {LaunchEnv}
 */
function buildLaunchEnv(
	leading,
	run,
	{ execClearsEnv, unplacedReset, allexport },
) {
	const { wrapperWords, envClears } = nestRun(NO_RUN_ENV, leading, run);
	const clears = [
		...(execClearsEnv ? [{ ...CLEAR_ALL, at: leading.length }] : []),
		...envClears,
	];
	return {
		words: wrapperWords,
		clears: unplacedReset
			? [...clears, { ...CLEAR_ALL, at: wrapperWords.length }]
			: clears,
		prefixEnd: leading.length,
		allexport,
	};
}

/** @param {Pick<LaunchEnv, "clears">} launch */
const hasFullClear = ({ clears }) =>
	clears.some((clear) => clear.only === null);

/**
 * #6995, #7047
 * @param {Pick<LaunchEnv, "clears">} launch
 * @param {(name: string) => boolean} isExported
 * @returns {(name: string) => boolean}
 */
const crossesChildShell = (launch, isExported) => (name) =>
	isExported(name) && !launch.clears.some((clear) => clearsName(clear, name));

/** @param {Pick<LaunchEnv, "words">} launch @returns {string[]} */
const launchNames = ({ words }) =>
	words.flatMap((w) => {
		const at = parseAssignment(w);
		return at === null ? [] : [w.slice(0, at.nameEnd)];
	});

/** @param {boolean | null} allexport */
function allexportMark(allexport) {
	if (allexport === null) return "";
	return allexport ? "a" : "A";
}

/** @param {string} mark @returns {boolean | null} */
function allexportOf(mark) {
	if (mark.includes("a")) return true;
	if (mark.includes("A")) return false;
	return null;
}

const MARK_PREFIX_END = "--";
const MARK_CLEAR = "-u";

/** @param {EnvClear} clear */
const clearToken = ({ only, except }) =>
	`${MARK_CLEAR}${only ?? ""}${except.length > 0 ? `:${except.join(",")}` : ""}`;

/**
 * #6995
 * @param {LaunchEnv} launch @param {(word: string) => string} mask
 */
function buildChildShellMark(launch, mask) {
	const tokens = [`${CHILD_SHELL_MARK}${allexportMark(launch.allexport)}`];
	for (let i = 0; i <= launch.words.length; i++) {
		for (const clear of launch.clears)
			if (clear.at === i) tokens.push(clearToken(clear));
		if (i === launch.prefixEnd && i > 0) tokens.push(MARK_PREFIX_END);
		const word = launch.words[i];
		if (word !== undefined) tokens.push(mask(word));
	}
	return tokens.join(" ");
}

/** #6954 #6978 #6995 @param {string} segment @returns {LaunchEnv} */
function parseChildShellMark(segment) {
	const marked = commandWords(segment, { bare: true }).words;
	const mark = entryAt(marked, 0, "child-shell mark head");
	/** @type {LaunchEnv} */
	const launch = { ...NO_LAUNCH_ENV, words: [], clears: [] };
	for (const token of marked.slice(1)) {
		if (token === MARK_PREFIX_END) launch.prefixEnd = launch.words.length;
		else if (token.startsWith(MARK_CLEAR)) {
			const [only, except] = token.slice(MARK_CLEAR.length).split(":");
			launch.clears.push({
				at: launch.words.length,
				only: only || null,
				except: except ? except.split(",") : [],
			});
		} else launch.words.push(token);
	}
	return { ...launch, allexport: allexportOf(mark) };
}

/**
 * #6978
 * @param {Pick<LaunchEnv, "clears" | "allexport">} launch @param {boolean} parentOn @param {boolean} shelloptsExported
 */
const childAllexport = (launch, parentOn, shelloptsExported) =>
	launch.allexport ?? (!hasFullClear(launch) && shelloptsExported && parentOn);

/** @param {string} segment */
const isChildShellMark = (segment) => segment.startsWith(CHILD_SHELL_MARK);

/** @param {string} segment */
const isMarkSegment = (segment) =>
	segment.startsWith(SCOPE_MARK) || isChildShellMark(segment);

const JOIN = Object.freeze({
	NONE: "",
	AND: "a",
	OR: "o",
	SEMI: "s",
	PIPE: "p",
	BACKGROUND: "b",
	OPEN: "(",
	AFTER_CLOSE: ")",
	ARM_END: "c",
});

/** @typedef {typeof JOIN[keyof typeof JOIN]} Join */

/** @type {readonly string[]} */
const JOIN_CODES = Object.values(JOIN);

/**
 * @param {string} code
 * @returns {code is Join}
 */
const isJoin = (code) => JOIN_CODES.includes(code);

const STAND_IN_BASE = 0xe0_00;

/** @param {string} chars */
function escapeShield(chars) {
	/** @param {string} text @param {(c: string) => string} swap */
	const swapPairs = (text, swap) =>
		text.replace(/\\[\s\S]/g, (pair) => `\\${swap(pair.charAt(1))}`);
	/** @param {string} text */
	return (text) => {
		let code = STAND_IN_BASE;
		const standIns = [...chars].map(() => {
			while (text.includes(String.fromCharCode(code))) code++;
			return String.fromCharCode(code++);
		});
		const standInRe = new RegExp(`[${standIns.join("")}]`, "g");
		/** @param {string} c */
		const standIn = (c) => {
			const at = chars.indexOf(c);
			return at < 0 ? c : entryAt(standIns, at, "stand-in");
		};
		return {
			text: swapPairs(text, standIn),
			/** @param {string} held @param {number[]} at */
			hold: (held, at) => {
				const units = held.split("");
				for (const i of at) {
					const unit = units[i];
					if (unit !== undefined) units[i] = standIn(unit);
				}
				return units.join("");
			},
			/** @param {string} held */
			unshield: (held) =>
				held.replace(standInRe, (c) => chars.charAt(standIns.indexOf(c))),
		};
	};
}

const FLATTEN_SHIELD = escapeShield("()&|;<>\n");

const TEST_HELD = "&|()<>\n";

const TEST_OPEN = /\[\[(?=[ \t\n])/g;

const TEST_CLOSE_END = /^(?:[ \t\n;&|()<>]|$)/;

// https://www.gnu.org/software/bash/manual/bash.html#index-_005b_005b
/**
 * @param {string} text
 * @returns {number[]}
 */
function testOperators(text) {
	/** @type {number[]} */
	const held = [];
	/** @type {Nest[]} */
	const nests = [{ kind: "group", body: new BodyWords() }];
	let from = 0;
	for (const open of text.matchAll(TEST_OPEN)) {
		trackNesting(nests, text.slice(from, open.index));
		from = open.index;
		if (nests.at(-1)?.body.isCommandPlace())
			held.push(...testBodyOperators(text, open.index + 2));
	}
	return held;
}

/**
 * @typedef {object} TestScan
 * @property {number[]} held
 * @property {("sub" | "group")[]} stack
 * @property {number | null} stackAtBacktick
 */

/** @param {string} text @param {number} from @returns {number[]} */
function testBodyOperators(text, from) {
	/** @type {TestScan} */
	const scan = { held: [], stack: [], stackAtBacktick: null };
	for (let i = from; i < text.length; i++) {
		if (text.charAt(i) === "\\") i++;
		else if (isTestClose(text, i, scan)) return scan.held;
		else stepTest(text, i, scan);
	}
	return [];
}

/** @param {string} text @param {number} i @param {TestScan} scan */
const isTestClose = (text, i, { stack, stackAtBacktick }) =>
	stackAtBacktick === null &&
	stack.length === 0 &&
	text.startsWith("]]", i) &&
	/[ \t\n]/.test(text.charAt(i - 1)) &&
	TEST_CLOSE_END.test(text.slice(i + 2, i + 3));

/** @param {TestScan} scan */
function passTestBacktick(scan) {
	if (scan.stackAtBacktick === null) scan.stackAtBacktick = scan.stack.length;
	else {
		scan.stack.length = Math.min(scan.stack.length, scan.stackAtBacktick);
		scan.stackAtBacktick = null;
	}
}

/** @param {string} text @param {number} i @param {TestScan} scan */
function stepTest(text, i, scan) {
	const { held, stack } = scan;
	const c = text.charAt(i);
	const atTest = scan.stackAtBacktick === null && !stack.includes("sub");
	if (c === "`") passTestBacktick(scan);
	else if (c === "(" && SUBSTITUTION_SIGIL.test(text.charAt(i - 1))) {
		if (held.at(-1) === i - 1) held.pop();
		stack.push("sub");
	} else if (c === "(") {
		stack.push("group");
		if (atTest) held.push(i);
	} else if (c === ")") {
		if (stack.pop() === "group" && atTest) held.push(i);
	} else if (atTest && TEST_HELD.includes(c)) held.push(i);
}

// lucmoseley/mantahostels#2346
const GUARDED_HEADS = ["git", "gh"];

const IFS_WORD = /[^ \t\n]+/g;

/** @param {string} p */
const basename = (p) => p.slice(p.lastIndexOf("/") + 1);

/** @param {string} s */
const isResolvable = (s) => s !== "" && !hasExpansion(s) && !s.includes(QUOTED);

/** @param {InstanceType<typeof Lexer>} lx @param {string} text */
function maskText(lx, text) {
	lx.reset();
	text.split("\n").forEach((line, i) => {
		if (i) lx.lex("\n");
		lx.lex(line);
	});
	return lx.masked();
}

// #6636
/** @param {string} body */
function dropComments(body) {
	let out = "";
	let wordStart = true;
	for (let i = 0; i < body.length; i++) {
		const c = body.charAt(i);
		if (c === "#" && wordStart) {
			const eol = body.indexOf("\n", i);
			if (eol < 0) break;
			i = eol - 1;
			continue;
		}
		out += c === "\\" ? body.slice(i, ++i + 1) : c;
		wordStart = c !== "\\" && WORD_START_AFTER.includes(c);
	}
	return out;
}

/** @param {string} body */
const withLoneBackslashEscaped = (body) =>
	/(?:^|[^\\])(?:\\\\)*\\$/.test(body) ? `${body}\\` : body;

/** @param {string} text @param {boolean} nested @returns {string} */
function buildDollarText(text, nested) {
	let out = "";
	/** @type {Quote} */
	let quote = "";
	for (let i = 0; i < text.length; i++) {
		const c = text.charAt(i);
		if (c === "`") {
			const end = backtickEnd(text, i + 1);
			out += buildDollarSubstitution(
				text.slice(i + 1, end < 0 ? undefined : end - 1),
				{
					nested,
					closed: end >= 0,
				},
			);
			if (end < 0) break;
			i = end - 1;
		} else {
			const step = c === "\\" ? text.slice(i, i + 2) : c;
			const after = afterStep(step, quote, nested);
			out += after.kept;
			quote = after.quote;
			i += step.length - 1;
		}
	}
	return out;
}

/** @typedef {"" | "'" | '"'} Quote */

/**
 * @param {string} step @param {Quote} quote @param {boolean} nested
 * @returns {{ kept: string, quote: Quote }}
 */
function afterStep(step, quote, nested) {
	if (!nested) return { kept: step, quote };
	const continues = step === "\\\n" && quote !== "'";
	return { kept: continues ? "" : step, quote: quoteAfter(quote, step) };
}

/** @param {Quote} quote @param {string} step @returns {Quote} */
function quoteAfter(quote, step) {
	const c = quote === "'" ? step.slice(-1) : step;
	if (quote) return c === quote ? "" : quote;
	return c === "'" || c === '"' ? c : "";
}

/** @param {string} raw @param {{ nested: boolean, closed: boolean }} at */
function buildDollarSubstitution(raw, { nested, closed }) {
	const command = backtickCommand(nested ? dropComments(raw) : raw, false);
	const body = buildDollarText(withLoneBackslashEscaped(command), true);
	const close = ")".repeat(scopeBalance(body).open + 1);
	return `$(${body}${closed || nested ? close : ""}`;
}

/** #6546, #6681, #6762 @param {string} text @returns {{ open: number, past: number }} */
function scopeBalance(text) {
	let open = 0;
	let past = 0;
	for (const step of scopeSteps(text)) {
		open += step;
		if (open < 0) past++;
		open = Math.max(0, open);
	}
	return { open, past };
}

/** @param {string} text @param {boolean} [mark] @param {boolean} [ops] @returns {string[]} */
function flatten(text, mark = false, ops = false) {
	/** @param {Join} code */
	const join = (code) => (ops ? `\n${OP_MARK}${code}` : "\n");
	const shield = FLATTEN_SHIELD(buildDollarText(text, false));
	const joined = shield
		.hold(shield.text, testOperators(shield.text))
		.replace(/&&/g, join(JOIN.AND))
		.replace(/\|\|/g, join(JOIN.OR))
		.replace(/\|&/g, join(JOIN.PIPE));
	const flat = holdRedirectOps(joined)
		.replace(/[()]/g, (b) =>
			mark
				? `\n${SCOPE_MARK}${b}\n${ops && b === "(" ? `${OP_MARK}${JOIN.OPEN}` : ""}`
				: "\n",
		)
		.replace(/;;&?|;&/g, join(JOIN.ARM_END))
		.replace(/;/g, join(JOIN.SEMI))
		.replace(/\|/g, join(JOIN.PIPE))
		.replace(/&/g, join(JOIN.BACKGROUND));
	return releaseRedirectOps(flat).split("\n").map(shield.unshield);
}

/** @param {string} masked @returns {Join[]} */
function parseJoins(masked) {
	/** @type {Join} */
	let carry = JOIN.NONE;
	let closed = false;
	return flatten(masked, true, true).map((line) => {
		const code = line.startsWith(OP_MARK) ? parseOpCode(line) : JOIN.NONE;
		const afterClose = closed && !code;
		const lineEnd = afterClose ? JOIN.AFTER_CLOSE : JOIN.NONE;
		closed = line === SCOPE_CLOSE;
		if (line.slice(code ? 2 : 0).trim() === "") {
			carry ||= code;
			return lineEnd || carry;
		}
		const joined = code || carry || lineEnd;
		carry = JOIN.NONE;
		return joined;
	});
}

/** @param {string} line @returns {Join} */
function parseOpCode(line) {
	const code = line.charAt(1);
	return isJoin(code) ? code : JOIN.SEMI;
}

/** @type {readonly Join[]} */
const CHAIN_HELD = [JOIN.AND, JOIN.PIPE, JOIN.OPEN, JOIN.AFTER_CLOSE];

/** @param {Join[]} joins @param {number} segIdx */
const isChainEnd = (joins, segIdx) =>
	!CHAIN_HELD.includes(joinAt(joins, segIdx));

/**
 * @typedef {object} CommandWords
 * @property {string[]} words
 * @property {TypedWord[]} typed
 * @property {number} wi
 * @property {number} assignStart
 * @property {number} assignEnd
 * @property {RedirectEntry[]} redirs
 * @property {boolean} ran
 * @property {boolean} [headExpanded]
 * @property {boolean} execClearsEnv
 */

/**
 * #6917
 * @typedef {{ start: number, text: string }} TypedWord
 */

/**
 * @typedef {import("./shell-words.js").RedirectOperator} RedirectOperator
 * @typedef {import("./shell-words.js").OperatorKind} OperatorKind
 */

/**
 * @typedef {object} RedirectEntry
 * @property {string} fd
 * @property {RedirectOperator} op
 * @property {string} target
 */

/** @param {TypedWord[]} typedIn @param {boolean} noRedirects */
function stripRedirects(typedIn, noRedirects) {
	const words = typedIn.map((t) => t.text);
	/** @type {RedirectEntry[]} */
	const redirs = [];
	if (!words.some((w) => /[<>]/.test(w)) || noRedirects)
		return { words, typed: typedIn, redirs };
	/** @type {string[]} */
	const out = [];
	/** @type {TypedWord[]} */
	const typed = [];
	let cond = isConditionalTail(words);
	let i = 0;
	for (let w = words[i]; w !== undefined; w = words[i]) {
		const source = entryAt(typedIn, i, "typed word");
		i++;
		if (w === "[[") cond = true;
		if (w === "]]") cond = false;
		if (!cond) i = cutRedirects(w, words, i, { out, redirs });
		else if (w) out.push(w);
		while (typed.length < out.length) typed.push(source);
	}
	return { words: out, typed, redirs };
}

/** @param {string[]} words */
const unredirectedWords = (words) =>
	stripRedirects(
		words.map((text) => ({ start: 0, text })),
		false,
	).words;

/** @param {string[]} words */
function isConditionalTail(words) {
	for (const w of words) {
		if (w === "[[") return false;
		if (w === "]]") return true;
	}
	return false;
}

/**
 * @param {string} word
 * @param {string[]} words
 * @param {number} start
 * @param {{ out: string[], redirs: RedirectEntry[] }} acc
 */
function cutRedirects(word, words, start, { out, redirs }) {
	let w = word;
	let i = start;
	while (w) {
		const cut = parseFirstRedirect(w);
		if (!cut) {
			out.push(w);
			break;
		}
		const { fd, op, rest, before } = cut;
		if (before) out.push(before);
		const t = parseTarget(rest, words, i);
		if (!t) return words.length;
		redirs.push({ fd, op, target: t.target });
		w = t.w;
		i = t.next;
	}
	return i;
}

const WHOLE_REDIRECT_FD = new RegExp(`^${REDIRECT_FD}$`);

/** @param {string} word */
function parseFirstRedirect(word) {
	const at = redirectStartIn(word);
	return at < 0 ? null : parseOperator(word.slice(0, at), word.slice(at));
}

/** @param {string} word */
const wordBeforeRedirect = (word) => parseFirstRedirect(word)?.before ?? word;

/** @param {string} text */
const parseLeadingRedirect = (text) => {
	const cut = parseFirstRedirect(text);
	return cut?.before === "" ? cut : null;
};

/** @param {string} word */
const isRedirectOpener = (word) => parseLeadingRedirect(word) !== null;

/** #7216 @param {string} text */
const isStuckRedirectOpener = (text) => {
	const fd = parseLeadingRedirect(text)?.fd;
	return fd === "" || fd === "&";
};

/** @param {string} word */
const isBareRedirect = (word) => parseLeadingRedirect(word)?.rest === "";

/** @param {string} before @param {string} rest */
function parseOperator(before, rest) {
	let pre = before;
	let fd = rest.startsWith("&") ? "&" : "";
	if (!fd && WHOLE_REDIRECT_FD.test(pre)) {
		fd = pre;
		pre = "";
	}
	const op = redirectOperatorAt(rest);
	if (!op) throw new Error(`no redirect operator opens ${rest}`);
	return { fd, op, rest: rest.slice(op.length), before: pre };
}

/**
 * @param {string} rest
 * @param {string[]} words
 * @param {number} i
 * @returns {{ target: string, w: string, next: number } | null}
 */
function parseTarget(rest, words, i) {
	if (rest) {
		const at = redirectStartIn(rest);
		if (at < 0) return { target: rest, w: "", next: i };
		return { target: rest.slice(0, at), w: rest.slice(at), next: i };
	}
	const target = words[i];
	if (target === undefined) return null;
	if ((target === "<" || target === ">") && i + 1 === words.length) return null;
	return { target, w: "", next: i + 1 };
}

/** @typedef {{ spans: string[], subshellNext: boolean, caseWord: boolean, namesFunction: boolean }} SegmentPlace */

/** @type {SegmentPlace} */
const UNPLACED_SEGMENT = {
	spans: [],
	subshellNext: false,
	caseWord: false,
	namesFunction: false,
};

/**
 * @param {string} segment
 * @param {{ bare?: boolean, noRedirects?: boolean, place?: SegmentPlace }} [opts]
 * @returns {CommandWords}
 */
function commandWords(
	segment,
	{ bare = false, noRedirects = false, place = UNPLACED_SEGMENT } = {},
) {
	const { words, typed, redirs } = stripRedirects(
		[...segment.matchAll(IFS_WORD)].map((t) => ({
			start: t.index,
			text: t[0],
		})),
		noRedirects,
	);
	const { at: assignStart, namesOnly } =
		bare || place.caseWord
			? { at: 0, namesOnly: false }
			: commandHead(words, place);
	if (place.caseWord || namesOnly || isHeaderOpener(words[assignStart]))
		return {
			words,
			typed,
			wi: words.length,
			assignStart,
			assignEnd: assignStart,
			redirs,
			ran: false,
			execClearsEnv: false,
		};
	let wi = assignStart;
	for (let w = words[wi]; w !== undefined && isAssignment(w); w = words[wi])
		wi++;
	const assignEnd = wi;
	const exec = bare ? { at: wi, clearsEnv: false } : skipExec(words, wi);
	return {
		words,
		typed,
		wi: exec.at,
		assignStart,
		assignEnd,
		redirs,
		ran: exec.at < words.length,
		execClearsEnv: exec.clearsEnv,
	};
}

/**
 * @param {string[]} words @param {number} start @param {SegmentPlace} place
 * @param {{ opens: string[], coprocs: Set<number> }} marks
 */
function skipReserved(words, start, place, { opens, coprocs }) {
	let wi = start;
	for (
		let n = reservedWidth(words, wi, place);
		n > 0;
		n = reservedWidth(words, wi, place)
	) {
		if (words[wi] === "coproc") coprocs.add(opens.length);
		opens.push(...words.slice(wi, wi + n).filter((w) => OPENERS.has(w)));
		wi += n;
	}
	return wi;
}

/** @param {string[]} words @param {number} wi @param {SegmentPlace} place */
function reservedWidth(words, wi, place) {
	const w = words[wi];
	if (w === "time") {
		let n = 1;
		for (const option of TIME_OPTIONS) if (words[wi + n] === option) n++;
		return n;
	}
	if (w === "coproc") return isNamedCoprocOpener(words, wi + 2, place) ? 2 : 1;
	return w !== undefined && COMMAND_OPENING_WORDS.includes(w) ? 1 : 0;
}

/** @param {string[]} words @param {number} start */
function skipExec(words, start) {
	let clearsEnv = false;
	if (words[start] !== "exec") return { at: start, clearsEnv };
	let wi = start + 1;
	for (let w = words[wi]; w?.startsWith("-"); w = words[wi]) {
		clearsEnv ||= /^-[^-]*c/.test(w);
		if (w.endsWith("a")) wi++;
		wi++;
	}
	return { at: wi, clearsEnv };
}

/** @param {string} p */
function normAbs(p) {
	/** @type {string[]} */
	const out = [];
	for (const part of p.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") out.pop();
		else out.push(part);
	}
	return `/${out.join("/")}`;
}

/** @type {ReadonlySet<RedirectKind>} */
const TRUNCATING_REDIRECTS = new Set(["truncate", "clobber", "read-write"]);

/** @param {RedirectKind} kind */
const isTruncatingRedirect = (kind) => TRUNCATING_REDIRECTS.has(kind);

/** @param {RedirectKind} kind */
const isWriteRedirect = (kind) =>
	kind === "append" || isTruncatingRedirect(kind);

/**
 * @typedef {object} Parsed
 * @property {string} subject
 * @property {string[]} spans
 * @property {string} masked
 * @property {Map<number, number>} heredocLines
 * @property {string[]} segments
 * @property {Map<number, LiftedFrom>} liftedFrom
 * @property {Set<number>} substitutionOpens - #7524
 * @property {Map<number, LiftedBody[]>} heredocBodies
 * @property {Map<number, LiftedBody[]>} strayBodies
 * @property {number} conditional
 * @property {Join[]} joins
 * @property {boolean[]} lifted
 * @property {Map<number, HeldChain>} chains
 * @property {Map<number, UnreadSplices>} unreadSplices
 * @property {(FallbackPath | null)[]} fallbacks
 * @property {true} [launchedLastpipe]
 * @property {Readonly<Record<string, string | undefined>>} vars - #7458
 * @typedef {Pick<Parsed, "vars">} ParseEnv
 * @typedef {Omit<Parsed, "chains" | "unreadSplices" | "vars">} SegmentList
 * @typedef {{ kind: "unread" } | { kind: "env", name: string, before: string, after: string }} EnvSplice
 * @typedef {{ splices: EnvSplice[], scriptEnd: number, launchAt: number | null }} UnreadSplices
 * @typedef {Pick<SegmentList, "segments" | "joins" | "substitutionOpens">} SegmentRead
 */

/**
 * @typedef {"line-split" | "script-join" | "nested-backtick"} FallbackPath
 * @typedef {Span & { path: FallbackPath }} FallbackRange
 * @typedef {Command & { fallback: FallbackPath }} RefusedCommand
 * @typedef {GitCall & { fallback: FallbackPath }} RefusedGitCall
 * @typedef {{ fell: RefusedCommand }} Fell
 */

/** @type {readonly FallbackPath[]} */
const FALLBACK_RANK = ["line-split", "script-join", "nested-backtick"];

/** @param {FallbackPath | null} a @param {FallbackPath | null} b */
const likelierFallback = (a, b) =>
	a === null ||
	(b !== null && FALLBACK_RANK.indexOf(b) > FALLBACK_RANK.indexOf(a))
		? b
		: a;

/**
 * #6697 #6858 #7054 #7458
 * @param {string} subject
 * @param {Readonly<Record<string, string | undefined>>} vars
 * @param {string[]} [spans]
 * @param {boolean} [inheritedHoldable]
 * @returns {Parsed}
 */
function parseCommand(
	subject,
	vars,
	spans = [],
	inheritedHoldable = splicePass === null || splicePass.holdable,
) {
	const env = Object.freeze({ ...vars });
	const holdable = inheritedHoldable && !hasHoldUnsoundVar(env);
	const start = spans.length;
	const probe = buildProbePass(holdable);
	const probed = parseInPass(probe, subject, spans, env);
	if (probe.found.length === 0) return probed;
	const values = probedValues(probed, probe.found);
	const isUnread = (/** @type {Splice} */ s) => splicedText(values, s) === null;
	let unread = splicesBySegment(probed, probe.found, values);
	if (!probe.found.every(isUnread)) {
		spans.length = start;
		const locate = buildSplicePass(
			values,
			(_s, n) => markText(SPLICE_MARK, n),
			holdable,
		);
		const located = parseInPass(locate, subject, spans, env);
		unread = splicesBySegment(located, locate.found, values);
	}
	spans.length = start;
	const final = buildSplicePass(values, (s) => s.written, holdable);
	return Object.assign(parseInPass(final, subject, spans, env), {
		unreadSplices: unread,
	});
}

/**
 * #7054
 * @param {string} subject @param {string[]} [spans]
 */
const parseWithoutVars = (subject, spans = []) =>
	parseCommand(subject, {}, spans, splicePass?.holdable === true);

/**
 * @typedef {{ name: string | null, written: string, double: boolean }} SplicedWord
 * @typedef {SplicedWord & { key: string }} Splice
 * @typedef {{ kind: "env" } | { kind: "local", value: string } | { kind: "unread" }} Probed
 * @typedef {{ found: Splice[], textOf: (s: Splice, n: number) => string, outerOf: (n: number) => string[], holdable: boolean }} SplicePass
 */

/** @type {SplicePass | null} */
let splicePass = null;

/** @param {boolean} holdable @returns {SplicePass} */
const buildProbePass = (holdable) => ({
	found: [],
	textOf: (_s, n) => markText(SPLICE_MARK, n),
	outerOf: (n) => [` ${markText(PROBE_MARK, n)}`],
	holdable,
});

/**
 * @param {Map<string, Probed>} values
 * @param {(s: Splice, n: number) => string} unread
 * @param {boolean} holdable
 * @returns {SplicePass}
 */
const buildSplicePass = (values, unread, holdable) => ({
	found: [],
	textOf: (s, n) => splicedText(values, s) ?? unread(s, n),
	outerOf: () => [],
	holdable,
});

/** #6858 */
const HOLD_UNSOUND_ENV =
	/^(?:BASH_ENV|ENV|PS4|SHELLOPTS|BASHOPTS|BASH_FUNC_.*)$/;

/** #6858 @param {Record<string, string | undefined>} vars */
const hasHoldUnsoundVar = (vars) =>
	Object.keys(vars).some(
		(name) => vars[name] !== undefined && HOLD_UNSOUND_ENV.test(name),
	);

/** #6858 @param {string[]} texts */
function endHoldUnlessInert(texts) {
	if (splicePass !== null && !texts.every(isPlainInertText))
		splicePass.holdable = false;
}

/**
 * @param {SplicePass} pass @param {string} subject @param {string[]} spans
 * @param {Parsed["vars"]} vars @returns {Parsed}
 */
function parseInPass(pass, subject, spans, vars) {
	const outer = splicePass;
	splicePass = pass;
	try {
		return { ...parseOnce(subject, spans), vars };
	} finally {
		splicePass = outer;
	}
}

const SPLICE_MARK = "__wfc_splice_";
const PROBE_MARK = "__wfc_probe_";
/** @param {string} mark */
const markRe = (mark) => new RegExp(`\\$\\{${escapeRe(mark)}(\\d+)\\}`, "g");
const SPLICE_RE = markRe(SPLICE_MARK);
const PROBE_RE = markRe(PROBE_MARK);

/** @param {string} mark @param {number} n */
const markText = (mark, n) => dollarBrace(`${mark}${n}`);
const UNREAD_SPLICE = markText(SPLICE_MARK, 0);

/**
 * @typedef {{ splice: Splice, from: number, to: number }} MarkAt
 * @param {string} text @param {RegExp} re @param {Splice[]} found @returns {MarkAt[]}
 */
const marksAt = (text, re, found) =>
	[...text.matchAll(re)].flatMap((m) => {
		const splice = found[Number(requiredGroup(m, 1, re))];
		const from = m.index ?? 0;
		return splice ? [{ splice, from, to: from + m[0].length }] : [];
	});

/** @param {Map<string, Probed>} values @param {Splice} s */
function splicedText(values, s) {
	const probed = values.get(s.key);
	const value = probed?.kind === "local" ? probed.value : null;
	return scriptSafeText(value, s.double);
}

/** @param {string | null} value @param {boolean} double */
function scriptSafeText(value, double) {
	if (!value || /['"\\`$(){}<\n\r]/.test(value)) return null;
	return double || !/[ \t*?[]/.test(value) ? value : null;
}

/** @param {Parsed} parsed @param {Splice[]} found */
function probedValues(parsed, found) {
	/** @type {Map<string, Probed>} */
	const values = new Map();
	const walk = buildWalk({ ...parsed, vars: {} }, "/", false);
	eachSegment(walk, (segment) => {
		const text = asWritten(segment, parsed.spans);
		for (const { splice } of marksAt(text, PROBE_RE, found)) {
			const { key, name } = splice;
			const probed = probeSplice(name, walk.scope);
			const had = values.get(key);
			const agrees = had === undefined || isSameProbe(had, probed);
			values.set(key, agrees ? probed : UNREAD);
		}
	});
	return values;
}

/** @type {Probed} */
const UNREAD = Object.freeze({ kind: "unread" });

/** @param {Probed} a @param {Probed} b */
const isSameProbe = (a, b) =>
	a.kind === b.kind &&
	(a.kind !== "local" || (b.kind === "local" && a.value === b.value));

/** @param {string | null} name @param {Scope} scope @returns {Probed} */
function probeSplice(name, scope) {
	if (name === null || scope.dead.has(name)) return UNREAD;
	if (!scope.locals.has(name)) return { kind: "env" };
	const held = scope.locals.get(name);
	const value = Array.isArray(held) ? held[0] : held;
	return value ? { kind: "local", value } : UNREAD;
}

/**
 * @param {Parsed} parsed @param {Splice[]} found @param {Map<string, Probed>} values
 */
function splicesBySegment(parsed, found, values) {
	/** @type {Map<number, UnreadSplices>} */
	const bySegment = new Map();
	const scriptEndAt = scriptEnds(parsed);
	parsed.segments.forEach((segment, segIdx) => {
		const text = asWritten(segment, parsed.spans);
		const splices = marksAt(text, SPLICE_RE, found).flatMap((mark) =>
			splicedText(values, mark.splice) === null
				? [buildEnvSplice(text, mark, values)]
				: [],
		);
		if (splices.length > 0)
			bySegment.set(segIdx, { splices, ...scriptEndAt(segIdx) });
	});
	return bySegment;
}

/**
 * #7152
 * @param {string} text @param {MarkAt} mark @param {Map<string, Probed>} values
 * @returns {EnvSplice}
 */
function buildEnvSplice(text, mark, values) {
	const { name, key } = mark.splice;
	const before = lastEntry(
		text.slice(0, mark.from).split(SPLICE_WORD_BREAK),
		"word before a splice",
	);
	const after = entryAt(
		text.slice(mark.to).split(SPLICE_WORD_BREAK),
		0,
		"word after a splice",
	);
	const joined =
		/[<>=[(+]/.test(text.charAt(mark.to)) || /[{}]/.test(`${before}${after}`);
	if (name === null || joined || values.get(key)?.kind !== "env")
		return { kind: "unread" };
	return { kind: "env", name, before, after };
}

const SPLICE_WORD_BREAK = /[\s;&|<>()]/;

/**
 * #7152, #7270
 * @param {Parsed} parsed
 * @returns {(segIdx: number) => { scriptEnd: number, launchAt: number | null }}
 */
function scriptEnds(parsed) {
	const { segments } = parsed;
	if (!isScopeBalanced(parsed))
		return () => ({ scriptEnd: segments.length, launchAt: null });
	/** @type {Map<number, { scriptEnd: number, launchAt: number }>} */
	const ends = new Map();
	segments.forEach((segment, open) => {
		const opensScript = segments
			.slice(open + 1, open + 2)
			.some(isChildShellMark);
		if (segment !== SCOPE_OPEN || !opensScript) return;
		const close = closingBracket(parsed, open);
		for (let inner = open + 1; inner < close; inner++)
			ends.set(inner, { scriptEnd: close, launchAt: open + 1 });
	});
	return (segIdx) =>
		ends.get(segIdx) ?? { scriptEnd: segIdx + 1, launchAt: null };
}

/** @param {Parsed} parsed */
function isScopeBalanced(parsed) {
	let depth = 0;
	const neverUnder = scopeMarks(parsed).every((mark) => {
		depth += scopeStep(mark);
		return depth >= 0;
	});
	return neverUnder && depth === 0;
}

/** @param {string} subject @param {string[]} spans @returns {Omit<Parsed, "vars">} */
function parseOnce(subject, spans) {
	const outer = { ...maskSubject(subject, spans), heredocsTaken: false };
	const { masked, heredocLines } = outer;
	const {
		text: relexed,
		bodies,
		fallbacks: bodyFallbacks,
	} = relexBackticks(outer, spans, false);
	const ownFallbacks = segmentFallbacks(relexed, [
		...relexedFallen(outer, spans),
		...bodyFallbacks,
	]);
	const lineJoins = parseJoins(relexed);
	const before = lineJoins.indexOf(JOIN.OR);
	/** @type {string[]} */
	const segments = [];
	/** @type {Join[]} */
	const joins = [];
	/** @type {boolean[]} */
	const lifted = [];
	/** @type {(FallbackPath | null)[]} */
	const fallbacks = [];
	/** @type {Map<number, LiftedFrom>} */
	const liftedFrom = new Map();
	/** @type {Set<number>} */
	const substitutionOpens = new Set();
	/** @type {Map<number, LiftedBody[]>} */
	const heredocBodies = new Map();
	/** @type {Map<number, LiftedBody[]>} */
	const strayBodies = new Map();
	/** @type {Map<number, HeldChain>} */
	const chains = new Map();
	let conditional = -1;
	liftedRuns(relexed, lineJoins, bodies, spans).forEach((liftedRun, i) => {
		const { lifts, bodyLifts, heredocs, stray, own } = liftedRun;
		if (i === before) conditional = segments.length;
		const run = [...lifts, ...bodyLifts, own];
		run.forEach((sub, n) => {
			const { chainFromHead, fromSpan, liftedFrom: from } = sub;
			if (sub.opensSubstitution) substitutionOpens.add(segments.length + n);
			if (chainFromHead)
				addChain(chains, shiftChain(chainFromHead, segments.length + n));
			const lift =
				from ??
				(fromSpan === undefined
					? undefined
					: { span: fromSpan, hostAfter: run.length - 1 - n });
			if (lift) liftedFrom.set(segments.length + n, lift);
		});
		segments.push(...run.map((sub) => sub.segment));
		joins.push(...run.map((sub) => sub.join));
		lifted.push(...run.map((_, n) => n < run.length - 1));
		const read = ownFallbacks[i] ?? null;
		fallbacks.push(
			...run.map((sub) => likelierFallback(read, sub.fallback ?? null)),
		);
		if (heredocs.length > 0) heredocBodies.set(segments.length - 1, heredocs);
		if (stray.length > 0) strayBodies.set(segments.length - 1, stray);
	});
	if (before >= 0 && conditional < 0) conditional = segments.length;
	/** @type {SegmentList} */
	const base = {
		subject,
		spans,
		masked,
		heredocLines,
		segments,
		conditional,
		joins,
		lifted,
		liftedFrom,
		substitutionOpens,
		heredocBodies,
		strayBodies,
		fallbacks,
	};
	addChains(base, spans, chains);
	return Object.assign(base, { chains, unreadSplices: new Map() });
}

/** @param {Map<number, HeldChain>} chains @param {HeldChain} chain */
function addChain(chains, chain) {
	for (const m of [...chain.members, chain.end]) chains.set(m, chain);
}

/** @param {HeldChain} chain @param {number} by @returns {HeldChain} */
const shiftChain = (chain, by) => ({
	...chain,
	head: chain.head + by,
	members: chain.members.map((m) => m + by),
	end: chain.end + by,
});

/** @typedef {{ segment: string, head: number }} ChainCommand */

/**
 * @param {Parsed} parsed
 * @param {number} segIdx
 * @param {string} typed
 * @param {boolean} bare
 * @returns {ChainCommand | null}
 */
function commandAt({ chains }, segIdx, typed, bare) {
	const chain = chains.get(segIdx);
	if (!chain) return bare ? null : { segment: typed, head: segIdx };
	const { segment, head, end } = chain;
	return end === segIdx ? { segment, head } : null;
}

/**
 * @template T
 * @param {string[]} spans @param {() => T} read
 */
function withScratchSpans(spans, read) {
	const start = spans.length;
	const result = read();
	spans.length = start;
	return result;
}

/** @param {string} subject @param {string[]} spans */
function lexCommandLines(subject, spans) {
	const lx = new Lexer(spans, { heredocBodiesStripped: true });
	return {
		lx,
		...withScratchSpans(spans, () => parseCommandLines(subject, lx)),
	};
}

/** @param {string} subject @param {string[]} spans */
function maskSubject(subject, spans) {
	const { lx, commandLines, heredocLines } = lexCommandLines(subject, spans);
	const { kept, bodies, paths } = joinLogicalLines(commandLines, lx, spans);
	const masked = trimEndRun(kept.join("\n"), "\n");
	return { masked, heredocLines, bodies, fallen: keptRanges(kept, paths) };
}

/**
 * @param {string[]} kept @param {(FallbackPath | null)[]} paths
 * @returns {FallbackRange[]}
 */
function keptRanges(kept, paths) {
	/** @type {FallbackRange[]} */
	const ranges = [];
	let at = 0;
	kept.forEach((text, i) => {
		const path = paths[i] ?? null;
		const last = ranges.at(-1);
		if (path !== null && last?.to === at - 1 && last.path === path)
			last.to = at + text.length;
		else if (path !== null)
			ranges.push({ from: at, to: at + text.length, path });
		at += text.length + 1;
	});
	return ranges;
}

/**
 * @param {{ masked: string, fallen: FallbackRange[] }} read @param {string[]} spans
 * @returns {FallbackRange[]}
 */
function relexedFallen({ masked, fallen }, spans) {
	const relexedAt = withScratchSpans(spans, () =>
		relexedOffsets(masked, fallen, spans),
	);
	return fallen.map(({ from, to, path }) => ({
		from: relexedAt(from),
		to: relexedAt(to),
		path,
	}));
}

/**
 * @param {string} masked @param {FallbackRange[]} fallen @param {string[]} spans
 * @returns {(at: number) => number}
 */
function relexedOffsets(masked, fallen, spans) {
	const at = new Map(
		[...fallen.map(({ from }) => from), ...fallen.map(({ to }) => to)].map(
			(n) => {
				const cut = Math.min(n, masked.length);
				return [n, relexedText(masked.slice(0, cut), spans).length];
			},
		),
	);
	return (n) => at.get(n) ?? n;
}

/**
 * @param {string} relexed @param {FallbackRange[]} ranges
 * @returns {(FallbackPath | null)[]}
 */
function segmentFallbacks(relexed, ranges) {
	/** @type {(FallbackPath | null)[]} */
	const paths = [];
	for (const { from, to, path } of ranges) {
		const first = flatten(relexed.slice(0, from), true).length - 1;
		const upTo = flatten(relexed.slice(0, to), true);
		const last = upTo.length - (upTo.length > 1 && upTo.at(-1) === "" ? 2 : 1);
		for (let i = first; i <= last; i++)
			paths[i] = likelierFallback(paths[i] ?? null, path);
	}
	return paths;
}

/**
 * @typedef {{ masked: string, bodies: ReadBodies, fallen: FallbackRange[], heredocsTaken: boolean }} BacktickRead
 */

/**
 * #6762 #7141
 * @param {BacktickRead} read @param {string[]} spans @param {boolean} nested
 * @returns {{ text: string, bodies: ReadBodies, fallbacks: FallbackRange[] }}
 */
function relexBackticks({ masked, bodies, heredocsTaken }, spans, nested) {
	let text = "";
	/** @type {FallbackRange[]} */
	const fallbacks = [];
	let from = 0;
	let taken = 0;
	/** @type {ReadBodies} */
	const read = { inOrder: [], stray: [...bodies.stray] };
	for (const { at, end } of topBackticks(masked)) {
		const before = masked.slice(from, at);
		const opened = heredocOpeners(before, spans).length;
		read.inOrder.push(...bodies.inOrder.slice(taken, taken + opened));
		taken += opened;
		text += before;
		const inside = masked.slice(at + 1, end < 0 ? undefined : end - 1);
		const { read: bodyRead, took } = backtickBodyRead(
			inside,
			spans,
			heredocsTaken,
			bodies.inOrder.slice(taken),
		);
		taken += took;
		const ownFallen = relexedFallen(bodyRead, spans);
		const body = relexBackticks(bodyRead, spans, true);
		read.inOrder.push(...body.bodies.inOrder);
		read.stray.push(...body.bodies.stray);
		const closed = end >= 0 || nested;
		const closers = closed ? ")".repeat(scopeBalance(body.text).open + 1) : "";
		const start = text.length;
		text += `$(${body.text}${closers}${")".repeat(scopeBalance(inside).past)}`;
		if (nested)
			fallbacks.push({ from: start, to: text.length, path: "nested-backtick" });
		else
			for (const range of [...ownFallen, ...body.fallbacks])
				fallbacks.push({
					from: range.from + start + 2,
					to: range.to + start + 2,
					path: range.path,
				});
		from = end;
		if (end < 0) break;
	}
	read.inOrder.push(...bodies.inOrder.slice(taken));
	const tail = from < 0 ? "" : masked.slice(from);
	return { text: text + tail, bodies: read, fallbacks };
}

/**
 * #6744
 * @param {string} inside @param {string[]} spans @param {boolean} heredocsTaken
 * @param {HeredocBody[]} unplaced
 * @returns {{ read: BacktickRead, took: number }}
 */
function backtickBodyRead(inside, spans, heredocsTaken, unplaced) {
	const written = asWritten(inside, spans);
	const command = withLoneBackslashEscaped(backtickCommand(written, false));
	const raw = hasBareBodySpan(inside, spans);
	if (!heredocsTaken && raw)
		return {
			read: { ...maskSubject(command, spans), heredocsTaken: false },
			took: 0,
		};
	const took = heredocOpeners(inside, spans).length;
	const masked =
		command === written && !raw ? inside : maskText(new Lexer(spans), command);
	const bodies = { inOrder: unplaced.slice(0, took), stray: [] };
	return { read: { masked, bodies, fallen: [], heredocsTaken: true }, took };
}

/** @param {string} inside @param {string[]} spans */
function hasBareBodySpan(inside, spans) {
	let raw = false;
	scanSentinels(inside, (_, idx) => {
		if (idx !== null && spans[idx]?.startsWith(BARE_BODY)) raw = true;
		return { text: "", stepPast: idx !== null };
	});
	return raw;
}

/** @type {ReadBodies} */
const NO_BODIES = Object.freeze({ inOrder: [], stray: [] });

/** @param {string} masked @param {string[]} spans */
const relexedText = (masked, spans) =>
	relexBackticks(
		{ masked, bodies: NO_BODIES, fallen: [], heredocsTaken: false },
		spans,
		false,
	).text;

/**
 * @param {string} text
 * @returns {Generator<{ at: number, end: number }>}
 */
function* topBackticks(text) {
	for (let i = 0; i < text.length; i++) {
		const c = text.charAt(i);
		if (c === "\\") i++;
		else if (c === "`") {
			const end = backtickEnd(text, i + 1);
			yield { at: i, end };
			if (end < 0) return;
			i = end - 1;
		}
	}
}

/** @param {string} masked */
function flatSegments(masked) {
	const lines = flatten(masked, true);
	while (lines.length > 1 && lines.at(-1) === "") lines.pop();
	return lines;
}

/**
 * @typedef {{ segment: string, join: Join, chainFromHead?: HeldChain, fallback?: FallbackPath | null, fromSpan?: number, liftedFrom?: LiftedFrom, opensSubstitution?: boolean }} JoinedSegment
 * @typedef {{ span: number, hostAfter: number }} LiftedFrom
 */

/** @param {string} masked @param {Join[]} lineJoins @returns {JoinedSegment[]} */
function joinedSegments(masked, lineJoins) {
	return flatSegments(masked).map((segment, i) => ({
		segment,
		join: entryAt(lineJoins, i, "segment join"),
	}));
}

/** @param {JoinedSegment} joined @param {string[]} spans @returns {JoinedSegment[]} */
const withLifted = (joined, spans) => [
	...liftSubstitutions(joined.segment, spans),
	joined,
];

/**
 * @typedef {HeredocBody & { liftCount: number }} LiftedBody
 * @typedef {{ lifts: JoinedSegment[], bodyLifts: JoinedSegment[], heredocs: LiftedBody[], stray: LiftedBody[], own: JoinedSegment }} LiftedRun
 */

/**
 * @param {string} masked @param {Join[]} lineJoins @param {ReadBodies} bodies @param {string[]} spans
 * @returns {LiftedRun[]}
 */
function liftedRuns(masked, lineJoins, { inOrder, stray }, spans) {
	const segments = joinedSegments(masked, lineJoins);
	let next = 0;
	return segments.map((own, i) => {
		const from = next;
		next += heredocOpeners(own.segment, spans).length;
		const unplaced =
			i === segments.length - 1 ? [...inOrder.slice(next), ...stray] : [];
		const heredocs = inOrder
			.slice(from, next)
			.map((body) => liftBody(body, spans));
		const strays = unplaced
			.filter((body) => body.expands)
			.map((body) => liftBody(body, spans));
		return {
			lifts: liftSubstitutions(own.segment, spans),
			bodyLifts: [...heredocs, ...strays].flatMap(({ lifted }) => lifted),
			heredocs: heredocs.map(({ body }) => body),
			stray: strays.map(({ body }) => body),
			own,
		};
	});
}

/**
 * @param {HeredocBody} body @param {string[]} spans
 * @returns {{ body: LiftedBody, lifted: JoinedSegment[] }}
 */
function liftBody(body, spans) {
	const lifted = body.expands
		? liftInner(substitutionsFrom(body.text, 0, { quoted: false }), spans)
		: [];
	return { body: { ...body, liftCount: lifted.length }, lifted };
}

/** @param {string} segment @param {string[]} spans @returns {JoinedSegment[]} */
function liftSubstitutions(segment, spans) {
	/** @type {JoinedSegment[]} */
	const lifted = [];
	scanSentinels(segment, (_lit, idx) => {
		const span = idx === null ? undefined : spans[idx];
		if (idx !== null && span !== undefined)
			lifted.push(...liftInner(spanSubstitutions(span), spans, idx));
		return { text: "", stepPast: true };
	});
	return lifted;
}

/**
 * @param {Substitution[]} subs @param {string[]} spans @param {number} [fromSpan]
 * @returns {JoinedSegment[]}
 */
function liftInner(subs, spans, fromSpan) {
	/** @type {JoinedSegment[]} */
	const lifted = [];
	for (const { text: inner } of subs) {
		const body = parseWithoutVars(inner, spans);
		const firstOwn = body.lifted.indexOf(false);
		lifted.push({
			segment: SCOPE_OPEN,
			join: JOIN.OPEN,
			fromSpan,
			opensSubstitution: true,
		});
		body.segments.forEach((segment, i) => {
			const own = joinAt(body.joins, i);
			const join = i === firstOwn ? JOIN.OPEN : own;
			const chain = body.chains.get(i);
			const fallback = body.fallbacks[i] ?? null;
			const liftedFrom = body.liftedFrom.get(i);
			const opensSubstitution = body.substitutionOpens.has(i);
			lifted.push(
				chain?.head === i
					? {
							segment,
							join,
							fallback,
							liftedFrom,
							opensSubstitution,
							chainFromHead: shiftChain(chain, -i),
						}
					: { segment, join, fallback, liftedFrom, opensSubstitution },
			);
		});
		lifted.push({ segment: SCOPE_CLOSE, join: JOIN.OPEN });
	}
	return lifted;
}

/**
 * @typedef {Span & { backtick: "plain" | "escaped" | null, textAt: number[], backtickClose: number | undefined }} Place
 */

/**
 * @param {SegmentList} parsed
 * @param {string} [text]
 * @returns {(Place | null)[]}
 */
const placeSegments = (parsed, text = parsed.subject) =>
	placeFrom(parsed, text, 0);

/**
 * @param {SegmentList} parsed
 * @param {string} text
 * @param {number} start
 * @param {{ escapeDepth?: number, walksBodies?: boolean }} [options]
 * @returns {(Place | null)[]}
 */
function placeFrom(
	parsed,
	text,
	start,
	{ escapeDepth = 0, walksBodies = true } = {},
) {
	const { segments, lifted, spans } = parsed;
	const layout = heredocLayout(text, parsed.heredocLines, lineOf(text, start));
	/** @type {(Place | null)[]} */
	const places = [];
	/** @type {number | null} */
	let cursor = start;
	let liftedFrom = 0;
	/** @type {BodyWalk} */
	const walk = {
		bodyFrom: walksBodies ? start : null,
		frames: [],
		walksBodies,
		restarts: false,
		...layout,
	};
	const { skips } = walk;
	/** @type {(BacktickBody | null)[]} */
	const backtickBodies = [];
	segments.forEach((segment, i) => {
		if (isLifted(lifted, i) || walk.restarts) return;
		const liftedCount = i - liftedFrom;
		liftedFrom = i + 1;
		if (segment === SCOPE_OPEN || segment === SCOPE_CLOSE) {
			cursor = crossScope(parsed, i, {
				cursor,
				places,
				text,
				backtickBodies,
				plain: escapeDepth === 0,
				walk,
			});
			places.push(...new Array(liftedCount + 1).fill(null));
			return;
		}
		walk.restarts = walksBodies && hasForeignBody(parsed, i, walk);
		if (walk.restarts) return;
		const escapes = escapesFor(escapeDepth, backtickBodies);
		const place =
			cursor === null
				? null
				: withBacktickClose(
						seekSegment(
							asWritten(segment, spans),
							{ text, escapes },
							cursor,
							skips,
						),
						backtickBodies,
					);
		const bodyLifts = placeBodyLifts(
			parsed,
			i,
			{ text, escapeDepth: escapes.depth },
			{
				lineStarts: walk.heredocLineStarts,
				from: walk.bodyFrom,
				opener: place,
			},
		);
		walk.bodyFrom = bodyLifts.bodyFrom;
		places.push(
			...placeLifted(
				segment,
				{ spans, text, escapeDepth: escapes.depth },
				place,
				liftedCount - bodyLifts.places.length,
			),
			...bodyLifts.places,
			place,
		);
		cursor = place?.to ?? null;
	});
	return walk.restarts
		? placeFrom(parsed, text, start, { escapeDepth, walksBodies: false })
		: places;
}

/**
 * @param {SegmentList} parsed @param {number} scopeAt
 * @param {{ cursor: number | null, places: (Place | null)[], text: string, backtickBodies: (BacktickBody | null)[], plain: boolean, walk: BodyWalk }} at
 * @returns {number | null}
 */
function crossScope(
	parsed,
	scopeAt,
	{ cursor, places, text, backtickBodies, plain, walk },
) {
	const opens = parsed.segments[scopeAt] === SCOPE_OPEN;
	const closing = opens ? null : (backtickBodies.at(-1) ?? null);
	const next = passScope(opens, cursor, { places, text, backtickBodies });
	if (opens)
		enterBodyScope(parsed, scopeAt, backtickBodies.at(-1) ?? null, {
			text,
			plain,
			walk,
		});
	else leaveBodyScope(closing, walk);
	return next;
}

/**
 * @typedef {{ from: number | null, readsOwnBodies: boolean, walksOwnHeredoc: boolean }} BodyFrame
 * @typedef {{ bodyFrom: number | null, frames: BodyFrame[], walksBodies: boolean, restarts: boolean, skips: Map<number, number>, heredocLineStarts: number[] }} BodyWalk
 */

/**
 * @param {SegmentList} parsed @param {number} open
 * @param {BacktickBody | null} body
 * @param {{ text: string, plain: boolean, walk: BodyWalk }} at
 */
function enterBodyScope(parsed, open, body, { text, plain, walk }) {
	const readsOwnBodies = body !== null;
	const walksOwnHeredoc = readsOwnBodies && hasHeredocInScope(parsed, open);
	walk.frames.push({ from: walk.bodyFrom, readsOwnBodies, walksOwnHeredoc });
	if (!walksOwnHeredoc) return;
	if ((walk.bodyFrom ?? -1) > body.bodyStart) {
		walk.restarts = walk.walksBodies;
		return;
	}
	const readable = walk.bodyFrom !== null && plain && body.depth === 1;
	walk.bodyFrom = readable ? body.bodyStart : null;
	if (readable) addBacktickLayout(text, body, parsed.spans, walk);
}

/** @param {BacktickBody | null} closing @param {BodyWalk} walk */
function leaveBodyScope(closing, walk) {
	const frame = walk.frames.pop();
	if (
		frame?.walksOwnHeredoc &&
		closing !== null &&
		walk.bodyFrom !== null &&
		walk.bodyFrom > closing.closerEnd
	)
		walk.restarts = true;
	walk.bodyFrom = frame ? frame.from : null;
}

/**
 * @param {string} text @param {BacktickBody} body @param {string[]} spans
 * @param {BodyWalk} walk
 */
function addBacktickLayout(text, body, spans, walk) {
	const inside = text.slice(body.bodyStart, body.closerStart);
	const { heredocLines } = lexCommandLines(inside, spans);
	const layout = heredocLayout(
		text,
		heredocLines,
		lineOf(text, body.bodyStart),
	);
	for (const [from, to] of layout.skips) walk.skips.set(from, to);
	walk.heredocLineStarts = [
		...new Set([...walk.heredocLineStarts, ...layout.heredocLineStarts]),
	].sort((a, b) => a - b);
}

/** @param {string} text @param {number} at */
const lineOf = (text, at) => text.slice(0, at).split("\n").length - 1;

/**
 * @param {SegmentList} parsed @param {number} segIdx @param {BodyWalk} walk
 */
const hasForeignBody = (parsed, segIdx, walk) =>
	walk.frames.at(-1)?.readsOwnBodies === false &&
	segmentBodies(parsed, segIdx).length > 0;

/**
 * @param {SegmentList} parsed @param {number} open
 */
function hasHeredocInScope({ segments, heredocBodies }, open) {
	let depth = 0;
	for (let i = open; i < segments.length; i++) {
		if (segments[i] === SCOPE_OPEN) depth++;
		if (segments[i] === SCOPE_CLOSE && --depth === 0) return false;
		if (heredocBodies.has(i)) return true;
	}
	return false;
}

/**
 * @param {SegmentList} parsed @param {number} segIdx
 * @param {{ text: string, escapeDepth: number }} source
 * @param {{ lineStarts: number[], from: number | null, opener: Place | null }} walk
 * @returns {{ places: (Place | null)[], bodyFrom: number | null }}
 */
function placeBodyLifts(parsed, segIdx, source, { lineStarts, from, opener }) {
	const bodies = segmentBodies(parsed, segIdx);
	const liftCount = bodies.reduce((n, body) => n + body.liftCount, 0);
	/** @type {(Place | null)[]} */
	const unplaced = new Array(liftCount).fill(null);
	if (bodies.length === 0) return { places: unplaced, bodyFrom: from };
	if (opener === null || from === null)
		return { places: unplaced, bodyFrom: null };
	/** @type {(Place | null)[]} */
	const places = [];
	let cursor = Math.max(from, opener.to);
	for (const body of bodies) {
		const found = locateBody(source.text, body, cursor, lineStarts);
		if (found === null) return { places: unplaced, bodyFrom: null };
		cursor = found.next;
		if (body.expands)
			for (const sub of substitutionsFrom(body.text, 0, { quoted: false }))
				places.push(...placeSubstitution(sub, source, found.typedAt[sub.from]));
	}
	return places.length === unplaced.length
		? { places, bodyFrom: cursor }
		: { places: unplaced, bodyFrom: null };
}

/**
 * @param {SegmentList} parsed @param {number} segIdx
 * @returns {LiftedBody[]}
 */
const segmentBodies = (parsed, segIdx) => [
	...(parsed.heredocBodies.get(segIdx) ?? []),
	...(parsed.strayBodies.get(segIdx) ?? []),
];

/** @param {SegmentList} parsed @param {number} segIdx @returns {string[]} */
const expandingBodies = (parsed, segIdx) =>
	segmentBodies(parsed, segIdx)
		.filter((body) => body.expands)
		.map((body) => body.text);

/**
 * @param {Substitution} sub
 * @param {{ text: string, escapeDepth: number }} source
 * @param {number | undefined} bodyAt
 * @returns {(Place | null)[]}
 */
function placeSubstitution(sub, { text, escapeDepth }, bodyAt) {
	const parsed = parseWithoutVars(sub.text);
	const inner =
		bodyAt === undefined
			? parsed.segments.map(() => null)
			: placeFrom(parsed, text, bodyAt, {
					escapeDepth: escapeDepth + (sub.backtick ? 1 : 0),
				});
	return [null, ...inner, null];
}

/**
 * #7590
 * @param {string} text @param {HeredocBody} body @param {number} from
 * @param {number[]} heredocLineStarts
 * @returns {{ typedAt: number[], next: number } | null}
 */
function locateBody(text, body, from, heredocLineStarts) {
	const at = heredocLineStarts.find((lineStart) => lineStart >= from);
	if (at === undefined || body.text === "") return null;
	const typedAt = typedOffsets(text, body, at);
	const end = typedAt && lastEntry(typedAt, "typed body offset") + 1;
	if (!end || text[end] !== "\n" || !heredocLineStarts.includes(end + 1))
		return null;
	const eol = text.indexOf("\n", end + 1);
	return { typedAt, next: eol < 0 ? text.length : eol + 1 };
}

/**
 * #7590
 * @param {string} text @param {HeredocBody} body @param {number} at
 * @returns {number[] | null}
 */
function typedOffsets(text, body, at) {
	/** @type {number[]} */
	const typedAt = [];
	let t = at;
	for (let r = 0; r < body.text.length; r++) {
		const lineStart = r === 0 || body.text[r - 1] === "\n";
		if (lineStart && body.text[r] !== "\t") while (text[t] === "\t") t++;
		while (body.expands && isContinuation(text, t)) t += 2;
		if (text[t] !== body.text[r]) return null;
		typedAt.push(t++);
	}
	return typedAt;
}

/** @param {string} text @param {number} at */
const isContinuation = (text, at) =>
	text.startsWith("\\\n", at) &&
	hasOddTrailingBackslashes(text.slice(text.lastIndexOf("\n", at) + 1, at + 1));

/** @typedef {{ bodyStart: number, closerStart: number, closerEnd: number, depth: number }} BacktickBody */

/**
 * @param {number} escapeDepth @param {(BacktickBody | null)[]} backtickBodies
 * @returns {Escapes}
 */
function escapesFor(escapeDepth, backtickBodies) {
	const body = backtickBodies.findLast((b) => b !== null);
	return {
		depth: body ? Math.max(escapeDepth, body.depth) : escapeDepth,
		plainToo: escapeDepth === 0,
	};
}

/**
 * @param {Place | null} place
 * @param {(BacktickBody | null)[]} backtickBodies
 * @returns {Place | null}
 */
function withBacktickClose(place, backtickBodies) {
	if (!place) return null;
	const closes = backtickBodies.flatMap((body) =>
		body !== null && body.closerEnd > place.to ? [body.closerStart] : [],
	);
	return closes.length > 0
		? { ...place, backtickClose: Math.min(...closes) }
		: place;
}

/**
 * @param {boolean} opens
 * @param {number | null} cursor
 * @param {{ places: (Place | null)[], text: string, backtickBodies: (BacktickBody | null)[] }} walk
 * @returns {number | null}
 */
function passScope(opens, cursor, { places, text, backtickBodies }) {
	if (opens) {
		const opener = lastEntry(places, "place before a scope opener");
		const body = opener?.backtick ? placedBacktickBody(text, opener) : null;
		backtickBodies.push(body);
		return cursor !== null && body ? Math.max(cursor, body.bodyStart) : cursor;
	}
	const body = backtickBodies.pop();
	return cursor !== null && body ? Math.max(cursor, body.closerEnd) : cursor;
}

/**
 * @param {string} text @param {Place} place
 * @returns {BacktickBody | null}
 */
function placedBacktickBody(text, place) {
	const width = text.indexOf("`", place.to) - place.to + 1;
	const level = backtickLevel(width - 1);
	const bodyStart = place.to + width;
	const closerEnd =
		level > 0
			? escapedBacktickEnd(text, bodyStart, level)
			: backtickEnd(text, bodyStart);
	if (closerEnd < 0) return null;
	return {
		bodyStart,
		closerStart: closerEnd - width,
		closerEnd,
		depth: level + 1,
	};
}

/**
 * @param {string} text
 * @param {Map<number, number>} heredocLines
 * @param {number} firstLine
 * @returns {{ skips: Map<number, number>, heredocLineStarts: number[] }}
 */
function heredocLayout(text, heredocLines, firstLine) {
	/** @type {Map<number, number>} */
	const skips = new Map();
	/** @type {number[]} */
	const heredocLineStarts = [];
	let start = 0;
	text.split("\n").forEach((line, n) => {
		const end = heredocLines.get(n - firstLine);
		if (end !== undefined) heredocLineStarts.push(start);
		if (end) skips.set(start, start + end);
		start += line.length + 1;
	});
	return { skips, heredocLineStarts };
}

/**
 * @param {string} typed
 * @param {{ text: string, escapes: Escapes }} source
 * @param {number} from
 * @param {Map<number, number>} skips
 * @returns {Place | null}
 */
function seekSegment(typed, { text, escapes }, from, skips) {
	/** @type {number | null} */
	let at = from;
	while (at !== null) {
		const skipTo = skips.get(at);
		if (skipTo !== undefined) {
			at = skipTo;
			continue;
		}
		const place = matchUnder(typed, text, at, escapes);
		if (place) return place;
		at = pastJoin(text, at);
	}
	return null;
}

/** @typedef {{ depth: number, plainToo: boolean }} Escapes */

/**
 * @param {string} typed @param {string} text @param {number} at
 * @param {Escapes} escapes
 */
function matchUnder(typed, text, at, { depth, plainToo }) {
	if (depth === 0) return matchAt(typed, text, at, 0);
	const place = matchAt(typed, text, at, depth);
	return place ?? (plainToo ? matchAt(typed, text, at, 0) : null);
}

const CONTINUATION = /\\+\n/y;

/** @param {string} text @param {number} at */
function continuationAt(text, at) {
	CONTINUATION.lastIndex = at;
	return CONTINUATION.exec(text)?.[0];
}

/** @param {string} text @param {number} at */
function pastJoin(text, at) {
	const joined = continuationAt(text, at);
	if (joined !== undefined) return at + joined.length;
	if (text.charAt(at) === "#") {
		const eol = text.indexOf("\n", at);
		return eol < 0 ? text.length : eol;
	}
	return at < text.length && ";&|()`\n".includes(text.charAt(at))
		? at + 1
		: null;
}

/**
 * #6590
 * @param {string} text @param {number} at @param {string} typed @param {number} i
 */
function pastContinuations(text, at, typed, i) {
	let to = at;
	while (true) {
		const joined = continuationAt(text, to);
		if (joined === undefined) return to;
		const dropped =
			joined === "\\\n"
				? !hasOddTrailingBackslashes(text.slice(0, to)) &&
					!typed.startsWith(joined, i)
				: typed.charAt(i) !== "\\";
		if (!dropped) return to;
		to += joined.length;
	}
}

/**
 * @param {string} typed
 * @param {string} text
 * @param {number} from
 * @param {number} escapeDepth
 * @returns {Place | null}
 */
function matchAt(typed, text, from, escapeDepth) {
	const opener = escapeRun(escapeDepth);
	/** @type {number[]} */
	const textAt = [];
	let at = from;
	for (let i = 0; i < typed.length; i++) {
		at = pastContinuations(text, at, typed, i);
		if (typed.charAt(i) === "\n" && text.charAt(at) === "#")
			at = text.indexOf("\n", at);
		if ('"\\$`'.includes(typed.charAt(i)))
			at += escapePrefixLength(text, at, typed.charAt(i), escapeDepth);
		if (typed.charAt(i) === text.charAt(at)) {
			textAt.push(at++);
			continue;
		}
		const backtick = backtickOpenerAt(text, at, opener);
		return i === typed.length - 1 && typed.charAt(i) === "$" && backtick
			? { from, to: at, backtick, textAt, backtickClose: undefined }
			: null;
	}
	return { from, to: at, backtick: null, textAt, backtickClose: undefined };
}

/**
 * @param {string} text @param {number} at @param {string} opener
 * @returns {Place["backtick"]}
 */
function backtickOpenerAt(text, at, opener) {
	if (text.charAt(at) === "`") return "plain";
	return opener && text.startsWith(`${opener}\``, at) ? "escaped" : null;
}

/**
 * @param {string} text @param {number} at @param {string} char
 * @param {number} escapeDepth
 */
function escapePrefixLength(text, at, char, escapeDepth) {
	if ('"$'.includes(char)) {
		let run = 0;
		while (text.charAt(at + run) === "\\") run++;
		return text.charAt(at + run) === char && run < 2 ** escapeDepth ? run : 0;
	}
	for (let level = escapeDepth; level > 0; level--) {
		const run = escapeRun(level);
		if (text.startsWith(run + char, at)) return run.length;
	}
	return 0;
}

/**
 * @param {string} segment
 * @param {{ spans: string[], text: string, escapeDepth: number }} source
 * @param {Place | null} place
 * @param {number} liftedCount
 * @returns {(Place | null)[]}
 */
function placeLifted(
	segment,
	{ spans, text, escapeDepth },
	place,
	liftedCount,
) {
	/** @type {(Place | null)[]} */
	const unplaced = new Array(liftedCount).fill(null);
	if (place === null || liftedCount === 0) return unplaced;
	/** @type {(Place | null)[]} */
	const places = [];
	let typedAt = 0;
	scanSentinels(segment, (lit, idx) => {
		typedAt += lit.length;
		const span = idx === null ? undefined : spans[idx];
		if (span === undefined) return { text: "", stepPast: true };
		for (const sub of spanSubstitutions(span)) {
			places.push(
				...placeSubstitution(
					sub,
					{ text, escapeDepth },
					place.textAt[typedAt + sub.from],
				),
			);
		}
		typedAt += span.length + (isBareSpan(span) ? 0 : 1);
		return { text: "", stepPast: true };
	});
	return places.length === liftedCount ? places : unplaced;
}

/**
 * @typedef {object} Substitution
 * @property {string} text
 * @property {number} from
 * @property {number} to
 * @property {boolean} backtick
 */

/** @param {string} span @returns {Substitution[]} */
function spanSubstitutions(span) {
	if (isExtglobGroup(span))
		return substitutionsFrom(span, 2, { quoted: false, processes: true });
	const expansion = expansionOpenLength(span);
	if (!expansion && !span.startsWith('"')) return [];
	return substitutionsFrom(span, expansion || 1, { quoted: !expansion });
}

/**
 * @param {string} text @param {number} start
 * @param {{ quoted: boolean, processes?: boolean }} reading
 * @returns {Substitution[]}
 */
function substitutionsFrom(text, start, { quoted, processes = false }) {
	/** @type {Substitution[]} */
	const found = [];
	let i = start;
	let braces = 0;
	while (i >= 0 && i < text.length) {
		if (text.startsWith("${", i)) {
			braces++;
			i += 2;
			continue;
		}
		if (braces > 0 && text.charAt(i) === "}") braces--;
		const { next, sub } = scanSubstitution(text, i, {
			quoted: quoted && braces === 0,
			processes: processes && braces === 0,
		});
		if (sub !== null) found.push(sub);
		i = next;
	}
	return found;
}

/** @param {string} body @param {boolean} quoted */
const backtickCommand = (body, quoted) =>
	unescapeAmong(body, backtickEscapes(quoted));

/**
 * @param {string} span
 * @param {number} i
 * @param {{ quoted: boolean, processes: boolean }} at
 * @returns {{ next: number, sub: Substitution | null }}
 */
function scanSubstitution(span, i, { quoted, processes }) {
	const c = span.charAt(i);
	if (c === "\\") return { next: i + 2, sub: null };
	if (c === "`") {
		const next = backtickEnd(span, i + 1);
		if (next < 0) return { next: -1, sub: null };
		const text = backtickCommand(span.slice(i + 1, next - 1), quoted);
		return {
			next,
			sub: { text, from: i + 1, to: next - 1, backtick: true },
		};
	}
	const process = processes && isProcessSubstitution(span.slice(i, i + 2));
	if (!process && !span.startsWith("$(", i)) return { next: i + 1, sub: null };
	const end = Lexer.substitutionEnd(span, i + 2);
	if (end < 0) return { next: -1, sub: null };
	if (!process && span.charAt(i + 2) === "(") return { next: i + 3, sub: null };
	const text = span.slice(i + 2, end - 1);
	return {
		next: end,
		sub: { text, from: i + 2, to: end - 1, backtick: false },
	};
}

/**
 * @typedef {{ expands: boolean, text: string }} HeredocBody
 * @typedef {{ line: string, slots: HeredocBody[] }} CommandLine
 * @typedef {{ inOrder: HeredocBody[], stray: HeredocBody[] }} ReadBodies
 * @typedef {import("./shell-lexer.js").Heredoc & { slot: HeredocBody }} Heredoc
 * @typedef {import("./shell-lexer.js").BacktickFrame} BacktickFrame
 */

/** @param {string} subject @param {InstanceType<typeof Lexer>} lx */
function parseCommandLines(subject, lx) {
	/** @type {Map<number, number>} */
	const heredocLines = new Map();
	/** @type {CommandLine[]} */
	const commandLines = [];
	/** @type {Heredoc[]} */
	let open = [];
	/** @type {Waiting[]} */
	let waiting = [];
	/** @type {string[]} */
	let body = [];
	/** @type {Nest[]} */
	const nests = [];
	let held = "";
	let pending = "";
	/** @param {Heredoc} heredoc */
	const closeBody = (heredoc) => {
		if (pending) body.push(pending);
		pending = "";
		heredoc.slot.text = body.join("\n");
		body = [];
	};
	/** @param {string} raw @param {number} idx */
	const pastHeredoc = (raw, idx) => {
		const [heredoc] = open;
		if (!heredoc) return raw;
		const line = pending + raw;
		const joined = continuedBodyLine(heredoc, line);
		pending = joined ?? "";
		if (joined !== null) {
			heredocLines.set(idx, raw.length);
			return null;
		}
		const { rest, text } = heredocBodyEnd(heredoc, line);
		heredocLines.set(idx, Math.max(0, raw.length - (rest ?? "").length));
		if (text) body.push(text);
		if (rest === null) return null;
		closeBody(heredoc);
		open = rest ? [] : open.slice(1);
		return rest || null;
	};
	subject.split("\n").forEach((raw, idx) => {
		const rest = pastHeredoc(raw, idx);
		if (rest === null) return;
		const line = held + rest;
		held = "";
		const joining = lexJoiningWidth(lx, line);
		if (joining > 0) {
			held = line.slice(0, -joining);
			return;
		}
		lx.lex("\n");
		if (lx.arith) {
			commandLines.push({ line, slots: [] });
			return;
		}
		const openParens = trackNesting(nests, lx.out);
		const inSubst = isInSubstitution(nests);
		const opened = openHeredocs(lx, inSubst, openParens);
		commandLines.push({ line, slots: opened.slots });
		const atSubscriptLevel = lx.isAtSubscriptLevel();
		const isDue = (/** @type {Waiting} */ { depth }) =>
			depth >= nests.length && lx.frames === "" && !atSubscriptLevel;
		const isHeld = (/** @type {OpenerRead} */ { deferred }) =>
			deferred || atSubscriptLevel;
		const due = waiting.filter(isDue);
		waiting = [
			...waiting.filter((d) => !isDue(d)),
			...opened.heredocsRead.filter(isHeld).map(({ heredoc, holding }) => ({
				heredoc,
				depth: nests.length - holding,
			})),
		];
		open = [
			...due.map(({ heredoc }) => ({ ...heredoc, inSubst })),
			...opened.heredocsRead
				.filter((read) => !isHeld(read))
				.map(({ heredoc }) => heredoc),
		];
	});
	if (held) commandLines.push({ line: held, slots: [] });
	open.forEach(closeBody);
	return { commandLines, heredocLines };
}

/** @param {Heredoc} heredoc @param {string} line */
function continuedBodyLine(heredoc, line) {
	const joins = heredoc.slot.expands && hasOddTrailingBackslashes(line);
	return joins ? line.slice(0, -1) : null;
}

/**
 * @param {Heredoc} heredoc @param {string} line
 * @returns {{ rest: string | null, text: string }}
 */
function heredocBodyEnd(heredoc, line) {
	const semi = { ...heredoc, term: `${heredoc.term};`, inSubst: false };
	const ends = [
		heredocEnd(line, heredoc),
		heredocEnd(line, semi) >= 0 ? line.length : -1,
	].filter((at) => at >= 0);
	if (ends.length === 0)
		return {
			rest: null,
			text: heredoc.dash ? line.replace(/^\t+/, "") : line,
		};
	return { rest: line.slice(Math.min(...ends)), text: "" };
}

/**
 * @typedef {{ kind: "subst" | "group" | "tick", body: InstanceType<typeof BodyWords> }} Nest
 */

/**
 * @param {Nest[]} nests
 * @returns {boolean}
 */
function isInSubstitution(nests) {
	const sinceTick = nests.slice(
		nests.findLastIndex((n) => n.kind === "tick") + 1,
	);
	return sinceTick.some((n) => n.kind === "subst");
}

/** @typedef {{ at: number, kind: Nest["kind"] }} OpenParen */

/**
 * @param {Nest[]} nests @param {string} mask
 * @returns {OpenParen[]}
 */
function trackNesting(nests, mask) {
	/** @type {Map<Nest, number>} */
	const parenAt = new Map();
	let from = 0;
	for (let j = 0; j < mask.length; j++) {
		const c = mask.charAt(j);
		if (c === "\\") j++;
		if (!"()`\n".includes(c)) continue;
		nests.at(-1)?.body.feed(mask.slice(from, j));
		from = j + 1;
		const paren = stepNesting(
			nests,
			c,
			SUBSTITUTION_SIGIL.test(mask.charAt(j - 1)),
		);
		if (paren) parenAt.set(paren, j);
	}
	nests.at(-1)?.body.feed(mask.slice(from));
	return nests.flatMap((n) => {
		const at = parenAt.get(n);
		return at === undefined ? [] : [{ at, kind: n.kind }];
	});
}

/**
 * @param {Nest[]} nests @param {string} c
 * @param {boolean} afterSigil
 * @returns {Nest | null}
 */
function stepNesting(nests, c, afterSigil) {
	const body = nests.at(-1)?.body;
	if (c === "\n") body?.endWord(true);
	else if (c === "`" && nests.some((n) => n.kind === "tick"))
		nests.splice(nests.findLastIndex((n) => n.kind === "tick"));
	else if (c === "`") {
		body?.markQuoted(c);
		nests.push({ kind: "tick", body: new BodyWords() });
	} else if (c === "(" && body?.feedOpenParen() !== "pattern") {
		/** @type {Nest} */
		const paren = {
			kind: afterSigil ? "subst" : "group",
			body: new BodyWords(),
		};
		nests.push(paren);
		return paren;
	} else if (c === ")" && body?.feedCloseParen() !== "pattern") {
		nests.pop();
		nests.at(-1)?.body.feedChildClose();
	}
	return null;
}

/** @param {InstanceType<typeof Lexer>} lx @param {string} line */
function lexJoiningWidth(lx, line) {
	const saved = line.endsWith("\\") ? lx.save() : null;
	if (!lx.arith) lx.out = "";
	lx.lex(line);
	const width = lx.continuationWidth();
	if (width > 0 && saved) lx.load(saved);
	return width;
}

/** @param {string} line */
const hasOddTrailingBackslashes = (line) => endRun(line, "\\").length % 2 === 1;

const HEREDOC_OPERATOR = /(?<!<)<<(?!<)(-?)[ \t\n\v\f\r]*/g;

/** @param {string} mask @param {string[]} spans */
function heredocOpeners(mask, spans) {
	const unarithmetic = mask.replace(/\$\[[^\]]*\]?/g, (m) =>
		" ".repeat(m.length),
	);
	return [...unarithmetic.matchAll(HEREDOC_OPERATOR)].flatMap((opener) => {
		const after = asWritten(mask.slice(opener.index + opener[0].length), spans);
		const delimiter = parseHeredocDelimiter(after, 0);
		if (!delimiter) return [];
		const written = after.slice(0, delimiter.end);
		return [
			{
				at: opener.index,
				term: delimiter.word,
				dash: requiredGroup(opener, 1, HEREDOC_OPERATOR),
				expands: isExpandingDelimiter(written),
			},
		];
	});
}

/**
 * @typedef {{ heredoc: Heredoc, holding: number, deferred: boolean }} OpenerRead
 * @typedef {{ heredoc: Heredoc, depth: number }} Waiting
 */

/**
 * @param {InstanceType<typeof Lexer>} lx @param {boolean} inSubst
 * @param {OpenParen[]} openParens
 * @returns {{ slots: HeredocBody[], heredocsRead: OpenerRead[] }}
 */
function openHeredocs(lx, inSubst, openParens) {
	const mask = lx.out;
	/** @type {HeredocBody[]} */
	const slots = [];
	/** @type {OpenerRead[]} */
	const heredocsRead = [];
	for (const { at, term, dash, expands } of heredocOpeners(mask, lx.spans)) {
		const slot = { expands, text: "" };
		slots.push(slot);
		const openTick = lx.inBackticks ? backticksFrom(mask, at).slice(-1) : [];
		const holdsFrom = Math.min(
			...openParens
				.filter((paren) => paren.at > at && paren.kind === "subst")
				.map((paren) => paren.at),
			...openTick,
		);
		const holding =
			openParens.filter((paren) => paren.at >= holdsFrom).length +
			openTick.length;
		heredocsRead.push({
			heredoc: { term, dash, inSubst, slot },
			holding,
			deferred: holding > 0 || lx.frames !== "",
		});
	}
	return { slots, heredocsRead };
}

/** @param {string} text @param {number} from */
function backticksFrom(text, from) {
	/** @type {number[]} */
	const at = [];
	for (let j = backtickEnd(text, from); j >= 0; j = backtickEnd(text, j))
		at.push(j - 1);
	return at;
}

/**
 * @typedef {CommandLine & { body: { expands: boolean } | null, backticks: BacktickFrame | null, opener: string }} PendingLine
 */

/** @type {HeredocBody} */
const UNOPENED = Object.freeze({ expands: false, text: "" });

/**
 * @param {CommandLine[]} commandLines
 * @param {InstanceType<typeof Lexer>} lx
 * @param {string[]} spans
 * @returns {{ kept: string[], bodies: ReadBodies, paths: (FallbackPath | null)[] }}
 */
function joinLogicalLines(commandLines, lx, spans) {
	/** @type {string[]} */
	const kept = [];
	/** @type {(FallbackPath | null)[]} */
	const paths = [];
	/** @type {ReadBodies} */
	const bodies = { inOrder: [], stray: [] };
	/** @type {PendingLine[]} */
	let pending = [];
	const splitter = buildFallbackSplitter(lx, spans);
	/** @param {string[]} texts @param {HeredocBody[]} slots @param {FallbackPath | null} [path] */
	const keep = (texts, slots, path = null) => {
		endHoldUnlessInert(texts);
		kept.push(...texts);
		paths.push(...texts.map(() => path));
		lx.keepScopesOf(`${texts.join("\n")}\n`);
		const shown = slotsShown(texts.join("\n"), slots, spans);
		bodies.inOrder.push(...shown.inOrder);
		bodies.stray.push(...shown.stray);
	};
	const keepPerLine = (final = false) => {
		const handedBack = splitter.mask(pending, final, keep);
		pending = [];
		lx.reset();
		if (handedBack === null) return;
		pending.push({ ...handedBack, body: null, backticks: null, opener: "" });
		lx.lex(handedBack.line);
	};
	const verdictOf = absorbVerdicts(lx, spans);
	let liftOwed = false;
	/** @param {string} line @returns {LineVerdict} */
	const lineVerdict = (line) => {
		if (splitter.isSplitOpen()) return SPLIT;
		return pending.length > 0 ? verdictOf(line) : KEPT;
	};
	/** @param {string} line @param {HeredocBody[]} slots @returns {boolean} */
	const lexLine = (line, slots) => {
		const inBody = lx.inBackticks ? pending.at(-1) : undefined;
		if (inBody) {
			inBody.line += `\n${line}`;
			inBody.slots = [...inBody.slots, ...slots];
			lx.lex(`\n${line}`);
			return true;
		}
		const { verdict, body } = lineVerdict(line);
		pending.push({
			line,
			slots,
			body,
			backticks: lx.backtickFrame(),
			opener: lx.outerOpeners(),
		});
		if (verdict === "split") {
			keepPerLine();
			return false;
		}
		if (verdict === "checkLift") liftOwed = true;
		lx.lex(line);
		return true;
	};
	const keepJoinedUnlessLiftFails = () => {
		if (liftOwed && !isEveryGuardedWalked(lx.out, pending, spans))
			keepPerLine();
		else {
			keep(
				[lx.out],
				pending.flatMap((p) => p.slots),
			);
			pending = [];
			lx.reset();
		}
		liftOwed = false;
	};
	lx.reset();
	for (const { line, slots } of commandLines) {
		if (!lexLine(line, slots)) continue;
		if (lx.open() || isInJoinedWordSubstitution(lx, spans)) continue;
		keepJoinedUnlessLiftFails();
	}
	if (lx.inBackticks && !lx.hasOpenSubscript()) keepJoinedUnlessLiftFails();
	keepPerLine(true);
	const unclosed = splitter.drain();
	if (unclosed) keep(unclosed.texts, unclosed.slots, unclosed.path);
	return { kept, bodies, paths };
}

/**
 * @param {string} text @param {HeredocBody[]} slots @param {string[]} spans
 * @returns {ReadBodies}
 */
function slotsShown(text, slots, spans) {
	const shown = flatSegments(text).reduce(
		(n, segment) => n + heredocOpeners(segment, spans).length,
		0,
	);
	const unopened = Math.max(0, shown - slots.length);
	return {
		inOrder: [...slots.slice(0, shown), ...new Array(unopened).fill(UNOPENED)],
		stray: slots.slice(shown),
	};
}

/**
 * @typedef {"keep" | "split" | "checkLift"} Verdict
 * @typedef {{ verdict: Verdict, body: { expands: boolean } | null }} LineVerdict
 */

/** @type {LineVerdict} */
const KEPT = Object.freeze({ verdict: "keep", body: null });

/** @type {LineVerdict} */
const SPLIT = Object.freeze({ verdict: "split", body: null });

/**
 * @param {InstanceType<typeof Lexer>} lx @param {string[]} spans
 * @returns {(line: string) => LineVerdict}
 */
function absorbVerdicts(lx, spans) {
	const commandVerdict = commandVerdicts(lx, spans);
	return (line) => {
		lx.lex("\n");
		const body = lx.isHeredocEnd(line) ? null : lx.heredocFrame();
		if (!body) return { verdict: commandVerdict(line), body };
		const runs = body.expands && isBodyAbsorbed(line, spans);
		return { verdict: runs ? "checkLift" : "keep", body };
	};
}

/**
 * @param {InstanceType<typeof Lexer>} lx @param {string[]} spans
 * @returns {(line: string) => Verdict}
 */
function commandVerdicts(lx, spans) {
	let heldAt = "";
	let held = false;
	let liftsBody = false;
	/** @type {(line: string) => boolean} */
	let isAbsorbed = () => false;
	return (line) => {
		const at = `${lx.opens}${lx.frames}`;
		if (heldAt !== at) {
			heldAt = at;
			liftsBody =
				lx.isInSubstitutionBody() || isScriptOpenInSubstitutionBody(lx, spans);
			held = liftsBody || isJoinHeld(lx, spans);
			isAbsorbed = openAbsorber(lx, spans);
		}
		if (!isAbsorbed(line)) return "keep";
		if (lx.isHeredocEnd(line)) return "checkLift";
		if (!held) return "split";
		return liftsBody ? "checkLift" : "keep";
	};
}

/** @param {InstanceType<typeof Lexer>} lx @param {string[]} spans @returns {(line: string) => boolean} */
function openAbsorber(lx, spans) {
	if (!lx.frames || !isShellScriptOpen(lx, spans))
		return (line) => isCommandAbsorbed(framedPart(lx, line), spans);
	if (isScriptTextAbsorbed(openingScriptText(lx), spans)) return () => true;
	const decode = openScriptDecoder(lx);
	return (line) =>
		isScriptTextAbsorbed(scriptLinePart(lx, line, decode), spans);
}

/** @param {InstanceType<typeof Lexer>} lx */
function openingScriptText(lx) {
	const { wordSoFar } = splitAtOpenWord(lx);
	return withScratchSpans(
		lx.spans,
		() => scriptWordValue(lx.clone(), lx.prefix.length - wordSoFar.length).text,
	);
}

/** #6597 @param {string} text @param {string[]} spans @returns {boolean} */
function isScriptTextAbsorbed(text, spans) {
	return withScratchSpans(spans, () => {
		const inner = new Lexer(spans);
		return (
			isMaskedAbsorbed(maskText(inner, text), spans, true) ||
			(inner.frames !== "" &&
				isShellScriptOpen(inner, spans) &&
				isScriptTextAbsorbed(openingScriptText(inner), spans))
		);
	});
}

/** @param {InstanceType<typeof Lexer>} lx @returns {(text: string) => string} */
function openScriptDecoder(lx) {
	if (lx.isInAnsiCQuote()) return decodeAnsiC;
	return lx.isInDoubleQuote() ? decodeDoubleEscapes : undecoded;
}

/** #6591 @param {InstanceType<typeof Lexer>} lx @param {string} line @param {(text: string) => string} decode */
function scriptLinePart(lx, line, decode) {
	const tracker = lx.clone();
	const { closed, wordFrom } = lexScriptLine(tracker, line);
	if (closed < 0) return decode(line);
	return (
		decode(line.slice(0, closed - 1)) + scriptWordValue(tracker, wordFrom).text
	);
}

/**
 * @param {InstanceType<typeof Lexer>} tracker @param {string} line
 * @returns {{ closed: number, wordFrom: number, end: number }}
 */
function lexScriptLine(tracker, line) {
	const closed = tracker.lexFrameEnd(line, 0);
	if (closed < 0) return { closed, wordFrom: -1, end: -1 };
	const wordFrom = tracker.out.length;
	const wordEnd = tracker.clone().lexWordEnd(line.slice(closed));
	const end = wordEnd < 0 ? -1 : closed + wordEnd;
	tracker.lex(line.slice(closed, end < 0 ? line.length : end));
	return { closed, wordFrom, end };
}

/** @param {string} text */
const undecoded = (text) => text;

/** @param {string} text */
const decodeDoubleEscapes = (text) => unescapeAmong(text, DOUBLE_ESCAPES);

/** @param {InstanceType<typeof Lexer>} lx @param {string} line */
const framedPart = (lx, line) => {
	if (!lx.frames) return line;
	const end = lx.clone().lexFrameEnd(line, 0);
	return end < 0 ? line : line.slice(0, end);
};

/**
 * #6767 @param {string} segment @param {string[]} spans
 * @param {{ bare: boolean, unwrapHeads: boolean }} opts
 */
function guardedWords(segment, spans, { bare, unwrapHeads }) {
	const { words, wi, ran } = commandWords(segment, { bare });
	const run = words.slice(wi);
	if (!ran) return null;
	const heads = unwrapHeads ? unwrappedHeads(run, spans) : run.slice(0, 1);
	return heads.some((head) => isGuardedHead(head, spans)) ? run : null;
}

/** @param {string} head @param {string[]} spans */
const isGuardedHead = (head, spans) =>
	GUARDED_HEADS.includes(basename(literal(head, spans).text));

/** #6597 @param {string[]} run @param {string[]} spans */
const unwrappedHeads = (run, spans) =>
	unwrap(run, spans).flatMap(({ words: [head] }) =>
		head === undefined ? [] : [head],
	);

/** @param {string} line @param {string[]} spans */
const isCommandAbsorbed = (line, spans) =>
	withScratchSpans(spans, () =>
		isMaskedAbsorbed(maskText(new Lexer(spans), line), spans, false),
	);

/** #6732 #6864 @param {string} masked @param {string[]} spans @param {boolean} inScript */
function isMaskedAbsorbed(masked, spans, inScript) {
	const segments = flatSegments(relexedText(masked, spans));
	const opening = segments.findIndex(
		(seg) =>
			!isMarkSegment(seg) && commandWords(seg, { bare: true }).words.length > 0,
	);
	return segments.some(
		(seg, i) =>
			guardedWords(seg, spans, {
				bare: !inScript && i <= opening,
				unwrapHeads: inScript || i > opening,
			}) !== null ||
			liftSubstitutions(seg, spans).some(
				({ segment }) =>
					guardedWords(segment, spans, {
						bare: true,
						unwrapHeads: true,
					}) !== null,
			),
	);
}

/** @param {JoinedSegment[]} segments @param {string[]} spans */
const guardedOf = (segments, spans) =>
	segments.flatMap(({ segment }) => {
		const run = guardedWords(segment, spans, {
			bare: true,
			unwrapHeads: false,
		});
		return run ? asWritten(run.join(" "), spans) : [];
	});

/** @param {string} masked @param {string[]} spans */
const guardedRuns = (masked, spans) => {
	const relexed = relexedText(masked, spans);
	return guardedOf(
		joinedSegments(relexed, parseJoins(relexed)).flatMap((seg) =>
			withLifted(seg, spans),
		),
		spans,
	);
};

/** @param {string} line @param {string[]} spans */
const bodyRuns = (line, spans) =>
	guardedOf(
		liftInner(substitutionsFrom(line, 0, { quoted: false }), spans),
		spans,
	);

/** @param {string} line @param {string[]} spans */
const isBodyAbsorbed = (line, spans) =>
	withScratchSpans(spans, () => bodyRuns(line, spans).length > 0);

/** @param {string[]} unmatched @param {(run: string) => boolean} matches */
function takeRun(unmatched, matches) {
	const at = unmatched.findIndex(matches);
	if (at < 0) return false;
	unmatched.splice(at, 1);
	return true;
}

/** @param {string} line @param {boolean} quoted @returns {string} */
function buildSubstitutionLine(line, quoted) {
	const end = backtickEnd(line, 0);
	const command = end < 0 ? line : line.slice(0, end - 1);
	const rest = end < 0 ? "" : `)${line.slice(end)}`;
	return `$(${backtickCommand(command, quoted)}${rest}`;
}

/**
 * @param {string} line @param {PendingLine["backticks"]} backticks @param {string} opener
 */
const aloneReading = (line, backticks, opener) =>
	opener + (backticks ? buildSubstitutionLine(line, backticks.quoted) : line);

/** @param {string} cut @param {string} run */
const isCutOf = (cut, run) =>
	run.startsWith(cut) ||
	(cut.endsWith("$") && run.startsWith(`${cut.slice(0, -1)}\``));

/** @param {string} joined @param {PendingLine[]} lines @param {string[]} spans */
const isEveryGuardedWalked = (joined, lines, spans) =>
	withScratchSpans(spans, () => {
		const unmatched = guardedRuns(joined, spans);
		return lines.every(({ line, body, backticks, opener }) => {
			if (body)
				return (body.expands ? bodyRuns(line, spans) : []).every((run) =>
					takeRun(unmatched, (w) => w === run),
				);
			const lx = new Lexer(spans);
			const alone = aloneReading(line, backticks, opener);
			const runs = guardedRuns(maskText(lx, alone), spans);
			const cut = lx.open() ? runs.pop() : undefined;
			return (
				runs.every((run) => takeRun(unmatched, (w) => w === run)) &&
				(cut === undefined || takeRun(unmatched, (w) => isCutOf(cut, w)))
			);
		});
	});

const SPACE_OR_TAB = " \t";

/** @param {string} text @param {number} i */
const isWordBreakAt = (text, i) =>
	SPACE_OR_TAB.includes(text.charAt(i)) &&
	!hasOddTrailingBackslashes(text.slice(0, i));

/** @param {InstanceType<typeof Lexer>} lx @param {string} [prefix] */
function splitAtOpenWord(lx, prefix = lx.prefix) {
	const { words, bodies, leadLength, lineStart } = lx.blankedViews(prefix);
	const segment = lastEntry(flatten(words), "flattened segment");
	let wordStart = segment.length;
	while (wordStart > 0 && !isWordBreakAt(segment, wordStart - 1)) wordStart--;
	const segmentStart = words.length - segment.length;
	const at = segmentStart + wordStart;
	return {
		before: bodies.slice(segmentStart, at),
		wordSoFar: prefix.slice(Math.max(at, lineStart) - leadLength),
		wordAsRead: bodies.slice(at),
		beforeSegment: bodies.slice(0, segmentStart),
	};
}

/** @typedef {{ flag: RegExp, attached: RegExp, value: RegExp }} ProseFlags */

/** @param {string} shortRe @param {string} longRe @param {string} [valueRe] @returns {ProseFlags} */
const proseFlags = (shortRe, longRe, valueRe = "") => ({
	flag: new RegExp(`^(?:-${shortRe}|--(?:${longRe}))$`),
	attached: new RegExp(`^(?:-${shortRe}|--(?:${longRe})=)${valueRe}`),
	value: new RegExp(`^${valueRe}`),
});

const CLOSED_PIECES = `(?:\\$?${QUOTED}[0-9]+${SENTINEL_BYTE}|\\\\[\\s\\S])*\\$?$`;
const ANY_PROSE_FLAGS = proseFlags("m", "message", CLOSED_PIECES);
const GIT_PROSE_FLAGS = proseFlags("[A-Za-z]*m", "message");
/** #6925 */
const GH_ARGUMENTLESS_SHORTS = new Map([
	["pr create", "defw"],
	["pr comment", "ew"],
	["pr merge", "dmrs"],
	["pr review", "acr"],
	["issue create", "ew"],
	["issue comment", "ew"],
	["release create", "dp"],
	["secret set", "u"],
]);

/** @param {string} shorts @param {boolean} release @returns {ProseFlags[]} */
function buildGhProseFlags(shorts, release) {
	const ahead = shorts === "" ? "" : `[${shorts}]*`;
	const sets = [ANY_PROSE_FLAGS, proseFlags(`${ahead}[bt]`, "body|title")];
	return release ? [...sets, proseFlags(`${ahead}n`, "notes")] : sets;
}

const GH_PROSE_FLAGS = buildGhProseFlags("", false);
// #6735
const GH_RELEASE_PROSE_FLAGS = buildGhProseFlags("", true);
const GH_COMMAND_PROSE_FLAGS = new Map(
	[...GH_ARGUMENTLESS_SHORTS].map(([command, shorts]) => [
		command,
		buildGhProseFlags(shorts, command.startsWith("release ")),
	]),
);
const GIT_MESSAGE_SUBCOMMANDS = new Set([
	"commit",
	"merge",
	"notes",
	"stash",
	"tag",
]);

/** #6595 */
const MESSAGE_COMMANDS = new Set(["git", "gh"]);

/** #6613 */
const GH_SELF_CONTAINED_SUBCOMMANDS = new Set([
	"pr",
	"issue",
	"release",
	"project",
	"secret",
	"variable",
]);

/** @param {ReturnType<typeof literal>[]} lits @param {string} sub */
function isGhFlagUnsure(lits, sub) {
	const selfContained = GH_SELF_CONTAINED_SUBCOMMANDS.has(sub);
	return lits.some((l) => (l.known ? l.text === "--" : !selfContained));
}

/** @param {ReturnType<typeof literal>[]} lits @returns {ProseFlags[]} */
function ghRunProseFlags(lits) {
	const sub = lits[1]?.known ? lits[1].text : "";
	if (isGhFlagUnsure(lits, sub)) return [ANY_PROSE_FLAGS];
	const verb = lits[2]?.known ? lits[2].text : "";
	return (
		GH_COMMAND_PROSE_FLAGS.get(`${sub} ${verb}`) ??
		(sub === "release" ? GH_RELEASE_PROSE_FLAGS : GH_PROSE_FLAGS)
	);
}

/** @param {string[]} run @param {string[]} spans @returns {ProseFlags[]} */
function runProseFlags(run, spans) {
	const { ws } = buildStrippedRun(run, spans);
	const lits = ws.map((w) => literal(w, spans));
	const texts = lits.map((l) => l.text);
	const [first] = texts;
	if (first === undefined) return [ANY_PROSE_FLAGS];
	const head = afterSlash(first);
	if (PARALLEL_NAMES.has(head)) return [];
	const named = texts.findIndex((t) => MESSAGE_COMMANDS.has(afterSlash(t)));
	const wrappers = named < 0 ? texts : texts.slice(0, named);
	if (wrappers.includes("eval")) return [];
	if (head === "gh") return ghRunProseFlags(lits);
	const git = gitRunWords(ws, spans);
	return git !== null && GIT_MESSAGE_SUBCOMMANDS.has(git.sub)
		? [ANY_PROSE_FLAGS, GIT_PROSE_FLAGS]
		: [ANY_PROSE_FLAGS];
}

/** @param {InstanceType<typeof Lexer>} lx */
function isMessageOpen(lx) {
	const { before, wordAsRead } = splitAtOpenWord(lx);
	const inArray = lx.isInArray();
	const { words, wi, ran } = commandWords(before);
	if (!ran) return false;
	const flag = lastEntry(words, "command word");
	const opensOwnFlag = wordAsRead.startsWith("-");
	const flagSets = inArray
		? [ANY_PROSE_FLAGS]
		: runProseFlags(words.slice(wi), lx.spans);
	return flagSets.some(
		(p) =>
			p.attached.test(wordAsRead) ||
			(!opensOwnFlag && p.value.test(wordAsRead) && p.flag.test(flag)),
	);
}

const PLAIN_SCRIPT = /^[\w/.,:+@%^ \t\n;&|-]*$/;
const PLAIN_OPTION = /^[\w+=.,:/@%-]*$/;
const EVALUATING_OPTION =
	/^(?:--(?:rcfile|init-file|login|interactive|debugger)|[-+][^-]*[ilx]|(?:xtrace|extdebug)$)/;

/** @param {WordRead} word */
const isPlainOptionWord = ({ text, known }) =>
	known && PLAIN_OPTION.test(text) && !EVALUATING_OPTION.test(text);

const PLAIN_WRAPPERS = new Set(["sudo", "command", "nohup", "nice"]);

const INERT_COMMANDS = new Set([
	"cd",
	"pwd",
	"true",
	"false",
	":",
	"echo",
	"ls",
	"mkdir",
	"exit",
]);

/** @param {string} text */
const isPlainInertText = (text) =>
	PLAIN_SCRIPT.test(text) && isInertScript(text);

/** @param {string} text */
const isInertScript = (text) =>
	text.split(/[;&|\n]+/).every((segment) => {
		const head = entryAt(segment.trim().split(/[ \t]+/), 0, "command head");
		return head === "" || INERT_COMMANDS.has(head);
	});

/** #6811 @param {InstanceType<typeof Lexer>} lx @param {string[]} spans @param {string} [prefix] */
function isInertScriptArgumentOpen(lx, spans, prefix) {
	if (splicePass === null || !splicePass.holdable) return false;
	const { words, wi, ran, beforeSegment } = openCommandWords(lx, prefix);
	if (!ran || wi !== 0 || beforeSegment.trim() !== "") return false;
	const literals = words.map((w) => literal(w, spans));
	const texts = literals.map((l) => l.text);
	const head = texts.findIndex((t) => !PLAIN_WRAPPERS.has(t));
	if (head < 0) return false;
	const shell = afterSlash(entryAt(texts, head, "shell head"));
	const at = shellStringAt(shell, texts.slice(head + 1));
	if (at === null) return false;
	const script = literals[head + 1 + at];
	if (script === undefined) return false;
	const options = literals.slice(head + 1, head + 1 + at);
	if (!options.every(isPlainOptionWord)) return false;
	const { text, known } = script;
	return known && isPlainInertText(text);
}

/** @param {InstanceType<typeof Lexer>} lx @param {string[]} spans */
const isDataWordOpen = (lx, spans) =>
	lx.frames !== "" &&
	(isMessageOpen(lx) || isInertScriptArgumentOpen(lx, spans));

/** @param {InstanceType<typeof Lexer>} lx @param {string[]} spans */
const isJoinHeld = (lx, spans) =>
	lx.hasOpenSubscript() || isDataWordOpen(lx, spans) || isScriptOpen(lx, spans);

/** #6717 @param {InstanceType<typeof Lexer>} lx @param {string[]} spans */
function isScriptOpenInSubstitutionBody(lx, spans) {
	const text = lx.substitutionBodyAroundOpenFrame();
	if (text === null) return false;
	return withScratchSpans(spans, () => {
		const body = new Lexer(spans);
		body.lex(text);
		return body.frames !== "" && isShellScriptOpen(body, spans);
	});
}

/** @param {InstanceType<typeof Lexer>} lx @param {string} [prefix] @returns {string[] | null} */
function quoteOpenerRun(lx, prefix) {
	const { words, wi, ran } = openCommandWords(lx, prefix);
	return ran ? words.slice(wi) : null;
}

/** @param {InstanceType<typeof Lexer>} lx @param {string} [prefix] */
function openCommandWords(lx, prefix) {
	const { before, beforeSegment } = splitAtOpenWord(lx, prefix);
	return { ...commandWords(before), beforeSegment };
}

/** #6698 #6811 @param {InstanceType<typeof Lexer>} lx @param {string[]} spans */
function isInJoinedWordSubstitution(lx, spans) {
	const lexed = lx.masked();
	return lx.openSubstitutionStarts().some((at) => {
		const prefix = lexed.slice(0, at);
		return (
			isShellScriptOpen(lx, spans, prefix) ||
			isInertScriptArgumentOpen(lx, spans, prefix)
		);
	});
}

/** @param {InstanceType<typeof Lexer>} lx @param {string[]} spans @param {string} [prefix] */
function isShellScriptOpen(lx, spans, prefix) {
	const run = quoteOpenerRun(lx, prefix);
	return run !== null && scriptStart(run, spans) !== null;
}

/** @param {InstanceType<typeof Lexer>} lx @param {string[]} spans */
function isScriptOpen(lx, spans) {
	const run = quoteOpenerRun(lx);
	return run !== null && isScriptNext(run, spans);
}

/**
 * @typedef {{ texts: string[], slots: HeredocBody[] }} MaskedLine
 * @typedef {{ head: string, start: string, env: LaunchEnv, tracker: InstanceType<typeof Lexer>, wordFrom: number, slots: HeredocBody[] }} OpenScript
 * @typedef {{ tracker: InstanceType<typeof Lexer>, isOpenAfter: (line: string) => boolean, lines: string[], slots: HeredocBody[] }} HeldWord
 * @typedef {{ opener: MaskedLine, expands: boolean, backticks: BacktickFrame[], body: string[], slots: HeredocBody[] }} HeldHeredoc
 */

/** @type {MaskedLine} */
const HELD = Object.freeze({ texts: [], slots: [] });

/** @param {MaskedLine} first @param {MaskedLine} then @returns {MaskedLine} */
const joinMasked = (first, then) => ({
	texts: [...first.texts, ...then.texts],
	slots: [...first.slots, ...then.slots],
});

const COMMAND_GOES_ON = /^(?:[^ \t;&|()]|[ \t]+[^ \t;&|()#])/;

/** @param {InstanceType<typeof Lexer>} lx @param {string[]} spans */
function buildFallbackSplitter(lx, spans) {
	/** @type {OpenScript | null} */
	let script = null;
	/** @type {HeldWord | null} */
	let held = null;
	/** @type {HeldHeredoc | null} */
	let heredoc = null;
	/** @type {CommandLine | null} */
	let handedBack = null;
	const quotes = new Lexer([]);
	let hasLexedLine = false;
	/** @type {{ walk: InstanceType<typeof Lexer>, floor: number } | null} */
	let overRead = null;
	let continuesLine = false;
	/** @type {string[]} */
	let sinceQuoteOpen = [];
	/** @param {string[]} texts */
	const restartQuoteOpening = (texts) => {
		sinceQuoteOpen = [...texts];
	};
	/** @param {string[]} texts */
	const keepSinceQuoteOpen = (texts) => {
		sinceQuoteOpen.push(...texts);
	};
	let scriptJoins = 0;
	/** @param {OpenScript} open @returns {MaskedLine} */
	const maskScript = ({ head, start, env, tracker, wordFrom, slots }) => {
		scriptJoins++;
		const { text, outer } = recordScriptSplices(tracker, wordFrom);
		const entry = maskSubject(start, spans).masked;
		const mark = buildChildShellMark(env, (w) => maskSubject(w, spans).masked);
		const inner = maskSubject(text, spans);
		return {
			texts: [
				`${maskText(lx, head + outer.join(""))};(${entry}${mark};${inner.masked}`,
			],
			slots: [...slots, ...inner.bodies.inOrder, ...inner.bodies.stray],
		};
	};
	/** @param {string} line @param {HeredocBody[]} slots @param {boolean} handsBack @returns {MaskedLine} */
	const maskOpening = (line, slots, handsBack) => {
		const trackerSpans = [...spans];
		const tracker = lx.buildCarrying(trackerSpans);
		const opened = tracker.lexOpenAt(line, 1);
		const run = opened < 0 ? null : quoteOpenerRun(tracker);
		const opening =
			run === null ? null : scriptOpening(tracker, run, trackerSpans);
		if (run !== null && opening !== null) {
			const { start, wordSoFar, operatorWidth } = opening;
			const wordStart = opened - asWritten(wordSoFar, trackerSpans).length;
			script = {
				head: line.slice(0, wordStart - operatorWidth),
				start,
				env: parseChildEnv(tracker, run, trackerSpans),
				tracker,
				wordFrom: tracker.prefix.length - wordSoFar.length,
				slots: [...slots],
			};
			return HELD;
		}
		if (opened >= 0 && handsBack) {
			handedBack = { line, slots };
			return HELD;
		}
		const isOpenAfter = buildHeldWordTest(tracker, opened >= 0, trackerSpans);
		if (isOpenAfter !== null) {
			held = { tracker, isOpenAfter, lines: [line], slots: [...slots] };
			return HELD;
		}
		return { texts: [maskText(lx, line)], slots };
	};
	/** @param {string} line @param {HeredocBody[]} slots @returns {MaskedLine} */
	const maskHeld = (line, slots) => {
		const open = /** @type {HeldWord} */ (held);
		open.tracker.lex("\n");
		open.lines.push(line);
		open.slots.push(...slots);
		if (open.isOpenAfter(line)) {
			open.tracker.lex(line);
			return HELD;
		}
		held = null;
		return maskOpening(open.lines.join("\n"), open.slots, false);
	};
	/** @param {string} line @param {HeredocBody[]} slots @param {boolean} handsBack @returns {MaskedLine} */
	const maskLine = (line, slots, handsBack) => {
		if (held !== null) return maskHeld(line, slots);
		if (script === null) return maskOpening(line, slots, false);
		const open = script;
		open.tracker.lex("\n");
		const { end } = lexScriptLine(open.tracker, line);
		if (end < 0) {
			open.slots.push(...slots);
			return HELD;
		}
		script = null;
		const shown = maskScript(open);
		const rest = line.slice(end);
		const asNoopArgs = COMMAND_GOES_ON.test(rest) ? ";:" : "";
		return joinMasked(
			shown,
			maskOpening(`)${asNoopArgs}${rest}`, slots, handsBack),
		);
	};
	/** @param {string} line */
	const lexQuotes = (line) => {
		const atTop = quotes.frames === "";
		const floor = quotes.substitutionDepth();
		const split = atTop ? null : splitAtClose(quotes, line);
		quotes.lex(line);
		return { atTop, floor, split };
	};
	/**
	 * #6592
	 * @param {string} line @param {HeredocBody[]} slots @param {number} floor
	 * @param {QuoteSplit | null} split
	 * @returns {MaskedLine}
	 */
	const maskInQuote = (line, slots, floor, split) => {
		const opens = overRead === null && !continuesLine;
		const subshellStart = opens ? ["("] : [];
		if (opens) overRead = { walk: lx.buildOverRead(floor), floor };
		const open = overRead;
		/** @param {string} text */
		const maskInWalk = (text) => maskText(open?.walk ?? lx, text);
		if (split === null) {
			const masked = maskInWalk(line);
			open?.walk.carryScopes();
			return { texts: [...subshellStart, masked], slots };
		}
		overRead = null;
		const inside = maskInWalk(split.inside);
		const subshellEnd =
			open === null ? [] : [`${open.walk.closersAbove(open.floor)})`];
		const closers = split.closers === "" ? [] : [split.closers];
		const closing = closeQuoteScopes(
			sinceQuoteOpen,
			[...subshellStart, inside, ...subshellEnd],
			closers,
		);
		const after = maskLine(split.after, slots, false);
		restartQuoteOpening(after.texts);
		return {
			texts: [...closing, ...after.texts],
			slots: after.slots,
		};
	};
	/** @param {string} line @param {HeredocBody[]} slots @param {boolean} handsBack @returns {MaskedLine} */
	const maskCommands = (line, slots, handsBack) => {
		const { atTop, floor, split } = lexQuotes(line);
		const byLine = script !== null || held !== null || atTop;
		const shown = byLine
			? maskLine(line, slots, handsBack)
			: maskInQuote(line, slots, floor, split);
		if (atTop) restartQuoteOpening(shown.texts);
		else if (byLine || split === null) keepSinceQuoteOpen(shown.texts);
		continuesLine =
			!quotes.isInJoinlessText() &&
			hasBodyContinuation(line, quotes.backtickPasses());
		return shown;
	};
	/** @param {MaskedLine} shown @returns {MaskedLine} */
	const holdForHeredoc = (shown) => {
		if (script !== null || held !== null) return shown;
		const next = quotes.clone();
		next.lex("\n");
		const frame = next.heredocFrame();
		if (frame === null) return shown;
		heredoc = {
			opener: shown,
			expands: frame.expands,
			backticks: quotes.nestedBacktickFrames(),
			body: [],
			slots: [],
		};
		return HELD;
	};
	/** @param {HeldHeredoc} open @returns {MaskedLine} */
	const releaseHeredoc = ({ opener, expands, backticks, body, slots }) => {
		const read = backticks.reduce(
			(text, { quoted }) => backtickCommand(text, quoted),
			body.join("\n"),
		);
		return {
			texts: opener.texts,
			slots: [...opener.slots, { expands, text: read }, ...slots],
		};
	};
	/** @param {HeldHeredoc} open @param {string} line @param {HeredocBody[]} slots @param {boolean} handsBack @returns {MaskedLine} */
	const maskBodyLine = (open, line, slots, handsBack) => {
		open.slots.push(...slots);
		const ended = quotes.heredocLineEnd(line);
		if (ended === null) {
			quotes.lex(line);
			open.body.push(line);
			return HELD;
		}
		const { bodyEnd, restStart } = ended;
		if (bodyEnd > 0) open.body.push(line.slice(0, bodyEnd));
		heredoc = null;
		const shown = releaseHeredoc(open);
		const rest = line.slice(restStart);
		if (rest === "") {
			quotes.lex(line);
			return holdForHeredoc(shown);
		}
		quotes.lex(line.slice(0, restStart));
		return holdForHeredoc(joinMasked(shown, maskCommands(rest, [], handsBack)));
	};
	/** @param {string} line @param {HeredocBody[]} slots @param {boolean} handsBack @returns {MaskedLine} */
	const maskOne = (line, slots, handsBack) => {
		if (hasLexedLine) quotes.lex("\n");
		hasLexedLine = true;
		if (heredoc !== null) return maskBodyLine(heredoc, line, slots, handsBack);
		return holdForHeredoc(maskCommands(line, slots, handsBack));
	};
	/**
	 * @param {PendingLine[]} lines @param {boolean} final
	 * @param {(texts: string[], slots: HeredocBody[], path: FallbackPath) => void} keep
	 * @returns {CommandLine | null}
	 */
	const mask = (lines, final, keep) => {
		lines.forEach(({ line, slots }, i) => {
			const joins = scriptJoins;
			const shown = maskOne(line, slots, !final && i === lines.length - 1);
			keep(
				shown.texts,
				shown.slots,
				scriptJoins > joins ? "script-join" : "line-split",
			);
		});
		const back = handedBack;
		handedBack = null;
		if (back !== null) {
			quotes.reset();
			hasLexedLine = false;
			overRead = null;
			heredoc = null;
		}
		return back;
	};
	/** @returns {(MaskedLine & { path: FallbackPath }) | null} */
	const drain = () => {
		if (heredoc !== null) {
			const shown = releaseHeredoc(heredoc);
			heredoc = null;
			return { ...shown, path: "line-split" };
		}
		if (held !== null) {
			const { lines, slots } = held;
			held = null;
			return {
				texts: lines.map((line) => maskText(lx, line)),
				slots,
				path: "line-split",
			};
		}
		if (script === null) return null;
		const shown = maskScript(script);
		script = null;
		return { ...shown, path: "script-join" };
	};
	return {
		mask,
		drain,
		isSplitOpen: () => script !== null || held !== null || quotes.frames !== "",
	};
}

/**
 * #6595 #6698
 * @param {InstanceType<typeof Lexer>} tracker @param {boolean} quoteOpen @param {string[]} spans
 * @returns {((line: string) => boolean) | null}
 */
function buildHeldWordTest(tracker, quoteOpen, spans) {
	if (quoteOpen && isDataWordOpen(tracker, spans)) {
		const depth = tracker.frames.length - 1;
		return (line) => tracker.clone().lexFrameEnd(line, 0, depth) < 0;
	}
	if (!isInJoinedWordSubstitution(tracker, spans)) return null;
	return (line) => {
		const after = tracker.clone();
		after.lex(line);
		return isInJoinedWordSubstitution(after, spans);
	};
}

/**
 * #6649 #6754
 * @param {string[]} kept @param {string[]} body @param {string[]} closers
 */
function closeQuoteScopes(kept, body, closers) {
	const joined = kept.join("\n");
	const headLength = Math.max(0, new Lexer([]).lexOpenAt(joined, 1));
	const masked = [...kept, ...body, ...closers].join("\n");
	const left =
		openScopeCount(masked) - openScopeCount(joined.slice(0, headLength));
	if (left < 0) return dropTrailingParens([...body, ...closers], -left);
	const tick = left > 0 && unclosedBacktickAt(masked) >= headLength;
	const parens = ")".repeat(Math.max(0, left - (tick ? 1 : 0)));
	return [
		...body,
		...(tick ? ["`"] : []),
		...closers,
		...(parens ? [parens] : []),
	];
}

/** @param {string[]} texts @param {number} excess */
function dropTrailingParens(texts, excess) {
	let owed = excess;
	const trimmed = [...texts];
	for (const [i, text] of [...texts.entries()].reverse()) {
		const trailing = Math.min(owed, endRun(text, ")").length);
		trimmed[i] = text.slice(0, text.length - trailing);
		owed -= trailing;
		if (owed === 0 || trimmed[i] !== "") break;
	}
	return trimmed;
}

/** @param {string} masked */
function unclosedBacktickAt(masked) {
	for (const { at, end } of topBackticks(masked)) if (end < 0) return at;
	return -1;
}

/** @param {string} masked */
function openScopeCount(masked) {
	return scopeSteps(masked).reduce((open, step) => open + step, 0);
}

/** #6649, #6681 @param {string} masked @returns {number[]} */
function scopeSteps(masked) {
	const segments = flatSegments(masked);
	const joins = parseJoins(masked);
	return scopeMarks({ segments, joins, substitutionOpens: new Set() }).map(
		scopeStep,
	);
}

/** @param {string} line @param {number} backtickPasses */
function hasBodyContinuation(line, backtickPasses) {
	let run = endRun(line, "\\").length;
	for (let n = backtickPasses; n > 0; n--) run = Math.ceil(run / 2);
	return run % 2 === 1;
}

/** @param {string[]} run @param {string[]} spans @returns {string | null} */
function scriptStart(run, spans) {
	if (isShellScriptNext(run, spans)) return wrapperCdText(run, spans);
	const [head, ...rest] = buildStrippedRun(run, spans).ws;
	return head !== undefined &&
		!literal(head, spans).known &&
		rest.some((_, i) => isShellScriptNext(rest.slice(i), spans))
		? `cd ${UNRESOLVED_WORD};`
		: null;
}

/**
 * #6954 #6995
 * @param {InstanceType<typeof Lexer>} tracker @param {string[]} run @param {string[]} spans
 * @returns {LaunchEnv}
 */
function parseChildEnv(tracker, run, spans) {
	const st = buildStrippedRun(run, spans);
	const unread = { ...NO_LAUNCH_ENV, clears: [CLEAR_ALL] };
	if (!isShellScriptHead(st, spans)) return unread;
	const allexport = allexportFlagged(st.ws.slice(1).map(unglobbedText(spans)));
	const { words, assignStart, assignEnd, wi } = commandWords(
		splitAtOpenWord(tracker).before,
	);
	const execFlags = decodedWords(words.slice(assignEnd + 1, wi), spans);
	const launch = buildLaunchEnv(words.slice(assignStart, assignEnd), st, {
		execClearsEnv: execFlags.some((f) => /^-[a-z]*c/.test(f)),
		unplacedReset: st.unplacedReset,
		allexport,
	});
	const written = launch.words.map((w) => launchAssignmentText(w, spans));
	return written.every((w) => w !== null)
		? { ...launch, words: /** @type {string[]} */ (written) }
		: { ...unread, allexport };
}

const COMMAND_SUBSTITUTION_RE = /\$\(|`/;
const COMMAND_SUBSTITUTION_HEAD_RE = new RegExp(
	`^(?:${COMMAND_SUBSTITUTION_RE.source})`,
);
const ESCAPE_OR_SUBSTITUTION_RE = new RegExp(
	`\\\\|${COMMAND_SUBSTITUTION_RE.source}`,
);
const SUBSTITUTION_RE = new RegExp(`${COMMAND_SUBSTITUTION_RE.source}|[<>]\\(`);
const BARE_ASSIGNMENT_RE = new RegExp(`^${NAME}=\\S*$`);

/**
 * @param {string} w @param {string[]} spans
 * @returns {string | null}
 */
function launchAssignmentText(w, spans) {
	const { text, known } = literal(w, spans);
	const m = ASSIGNMENT.exec(text);
	if (m === null) return null;
	const name = requiredGroup(m, 1, ASSIGNMENT);
	if (known)
		return `${name}=${shellQuoteAlways(requiredGroup(m, 2, ASSIGNMENT))}`;
	const written = asWritten(w, spans);
	return BARE_ASSIGNMENT_RE.test(w) && !SUBSTITUTION_RE.test(written)
		? written
		: `${name}=${UNRESOLVED_WORD}`;
}

/**
 * #7190
 * @param {InstanceType<typeof Lexer>} tracker @param {string[]} run @param {string[]} spans
 * @returns {{ start: string, wordSoFar: string, operatorWidth: number } | null}
 */
function scriptOpening(tracker, run, spans) {
	const { before, wordSoFar } = splitAtOpenWord(tracker);
	const start = scriptStart(run, spans);
	if (start !== null) return { start, wordSoFar, operatorWidth: 0 };
	const glued = /(?:^|[ \t])$/.test(before)
		? HERE_STRING_GLUED.exec(wordSoFar)?.[0]
		: undefined;
	const fed = glued ?? HERE_STRING_SPACED.exec(before)?.[0];
	if (fed === undefined || !isStdinShellNext(run, spans)) return null;
	return {
		start: wrapperCdText(run, spans),
		wordSoFar: wordSoFar.slice(glued?.length ?? 0),
		operatorWidth: fed.length,
	};
}

const HERE_STRING_SPACED = /(?:(?<![^ \t])0|(?<![0-9]))<<<[ \t]+$/;
const HERE_STRING_GLUED = /^0?<<</;

/** @param {string[]} run @param {string[]} spans */
function isStdinShellNext(run, spans) {
	const [head, ...args] = decodedWords(buildStrippedRun(run, spans).ws, spans);
	if (head === undefined) return false;
	return isStdinShell(afterSlash(head), args);
}

/** @param {string} shell @param {string[]} args */
const isStdinShell = (shell, args) =>
	SHELLS.includes(shell) && programSource(shell, args)?.source === "stdin";

/**
 * @param {InstanceType<typeof Lexer>} quotes @param {string} line
 * @returns {QuoteSplit | null}
 */
function splitAtClose(quotes, line) {
	const opener = asWritten(lastCommandText(quotes.prefix), quotes.spans);
	return (
		(quotes.isInNestedQuote() && splitAtInnerClose(quotes, line, opener)) ||
		splitAtStackClose(quotes, line, opener)
	);
}

/** @param {InstanceType<typeof Lexer>} quotes @param {string} line @param {string} opener */
function splitAtStackClose(quotes, line, opener) {
	const closed = quotes.clone().lexFrameEnd(line, 0);
	if (closed < 0) return null;
	const closesOnQuote = "\"'`".includes(line.charAt(closed - 1));
	const rest = line.slice(closed);
	return {
		inside: line.slice(0, closesOnQuote ? closed - 1 : closed),
		closers: "",
		after: COMMAND_GOES_ON.test(rest)
			? `${opener}${UNRESOLVED_WORD}${rest}`
			: rest,
	};
}

/** @param {InstanceType<typeof Lexer>} quotes @param {string} line @param {string} opener */
function splitAtInnerClose(quotes, line, opener) {
	const inner = quotes.nestedDepth() - 1;
	const probe = quotes.clone();
	const closed = probe.lexFrameEnd(line, 0, inner);
	const reopening = quotes.nestedQuoteReopening(opener);
	if (closed < 0 || probe.nestedDepth() < inner || reopening === null)
		return null;
	return {
		inside: line.slice(0, closed - 1),
		closers: reopening.closers,
		after: `${reopening.replay}${UNRESOLVED_WORD}${line.slice(closed)}`,
	};
}

/** @typedef {{ inside: string, closers: string, after: string }} QuoteSplit */

/** #6520 */
const UNRESOLVED_WORD = '"$_"';

/** @typedef {{ tick: boolean, bare: boolean, start: number }} OpenerNest */

/** @param {string} prefix */
function lastCommandText(prefix) {
	const held = holdRedirectOps(prefix);
	/** @type {OpenerNest[]} */
	const nests = [];
	let start = 0;
	for (let i = 0; i < held.length; i++) {
		if (held.charAt(i) === "\\") i++;
		else start = stepCommandStart(held, i, nests, start);
	}
	return releaseRedirectOps(held.slice(start));
}

/**
 * @param {string} held @param {number} i
 * @param {OpenerNest[]} nests @param {number} start
 */
function stepCommandStart(held, i, nests, start) {
	const c = held.charAt(i);
	if (c === "(" || (c === "`" && !nests.at(-1)?.tick)) {
		const bare = c === "(" && !GROUP_WORD_SIGIL.test(held.charAt(i - 1));
		nests.push({ tick: c === "`", bare, start });
		return i + 1;
	}
	if (c === ")" || c === "`") {
		const closed = nests.pop();
		return closed && !closed.bare ? closed.start : i + 1;
	}
	return ";\n&|".includes(c) ? i + 1 : start;
}

/**
 * #6591
 * @param {InstanceType<typeof Lexer>} tracker @param {number} wordFrom
 * @param {SpliceWord | null} [splice]
 */
function scriptWordValue(tracker, wordFrom, splice = null) {
	const { out, spans } = tracker.closedOutput();
	return closedPiecesValue(out.slice(wordFrom), spans, splice);
}

/** @typedef {(word: SplicedWord) => string} SpliceWord */

/** #6697 @param {InstanceType<typeof Lexer>} tracker @param {number} wordFrom */
function recordScriptSplices(tracker, wordFrom) {
	const pass = splicePass;
	if (pass === null) return scriptWordValue(tracker, wordFrom);
	const plain = scriptWordValue(tracker, wordFrom).text;
	/** @type {string[]} */
	const probes = [];
	let k = 0;
	const value = scriptWordValue(tracker, wordFrom, (word) => {
		const splice = { ...word, key: `${plain}\0${k++}` };
		const n = pass.found.push(splice) - 1;
		probes.push(...pass.outerOf(n));
		return pass.textOf(splice, n);
	});
	return { text: value.text, outer: [...value.outer, ...probes] };
}

/**
 * #7362
 * @param {string} word @param {string[]} spans @param {SpliceWord | null} splice
 * @param {boolean} [substitutes]
 */
function closedPiecesValue(word, spans, splice, substitutes = false) {
	let text = "";
	/** @type {string[]} */
	const outer = [];
	/** @type {string | null} */
	let openName = null;
	/** @param {string} chunk @param {string | null} endsOpen */
	const append = (chunk, endsOpen) => {
		if (chunk === "") return;
		text = joinAtName(text, openName, chunk);
		openName = endsOpen;
	};
	/** @param {string} raw @param {boolean} double */
	const add = (raw, double) => {
		const expanded = expandWordText(raw, double, splice, substitutes);
		append(expanded.text, expanded.openName);
		outer.push(...expanded.outer);
	};
	let bare = "";
	const { rest } = scanSentinels(word, (lit, idx) => {
		const span = idx === null ? undefined : spans[idx];
		if (span === undefined) {
			bare += lit;
			return { text: "", stepPast: true };
		}
		if (isBareSpan(span) || isInOpenScope(bare + lit)) {
			bare += lit + spanAsWritten(span);
			return { text: "", stepPast: true };
		}
		const piece = decodeDollarQuote(lit, span);
		add(bare + piece.lit, false);
		bare = "";
		if (piece.recorded.startsWith("'")) append(piece.recorded.slice(1), null);
		else add(piece.recorded.slice(1), true);
		return { text: "", stepPast: true };
	});
	add(bare + rest, false);
	return { text, outer };
}

/**
 * #6708
 * @param {string} text
 * @param {string | null} openName
 * @param {string} next
 */
const joinAtName = (text, openName, next) =>
	openName !== null && NAME_CHAR.test(next.charAt(0))
		? `${text.slice(0, -openName.length - 1)}${dollarBrace(openName)}${next}`
		: text + next;

/** @param {string} text */
function isInOpenScope(text) {
	const walk = new Lexer([]);
	walk.lex(text);
	return walk.isInScope();
}

/**
 * @param {string} raw @param {boolean} double @param {SpliceWord | null} splice
 * @param {boolean} [substitutes]
 */
function expandWordText(raw, double, splice, substitutes = false) {
	let text = "";
	/** @type {string[]} */
	const outer = [];
	let i = 0;
	/** @type {string | null} */
	let openName = null;
	const special = double ? DOUBLE_SPECIAL_RE : BARE_SPECIAL_RE;
	for (
		let at = specialFrom(raw, 0, special);
		at >= 0;
		at = specialFrom(raw, i, special)
	) {
		const step = expandedAt(raw, at, { double, splice, substitutes });
		text += raw.slice(i, at) + step.text;
		if (step.runs !== null) outer.push(step.runs);
		i = step.end;
		openName = step.name ?? null;
	}
	return {
		text: text + raw.slice(i),
		outer,
		openName: i === raw.length ? openName : null,
	};
}

const DOUBLE_SPECIAL_RE = /[\\$`]/;
const BARE_SPECIAL_RE = new RegExp(`${DOUBLE_SPECIAL_RE.source}|[<>]\\(`);

/** @param {string} raw @param {number} from @param {RegExp} special */
function specialFrom(raw, from, special) {
	const j = raw.slice(from).search(special);
	return j < 0 ? -1 : from + j;
}

const EMPTY_SUBSTITUTION = "$()";

/**
 * @param {string} raw @param {number} end @param {string} name
 * @param {{ double: boolean, splice: SpliceWord | null }} how
 */
function expandedName(raw, end, name, { double, splice }) {
	const written = dollarBrace(name);
	if (splice)
		return { text: splice({ name, written, double }), end, runs: null };
	const escaped =
		raw.charAt(end) === "\\"
			? expandedAt(raw, end, { double, splice: null }).text
			: null;
	return escaped === "" || NAME_CHAR.test(escaped?.charAt(0) ?? "")
		? { text: written, end, runs: null }
		: { text: `$${name}`, end, runs: null, name };
}

/**
 * @param {string} raw @param {number} at
 * @param {{ double: boolean, splice: SpliceWord | null, substitutes?: boolean }} how
 * @returns {{ text: string, end: number, runs: string | null, name?: string }}
 */
function expandedAt(raw, at, { double, splice, substitutes = false }) {
	const c = raw.charAt(at);
	const next = raw.charAt(at + 1);
	if (c === "\\")
		return {
			text: double
				? unescapeAmong(`\\${next}`, DOUBLE_ESCAPES)
				: next.replace("\n", ""),
			end: at + 2,
			runs: null,
		};
	const name = c === "$" ? NAME_PREFIX.exec(raw.slice(at + 1)) : null;
	if (name !== null)
		return expandedName(raw, at + 1 + name[0].length, name[0], {
			double,
			splice,
		});
	if (splice && c === "$" && SPECIAL_PARAM_RE.test(next))
		return {
			text: splice({ name: null, written: `$${next}`, double }),
			end: at + 2,
			runs: null,
		};
	const end = outerExpansionEnd(raw, at);
	if (end < 0) return { text: c, end: at + 1, runs: null };
	const expansion = raw.slice(at, end);
	const runs =
		c === "`" || next === "(" || COMMAND_SUBSTITUTION_RE.test(expansion);
	if (runs)
		return {
			text:
				splice && substitutes
					? splice({ name: null, written: expansion, double })
					: EMPTY_SUBSTITUTION,
			end,
			runs: expansion,
		};
	const bracedMatch = BRACED_NAME_RE.exec(expansion);
	const bracedName =
		bracedMatch && requiredGroup(bracedMatch, 1, BRACED_NAME_RE);
	return {
		text: splice
			? splice({ name: bracedName, written: expansion, double })
			: expansion,
		end,
		runs: null,
	};
}

/** @param {string} raw @param {number} at */
const commandSubstitutionEnd = (raw, at) =>
	raw.charAt(at) === "`"
		? backtickEnd(raw, at + 1)
		: Lexer.substitutionEnd(raw, at + 2);

/** @param {string} raw @param {number} at */
function outerExpansionEnd(raw, at) {
	const next = raw.charAt(at + 1);
	let end;
	if (raw.charAt(at) === "`" || next === "(")
		end = commandSubstitutionEnd(raw, at);
	else if (next === "{") end = Lexer.frameEnd(raw, at + 2, "P");
	else return -1;
	return end < 0 ? raw.length : end;
}

/**
 * @param {string[]} run
 * @param {string[]} spans
 */
const wrapperCdText = (run, spans) =>
	buildStrippedRun(run, spans)
		.chdirs.map(
			({ dir, read }) =>
				`cd ${read ? shellQuoteAlways(dir) : asWritten(dir, spans)};`,
		)
		.join("");

/** @param {string} span */
function spanShown(span) {
	if (isEscapeSpan(span) || expansionOpenLength(span)) return span;
	if (span.length === 1 && METACHARACTERS.includes(span)) return span;
	if (span.startsWith("$(") || isProcessSubstitution(span))
		return `${span.slice(0, 2)}…)`;
	if (span.startsWith("`")) return "`…`";
	if (isExtglobGroup(span)) return `${span.slice(0, 2)}…)`;
	return QUOTE_SHOWN;
}

const QUOTE_SHOWN = '"…"';

/** @param {string} segment @param {string[]} spans */
function unmask(segment, spans) {
	const { out, rest } = scanSentinels(
		trimEndRun(segment, SPACE),
		(lit, idx) => {
			const span = idx === null ? undefined : spans[idx];
			return {
				text: lit + (span === undefined ? QUOTE_SHOWN : spanShown(span)),
				stepPast: idx !== null,
			};
		},
	);
	return trimStartRun(out + rest, SPACE);
}

/** @param {string} span */
const spanAsWritten = (span) => {
	if (span.startsWith(BARE_BODY)) return span.slice(BARE_BODY.length);
	return span + (isBareSpan(span) ? "" : span.charAt(0));
};

/** @param {string} text @param {string[]} spans */
function asWritten(text, spans) {
	const { out, rest } = scanSentinels(text, (lit, idx) => {
		const span = idx === null ? undefined : spans[idx];
		if (span === undefined) return { text: `${lit}<quoted>`, stepPast: true };
		return { text: lit + spanAsWritten(span), stepPast: true };
	});
	return out + rest;
}

/** @typedef {string | string[]} ScopeValue */

/**
 * @typedef {object} Scope
 * @property {string[]} spans
 * @property {Map<string, ScopeValue>} locals
 * @property {Set<string>} dead
 * @property {Set<string>} exported
 * @property {Set<string>} exportDoubted
 * @property {boolean} allexport
 * @property {Map<string, number>} harvested
 * @property {Record<string, string | undefined>} vars
 * @property {string} subject
 * @property {number} conditional
 * @property {boolean} emptyUnset
 * @property {string[]} emptyNames
 * @property {boolean} inFunction
 */

/**
 * @param {string} text
 * @param {Scope} scope
 * @param {ExpandMode} [mode]
 * @param {(lit: string) => string | null} [readLiteral]
 * @returns {string | null}
 */
function expandVars(text, scope, mode = "strict", readLiteral = (lit) => lit) {
	const read = substitutionsRead(text, mode);
	if (read === null) return null;
	let s = read;
	let out = "";
	while (true) {
		const at = s.indexOf("$");
		const lit = readLiteral(at < 0 ? s : s.slice(0, at));
		if (lit === null) return null;
		out += lit;
		if (at < 0) return out;
		const ref = parseVarRef(s.slice(at + 1), mode);
		if (!ref) return null;
		const val = varValue(ref.name, scope, mode);
		if (val === null) return null;
		const word = valueWord(val, scope, mode);
		if (word === null) return null;
		out += word;
		s = ref.rest;
	}
}

/**
 * @param {string} text @param {ExpandMode} mode
 * @returns {string | null}
 */
function substitutionsRead(text, mode) {
	if (isScript(mode)) return outerUnknownSubstitutions(text);
	return COMMAND_SUBSTITUTION_RE.test(text) ? null : text;
}

/**
 * @param {string} text
 * @returns {string | null}
 */
function outerUnknownSubstitutions(text) {
	let out = "";
	let i = 0;
	for (
		let at = specialFrom(text, 0, ESCAPE_OR_SUBSTITUTION_RE);
		at >= 0;
		at = specialFrom(text, i, ESCAPE_OR_SUBSTITUTION_RE)
	) {
		const read = outerReadAt(text, at);
		if (read === null) return null;
		out += text.slice(i, at) + read.text;
		i = read.end;
	}
	return out + text.slice(i);
}

/**
 * @param {string} text @param {number} at
 * @returns {{ text: string, end: number } | null}
 */
function outerReadAt(text, at) {
	if (text.charAt(at) === "\\")
		return { text: text.slice(at, at + 2), end: at + 2 };
	const inner = text.startsWith("$((", at)
		? Lexer.arithmeticBodyEnd(text, at + 3)
		: -1;
	if (inner >= 0 && text.charAt(inner) === ")")
		return { text: NEVER_EMPTY_NUMBER, end: inner + 1 };
	const end = commandSubstitutionEnd(text, at);
	return end < 0 ? null : { text: UNKNOWN_IN_SCRIPT, end };
}

/** #7529, #7526 */
const NEVER_EMPTY_NUMBER = "0";

/** @param {string} val @param {Scope} scope @param {ExpandMode} mode */
function valueWord(val, scope, mode) {
	const word = isSplitting(baseMode(mode))
		? splitOnIfs(val, assumedIfs(scope))
		: val;
	if (word !== null) return word;
	return isScript(mode) ? UNKNOWN_IN_SCRIPT : null;
}

/** @param {string} word @param {Scope} scope @param {ExpandMode} mode */
const expandOperand = (word, scope, mode) =>
	expandVars(word, scope, mode, (lit) => {
		if (/[\\'"~{}]/.test(lit)) return null;
		return lit === "" ? "" : literalValue(lit, scope, mode);
	});

/** @param {string} s @param {ExpandMode} mode */
function parseVarRef(s, mode) {
	if (s.startsWith("{")) {
		const end = Lexer.frameEnd(s, 1, "P");
		if (end < 0) return null;
		return { name: s.slice(1, end - 1), rest: s.slice(end) };
	}
	const m = NAME_PREFIX.exec(s);
	if (m) return { name: m[0], rest: s.slice(m[0].length) };
	if (!isScript(mode) || !SPECIAL_PARAM_HEAD_RE.test(s)) return null;
	return { name: s.charAt(0), rest: s.slice(1) };
}

/** #7526 */
const NEVER_EMPTY_SPECIALS = ["$", "#", "?"];

const MAY_VANISH_SPECIALS = "0-9@*!-";

const SPECIAL_PARAM_HEAD_RE = new RegExp(
	`^[${NEVER_EMPTY_SPECIALS.join("")}${MAY_VANISH_SPECIALS}]`,
);

/** @param {string} name @param {Scope} scope @param {ExpandMode} mode */
const varValue = (name, scope, mode) =>
	lookupVar(name, scope, baseMode(mode)) ??
	(isScript(mode) ? outerScriptValue(name) : null);

/** @param {string} name */
const outerScriptValue = (name) =>
	NEVER_EMPTY_SPECIALS.includes(name) ? NEVER_EMPTY_NUMBER : UNKNOWN_IN_SCRIPT;

const BRACED_NAME_RE = new RegExp(`^\\$\\{(${NAME})\\}$`);
const SPECIAL_PARAM_RE = new RegExp(`^[${MAY_VANISH_SPECIALS}]$`);

/**
 * #6006, #6832, #6852
 * @typedef {"strict" | "quoted" | "split" | "assign" | "eval" | "verbatim" | "script" | "script-quoted"} ExpandMode
 */

/** @type {Partial<Record<ExpandMode, ExpandMode>>} */
const SCRIPT_BASE_MODE = { script: "eval", "script-quoted": "verbatim" };

/** @param {ExpandMode} mode */
const isScript = (mode) => mode in SCRIPT_BASE_MODE;

/** @param {ExpandMode} mode @returns {ExpandMode} */
const baseMode = (mode) => SCRIPT_BASE_MODE[mode] ?? mode;

/** @typedef {"eval" | "script"} ScriptWordMode */

const DEFAULT_IFS = " \t\n";

/**
 * @param {Scope} scope
 * @returns {string | null}
 */
function ifsOf(scope) {
	if (scope.dead.has("IFS")) return null;
	const val = scope.locals.has("IFS")
		? scope.locals.get("IFS")
		: (scope.vars.IFS ?? DEFAULT_IFS);
	return typeof val === "string" ? val : null;
}

/** #6845 @param {Scope} scope */
const assumedIfs = (scope) => ifsOf(scope) ?? DEFAULT_IFS;

/** @param {string} settled */
const splitFields = (settled) =>
	settled.split(WORD_BREAK).filter((f) => f !== "");

/**
 * #6845
 * @param {string} val
 * @param {string} ifs
 * @returns {string | null}
 */
function splitOnIfs(val, ifs) {
	const delimiters = new Set(ifs);
	/** @param {string} c */
	const isBlank = (c) => delimiters.has(c) && DEFAULT_IFS.includes(c);
	let out = "";
	let field = "";
	let at = 0;
	while (at < val.length) {
		const c = val.charAt(at);
		if (!delimiters.has(c)) {
			field += c;
			at++;
			continue;
		}
		while (isBlank(val.charAt(at))) at++;
		if (delimiters.has(val.charAt(at))) {
			if (field === "") return null;
			at++;
			while (isBlank(val.charAt(at))) at++;
		}
		out += field + WORD_BREAK;
		field = "";
	}
	return out + field;
}

const SUBSCRIPTED_RE = new RegExp(
	`^(${NAME})(?:\\[(@|\\*|0|[1-9][0-9]*)\\])?$`,
);

/**
 * #5981, #6006, #6818
 * @param {string} ref
 * @param {Scope} scope
 * @param {ExpandMode} [mode]
 * @returns {string | null}
 */
function lookupVar(ref, scope, mode = "strict") {
	const op = OPERATOR_RE.exec(ref);
	if (op !== null) return operatorValue(op, scope, mode);
	const m = SUBSCRIPTED_RE.exec(ref);
	if (m === null) return null;
	const name = requiredGroup(m, 1, SUBSCRIPTED_RE);
	if (name === "_" || scope.dead.has(name)) return null;
	const at = m[2];
	const val = scope.locals.get(name);
	if (Array.isArray(val)) return arrayValue(val, at, { scope, mode });
	return at === undefined || !/^[1-9]/.test(at)
		? scalarValue(name, scope, mode)
		: null;
}

const OPERATOR_RE = new RegExp(`^(${NAME})(:?)([-+])([^]*)$`);

/**
 * @param {RegExpExecArray} op @param {Scope} scope @param {ExpandMode} mode
 * @returns {string | null}
 */
function operatorValue(op, scope, mode) {
	const name = requiredGroup(op, 1, OPERATOR_RE);
	const colon = requiredGroup(op, 2, OPERATOR_RE);
	const sign = requiredGroup(op, 3, OPERATOR_RE);
	const word = requiredGroup(op, 4, OPERATOR_RE);
	const state = presence(name, scope);
	if (state === null) return null;
	const set = state === "full" || (state === "empty" && colon === "");
	if (sign === "+") return set ? expandOperand(word, scope, mode) : "";
	if (!set) return expandOperand(word, scope, mode);
	return state === "full" ? lookupVar(name, scope, mode) : "";
}

/**
 * @param {string} name @param {Scope} scope
 * @returns {"full" | "empty" | "unset" | null}
 */
function presence(name, scope) {
	if (name === "_" || scope.dead.has(name)) return null;
	const val = scope.locals.get(name);
	if (Array.isArray(val)) return val[0] ? "full" : null;
	if (val === "") return isProvablyEmpty(name, 1, scope) ? "empty" : null;
	if (val !== undefined) return "full";
	const outer = scope.vars[name];
	if (outer === undefined)
		return isProvablyEmpty(name, 0, scope) ? "unset" : null;
	return outer === "" ? null : "full";
}

/** @param {string} name @param {Scope} scope @param {ExpandMode} mode */
function scalarValue(name, scope, mode) {
	const state = presence(name, scope);
	if (state !== "full") return state === null ? null : "";
	const val = scope.locals.get(name) ?? scope.vars[name];
	return typeof val === "string" ? literalValue(val, scope, mode) : null;
}

/**
 * @param {string[]} elements
 * @param {string | undefined} at
 * @param {{ scope: Scope, mode: ExpandMode }} how
 */
function arrayValue(elements, at, how) {
	if (at === "@" || at === "*") return everyElement(elements, at, how);
	const val = elements[Number(at ?? 0)];
	return val ? literalValue(val, how.scope, how.mode) : null;
}

/**
 * #6818
 * @param {string[]} elements
 * @param {"@" | "*"} at
 * @param {{ scope: Scope, mode: ExpandMode }} how
 */
function everyElement(elements, at, { scope, mode }) {
	if (elements.length === 0 || elements.includes("")) return null;
	if (elements.some((e) => literalValue(e, scope, mode) === null)) return null;
	if (mode === "strict" && elements.length > 1) return null;
	if (at === "*" && !isSplitting(mode))
		return elements.join(assumedIfs(scope).charAt(0));
	return elements.join(
		mode === "assign" || mode === "verbatim" ? " " : WORD_BREAK,
	);
}

/** @param {ExpandMode} mode */
const isSplitting = (mode) => mode === "split" || mode === "eval";

/** @param {string} val @param {Scope} scope @param {ExpandMode} mode */
function literalValue(val, scope, mode) {
	if (mode === "verbatim") return val;
	if (mode === "eval") return /[*?[]/.test(val) ? null : val;
	if (mode === "strict") {
		const ifs = ifsOf(scope);
		const splits = ifs === null || hasIfsChar(val, ifs);
		return /[$`'";|&()<>*?\s]/.test(val) || splits ? null : val;
	}
	return /[*?[\r\v\f]|[+@!]\(/.test(val) ? null : val;
}

/** @param {string} val @param {string} ifs */
const hasIfsChar = (val, ifs) => [...ifs].some((c) => val.includes(c));

const SOURCING_RE =
	/(?:(?:^|[;&|(]|then|do|else)[ \t\n\v\f\r]*|\n[ \t\v\f\r]*)(source|\.|eval)[ \t\n\v\f\r]/;

/** @param {string} name @param {number} allowed @param {Scope} scope */
function isProvablyEmpty(name, allowed, scope) {
	const { subject } = scope;
	if (!scope.emptyUnset || scope.conditional >= 0) return false;
	if (SOURCING_RE.test(subject)) return false;
	if (bareMentions(name, subject) > allowed) return false;
	if (!allowed) scope.emptyNames.push(name);
	return true;
}

/** @param {string} name @param {string} subject */
const bareMentions = (name, subject) => bareNameCounts(subject).get(name) ?? 0;

/**
 * @param {string} word
 * @param {Scope} scope
 * @returns {{ path: string } | { empty: true } | null}
 */
function pathArg(word, scope) {
	const raw = openWord(word, scope);
	if (raw === null) return null;
	if (isResolvable(raw)) return { path: raw };
	if (!raw) return null;
	const out = expandMasked(raw, scope);
	if (out === null) return null;
	if (out) return isResolvable(out) ? { path: out } : null;
	return raw.includes(QUOTED) ? { empty: true } : null;
}

/**
 * #6587
 * @param {string} word
 */
const hasOpenQuote = (word) => /["']/.test(word);

/** @param {string} word @param {Scope} scope */
function openWord(word, scope) {
	scope.emptyNames = [];
	return hasOpenQuote(word) ? null : expandTilde(word, scope);
}

/** @param {string} word @param {Scope} scope */
function expandTilde(word, scope) {
	if (!word.startsWith("~")) return word;
	return expandTildeWord(word, expandVars("$HOME", scope));
}

/**
 * @param {string} raw
 * @param {Scope} scope
 * @param {ExpandMode} [mode]
 */
function expandMasked(raw, scope, mode = "strict") {
	let ok = true;
	const { out, rest } = scanSentinels(raw, (lit, idx) => {
		const found = idx === null ? undefined : scope.spans[idx];
		const quote = found === undefined ? null : decodeDollarQuote(lit, found);
		const head =
			ok && quote !== null ? expandVars(quote.lit, scope, mode) : null;
		const span =
			head === null || quote === null
				? null
				: expandSpan(quote.recorded, scope, mode);
		if (span === null) ok = false;
		return { text: `${head}${span}`, stepPast: true };
	});
	const tail = ok ? expandVars(rest, scope, mode) : null;
	return tail === null ? null : out + tail;
}

/**
 * @param {string} recorded
 * @param {Scope} scope
 * @param {ExpandMode} [mode]
 */
function expandSpan(recorded, scope, mode = "strict") {
	if (recorded.startsWith("${")) return expandVars(recorded, scope, mode);
	if (isBareSpan(recorded)) {
		if (isProcessSubstitution(recorded)) return null;
		if (isScript(mode) && COMMAND_SUBSTITUTION_HEAD_RE.test(recorded))
			return expandVars(recorded, scope, mode);
		const { text, known } = literal(recorded, []);
		return known ? text : null;
	}
	const span = recorded.slice(1);
	if (recorded.charAt(0) === '"')
		return expandDoubleQuoted(span, scope, QUOTED_MODE[mode]);
	if (recorded.charAt(0) !== "'") return null;
	return isReparsed(mode) || !hasExpansion(span) ? span : null;
}

/** @type {Record<ExpandMode, ExpandMode>} */
const QUOTED_MODE = {
	strict: "strict",
	quoted: "quoted",
	split: "quoted",
	assign: "quoted",
	eval: "verbatim",
	verbatim: "verbatim",
	script: "script-quoted",
	"script-quoted": "script-quoted",
};

/** @param {ExpandMode} mode */
const isReparsed = (mode) =>
	mode === "eval" || mode === "verbatim" || isScript(mode);

/**
 * #6828
 * @param {string} span @param {Scope} scope @param {ExpandMode} mode
 * @returns {string | null}
 */
function expandDoubleQuoted(span, scope, mode) {
	const read = isScript(mode) ? outerUnknownSubstitutions(span) : span;
	if (read === null) return null;
	let out = "";
	for (const run of parseEscapeRuns(read, DOUBLE_ESCAPES)) {
		const part = run.escaped ? run.text : expandVars(run.text, scope, mode);
		if (part === null) return null;
		out += part;
	}
	return out;
}

/** @param {string} word @param {Scope} scope */
function resolveWord(word, scope) {
	const r = pathArg(word, scope);
	return r && "path" in r ? r.path : null;
}

/**
 * #5981, #6006
 * @param {string} word
 * @param {Scope} scope
 * @param {ExpandMode} [mode]
 */
function settleWord(word, scope, mode = "split") {
	const raw = openWord(word, scope);
	if (raw === null || isResolvable(raw)) return raw;
	return expandMasked(raw, scope, mode);
}

/**
 * @typedef {OperatorKind | "copy" | "close" | "pipe"} RedirectKind
 * @typedef {object} Redirect
 * @property {string} fd
 * @property {RedirectKind} kind
 * @property {string} target
 * @property {string} path
 */

/** @typedef {{ creates?: boolean, redirects?: boolean }} TargetOpts */

/**
 * @typedef {object} WriteTarget
 * @property {"write" | "move-source" | "delete"} mode
 * @property {string} route
 * @property {string} target
 * @property {string} path
 */

/**
 * @typedef {object} Command
 * @property {string} segment
 * @property {string[]} spans
 * @property {number} segIdx
 * @property {FallbackPath | null} fallback
 * @property {string[]} words
 * @property {TypedWord[]} typed
 * @property {string[]} leading
 * @property {string} cwd
 * @property {import("./shell-dirs.js").Dirs} cwds
 * @property {(judged?: string[]) => [CommandRun, ...CommandRun[]]} runs
 * @property {() => Redirect[]} redirects
 * @property {(words?: string[], cwd?: string, opts?: TargetOpts) => WriteTarget[]} writeTargets
 * @property {(word: string) => string | null} resolveWord
 * @property {(word: string) => string | null} settleWord
 * @property {(name: string) => boolean} assigned
 * @property {() => ScopeVars} evalScope
 * @property {(run: CommandRun) => boolean} hasReadableScript
 * @property {() => boolean} hasReadableScripts
 * @property {() => boolean} isSubstituted
 * @property {() => ForLoop[]} loops
 * @property {number[]} callers
 * @property {() => string[]} chained
 * @property {() => string[]} bodies - #7805
 * @property {ScriptNest | null} nest
 * @property {boolean} keyword - #7357
 * @property {AliasBindings} aliases
 * @property {(parsed: Parsed, fn: (cmd: Command) => void, ports: WalkPorts) => RefusedCommand | null} walkInPlace
 */

/**
 * @typedef {Command & {
 *   settleScriptWord: (word: string, mode: ScriptWordMode) => string | null,
 *   shellLaunch: () => ScriptLaunch,
 *   childScope: (run: RunEnv & { unplacedReset?: boolean, allexport?: boolean | null }) => ScopeVars,
 * }} WalkedCommand
 */

/**
 * #7344
 * @typedef {object} ScriptNest
 * @property {Command} outer
 * @property {RunEnv} env
 * @property {NestedScript} script
 */

/**
 * #7754
 * @typedef {{ parsed: Parsed, by: Command, words: number[] | null }} NestedScript
 */

/**
 * #7344 #7754 #7303
 * @typedef {{ onUnread?: (cmd: Command) => void, literalOnly?: boolean }} Descend
 */

/** @typedef {{ name: string, list: string[] }} ForLoop */

/**
 * @typedef {Unwrapped & {
 *   dirs: () => import("./shell-dirs.js").Dirs,
 *   entryDirs: () => import("./shell-dirs.js").Dirs }} CommandRun
 */

/**
 * @typedef {object} WalkBase
 * @property {string | undefined} cwd
 * @property {string} fallbackCwd
 * @property {(path: string) => boolean} isDir
 * @property {boolean} [bareRedirects]
 * @property {boolean} [bareAssignments]
 * @property {boolean} [typedArgs] - #6827
 * @property {{ onSpent: () => void }} [everyPass]
 * @property {Descend} [descend]
 * @property {boolean} [keyword] - #7357
 * @property {AliasBindings} [aliases]
 */

/**
 * #7321
 * @template T
 * @typedef {{ judged: ((item: T) => boolean) | null,
 *   observe?: (item: T) => void }} Judging
 */

/** @typedef {WalkBase & Judging<Command>} WalkPorts */

/**
 * #7344
 * @typedef {WalkPorts & { launch?: ScriptLaunch, callerScope?: ScopeVars,
 *   cwds?: import("./shell-dirs.js").Dirs, fallback?: FallbackPath | null }} NestPorts
 */

/** @type {WalkPorts} */
const TEXT_ONLY_PORTS = Object.freeze({
	cwd: undefined,
	fallbackCwd: "/",
	isDir: () => false,
	judged: null,
});

/** @param {(FallbackPath | null)[]} fallbacks @param {number} from @param {number} to */
const fallbackOver = (fallbacks, from, to) =>
	fallbacks.slice(from, to + 1).reduce(likelierFallback, null);

/** @param {Parsed} parsed @param {number} segIdx @param {FallbackPath | null | undefined} inherited */
function commandFallback(parsed, segIdx, inherited) {
	const head = parsed.chains.get(segIdx)?.head ?? segIdx;
	return likelierFallback(
		inherited ?? null,
		fallbackOver(parsed.fallbacks, head, segIdx),
	);
}

/** @typedef {Map<string, string | null>} GitEnv */

/**
 * @typedef {WalkOwn & Bound} Walk
 */

/**
 * @typedef {object} WalkOwn
 * @property {Parsed} parsed
 * @property {Scope} scope
 * @property {import("./shell-dirs.js").DirsState} dirs
 * @property {number} cdAt
 * @property {string[]} cwdNames
 * @property {string} cwdLost
 * @property {boolean} aliasWritten
 * @property {GitEnv} gitEnv
 * @property {{ bindings: Bindings, dirs: import("./shell-dirs.js").DirsState,
 *   names: string[], noRedirects: boolean, gitEnv: GitEnv,
 *   vars: ScopeVars }[]} stack
 * @property {ApartSaved[]} apart
 * @property {ApartSaved[]} openLoops
 * @property {WalkMoves[]} bodyMoves
 * @property {AndHold[]} andHolds
 * @property {WalkMoves[] | null} heldPastEnd
 * @property {boolean} noRedirects
 * @property {boolean} typedArgs
 * @property {string} arPrev
 * @property {string} arLast
 * @property {Replay | null} replay
 * @property {number} spliceDoubtUntil
 * @property {Map<number, Scope>} launchScopes
 */

/**
 * @param {Parsed} parsed
 * @param {Record<string, string | undefined>} vars
 * @param {boolean} emptyUnset
 * @returns {Scope}
 */
const buildScope = (parsed, vars, emptyUnset) => ({
	spans: parsed.spans,
	locals: new Map(),
	dead: new Set(),
	exported: new Set(),
	exportDoubted: new Set(),
	allexport: false,
	harvested: new Map(),
	vars,
	subject: parsed.subject,
	conditional: parsed.conditional,
	emptyUnset,
	emptyNames: [],
	inFunction: false,
});

/**
 * @param {Parsed} parsed
 * @param {string} cwd
 * @param {boolean} emptyUnset
 * @returns {Walk}
 */
const buildWalk = (parsed, cwd, emptyUnset) => ({
	parsed,
	scope: buildScope(parsed, parsed.vars, emptyUnset),
	dirs: startDirs([cwd]),
	cdAt: -1,
	cwdNames: [],
	cwdLost: "",
	aliasWritten: false,
	gitEnv: new Map(),
	...emptyBound(),
	stack: [],
	apart: [],
	openLoops: [],
	bodyMoves: [],
	andHolds: [],
	heldPastEnd: null,
	noRedirects: false,
	typedArgs: false,
	arPrev: "",
	arLast: "",
	replay: null,
	spliceDoubtUntil: -1,
	launchScopes: new Map(),
});

/**
 * @param {Walk} walk
 * @param {(segment: string, cw: CommandWords, segIdx: number) => void} fn
 */
function eachSegment(walk, fn) {
	const { possibleRuns } = shellDefinitions(walk.parsed);
	walk.parsed.segments.forEach((typed, segIdx) => {
		pushApart(walk.apart, walk.parsed, segIdx, {
			snapshot: () => apartSnapshot(walk),
			coprocRedefinable: walk.bindings.coprocRedefinable,
		});
		const call = callEndingAt(
			walk.parsed,
			possibleRuns,
			segIdx,
			walk.bodyMoves,
		);
		const step = () => {
			doubtBodyWrites(walk, segIdx);
			enterLoops(walk, segIdx);
			const stepped = stepSegment(walk, typed, segIdx, fn);
			replayRuns(walk, { segIdx, stepped }, fn);
			doubtSplicedCwd(walk, segIdx, typed);
		};
		if (call) {
			const moved = movesOver(walk, { from: call.head, to: call.end }, step);
			const own = isSureAssignment(
				{ parsed: walk.parsed, segIdx: call.head },
				walk.bindings.coprocRedefinable,
			)
				? moved
				: null;
			for (const moves of walk.bodyMoves)
				doubtMoves(walk, own ? withoutWalkMoves(moves, own) : moves);
		} else step();
		leaveLoops(walk, segIdx);
		leaveApartAndHolds(walk, segIdx);
	});
}

/** @typedef {Span & { moves: WalkMoves }} AndHold */

/**
 * @param {Walk} walk @param {Span} span
 * @param {() => void} act
 * @returns {WalkMoves}
 */
function movesOver(walk, span, act) {
	const before = apartSnapshot(walk);
	act();
	return walkMoves(walk, { ...before, ...ownSpan(span) });
}

/**
 * #7040, #7228
 * @param {Pick<Walk, "parsed" | "bindings">} walk @param {number} segIdx
 * @returns {number | null}
 */
function andChainEnd({ parsed, bindings }, segIdx) {
	const chainHolds =
		joinAt(parsed.joins, segIdx) === JOIN.AND ||
		(joinAfter(parsed, segIdx) === JOIN.AND &&
			isSureInOwnList(parsed, segIdx, {
				coprocRedefinable: bindings.coprocRedefinable,
				ownRun: true,
			}));
	return chainHolds ? successEnd(parsed, segIdx) : null;
}

/** @type {readonly (Join | null)[]} */
const HELD_ON = [JOIN.AND, JOIN.PIPE];

/**
 * #7228
 * @param {Parsed} parsed @param {number} segIdx
 * @returns {number | null}
 */
function successEnd(parsed, segIdx) {
	const end = chainAt(parsed, segIdx).end;
	if (joinAfter(parsed, end) === JOIN.PIPE) return null;
	let held = end;
	for (let next = nextInList(parsed, held); ; next = nextInList(parsed, held))
		if (HELD_ON.includes(joinWithin(parsed.joins, next)))
			held = Math.max(
				chainAt(parsed, next).end,
				...extglobReadings(parsed).map((on) => commandEnd(parsed, next, on)),
			);
		else if (
			!isBackgroundedUnderSomeReading(parsed, held) &&
			isStatusGroupClose(parsed, next)
		)
			held = next;
		else return held;
}

const STATUS_GROUP_LEAD = new Set(["{", "then", "do", "else"]);

/** @param {Parsed} parsed @param {number} close */
function isStatusGroupClose(parsed, close) {
	if (close >= parsed.segments.length) return false;
	const spans = spansUnderEveryReading(parsed);
	const closing = spans.filter(({ to }) => to === close);
	const from = closing[0]?.from;
	if (
		from === undefined ||
		closing.some(
			({ from: at, opener, body, coproc }) =>
				at !== from || opener !== "{" || body || coproc,
		) ||
		joinAt(parsed.joins, from) === JOIN.OR ||
		isPipeFed(parsed, from) ||
		joinAfter(parsed, close) === JOIN.PIPE
	)
		return false;
	const words = leadWords(parsed.segments, from);
	const leading = words.findIndex((w) => !STATUS_GROUP_LEAD.has(w));
	const braces = words
		.slice(0, leading === -1 ? words.length : leading)
		.filter((w) => w === "{").length;
	const opened = spans.filter(
		({ from: at, opener }) => at === from && opener === "{",
	);
	return braces >= new Set(opened.map(({ to }) => to)).size;
}

/**
 * @param {Walk} walk
 * @param {string} typed
 * @param {number} segIdx
 * @param {(segment: string, cw: CommandWords, segIdx: number) => void} fn
 * @returns {CommandWords | null}
 */
function stepSegment(walk, typed, segIdx, fn) {
	const { parsed } = walk;
	const mark = scopeMarkAt(parsed, segIdx);
	if (mark === "pattern") return null;
	if (isChildShellMark(typed)) {
		walk.launchScopes.set(
			segIdx,
			buildScratchScope(walk.scope, copyVars(walk.scope)),
		);
		enterChildShell(walk.scope, typed);
		return null;
	}
	const command = commandAt(
		parsed,
		segIdx,
		typed,
		arithScope(walk, typed, segIdx, mark),
	);
	if (command === null) return null;
	const { segment, head } = command;
	settleCwdDoubt(walk, head);
	walk.bindings = {
		...walk.bindings,
		functions: withDefinitions(walk.bindings.functions, parsed, head),
	};
	const cw = expandRunWords(
		chainWords(parsed, command, walk.noRedirects),
		walk.scope,
		walk.typedArgs,
	);
	const rebinding = rebindingAt(
		parsed,
		{ segment, head, cw },
		{
			text: (w) => headText(w, walk.scope),
			isNumberName: (name) => isKnownNumber(lookupVar(name, walk.scope)),
			bindings: walk.bindings,
			integers: walk.integers,
		},
	);
	if (rebinding.movesCwd) doubtEscapingMove(walk, head, segment);
	fn(segment, cw, head);
	harvestSegment(walk, cw, head);
	Object.assign(walk, withRebound(walk, rebinding));
	walk.stack = withEnclosingRebinding(walk.stack, rebinding);
	return cw;
}

/** #7199 @param {Walk} walk @param {number} scopeOpenAt */
function storeAssignmentsLeftOf(walk, scopeOpenAt) {
	const site = substitutionHostAt(walk.parsed, scopeOpenAt);
	if (site === null) return;
	const { words, assignStart, assignEnd } = chainWords(walk.parsed, {
		segment: site.host,
		head: site.head,
	});
	const leading = words.slice(assignStart, assignEnd);
	const at = leading.findIndex((w) => w.includes(buildSpanWord(site.span)));
	if (at > 0)
		Object.assign(
			walk.scope,
			evalScopeAt(walk, leading.slice(0, at), site.head),
		);
}

/**
 * @param {Parsed} parsed @param {number} scopeOpenAt
 * @returns {{ head: number, host: string, span: number } | null}
 */
function substitutionHostAt(parsed, scopeOpenAt) {
	const lifted = parsed.liftedFrom.get(scopeOpenAt);
	if (lifted) {
		const at = scopeOpenAt + lifted.hostAfter;
		const chain = parsed.chains.get(at);
		return {
			head: chain?.head ?? at,
			host: chain?.segment ?? segmentAt(parsed.segments, at),
			span: lifted.span,
		};
	}
	const chain = parsed.chains.get(scopeOpenAt - 1);
	const step = chain?.members.indexOf(scopeOpenAt - 1) ?? -1;
	if (!chain || chain.kinds[step] !== HELD_SUBSTITUTION) return null;
	const nth = chain.kinds
		.slice(0, step)
		.filter((kind) => kind === HELD_SUBSTITUTION).length;
	return {
		head: chain.head,
		host: chain.segment,
		span: entryAt(chain.substitutionSpans, nth, "held substitution span"),
	};
}

/** @typedef {(segment: string, cw: CommandWords, segIdx: number) => void} SegmentFn */

/** @typedef {{ left: number, calling: Set<Definition>, callers: number[], onSpent: () => void }} Replay */

// guess, #7046
const REPLAY_STEPS = 2000;

/**
 * #7046
 * @param {Walk} walk
 * @param {{ segIdx: number, stepped: CommandWords | null }} at
 * @param {SegmentFn} fn
 */
function replayRuns(walk, { segIdx, stepped }, fn) {
	const { replay, parsed } = walk;
	if (replay === null || shellDefinitions(parsed).inBody[segIdx]) return;
	const loops = loopsAt(parsed, segIdx, "to");
	const called = calledDefinition(walk, stepped, segIdx);
	if (loops.length === 0 && called === null) return;
	const saved = saveWalk(walk);
	for (const loop of loops) {
		const entry = walk.openLoops.findLast(
			({ from, to }) => from === loop.from && to === loop.to,
		);
		if (entry) restoreApart(walk, entry);
		replayLoop(walk, loop, fn, replay);
	}
	if (called) replayCall(walk, called, fn, replay);
	restoreWalk(walk, saved);
	if (replay.left === 0) {
		replay.left = -1;
		replay.onSpent();
	}
}

/**
 * @param {Walk} walk @param {Span} loop
 * @param {SegmentFn} fn @param {Replay} replay
 */
function replayLoop(walk, { from, to }, fn, replay) {
	const names = new Set();
	for (let i = from; i <= to; i++)
		for (const name of segmentWrites(walk.parsed, i)) names.add(name);
	for (let pass = 0; pass <= names.size; pass++) {
		const before = varsKey(walk.scope);
		replayRange(walk, { from, to: to - 1 }, fn, replay);
		if (varsKey(walk.scope) === before) return;
	}
}

/** @typedef {{ def: Definition, leading: string[], site: number }} Call */

/**
 * @param {Walk} walk @param {Call} called
 * @param {SegmentFn} fn @param {Replay} replay
 */
function replayCall(walk, called, fn, replay) {
	const { def } = called;
	if (replay.calling.has(def)) return;
	replay.calling.add(def);
	replay.callers.push(called.site);
	harvest(walk.scope, called.leading, true);
	replayRange(walk, { from: def.at, to: def.end }, fn, replay);
	replay.callers.pop();
	replay.calling.delete(def);
}

/**
 * @param {Walk} walk @param {Span} range
 * @param {SegmentFn} fn @param {Replay} replay
 */
function replayRange(walk, { from, to }, fn, replay) {
	const { parsed } = walk;
	for (let i = from; i <= to; i++) {
		if (replay.left <= 0) return;
		replay.left--;
		const stepped = stepSegment(walk, segmentAt(parsed.segments, i), i, fn);
		for (const loop of loopsAt(parsed, i, "to"))
			if (loop.from >= from) replayLoop(walk, loop, fn, replay);
		const called = calledDefinition(walk, stepped, i);
		if (called) replayCall(walk, called, fn, replay);
	}
}

/**
 * @param {Walk} walk @param {CommandWords | null} cw @param {number} segIdx
 * @returns {Call | null}
 */
function calledDefinition(walk, cw, segIdx) {
	const word = cw?.ran ? cw.words[cw.wi] : undefined;
	if (cw === null || word === undefined) return null;
	const name = headText(word, walk.scope);
	if (name === null || !walk.bindings.functions.has(name)) return null;
	const named = shellDefinitions(walk.parsed).definitions.filter(
		(d) => d.name === name,
	);
	const def = named.findLast(({ at }) => at < segIdx) ?? named.at(-1);
	return def
		? { def, leading: cw.words.slice(0, cw.assignEnd), site: segIdx }
		: null;
}

/** @param {Scope} scope */
const varsKey = ({ locals, dead }) =>
	JSON.stringify([
		[...locals].sort(([a], [b]) => (a < b ? -1 : 1)),
		[...dead].sort(),
	]);

/** @param {Walk} walk */
const saveWalk = (walk) => ({
	walk: { ...walk, stack: [...walk.stack] },
	scope: {
		...walk.scope,
		...copyVars(walk.scope),
		harvested: new Map(walk.scope.harvested),
		emptyNames: [...walk.scope.emptyNames],
	},
});

/** @param {Walk} walk @param {ReturnType<typeof saveWalk>} saved */
function restoreWalk(walk, saved) {
	Object.assign(walk, saved.walk);
	Object.assign(walk.scope, saved.scope);
}

/**
 * #6818, #6827
 * @param {CommandWords} cw @param {Scope} scope @param {boolean} typedArgs
 * @returns {CommandWords}
 */
function expandRunWords(cw, scope, typedArgs) {
	if (!cw.ran) return cw;
	const typed = cw.words[cw.wi];
	const head = typed === undefined ? null : knownText(typed, scope.spans);
	if (head === CONDITIONAL_HEAD) return cw;
	const declares = isBareDeclarer(typed, head);
	const fields = cw.words.map((w, i) =>
		i < cw.wi || (typedArgs && i > cw.wi)
			? [w]
			: (wordFields(w, scope, declares) ?? [w]),
	);
	if (typedArgs) expandUnwrappedHead(fields, cw.wi, scope, declares);
	return {
		...cw,
		words: fields.flat(),
		typed: fields.flatMap((held, i) =>
			held.map(() => entryAt(cw.typed, i, "typed word")),
		),
		headExpanded: fields[cw.wi]?.[0] !== typed,
	};
}

/**
 * #7191
 * @param {string[][]} fields @param {number} wi @param {Scope} scope @param {boolean} declares
 */
function expandUnwrappedHead(fields, wi, scope, declares) {
	for (
		let at = unwrappedHeadAt(fields, wi, scope.spans);
		at !== null && at > wi;
	) {
		const word = entryAt(entryAt(fields, at, "field"), 0, "word");
		const expanded = wordFields(word, scope, declares);
		if (expanded === null) return;
		fields[at] = expanded;
		const next = unwrappedHeadAt(fields, wi, scope.spans);
		if (next === null || next <= at) return;
		at = next;
	}
}

/**
 * @param {string[][]} fields @param {number} wi @param {string[]} spans
 * @returns {number | null}
 */
function unwrappedHeadAt(fields, wi, spans) {
	const run = fields.slice(wi);
	const fieldOf = run.flatMap((held, i) => held.map(() => wi + i));
	const at = buildStrippedRun(run.flat(), spans).wordAt[0];
	return at == null ? null : entryAt(fieldOf, at, "field");
}

const TYPED_EXPANDABLE = /[*?[{]/;
const BRACED_PARAMETER = /\$\{[^}]*\}/g;

/**
 * @param {string} word @param {Scope} scope @param {boolean} declares
 * @returns {string[] | null}
 */
function wordFields(word, scope, declares) {
	if (
		knownText(word, scope.spans) !== null ||
		(declares && parseAssignment(word)) ||
		TYPED_EXPANDABLE.test(
			word.replace(SPAN_SENTINEL_RE, "").replace(BRACED_PARAMETER, ""),
		)
	)
		return null;
	const settled = settleWord(word, scope);
	if (settled === null || settled === word) return null;
	const fields = splitFields(settled);
	if (fields.length === 0) return null;
	return fields.map((f) =>
		knownText(f, []) === f ? f : buildSpanWord(scope.spans.push(`'${f}`) - 1),
	);
}

/**
 * @typedef {Pick<Walk, "dirs" | "cdAt" | "cwdNames" | "cwdLost" | "gitEnv">
 *   & { vars: ScopeVars }} ApartSnapshot
 * @typedef {ApartSnapshot & ApartSpan & { bodyGitEnv?: GitEnv }} ApartSaved
 */

/** @param {Walk} walk @returns {ApartSnapshot} */
const apartSnapshot = ({ dirs, cdAt, cwdNames, cwdLost, gitEnv, scope }) => ({
	dirs,
	cdAt,
	cwdNames,
	cwdLost,
	gitEnv,
	vars: copyVars(scope),
});

/**
 * @param {Parsed} parsed @param {number} segIdx @param {keyof Span} edge
 * @returns {Span[]}
 */
const loopsAt = (parsed, segIdx, edge) =>
	loopSpans(parsed).filter((span) => span[edge] === segIdx);

/** @type {WeakMap<Parsed, Span[]>} */
const loopSpansMemo = new WeakMap();

/** @param {Parsed} parsed @returns {Span[]} */
function loopSpans(parsed) {
	const known = loopSpansMemo.get(parsed);
	if (known) return known;
	const spans = [
		...new Map(
			spansUnderEveryReading(parsed)
				.filter(({ opener }) => LOOP_OPENERS.has(opener))
				.map(({ from, to }) => [`${from}:${to}`, { from, to }]),
		).values(),
	];
	loopSpansMemo.set(parsed, spans);
	return spans;
}

/**
 * #7074
 * @param {Walk} walk @param {number} segIdx
 */
function enterLoops(walk, segIdx) {
	const loops = loopsAt(walk.parsed, segIdx, "from");
	walk.dirs = widenDirs(
		walk.dirs,
		loops.flatMap((loop) => loopCwdTargets(walk, loop)),
	);
	for (const loop of loops)
		walk.openLoops.push({ ...apartSnapshot(walk), ...ownSpan(loop) });
}

/**
 * @param {Walk} walk @param {Span} loop
 * @returns {string[]}
 */
function loopCwdTargets(walk, { from, to }) {
	const { parsed } = walk;
	const pass = {
		...walk,
		scope: buildScratchScope(walk.scope, copyVars(walk.scope)),
	};
	const spans = [...apartSpans(parsed).values()].flat();
	/** @type {string[]} */
	const targets = [];
	let depth = 0;
	for (let i = from; i <= to; i++) {
		const segment = segmentAt(parsed.segments, i);
		depth += scopeStep(scopeMarkAt(parsed, i));
		if (isSpliceUnread(parsed, i, pass.scope)) targets.push("");
		if (depth > 0 || isMarkSegment(segment)) continue;
		const target = scanPassSegment(pass, spans, i);
		if (target !== null) targets.push(target);
	}
	return targets;
}

/**
 * @param {Walk} pass @param {FoundSpan[]} spans @param {number} segIdx
 * @returns {string | null}
 */
function scanPassSegment(pass, spans, segIdx) {
	const { parsed, scope } = pass;
	const apart = apartAt(pass, spans, segIdx);
	if (apart === "kept") return null;
	const cw = expandRunWords(
		segmentWords(parsed, segIdx),
		scope,
		pass.typedArgs,
	);
	const target = passCwdTarget(pass, cw, segIdx);
	if (cw.ran) forgetNames(scope, segmentWrites(parsed, segIdx));
	else harvest(scope, cw.words.slice(0, cw.assignEnd), true);
	return target !== null && apart === "escapes" ? "" : target;
}

/**
 * @param {Walk} walk @param {FoundSpan[]} spans @param {number} segIdx
 * @returns {"kept" | "escapes" | "runs"}
 */
function apartAt(walk, spans, segIdx) {
	const around = spans.filter(
		(span) => !span.body && isWithin(span.from, span.to, segIdx),
	);
	if (around.length === 0) return "runs";
	return around.every(
		(span) => span.last || (span.coproc && walk.bindings.coprocRedefinable),
	)
		? "escapes"
		: "kept";
}

/**
 * @param {Walk} walk @param {CommandWords} cw @param {number} segIdx
 * @returns {string | null}
 */
function passCwdTarget(walk, cw, segIdx) {
	const { parsed, scope } = walk;
	const own = cw.ran ? cw.words.slice(cw.wi) : [];
	const texts = literalTexts(own, scope.spans);
	if (texts[0] === "cd") {
		const r = cdResolved(walk, own, segIdx);
		if (r && "empty" in r) return null;
		return r?.path.startsWith("/") ? normAbs(r.path) : "";
	}
	const text = (/** @type {string} */ w) => headText(w, scope);
	const command = buildReadCommand(own, parsed.spans, text);
	const called = [
		...cw.words.slice(0, cw.wi).map(text),
		...command.texts.slice(0, command.at + 1),
	].filter((word) => word !== null);
	const mayMove =
		isCwdLosingCommand(texts) ||
		(cw.ran && isMaybeCd(own, codeReading(walk, segIdx))) ||
		isAliasCallMovingCwd(called, walk.bindings);
	return mayMove ? "" : null;
}

/**
 * #6815
 * @param {Walk} walk @param {number} segIdx
 */
function leaveLoops(walk, segIdx) {
	for (const loop of popEndingAt(walk.openLoops, segIdx))
		doubtMoves(walk, { ...walkMoves(walk, loop), cwd: null });
}

/**
 * #7138
 * @param {Walk} walk @param {number} segIdx
 */
function leaveApartAndHolds(walk, segIdx) {
	let holds = popEndingAt(walk.andHolds, segIdx);
	/** @param {number} from */
	const endHolds = (from) => {
		const inner = holds.filter((hold) => hold.from >= from);
		holds = holds.filter((hold) => hold.from < from);
		for (const { moves } of inner) doubtMoves(walk, moves);
	};
	for (const span of popEndingAt(walk.apart, segIdx)) {
		endHolds(span.from);
		const moves = walkMoves(walk, span);
		const { bodyGitEnv } = span;
		if (span.body)
			walk.bodyMoves.push(
				bodyGitEnv
					? { ...moves, gitEnv: differing(bodyGitEnv, walk.gitEnv) }
					: moves,
			);
		if (span.last) doubtMoves(walk, moves);
		else restoreApart(walk, span);
	}
	endHolds(-1);
}

/** @param {Walk} walk @param {ApartSaved} saved */
function restoreApart(walk, saved) {
	const {
		from: _f,
		to: _t,
		last: _l,
		body: _b,
		bodyGitEnv: _g,
		vars,
		...rest
	} = saved;
	Object.assign(walk, rest);
	Object.assign(walk.scope, copyVars(vars));
}

/**
 * @typedef {object} WalkMoves
 * @property {string[]} vars
 * @property {string[]} exported
 * @property {string[]} gitEnv
 * @property {string[] | null} cwd
 */

/** @param {Walk} walk @param {ApartSaved} saved @returns {WalkMoves} */
function walkMoves(walk, { from, to, dirs, gitEnv, vars }) {
	const { scope } = walk;
	const exported = [...exportMovesBetween(vars, scope)];
	const moved = walk.dirs.dirs.join("\0") !== dirs.dirs.join("\0");
	const died = [...scope.dead.difference(vars.dead)];
	return {
		vars: [...differing(vars.locals, scope.locals), ...died, ...exported],
		exported,
		gitEnv: differing(gitEnv, walk.gitEnv),
		cwd: moved ? walk.parsed.segments.slice(from, to + 1) : null,
	};
}

/** @type {Readonly<WalkMoves>} */
const NO_MOVES = { vars: [], exported: [], gitEnv: [], cwd: null };

/** @param {Span} span @returns {ApartSpan} */
const ownSpan = ({ from, to }) => ({ from, to, last: false, body: false });

/** @param {WalkMoves} moves @param {WalkMoves} own @returns {WalkMoves} */
const withoutWalkMoves = (moves, own) => ({
	vars: moves.vars.filter((name) => !own.vars.includes(name)),
	exported: moves.exported,
	gitEnv: moves.gitEnv.filter((name) => !own.gitEnv.includes(name)),
	cwd: moves.cwd,
});

/**
 * #7523
 * @param {ScopeVars} before @param {ScopeVars} after
 * @returns {Set<string>}
 */
const exportMovesBetween = (before, after) =>
	before.exported
		.symmetricDifference(after.exported)
		.union(after.exportDoubted.symmetricDifference(before.exportDoubted));

/** @param {ScopeVars} scope @param {string} name */
function doubtExport(scope, name) {
	scope.exported.add(name);
	scope.exportDoubted.add(name);
}

/** @param {ScopeVars} scope @param {string} name @param {boolean} sure */
function markExported(scope, name, sure) {
	if (sure) scope.exportDoubted.delete(name);
	else if (!scope.exported.has(name)) scope.exportDoubted.add(name);
	scope.exported.add(name);
}

/** @param {ScopeVars} scope @param {string} name */
function dropExport(scope, name) {
	scope.exported.delete(name);
	scope.exportDoubted.delete(name);
}

/**
 * #7523
 * @param {ScopeVars} scope @param {ScopeVars} before @param {ScopeVars} after
 * @param {(name: string) => boolean} isKept
 */
function settleExportMoves(scope, before, after, isKept) {
	for (const name of exportMovesBetween(before, after)) {
		const sure = after.exported.has(name) && !after.exportDoubted.has(name);
		if (sure && isKept(name)) markExported(scope, name, true);
		else doubtExport(scope, name);
	}
}

/** @param {Walk} walk @param {WalkMoves} moves */
function doubtMoves(walk, moves) {
	const { scope } = walk;
	for (const name of moves.vars) recordAssignment(scope, name, null);
	for (const name of moves.exported) doubtExport(scope, name);
	const env = new Map(walk.gitEnv);
	for (const name of moves.gitEnv) env.set(name, null);
	walk.gitEnv = env;
	if (moves.cwd) loseLastPiped(walk, moves.cwd);
}

/**
 * @param {ReadonlyMap<string, unknown>} before
 * @param {ReadonlyMap<string, unknown>} after
 */
const differing = (before, after) =>
	[...new Set([...before.keys(), ...after.keys()])].filter(
		(name) => before.get(name) !== after.get(name),
	);

/** @type {import("./shell-dirs.js").Move} */
const LOST_MOVE = { resolved: null, holds: "maybe" };

/** @param {Walk} walk @param {string[]} words */
function loseLastPiped(walk, words) {
	walk.dirs = stepDirs(walk.dirs, LOST_MOVE, () => false);
	loseCwd(walk, words);
}

/** @param {string} word @param {Scope} scope */
function headText(word, scope) {
	return knownText(word, scope.spans) ?? resolveWord(word, scope);
}

/** @param {string[]} words @param {string[]} spans */
const literalTexts = (words, spans) => words.map((w) => knownText(w, spans));

/** @param {string} word @param {string[]} spans */
function knownText(word, spans) {
	const lit = literal(word, spans);
	return lit.known ? lit.text : null;
}

/** @param {CommandWords} cw @param {string[]} spans */
const literalCommand = (cw, spans) =>
	buildReadCommand(cw.words.slice(cw.wi), spans, unglobbedText(spans));

/** @param {CommandWords} cw @param {string[]} spans */
const knownCommand = (cw, spans) =>
	buildReadCommand(cw.words.slice(cw.wi), spans, (w) => knownText(w, spans));

/** @param {Walk} walk @param {CommandWords} cw @param {number} segIdx */
function harvestSegment(walk, cw, segIdx) {
	const { scope, parsed } = walk;
	const command = buildReadCommand(cw.words.slice(cw.wi), parsed.spans, (w) =>
		headText(w, scope),
	);
	const sureAlready = isSureWrite(walk, segIdx, { ownRun: true });
	if (cw.ran && !isRunApart(parsed, segIdx))
		scope.allexport = allexportAfter(scope.allexport, command, {
			sure: sureAlready,
			functions: walk.bindings.functions,
		});
	const chainEnd = sureAlready ? null : andChainEnd(walk, segIdx);
	const sureHere = sureAlready || chainEnd !== null;
	const head = command.texts[command.at];
	const write = () => {
		if (!cw.ran) harvest(scope, cw.words.slice(0, cw.assignEnd), sureHere);
		else if (command.at < command.words.length) {
			const own = command.words.slice(command.at);
			harvestExport(scope, parsed, head == null ? own : own.with(0, head), {
				segIdx,
				sure: sureHere,
				prefix: cw.words.slice(cw.assignStart, cw.assignEnd),
			});
		}
		if (head === "eval") harvestEval(walk, { cw, segIdx }, command, sureHere);
		else forgetWritten(scope, cw, command);
	};
	if (chainEnd === null) write();
	else
		holdOver(walk, {
			from: segIdx,
			to: chainEnd,
			moves: movesOver(walk, { from: segIdx, to: segIdx }, write),
		});
}

/** #7228 @param {Walk} walk @param {AndHold} hold */
function holdOver(walk, hold) {
	const { heldPastEnd } = walk;
	if (heldPastEnd !== null && isPastEnd(walk.parsed, hold.to))
		heldPastEnd.push(hold.moves);
	else walk.andHolds.push(hold);
}

/** @param {Parsed} parsed @param {number} end */
const isPastEnd = (parsed, end) =>
	nextInList(parsed, end) >= parsed.segments.length;

/** @param {Scope} scope @param {CommandWords} cw @param {ReadCommand} command */
const forgetWritten = (scope, cw, command) =>
	forgetNames(scope, writtenNames(cw, command).unmodelled);

/**
 * #6839
 * @param {Walk} walk @param {{ cw: CommandWords, segIdx: number }} at
 * @param {ReadCommand} command @param {boolean} sure
 */
function harvestEval(walk, { cw, segIdx }, command, sure) {
	const { scope } = walk;
	const read = evalText(
		{ words: command.words.slice(command.at), launched: null },
		buildSettlers(scope),
	);
	if (read === NOT_EVAL) return forgetWritten(scope, cw, command);
	if (read.text === null) return;
	const leading = cw.words.slice(0, cw.assignEnd);
	const inner = buildWalk(
		parseCommand(read.text, scope.vars),
		cwdOf(walk),
		scope.emptyUnset,
	);
	Object.assign(inner.scope, evalScopeAt(walk, leading, segIdx));
	inner.bindings = walk.bindings;
	inner.gitEnv = walk.gitEnv;
	inner.heldPastEnd = [];
	const before = copyVars(inner.scope);
	eachSegment(inner, (_segment, innerCw, innerAt) =>
		trackGitEnv(inner, innerCw, innerAt),
	);
	const after = inner.scope;
	const wrapper = command.texts
		.slice(0, command.at)
		.findLast((t) => t !== null && BUILTIN_WRAPPERS.has(t));
	const { harvested, unmodelled } = assignmentWrites(leading, scope.spans);
	const restored = wrapper === "builtin" ? [] : [...harvested, ...unmodelled];
	const written = [
		...differing(before.locals, after.locals),
		...after.dead.difference(before.dead),
	].filter((name) => !restored.includes(name));
	const end = chainAt(walk.parsed, segIdx).end;
	const heldTo = successEnd(walk.parsed, segIdx);
	const passed = new Set(inner.heldPastEnd.flatMap((moves) => moves.vars));
	const holds =
		heldTo !== null &&
		!isNegated(walk.parsed.segments, segIdx) &&
		(heldTo > end ||
			(walk.heldPastEnd !== null && isPastEnd(walk.parsed, end)));
	/** @param {Set<string>} passedOn @param {string} name */
	const isKept = (passedOn, name) =>
		sure && !read.unread && (holds || !passedOn.has(name));
	for (const name of new Set(written))
		recordAssignment(
			scope,
			name,
			isKept(passed, name) ? (after.locals.get(name) ?? null) : null,
		);
	settleExportMoves(scope, before, after, (name) => isKept(passed, name));
	const prefixed = [...harvested, ...unmodelled];
	const gitWritten = differing(walk.gitEnv, inner.gitEnv).filter(
		(name) => !prefixed.includes(name),
	);
	const gitPassed = new Set(inner.heldPastEnd.flatMap((m) => m.gitEnv));
	walk.gitEnv = settledGitEnv(walk.gitEnv, inner.gitEnv, gitWritten, (name) =>
		isKept(gitPassed, name),
	);
	const heldGit = gitWritten.filter((name) => gitPassed.has(name));
	const held = written.filter((name) => passed.has(name));
	if (heldTo !== null && holds && held.length + heldGit.length > 0)
		holdOver(walk, {
			from: segIdx,
			to: heldTo,
			moves: { ...NO_MOVES, vars: held, gitEnv: heldGit },
		});
}

/**
 * #7249
 * @param {GitEnv} outer @param {GitEnv} inner @param {string[]} written
 * @param {(name: string) => boolean} keeps
 * @returns {GitEnv}
 */
function settledGitEnv(outer, inner, written, keeps) {
	const env = new Map(outer);
	for (const name of written) {
		const value = inner.get(name);
		if (!keeps(name)) env.set(name, null);
		else if (value === undefined) env.delete(name);
		else env.set(name, value);
	}
	return env;
}

/**
 * #7249
 * @param {Walk} walk @param {CommandWords} cw @param {number} segIdx
 */
function trackGitEnv(walk, { words, wi, ran, assignStart, assignEnd }, segIdx) {
	if (!ran) markRepoVarsUnread(walk, words, true);
	else if (
		!trackExport(walk, words.slice(wi), {
			segIdx,
			prefix: words.slice(assignStart, assignEnd),
		})
	)
		markRepoVarsUnread(walk, words, false);
}

/** @typedef {Pick<WalkedCommand, "spans" | "settleWord" | "settleScriptWord">} Settlers */

/** @param {Scope} scope @returns {Settlers} */
const buildSettlers = (scope) => ({
	spans: scope.spans,
	settleWord: (word) => settleWord(word, scope),
	settleScriptWord: (word, mode) => settleWord(word, scope, mode),
});

/** @param {Scope} scope */
const scopeNames = (scope) => [
	...scope.locals.keys(),
	...Object.keys(scope.vars),
];

/** @param {Scope} scope @param {(string | null)[]} names */
function forgetNames(scope, names) {
	const unknown = names.includes(null);
	const all = unknown ? scopeNames(scope) : [];
	if (unknown) scope.emptyUnset = false;
	for (const name of [...all, ...names])
		if (name !== null && isName(name)) recordAssignment(scope, name, null);
}

/**
 * #6734
 * @param {Walk} walk @param {number} segIdx
 */
function doubtBodyWrites(walk, segIdx) {
	const names = bodyWrites(walk.parsed, walk.replay !== null).get(segIdx);
	if (!names) return;
	doubtGitEnv(walk, segIdx);
	const { scope } = walk;
	forgetNames(
		scope,
		names.filter(
			(name) =>
				name === null ||
				scope.locals.has(name) ||
				scope.vars[name] !== undefined,
		),
	);
}

/**
 * #7496
 * @param {Walk} walk @param {number} segIdx
 */
function doubtGitEnv(walk, segIdx) {
	const names = bodyWrites(
		walk.parsed,
		walk.replay !== null,
		segmentGitWrites,
	).get(segIdx);
	const doubted = new Set(
		(names ?? []).filter(
			/** @returns {name is string} */
			(name) => name !== null && GIT_ENV_NAME.test(name),
		),
	);
	if (doubted.size === 0) return;
	walk.gitEnv = new Map(walk.gitEnv);
	for (const name of doubted) walk.gitEnv.set(name, null);
	for (const span of walk.apart)
		if (span.body && span.from === segIdx) span.bodyGitEnv = walk.gitEnv;
}

/** @param {number} from @param {number} to @param {number} i */
const isWithin = (from, to, i) => from <= i && i <= to;

/** @typedef {(parsed: Parsed, i: number) => (string | null)[]} SegmentWriter */

/** @type {Map<SegmentWriter, Record<"doubt" | "everyPass", WeakMap<Parsed, Map<number, (string | null)[]>>>>} */
const bodyWritesMemo = new Map();

/**
 * #6773
 * @param {Parsed} parsed
 * @param {boolean} [everyPass]
 * @param {SegmentWriter} [writesOf] - #7496
 * @returns {Map<number, (string | null)[]>}
 */
function bodyWrites(parsed, everyPass = false, writesOf = segmentWrites) {
	let memos = bodyWritesMemo.get(writesOf);
	if (!memos) {
		memos = { doubt: new WeakMap(), everyPass: new WeakMap() };
		bodyWritesMemo.set(writesOf, memos);
	}
	const memo = memos[everyPass ? "everyPass" : "doubt"];
	const known = memo.get(parsed);
	if (known) return known;
	const { definitions } = shellDefinitions(parsed);
	const loops = spansUnderEveryReading(parsed).filter(({ opener }) =>
		LOOP_OPENERS.has(opener),
	);
	/** @type {Map<number, (string | null)[]>} */
	const out = new Map();
	memo.set(parsed, out);
	if (loops.length === 0 && definitions.length === 0) return out;
	const writes = parsed.segments.map((_, i) => writesOf(parsed, i));
	const inDefinition = (/** @type {number} */ i) =>
		definitions.some(({ at, end }) => isWithin(at, end, i));
	/** @param {number} from @param {(i: number) => boolean} writer */
	const add = (from, writer) =>
		out.set(from, [
			...(out.get(from) ?? []),
			...CD_SETS,
			...writes.flatMap((names, i) => (writer(i) ? names : [])),
		]);
	if (everyPass) {
		for (const { at, end } of definitions)
			add(at, (i) => (i > end || inDefinition(i)) && !isWithin(at, end, i));
		return out;
	}
	for (const { from, to } of loops) add(from, (i) => isWithin(from, to, i));
	for (const { at } of definitions) add(at, (i) => i >= at || inDefinition(i));
	return out;
}

/** @param {Parsed} parsed @param {number} i @returns {(string | null)[]} */
function segmentWrites(parsed, i) {
	const segment = segmentAt(parsed.segments, i);
	if (isMarkSegment(segment)) return [];
	const cw = segmentWords(parsed, i);
	const command = literalCommand(cw, parsed.spans);
	const { harvested, unmodelled } = writtenNames(cw, command);
	return [...harvested, ...unmodelled];
}

/**
 * #7496
 * @type {SegmentWriter}
 */
function segmentGitWrites(parsed, i) {
	const segment = segmentAt(parsed.segments, i);
	if (isMarkSegment(segment)) return [];
	const cw = segmentWords(parsed, i);
	const command = literalCommand(cw, parsed.spans);
	const { harvested, unmodelled } = writtenNames(cw, command);
	const names = [...harvested, ...unmodelled];
	const head = command.texts[command.at];
	const unknown =
		names.includes(null) ||
		(cw.ran && typeof head === "string" && SAME_SHELL_RUNNERS.has(head));
	const prefixed = cw.ran
		? cw.words.slice(cw.assignStart, cw.assignEnd).flatMap(parseGitEnvWord)
		: [];
	return [
		...names.filter((name) => name !== null && GIT_ENV_NAME.test(name)),
		...prefixed.map(([name]) => name),
		...(unknown ? REPO_VARS : []),
	];
}

/**
 * @param {Walk} walk @param {string} segment @param {number} segIdx
 * @param {ScopeMark} mark
 */
function arithScope(walk, segment, segIdx, mark) {
	const isOpen = mark === "open";
	const isClose = mark === "close";
	if (isOpen) {
		openScope(walk);
		storeAssignmentsLeftOf(walk, segIdx);
	} else if (isClose) closeScope(walk);
	else if (segment !== "") walk.arLast = "";
	else if (walk.arLast === "open") walk.arLast = "open-empty";
	walk.arPrev = segment;
	return isOpen || isClose;
}

/** @typedef {Pick<Scope, "locals" | "dead" | "exported" | "exportDoubted" | "allexport" | "inFunction">} ScopeVars */

/** @param {ScopeVars} scope @returns {ScopeVars} */
const copyVars = (scope) => ({
	locals: new Map(scope.locals),
	dead: new Set(scope.dead),
	exported: new Set(scope.exported),
	exportDoubted: new Set(scope.exportDoubted),
	allexport: scope.allexport,
	inFunction: scope.inFunction,
});

/**
 * #6828 #7244
 * @param {Walk} walk @param {string[]} leading @param {number} segIdx
 * @returns {ScopeVars}
 */
function evalScopeAt(walk, leading, segIdx) {
	const scope = buildScratchScope(walk.scope, copyVars(walk.scope));
	scope.inFunction = isInFunction(walk.scope, walk.parsed, segIdx);
	assignPrefix(scope, leading);
	return copyVars(scope);
}

/**
 * #6995 #7038
 * @param {Scope} outer @param {LaunchEnv} launch
 * @param {InheritedReading} reading
 * @param {string[]} [typedWords]
 * @returns {ScopeVars}
 */
function buildChildScope(outer, launch, reading, typedWords = []) {
	const env = buildInheritedEnv(outer, launch, reading, typedWords);
	const known = new Set([
		...outer.locals.keys(),
		...Object.keys(outer.vars),
		...outer.dead,
		...env.keys(),
		...SHELL_SET,
	]);
	const caller = buildScratchScope(outer, copyVars(outer));
	/** @type {Set<string>} */
	const launchWritten = new Set();
	const clearAt = (/** @type {number} */ i) => {
		for (const clear of launch.clears)
			if (clear.at === i)
				for (const name of [...env.keys()])
					if (clearsName(clear, name)) env.delete(name);
	};
	launch.words.forEach((word, i) => {
		clearAt(i);
		const reads =
			i < launch.prefixEnd ? caller : buildScratchScope(outer, copyVars(outer));
		const { harvested, unmodelled } = assignPrefix(reads, [word]);
		const written = [...harvested, ...unmodelled];
		if (parseAssignment(word) === null || written.includes(null)) {
			for (const name of known) env.set(name, null);
			return;
		}
		for (const name of /** @type {string[]} */ (written)) {
			const val = reads.locals.get(name);
			env.set(name, typeof val === "string" ? val : null);
			known.add(name);
			launchWritten.add(name);
		}
	});
	clearAt(launch.words.length);
	for (const name of SHELL_SET) env.delete(name);
	for (const [name, val] of SHELL_START) env.set(name, val);
	const isPortValue = (/** @type {string} */ name) =>
		outer.vars[name] === env.get(name) &&
		!outer.locals.has(name) &&
		!outer.dead.has(name);
	return {
		locals: new Map(
			[...env].flatMap(([name, val]) =>
				val === null || isPortValue(name) ? [] : [[name, val]],
			),
		),
		dead: new Set(
			[...known].filter((name) => (env.get(name) ?? null) === null),
		),
		exported: new Set(env.keys()),
		exportDoubted: new Set(
			[...env.keys()].filter(
				(name) => outer.exportDoubted.has(name) && !launchWritten.has(name),
			),
		),
		allexport: childAllexport(
			launch,
			outer.allexport,
			outer.exported.has("SHELLOPTS"),
		),
		inFunction: false,
	};
}

/**
 * @param {Scope} scope @param {string[]} words
 * @returns {WrittenNames}
 */
function assignPrefix(scope, words) {
	harvest(scope, words, true);
	const written = assignmentWrites(words, scope.spans);
	forgetNames(scope, written.unmodelled);
	return written;
}

/** @param {Scope} scope @param {ScopeVars} vars @returns {Scope} */
const buildScratchScope = (scope, vars) => ({
	...scope,
	...vars,
	harvested: new Map(scope.harvested),
});

/** @param {Walk} walk */
function openScope(walk) {
	const { bindings, dirs, cwdNames: names, noRedirects, gitEnv } = walk;
	const vars = copyVars(walk.scope);
	walk.stack.push({ bindings, dirs, names, noRedirects, gitEnv, vars });
	walk.dirs = openChainScope(dirs);
	if (walk.arLast === "open-empty") {
		walk.noRedirects = true;
		walk.arLast = "";
		return;
	}
	if (walk.arPrev.endsWith("$")) walk.noRedirects = false;
	walk.arLast = "open";
}

/**
 * #6814, #6978
 * @param {Scope} scope @param {string} mark
 */
function enterChildShell(scope, mark) {
	Object.assign(
		scope,
		buildChildScope(scope, parseChildShellMark(mark), "whole-command"),
	);
}

/** @param {Walk} walk */
function closeScope(walk) {
	const back = walk.stack.pop();
	if (back) {
		walk.dirs = back.dirs;
		walk.cwdNames = back.names;
		walk.noRedirects = back.noRedirects;
		walk.gitEnv = back.gitEnv;
		walk.bindings = back.bindings;
		Object.assign(walk.scope, back.vars);
	}
	walk.arLast = "";
}

const ASSIGNMENT = new RegExp(`^(${NAME})=(.*)$`, "s");

/**
 * @param {Scope} scope
 * @param {string[]} words
 * @param {boolean} sure
 * @param {Scope} expansion
 */
function harvest(scope, words, sure, expansion = scope) {
	for (const w of words) {
		const array = parseArrayAssignment(w, scope.spans);
		if (array !== null) {
			harvestArray(scope, array, !sure, expansion);
			countHarvested(scope, array.name);
			continue;
		}
		const m = ASSIGNMENT.exec(w);
		if (!m) continue;
		const name = requiredGroup(m, 1, ASSIGNMENT);
		const val = sure
			? assignedValue(requiredGroup(m, 2, ASSIGNMENT), expansion)
			: null;
		recordAssignment(scope, name, val);
		if (scope.allexport) markExported(scope, name, sure);
		countHarvested(scope, name);
	}
}

/** @typedef {{ name: string, appends: boolean, body: string }} ArrayAssignment */

/**
 * @param {string} w @param {string[]} spans
 * @returns {ArrayAssignment | null}
 */
function parseArrayAssignment(w, spans) {
	const at = parseAssignment(w);
	if (at === null || at.subscriptEnd !== at.nameEnd) return null;
	const body = heldSpan(w.slice(at.valueStart), spans);
	if (body === undefined || !body.startsWith("(") || !body.endsWith(")"))
		return null;
	const appends = w.startsWith("+=", at.nameEnd);
	return { name: w.slice(0, at.nameEnd), appends, body };
}

/**
 * #6818 #7208
 * @param {Scope} scope @param {ArrayAssignment} array @param {boolean} skipped
 * @param {Scope} expansion
 */
function harvestArray(scope, { name, appends, body }, skipped, expansion) {
	const elements = skipped ? null : arrayElements(body, expansion);
	const prior = appends ? appendBase(scope, name) : [];
	const val =
		elements === null || prior === null ? null : [...prior, ...elements];
	recordAssignment(scope, name, val);
	if (expansion !== scope) recordAssignment(expansion, name, val);
}

/** @param {Scope} scope @param {string} name */
function appendBase(scope, name) {
	if (scope.dead.has(name)) return null;
	const val = scope.locals.has(name)
		? scope.locals.get(name)
		: scope.vars[name];
	if (val === undefined) return null;
	return Array.isArray(val) ? val : [val];
}

const SPAN_SENTINEL_RE = new RegExp(`${QUOTED}[0-9]+${SENTINEL_BYTE}`, "g");

/** #6977 */
const MULTI_FIELD_REF_RE = /\[[@*]\]|\$\{?[@*]|[@*]\}/;

/**
 * #6818
 * @param {string} body @param {Scope} scope
 * @returns {string[] | null}
 */
function arrayElements(body, scope) {
	const parsed = parseCommand(body.slice(1, -1), scope.vars);
	const [segment, ...more] = parsed.segments;
	if (segment === undefined) return [];
	if (more.length > 0) return null;
	const inBody = { ...scope, spans: parsed.spans };
	/** @type {string[]} */
	const elements = [];
	for (const w of commandWords(segment, { bare: true }).words) {
		const fields = elementFields(w, inBody);
		if (fields === null) return null;
		elements.push(...fields);
	}
	return elements;
}

/**
 * #6845, #6977
 * @param {string} w @param {Scope} inBody
 * @returns {string[] | null}
 */
function elementFields(w, inBody) {
	const bare = w.replace(SPAN_SENTINEL_RE, "");
	if (/[*?[{~]/.test(bare)) return null;
	const r = pathArg(w, inBody);
	if (r !== null) return ["path" in r ? r.path : ""];
	if (
		!hasExpansion(bare) &&
		!MULTI_FIELD_REF_RE.test(asWritten(w, inBody.spans))
	) {
		const text = assignedText(w, inBody);
		return text === null ? null : [text];
	}
	const split = settleWord(w, inBody);
	return split === null ? null : splitFields(split);
}

/** @param {Scope} scope @param {string} name */
const countHarvested = (scope, name) =>
	scope.harvested.set(name, (scope.harvested.get(name) ?? 0) + 1);

/**
 * @param {Scope} scope
 * @param {Parsed} parsed
 * @param {string[]} own
 * @param {{ segIdx: number, sure: boolean, prefix: string[] }} write
 */
function harvestExport(scope, parsed, own, { segIdx, sure, prefix }) {
	const { head, rest } = splitHead(own, "harvestExport");
	const kind = exportKind(head, rest);
	if (kind === null && !ATTRIBUTE_SETTERS.has(head)) return;
	const effect = declarationEffect(scope, parsed, head, segIdx);
	if (effect === "none") return;
	const unsets = effect === "unsets";
	const outlives = unsets ? "dies" : prefixOutlives(head, rest);
	const named = prefixNames(prefix, parsed.spans);
	const how = {
		expansion: buildScratchScope(scope, copyVars(scope)),
		sure,
		unsets,
		valued: head !== "unset",
		prefix: outlives === "dies" ? [] : prefix,
		prefixSure: sure && outlives === "outlives",
	};
	for (const arg of exportArgs(rest, parsed.spans)) {
		const { name } = arg;
		if (!isName(name)) continue;
		harvestExportValue(scope, arg, how);
		if (kind === "export" && sure) markExported(scope, name, true);
		else if (kind === "drop" && !named.includes(name)) dropExport(scope, name);
	}
}

/**
 * @param {Scope} scope @param {ExportArg} arg
 * @param {{ expansion: Scope, sure: boolean, unsets: boolean, valued: boolean,
 *   prefix: string[], prefixSure: boolean }} how
 */
function harvestExportValue(scope, { w, text, name }, how) {
	const m = ASSIGNMENT.exec(w);
	const at =
		text === name
			? how.prefix.findLastIndex((p) => assignedName(p, scope.spans) === name)
			: -1;
	const word = how.prefix[at];
	if (m !== null && requiredGroup(m, 1, ASSIGNMENT) === name && how.valued)
		harvest(scope, [w], how.sure, how.expansion);
	else if (word === undefined)
		harvestUnvalued(scope, name, how.unsets || text !== name);
	else
		harvestPrefixWord(scope, how, {
			earlier: how.prefix.slice(0, at),
			word,
		});
}

/**
 * @param {Scope} scope @param {{ expansion: Scope, prefixSure: boolean }} how
 * @param {{ earlier: string[], word: string }} prefixed
 */
function harvestPrefixWord(
	scope,
	{ expansion, prefixSure },
	{ earlier, word },
) {
	const before = buildScratchScope(expansion, copyVars(expansion));
	for (const w of earlier) harvestPrefixed(before, w, true, before);
	harvestPrefixed(scope, word, prefixSure, before);
}

/** @param {Scope} scope @param {string} w @param {boolean} sure @param {Scope} expansion */
function harvestPrefixed(scope, w, sure, expansion) {
	if (ASSIGNMENT.test(w)) harvest(scope, [w], sure, expansion);
	else harvestUnvalued(scope, assignedName(w, scope.spans), true);
}

/**
 * #7248
 * @param {string} head @param {string[]} rest
 * @returns {"outlives" | "dies" | "unmodelled"}
 */
function prefixOutlives(head, rest) {
	const flags = rest.filter((w) => /^[-+]./.test(w)).join("");
	if (/[+gf]/.test(flags)) return "unmodelled";
	const outlives =
		head === "export"
			? !flags.includes("n")
			: head === "readonly" || /[xr]/.test(flags);
	return outlives ? "outlives" : "dies";
}

/**
 * #7244
 * @param {Scope} scope @param {Parsed} parsed @param {string} head @param {number} segIdx
 * @returns {"none" | "unsets" | "assigns"}
 */
function declarationEffect(scope, parsed, head, segIdx) {
	if (head === "unset") return "unsets";
	if (!NAME_DECLARERS.has(head)) return "assigns";
	if (isInFunction(scope, parsed, segIdx)) return "unsets";
	return head === "local" ? "none" : "assigns";
}

/** @param {Scope} scope @param {Parsed} parsed @param {number} segIdx */
const isInFunction = (scope, parsed, segIdx) =>
	scope.inFunction ||
	entryAt(shellDefinitions(parsed).inBody, segIdx, "body mark");

/** @param {Scope} scope @param {string} name @param {boolean} loses */
function harvestUnvalued(scope, name, loses) {
	if (loses) recordAssignment(scope, name, null);
	countHarvested(scope, name);
}

/**
 * @param {Walk} walk
 * @param {string[]} leading
 * @returns {Map<string, Scope>}
 */
function leadingScopes(walk, leading) {
	/** @type {Map<string, Scope>} */
	const out = new Map();
	leading.forEach((w, i) => {
		const m = ASSIGNMENT.exec(w);
		if (m === null) return;
		const name = requiredGroup(m, 1, ASSIGNMENT);
		const scope = buildScratchScope(walk.scope, copyVars(walk.scope));
		harvest(scope, leading.slice(0, i), true);
		out.set(name, scope);
	});
	return out;
}

/**
 * @param {Walk} walk
 * @param {string[]} words
 * @param {number} segIdx
 * @returns {import("./shell-dirs.js").Resolved | null}
 */
function moveCwd(walk, words, segIdx) {
	const r = cdResolved(walk, words, segIdx);
	if (r === null) {
		loseCwd(walk, words);
		return null;
	}
	const names = walk.scope.emptyNames;
	if ("empty" in r) {
		walk.cwdNames = [...walk.cwdNames, ...names];
		return r;
	}
	walk.cwdNames = r.path.startsWith("/")
		? [...names]
		: [...walk.cwdNames, ...names];
	return r;
}

/**
 * @param {Walk} walk @param {string[]} words @param {number} segIdx
 * @returns {import("./shell-dirs.js").Resolved | null}
 */
function cdResolved(walk, words, segIdx) {
	const { head, rest } = splitHead(words, "cdResolved");
	const texts = literalTexts(words, walk.scope.spans);
	// #7420
	const arg = texts[1] === "--" ? rest[1] : rest[0];
	if (
		isCwdLosingCommand(texts) ||
		isShadowed(
			walk.bindings.functions,
			walk.parsed,
			segIdx,
			texts[0] ?? head,
		) ||
		arg === undefined ||
		// #7231
		hasBraceExpansion(arg, walk.scope.spans)
	)
		return null;
	const r =
		knownText(arg, walk.scope.spans) === "-"
			? oldPwdArg(walk, segIdx)
			: pathArg(arg, walk.scope);
	return r && "path" in r && r.path.startsWith("-") ? null : r;
}

/**
 * #6952
 * @param {Walk} walk @param {number} segIdx
 * @returns {import("./shell-dirs.js").Resolved | null}
 */
function oldPwdArg({ scope, parsed }, segIdx) {
	if (hasCdSetsPrefix(parsed, segIdx)) return null;
	const old = scope.locals.has("OLDPWD") ? lookupVar("OLDPWD", scope) : null;
	return old?.startsWith("/") ? { path: old } : null;
}

/** @param {(string | null)[]} words */
const isCwdMovingCommand = (words) =>
	words[0] === "cd" || isCwdLosingCommand(words);

const BUILTIN_WRAPPERS = new Set(["builtin", "command"]);

/** @param {(string | null)[]} words */
function isCwdLosingCommand(words) {
	const at = commandHeadAt(words);
	const head = words[at];
	return head === "pushd" || head === "popd" || (at > 0 && head === "cd");
}

/** @param {Walk} walk @param {string[]} words */
function loseCwd(walk, words) {
	walk.cwdNames = [];
	walk.cwdLost = words.join(" ");
}

/** @param {Walk} walk @param {string} word */
function absolutePath(walk, word) {
	return absoluteIn(cwdOf(walk), word, walk.scope);
}

/** @param {string} cwd @param {string} word @param {Scope} scope */
function absoluteIn(cwd, word, scope) {
	const p = resolveWord(word, scope);
	if (!p) return "";
	if (p.startsWith("/")) return normAbs(p);
	return cwd ? normAbs(`${cwd}/${p}`) : "";
}

/** @param {Pick<WalkBase, "cwd" | "fallbackCwd">} ports */
const walkStart = ({ cwd, fallbackCwd }) =>
	typeof cwd === "string" && cwd.startsWith("/") ? cwd : fallbackCwd;

/** @param {WalkBase} ports @returns {Replay | null} */
const buildReplay = ({ everyPass }) =>
	everyPass
		? {
				left: REPLAY_STEPS,
				calling: new Set(),
				callers: [],
				onSpent: everyPass.onSpent,
			}
		: null;

/**
 * @param {Pick<WalkBase, "bareRedirects" | "bareAssignments">} ports
 * @param {number} redirs @param {number} assignments
 */
const isWalkedBare = (ports, redirs, assignments) =>
	(ports.bareRedirects === true && redirs > 0) ||
	(ports.bareAssignments === true && assignments > 0);

/**
 * @param {Parsed} parsed
 * @param {(cmd: Command) => void} fn
 * @param {WalkPorts} ports
 * @returns {RefusedCommand | null}
 */
function walkCommands(parsed, fn, ports) {
	return walkNest(parsed, fn, ports, null);
}

/**
 * #7344
 * @typedef {{ outer: Command, wrapperWords: string[], clearsBefore: ReturnType<typeof buildStatementClears>, isSubstituted: () => boolean, script: NestedScript }} Within
 */

/**
 * @param {Parsed} parsed
 * @param {(cmd: Command) => void} fn
 * @param {NestPorts} ports
 * @param {Within | null} within
 * @returns {RefusedCommand | null}
 */
function walkNest(parsed, fn, ports, within) {
	/** @type {RefusedCommand | null} */
	let refused = null;
	const seed = walkStart(ports);
	const inheritsLastpipeEnv = LASTPIPE_ENV_NAMES.some(
		(name) => parsed.vars[name] !== undefined,
	);
	const launched =
		ports.launch?.lastpipe || inheritsLastpipeEnv
			? { ...parsed, launchedLastpipe: /** @type {const} */ (true) }
			: parsed;
	let keyword =
		ports.keyword === true ||
		ports.launch?.keyword === true ||
		isKeywordMaybeOn(parsed);
	const walk = buildWalk(launched, seed, false);
	if (ports.aliases) walk.bindings = { ...walk.bindings, ...ports.aliases };
	walk.replay = buildReplay(ports);
	if (ports.cwds) walk.dirs = startDirs(ports.cwds);
	walk.typedArgs = ports.typedArgs ?? false;
	const { scope } = walk;
	if (ports.callerScope) Object.assign(scope, copyVars(ports.callerScope));
	/** @param {string} word */
	const abs = (word) => absolutePath(walk, word);
	eachSegment(
		walk,
		(
			segment,
			{ words, typed, wi, assignStart, assignEnd, redirs, ran, execClearsEnv },
			segIdx,
		) => {
			if (refused !== null) return;
			if (!ran && !isWalkedBare(ports, redirs.length, assignEnd - assignStart))
				return;
			const own = ran ? words.slice(wi) : [];
			const leading = words.slice(0, assignEnd);
			const atCommand = keyword;
			const isLastpipeEnvOn = () =>
				ports.launch?.lastpipeEnv === true ||
				inheritsLastpipeEnv ||
				hasLastpipeAssignment(leading, scope.spans) ||
				LASTPIPE_ENV_NAMES.some((name) => scope.exported.has(name)) ||
				isLastpipeEnvExportedIn(walk.parsed);
			const redirects = () => parseRedirects(redirs, scope, abs);
			/** @param {string} cwd */
			const at = (cwd) => (/** @type {string} */ word) =>
				absoluteIn(cwd, word, scope);
			/** @type {WalkedCommand} */
			const cmd = {
				segment,
				segIdx,
				fallback: commandFallback(parsed, segIdx, ports.fallback),
				words: own,
				typed: ran ? typed.slice(wi) : [],
				leading,
				cwd: cwdOf(walk),
				cwds: walk.dirs.dirs,
				runs: commandRuns(own, walk.dirs.dirs, {
					isLastpipeEnvOn,
					keyword: atCommand,
					scope,
					isDir: ports.isDir,
					stdin: () => commandStdin(walk.parsed, scope, { redirs, segIdx }),
					prefix: { leading, execClearsEnv },
				}),
				redirects,
				writeTargets: (w = own, cwd = cwdOf(walk), opts = {}) =>
					writeTargets(
						w,
						parseRedirects(redirs, scope, at(cwd)),
						{
							spans: scope.spans,
							resolveAbs: at(cwd),
							resolve: (word) => resolveWord(word, scope),
							isDir: ports.isDir,
						},
						opts,
					),
				resolveWord: (word) => resolveWord(word, scope),
				...buildSettlers(scope),
				assigned: (name) => scope.locals.has(name),
				evalScope: () => evalScopeAt(walk, leading, segIdx),
				hasReadableScript: (run) =>
					runScripts(run, cmd).some((script) => script.text !== null),
				hasReadableScripts: () =>
					commandScripts(cmd).some((script) => script.text !== null),
				isSubstituted: () =>
					within?.isSubstituted() === true || inSubstitution(parsed, segIdx),
				shellLaunch: () => ({
					lastpipe: isLastpipeMaybeOn(walk.parsed),
					lastpipeEnv: isLastpipeEnvOn(),
					keyword: atCommand,
				}),
				childScope: (run) =>
					buildChildScope(
						walk.scope,
						buildLaunchEnv(leading, run, {
							execClearsEnv,
							unplacedReset: run.unplacedReset ?? false,
							allexport: run.allexport ?? null,
						}),
						"at-launch",
					),
				loops: () => forLoopsAround(parsed, segIdx),
				callers: [...(walk.replay?.callers ?? [])],
				chained: () =>
					chainAt(parsed, segIdx).members.map((m) => parsed.segments[m] ?? ""),
				bodies: () => segmentBodies(parsed, segIdx).map((body) => body.text),
				nest: nestOf(within, own, scope.spans),
				keyword: atCommand,
				aliases: walk.bindings,
				walkInPlace: (text, visit, inner) =>
					walkNest(
						text,
						visit,
						{
							...inner,
							cwd: cmd.cwd,
							callerScope: cmd.evalScope(),
							fallback: cmd.fallback,
						},
						null,
					),
			};
			refused = visitDescending(cmd, fn, ports, parsed);
			if (refused !== null) return;
			if (!ran) return;
			keyword ||= mayTurnKeywordOn(cmd);
			stepRunCwd(walk, own, segIdx, ports.isDir);
		},
	);
	return refused;
}

/**
 * @param {WalkedCommand} cmd
 * @param {(cmd: Command) => void} fn
 * @param {WalkPorts} ports
 * @param {Parsed} parsed
 * @returns {RefusedCommand | null}
 */
const visitDescending = (cmd, fn, ports, parsed) =>
	visitGated(cmd, fn, ports, refusalOf) ??
	descendScripts(cmd, fn, ports, parsed);

/**
 * @param {Within | null} within
 * @param {string[]} words
 * @param {string[]} spans
 * @returns {ScriptNest | null}
 */
const nestOf = (within, words, spans) =>
	within && {
		outer: within.outer,
		env: {
			wrapperWords: within.wrapperWords,
			envClears: within.clearsBefore(words, spans),
		},
		script: within.script,
	};

/**
 * #7344
 * @param {WalkedCommand} cmd
 * @param {(cmd: Command) => void} fn
 * @param {WalkPorts} ports
 * @param {Parsed} parsed
 * @returns {RefusedCommand | null}
 */
function descendScripts(cmd, fn, ports, parsed) {
	const { descend } = ports;
	if (!descend) return null;
	const scripts =
		descend.literalOnly === true ? literalScripts(cmd) : commandScripts(cmd);
	if (scripts.length === 0) return null;
	if (cmd.fallback !== null && ports.judged !== null)
		return /** @type {RefusedCommand} */ (cmd);
	const unread = scripts.some((script) => script.unread);
	if (unread) descend.onUnread?.(cmd);
	for (const script of scripts) {
		if (script.text === null) continue;
		const env = nestRun(cmd.nest?.env ?? NO_RUN_ENV, [], script);
		const inner = parseCommand(script.text, parsed.vars, cmd.spans);
		const refused = walkNest(
			inner,
			fn,
			{
				...ports,
				callerScope: script.callerScope,
				cwds: script.cwds,
				launch: script.launch,
				fallback: script.fallback,
				descend: unread ? { literalOnly: descend.literalOnly } : descend,
				keyword: cmd.keyword,
				aliases: script.aliases,
			},
			{
				outer: cmd.nest?.outer ?? cmd,
				wrapperWords: env.wrapperWords,
				clearsBefore: buildStatementClears(
					env.envClears,
					env.wrapperWords.length,
				),
				isSubstituted: cmd.isSubstituted,
				script: { parsed: inner, by: cmd, words: script.words },
			},
		);
		if (refused !== null) return refused;
	}
	return null;
}

/**
 * @param {WalkedCommand} cmd
 * @returns {RunScript[]}
 */
function literalScripts(cmd) {
	/** @type {Map<string, RunScript>} */
	const byWords = new Map();
	/** @param {CommandRun} run @param {number} offset */
	const add = (run, offset) => {
		const { launched } = run;
		if (launched === null || launched.wordIndices.length === 0) return;
		const words = launched.wordIndices.map((i) => i + offset);
		const key = words.join(" ");
		if (byWords.has(key)) return;
		const text = words
			.flatMap((i) => cmd.words.slice(i, i + 1))
			.map((w) => literal(w, cmd.spans).text)
			.join(" ");
		for (const script of firstRunScript(launched, run, cmd))
			byWords.set(key, { ...script, text, words });
	};
	const runs = cmd.runs();
	for (const run of runs) add(run, 0);
	for (
		let behind = behindUnknownHead(cmd, runs[0]);
		behind !== null;
		behind = behindUnknownHead(cmd, behind.runs[0])
	)
		for (const run of behind.runs) add(run, behind.offset);
	return [...byWords.values()];
}

/**
 * #7303
 * @param {Pick<Command, "words" | "spans">} cmd
 * @param {CommandRun} first
 * @returns {{ runs: [CommandRun, ...CommandRun[]], offset: number } | null}
 */
function behindUnknownHead(cmd, first) {
	const [named] = first.words;
	const at = cmd.words.length - first.words.length;
	if (named === undefined || cmd.words[at] !== named) return null;
	if (literal(named, cmd.spans).known) return null;
	const [head, ...tail] = unwrap(cmd.words.slice(at + 1), cmd.spans);
	/** @param {Unwrapped} run @returns {CommandRun} */
	const withFirstsDirs = (run) => ({
		...run,
		dirs: first.dirs,
		entryDirs: first.entryDirs,
	});
	return {
		runs: [withFirstsDirs(head), ...tail.map(withFirstsDirs)],
		offset: at + 1,
	};
}

/** @param {WalkedCommand} cmd @returns {RunScript[]} */
const commandScripts = (cmd) => [
	...cmd.runs().flatMap((run) => runScripts(run, cmd)),
	...aliasScripts(cmd),
];

/**
 * #7321
 * @template {{ fallback: FallbackPath | null }} T
 * @template {T} R
 * @param {T} item
 * @param {(item: T) => void} fn
 * @param {Judging<T>} ports
 * @param {(item: T, judged: ((item: T) => boolean) | null) => R | null} refuse
 * @returns {R | null}
 */
function visitGated(item, fn, { judged, observe }, refuse) {
	observe?.(item);
	const refused = refuse(item, judged);
	if (refused !== null) return refused;
	if (judged === null || (item.fallback === null && judged(item))) fn(item);
	return null;
}

/**
 * #7188
 * @param {Command} cmd
 * @param {((cmd: Command) => boolean) | null} judged
 * @returns {RefusedCommand | null}
 */
function refusalOf(cmd, judged) {
	if (judged === null) return null;
	if (cmd.fallback !== null)
		return judged(cmd) ? /** @type {RefusedCommand} */ (cmd) : null;
	const fallback = cmd
		.runs()
		.map((run) => run.fallback)
		.reduce(likelierFallback, null);
	if (fallback === null) return null;
	let readUnfallen = false;
	/** @type {RefusedCommand} */
	const narrowed = {
		...cmd,
		fallback,
		runs: (stops) => {
			const runs = cmd.runs(stops);
			const [first, ...rest] = runs.filter((run) => run.fallback !== null);
			if (first !== undefined) return [first, ...rest];
			readUnfallen = true;
			return runs;
		},
	};
	return judged(narrowed) && !readUnfallen ? narrowed : null;
}

/** @typedef {{ redirs: RedirectEntry[], segIdx: number }} CommandSite */

/**
 * @param {Parsed} parsed
 * @param {Scope} scope
 * @param {CommandSite & { inherited?: string | null }} site
 * @param {ReadonlySet<string>} [calling]
 * @returns {string | null}
 */
function commandStdin(parsed, scope, site, calling = new Set()) {
	const { segIdx, inherited = null } = site;
	const own = fedText(parsed, scope, site);
	if (own) return own.text;
	const levels = enclosingLevels(parsed, segIdx);
	/** @param {number} open @param {number} tail */
	const isPiped = (open, tail) =>
		isPipeFed(parsed, open) &&
		!levels.some((l) => l.open === open && l.tail > tail);
	if (isPiped(segIdx, segIdx))
		return pipedText(parsed, scope, segIdx - 1, calling) ?? inherited;
	const def = definitionAround(parsed, segIdx);
	for (const { open, tail } of levels) {
		if (def && tail > def.end) break;
		if (tail === segIdx) continue;
		const fed = tailFedText(parsed, scope, tail);
		if (fed) return fed.text;
		if (isPiped(open, tail))
			return (
				pipedText(parsed, scope, feederBefore(parsed, open), calling) ??
				inherited
			);
	}
	return def
		? callersStdin(parsed, scope, { def, inherited }, calling)
		: inherited;
}

/** @param {Parsed} parsed @param {Scope} scope @param {number} tail */
const tailFedText = (parsed, scope, tail) =>
	tail < parsed.segments.length
		? fedText(parsed, scope, {
				redirs: segmentWords(parsed, tail).redirs,
				segIdx: tail,
			})
		: null;

/**
 * #7530, #7756
 * @param {Parsed} parsed
 * @param {Scope} scope
 * @param {number} feederIdx
 * @param {ReadonlySet<string>} calling
 * @returns {string | null}
 */
function pipedText(parsed, scope, feederIdx, calling) {
	if (feederIdx < 0) return null;
	const { words, wi, redirs } = segmentWords(parsed, feederIdx);
	const typed = words.slice(wi).map((w) => literal(w, parsed.spans));
	const headAt = commandHeadAt(typed.map((a) => (a.known ? a.text : null)));
	if (typed.slice(0, headAt).some((a) => a.text === "builtin")) return null;
	const [head, ...args] = typed.slice(headAt);
	if (head === undefined || !head.known) return null;
	const redirects = parseRedirects(redirs, scope, () => "");
	if (redirects.some((r) => r.fd === "1" || r.fd === "&")) return null;
	const name = afterSlash(head.text);
	const called = headAt > 0 ? "command" : name;
	if (shellDefinitions(parsed).definitions.some((d) => d.name === called))
		return null;
	if (name === "echo") return echoedText(args);
	if (name !== "cat" || !args.every((a) => a.known && isCatPassing(a.text)))
		return null;
	return commandStdin(parsed, scope, { redirs, segIdx: feederIdx }, calling);
}

/** #7639 @param {Parsed} parsed @param {number} open */
function feederBefore(parsed, open) {
	let at = open - 1;
	while (
		at > 0 &&
		segmentAt(parsed.segments, at).trim() === "" &&
		isPipeFed(parsed, at)
	)
		at--;
	return at;
}

const ECHO_OPTIONS = /^-[neE]+$/;

/**
 * #7756
 * @param {import("./shell-words.js").WordRead[]} args
 * @returns {string | null}
 */
function echoedText(args) {
	if (args.some((a) => !a.known || a.text.includes("\\"))) return null;
	const at = args.findIndex((a) => !ECHO_OPTIONS.test(a.text));
	const operands = at < 0 ? [] : args.slice(at);
	return `${operands.map((a) => a.text).join(" ")}\n`;
}

/** @param {string} arg */
const isCatPassing = (arg) =>
	arg === "-" || arg === "-u" || arg === "--" || STDIN_PATHS.has(arg);

/**
 * @param {Parsed} parsed
 * @param {Scope} scope
 * @param {CommandSite} site
 * @returns {{ text: string | null } | null}
 */
function fedText(parsed, scope, { redirs, segIdx }) {
	const redirects = parseRedirects(redirs, scope, () => "");
	const fed = redirects.findLast(
		(r) => r.fd === "0" && !isStdinPassing(r, parsed.spans),
	);
	if (fed === undefined) return null;
	const splice = outerUnknownSplice(scope);
	if (fed.kind === "here-string")
		return {
			text: closedPiecesValue(fed.target, parsed.spans, splice, true).text,
		};
	if (fed.kind !== "heredoc") return { text: null };
	const nth = redirects
		.slice(0, redirects.indexOf(fed))
		.filter((r) => r.kind === "heredoc").length;
	const body = parsed.heredocBodies.get(segIdx)?.[nth];
	if (body === undefined) return { text: null };
	return {
		text: body.expands ? outerExpandedBody(body.text, splice) : body.text,
	};
}

/** #7362 @param {Scope} scope @returns {SpliceWord} */
const outerUnknownSplice =
	(scope) =>
	({ name }) =>
		(name === null ? null : lookupVar(name, scope, "verbatim")) ??
		UNKNOWN_IN_SCRIPT;

/** #7362 @param {string} text @param {SpliceWord} splice */
const outerExpandedBody = (text, splice) =>
	expandWordText(keepBackslashQuote(text), true, splice, true).text;

/** #7362 @param {string} text */
const keepBackslashQuote = (text) =>
	text.replace(/\\([\s\S])/g, (pair, c) => (c === '"' ? '\\\\"' : pair));

/** @param {Redirect} redirect @param {string[]} spans */
function isStdinPassing({ kind, target }, spans) {
	const text = literal(target, spans).text;
	if (kind === "copy") return text === "0";
	return kind === "read" && text !== null && STDIN_PATHS.has(text);
}

/** @param {Parsed} parsed @param {ChainCommand} command @param {boolean} [noRedirects] */
const chainWords = (parsed, { segment, head }, noRedirects = false) =>
	commandWords(segment, {
		noRedirects,
		place: buildSegmentPlace(parsed, head),
	});

/** @param {Parsed} parsed @param {number} at */
const segmentWords = (parsed, at) =>
	chainWords(parsed, { segment: segmentAt(parsed.segments, at), head: at });

/**
 * @param {string} text
 * @returns {string[][]}
 */
function parseCommandWords(text) {
	/** @type {string[][]} */
	const out = [];
	walkCommands(
		parseCommand(text, {}),
		({ words, spans }) => out.push(decodedWords(words, spans)),
		TEXT_ONLY_PORTS,
	);
	return out;
}

/**
 * #7513
 * @param {string} text
 */
function countSteps(text) {
	let steps = 0;
	walkCommands(
		parseCommand(text, {}),
		(cmd) => {
			if (
				!cmd.isSubstituted() &&
				!cmd.hasReadableScripts() &&
				!isCompoundClose(cmd)
			)
				steps++;
		},
		{
			...TEXT_ONLY_PORTS,
			bareAssignments: true,
			bareRedirects: true,
			descend: {},
		},
	);
	return steps;
}

/** @param {Command} cmd */
const isCompoundClose = ({ words, leading }) =>
	words.length === 0 && leading.some((word) => CLOSERS.has(word));

/** @param {Parsed} parsed @param {number} segIdx */
const inSubstitution = (parsed, segIdx) =>
	enclosingOpens(parsed, segIdx).some(
		(open) =>
			parsed.substitutionOpens.has(open) ||
			SUBSTITUTION_SIGIL.test(textBefore(parsed.segments, open)),
	);

/**
 * @param {string} text
 * @param {(word: string) => boolean} isWord
 * @returns {{ words: string[], at: number }}
 */
function parseCommandNaming(text, isWord) {
	const words = parseCommandWords(text).find((ws) => ws.some(isWord)) ?? [];
	return { words, at: words.findIndex(isWord) };
}

/** @param {Parsed} parsed @param {number} segIdx @returns {Definition | undefined} */
const definitionAround = (parsed, segIdx) =>
	shellDefinitions(parsed)
		.definitions.filter(({ at, end }) => isWithin(at, end, segIdx))
		.reduce(
			(/** @type {Definition | undefined} */ inner, def) =>
				inner && inner.at > def.at ? inner : def,
			undefined,
		);

/**
 * @param {Parsed} parsed
 * @param {Scope} scope
 * @param {{ def: Definition, inherited: string | null }} fn
 * @param {ReadonlySet<string>} calling
 * @returns {string | null}
 */
function callersStdin(parsed, scope, { def, inherited }, calling) {
	if (calling.has(def.name)) return null;
	const inner = new Set([...calling, def.name]);
	const calls = callSites(parsed, def);
	if (calls.length === 0) return inherited;
	const fed = calls.flatMap((call) => {
		const text = commandStdin(parsed, scope, { ...call, inherited }, inner);
		return text === null ? [] : [text];
	});
	return fed.length > 0 ? fed.join("\n") : null;
}

/** @type {WeakMap<Parsed, Map<number, CommandSite[]>>} */
const callSitesMemo = new WeakMap();

/** @param {Parsed} parsed @param {Definition} def @returns {CommandSite[]} */
function callSites(parsed, def) {
	const memo = callSitesMemo.get(parsed) ?? new Map();
	callSitesMemo.set(parsed, memo);
	const known = memo.get(def.at);
	if (known) return known;
	const calls = parsed.segments.flatMap((_, at) => {
		if (def.at <= at && at <= def.end) return [];
		const cw = segmentWords(parsed, at);
		const head = cw.words[cw.wi];
		if (!cw.ran || head === undefined) return [];
		if (literal(head, parsed.spans).text !== def.name) return [];
		return [{ redirs: cw.redirs, segIdx: at }];
	});
	memo.set(def.at, calls);
	return calls;
}

/**
 * @param {string[]} words
 * @param {import("./shell-dirs.js").Dirs} cwds
 * @param {{ isLastpipeEnvOn: () => boolean, keyword: boolean, scope: Scope, isDir: (path: string) => boolean, stdin: () => string | null, prefix: LaunchPrefix }} at
 * @returns {(judged?: string[]) => [CommandRun, ...CommandRun[]]}
 */
function commandRuns(
	words,
	cwds,
	{ isLastpipeEnvOn, keyword, scope, isDir, stdin, prefix },
) {
	/** @type {Map<string, [CommandRun, ...CommandRun[]]>} */
	const byJudged = new Map();
	/** @param {Unwrapped} run @returns {CommandRun} */
	const withDirs = (run) => {
		/** @type {import("./shell-dirs.js").Dirs | undefined} */
		let dirs;
		return {
			...run,
			dirs: () => {
				dirs ??= runCwd(cwds, run.chdirs, { scope, isDir, prefix });
				return dirs;
			},
			entryDirs: () =>
				runCwd(cwds, run.launched?.entry.chdirs ?? [], {
					scope,
					isDir,
					prefix,
				}),
		};
	};
	return (judged = []) => {
		const key = judged.join(" ");
		const known = byJudged.get(key);
		if (known) return known;
		const [first, ...later] = unwrap(words, scope.spans, judged, {
			stdin: stdin(),
			lastpipeEnv: isLastpipeEnvOn(),
			keyword,
		});
		/** @type {[CommandRun, ...CommandRun[]]} */
		const runs = [withDirs(first), ...later.map(withDirs)];
		byJudged.set(key, runs);
		return runs;
	};
}

/**
 * @typedef {import("./shell-words.js").Chdir} Chdir
 */

/**
 * @typedef {object} ScriptCommand
 * @property {string[]} words
 * @property {string[]} leading
 * @property {Chdir[]} chdirs
 * @property {string[]} unread
 * @property {string | null} stdin
 * @property {Map<string, string | null>} vars
 * @property {FallbackPath | null} fallback
 */

/**
 * @typedef {object} ScriptAt
 * @property {Parsed} parsed
 * @property {number} segIdx
 * @property {string[]} spans
 */

/**
 * @typedef {ScriptOwn & Bound} ScriptState
 */

/**
 * @typedef {object} ScriptOwn
 * @property {Chdir[]} chdirs
 * @property {{ depth: number }[]} pending
 * @property {boolean} subshellOpened
 * @property {Map<string, string | null>} exports
 * @property {boolean} allexport
 * @property {Map<string, string>} locals
 * @property {string[]} lost
 * @property {string[]} unread
 * @property {number} cdAt
 */

/** @typedef {{ lastpipe: boolean, allexport: boolean }} ScriptOptions */

/**
 * @param {ReceivedScript} received
 * @param {string[]} spans
 * @param {string | null} stdin
 * @param {ScriptOptions} launched
 * @returns {ScriptParse}
 */
function parseScript(received, spans, stdin, launched) {
	const { commands, lastpipe, lastpipeEnv, spansAfter } = memoScriptParse(
		[received, spans, stdin, launched],
		() => ({
			...parseScriptCommands(received, spans, stdin, launched),
			spansAfter: [...spans],
		}),
	);
	spans.length = 0;
	for (const span of spansAfter) spans.push(span);
	return { commands, lastpipe, lastpipeEnv };
}

/** #7136 @param {string} marked @param {string[]} spans */
function receivedSpliceSegments(marked, spans) {
	const parsed = parseCommand(marked, {}, spans, false);
	return parsed.segments.flatMap((segment, segIdx) =>
		asWritten(segment, parsed.spans).includes(UNREAD_SPLICE) ? [segIdx] : [],
	);
}

/**
 * #6858
 * @typedef {{ commands: ScriptCommand[], lastpipe: boolean, lastpipeEnv: boolean }} ScriptParse
 * @param {ReceivedScript} received @param {string[]} spans @param {string | null} stdin @param {ScriptOptions} launched @returns {ScriptParse}
 */
function parseScriptCommands({ script, marked }, spans, stdin, launched) {
	const spansBefore = [...spans];
	const parsed = parseCommand(script, {}, spans, false);
	if (marked !== script)
		for (const segIdx of receivedSpliceSegments(marked, spansBefore))
			parsed.unreadSplices.set(segIdx, {
				splices: [
					...(parsed.unreadSplices.get(segIdx)?.splices ?? []),
					{ kind: "unread" },
				],
				scriptEnd: parsed.segments.length,
				launchAt: null,
			});
	if (launched.lastpipe) parsed.launchedLastpipe = true;
	/** @type {ScriptCommand[]} */
	const out = [];
	stepScriptParsed(
		parsed,
		{
			chdirs: [],
			pending: [],
			subshellOpened: false,
			exports: new Map(),
			allexport: launched.allexport,
			locals: new Map(),
			lost: [],
			unread: [],
			...emptyBound(),
			cdAt: -1,
		},
		{ spans, into: out, stdin },
	);
	return {
		commands: out,
		lastpipe: isLastpipeMaybeOn(parsed),
		lastpipeEnv: isLastpipeEnvExportedIn(parsed),
	};
}

/**
 * @param {Parsed} parsed
 * @param {ScriptState} initial
 * @param {{ spans: string[], into: ScriptCommand[], stdin: string | null }} at
 * @returns {ScriptState}
 */
function stepScriptParsed(parsed, initial, { spans, into: out, stdin }) {
	const scriptScope = buildScope(parsed, {}, false);
	let state = initial;
	/** @type {ScriptState[]} */
	const stack = [];
	/** @type {(ScriptSnapshot & ApartSpan)[]} */
	const apart = [];
	const escapeEnclosing = () => {
		const escaped = escapedEnclosing(stack, apart);
		stack.splice(0, stack.length, ...escaped.stack);
		apart.splice(0, apart.length, ...escaped.apart);
	};
	/** @param {string} typed @param {number} segIdx */
	const stepScriptSegment = (typed, segIdx) => {
		const mark = scopeMarkAt(parsed, segIdx);
		if (mark === "pattern") return;
		if (mark !== "none") state = stepScriptScope(mark === "open", state, stack);
		if (isChildShellMark(typed)) {
			state = enterScriptChildShell(state, parseChildShellMark(typed));
			return;
		}
		if (mark === "open") return;
		const command = commandAt(parsed, segIdx, typed, mark !== "none");
		if (command === null) return;
		const step = stepScriptCommand(state, command, {
			parsed,
			spans,
			out,
			scope: scriptScope,
			stdin,
		});
		state = step.state;
		stack.splice(
			0,
			stack.length,
			...withEnclosingRebinding(stack, step.rebinding),
		);
		if (step.rebinding.movesCwd) escapeEnclosing();
	};
	/** @type {ScriptMoves[]} */
	const bodyMoves = [];
	const { possibleRuns } = shellDefinitions(parsed);
	let doubtUntil = -1;
	parsed.segments.forEach((segment, segIdx) => {
		pushApart(apart, parsed, segIdx, {
			snapshot: () => scriptSnapshot(state),
			coprocRedefinable: state.bindings.coprocRedefinable,
		});
		const call = callEndingAt(parsed, possibleRuns, segIdx, bodyMoves);
		const before = call ? scriptSnapshot(state) : null;
		state = doubtScriptBodyWrites(state, parsed, segIdx);
		stepScriptSegment(segment, segIdx);
		doubtUntil = widenSpliceDoubt(doubtUntil, parsed, segIdx, {
			scope: scriptScope,
		});
		if (segIdx < doubtUntil)
			state = { ...state, chdirs: [...state.chdirs, LOST_CHDIR] };
		if (isSpliceUnread(parsed, segIdx, scriptScope)) escapeEnclosing();
		if (call && before) {
			const where = { parsed, segIdx: call.head, spans };
			state = doubtScriptCall(state, bodyMoves, before, where);
		}
		const left = leaveScriptSpans(state, popEndingAt(apart, segIdx));
		state = left.state;
		bodyMoves.push(...left.bodies);
	});
	return state;
}

/**
 * @param {ScriptState} state @param {Parsed} parsed @param {number} segIdx
 * @returns {ScriptState}
 */
function doubtScriptBodyWrites(state, parsed, segIdx) {
	const names = bodyWrites(parsed).get(segIdx);
	if (!names) return state;
	const held = heldNames(state);
	return doubtScriptMoves(state, {
		names: names.includes(null)
			? held
			: held.filter((name) => names.includes(name)),
		chdir: false,
	});
}

/**
 * @param {ScriptState} state
 * @param {ScriptMoves[]} bodyMoves
 * @param {ScriptSnapshot} before
 * @param {ScriptAt} where
 * @returns {ScriptState}
 */
function doubtScriptCall(state, bodyMoves, before, where) {
	const own = isSureAssignment(where, state.bindings.coprocRedefinable)
		? scriptMoves(state, before).names
		: [];
	return bodyMoves.reduce(
		(at, { names, chdir }) =>
			doubtScriptMoves(at, {
				names: names.filter((name) => !own.includes(name)),
				chdir,
			}),
		state,
	);
}

/**
 * @param {ScriptState} state
 * @param {(ScriptSnapshot & ApartSpan)[]} ended
 * @returns {{ state: ScriptState, bodies: ScriptMoves[] }}
 */
function leaveScriptSpans(state, ended) {
	let left = state;
	/** @type {ScriptMoves[]} */
	const bodies = [];
	for (const { from, to, last, body, ...saved } of ended) {
		const moves = scriptMoves(left, saved);
		left = last ? doubtScriptMoves(left, moves) : { ...left, ...saved };
		if (body) bodies.push(moves);
	}
	return { state: left, bodies };
}

/**
 * @typedef {Pick<ScriptState, "chdirs" | "pending" | "cdAt" | "exports"
 *   | "locals" | "lost" | "unread">} ScriptSnapshot
 */

/** @param {ScriptState} state @returns {ScriptSnapshot} */
const scriptSnapshot = ({
	chdirs,
	pending,
	cdAt,
	exports,
	locals,
	lost,
	unread,
}) => ({ chdirs, pending, cdAt, exports, locals, lost, unread });

/** @typedef {{ names: string[], chdir: boolean }} ScriptMoves */

/**
 * @param {ScriptState} state
 * @param {ScriptSnapshot} saved
 * @returns {ScriptMoves}
 */
function scriptMoves(state, saved) {
	return {
		names: [
			...state.lost.filter((name) => !saved.lost.includes(name)),
			...differing(saved.locals, state.locals),
			...differing(saved.exports, state.exports),
		],
		chdir: state.chdirs.length > saved.chdirs.length,
	};
}

/** @param {ScriptState} state @param {ScriptMoves} moves @returns {ScriptState} */
function doubtScriptMoves(state, { names, chdir }) {
	return withUnread(
		{
			...state,
			chdirs: chdir ? [...state.chdirs, LOST_CHDIR] : state.chdirs,
			lost: settleLost(state.lost, names, false),
		},
		names.filter((name) => GIT_ENV_NAME.test(name)),
	);
}

/** @param {ScriptState} state @param {string[]} names @returns {ScriptState} */
function withUnread(state, names) {
	const added = names.filter((n) => !state.unread.includes(n));
	return added.length === 0
		? state
		: { ...state, unread: [...new Set([...state.unread, ...added])] };
}

/** @type {Chdir} */
const LOST_CHDIR = { dir: "-", read: true, holds: "maybe" };

/**
 * #6753, #7258
 * @param {ScriptState[]} stack @param {(ScriptSnapshot & ApartSpan)[]} apart
 */
const escapedEnclosing = (stack, apart) => ({
	stack: stack.map((frame) => ({
		...frame,
		chdirs: [...frame.chdirs, LOST_CHDIR],
	})),
	apart: apart.map((span) => ({ ...span, last: true })),
});

/**
 * @param {boolean} opens
 * @param {ScriptState} state
 * @param {ScriptState[]} stack
 * @returns {ScriptState}
 */
function stepScriptScope(opens, state, stack) {
	if (opens) {
		stack.push(state);
		return { ...openChainScope(state), subshellOpened: true };
	}
	const outer = stack.pop();
	if (!outer) return state;
	return {
		...outer,
		integers: state.integers,
		lost: settleLost(outer.lost, changedNames(state, outer), false),
	};
}

/**
 * @param {ScriptState} state
 * @param {ChainCommand} command
 * @param {{ parsed: Parsed, spans: string[], out: ScriptCommand[], scope: Scope, stdin: string | null }} run
 * @returns {{ state: ScriptState, rebinding: Rebinding }}
 */
function stepScriptCommand(
	state,
	{ segment, head },
	{ parsed, spans, out, scope, stdin },
) {
	const ends = chainEndDepth(parsed, head);
	let next = ends === undefined ? state : settleScriptChain(state, ends);
	const functions = withDefinitions(next.bindings.functions, parsed, head);
	if (functions !== next.bindings.functions)
		next = { ...next, bindings: { ...next.bindings, functions } };
	const cw = chainWords(parsed, { segment, head });
	const assigned = cw.words.slice(cw.assignStart, cw.assignEnd);
	const rebinding = rebindingAt(
		parsed,
		{ segment, head, cw },
		{
			text: (w) => knownText(w, spans),
			isNumberName: (name) => isScriptNumberName(next, name, spans),
			bindings: next.bindings,
			integers: next.integers,
		},
	);
	if (rebinding.movesCwd)
		next = { ...next, chdirs: [...next.chdirs, LOST_CHDIR] };
	if (cw.ran)
		out.push({
			words: launchedWords(cw, spans),
			leading: [...exportedWords(next.exports), ...assigned],
			chdirs: next.chdirs,
			unread: unreadExports(next),
			vars: scriptVars(next, { parsed, segIdx: head }),
			stdin: commandStdin(parsed, scope, {
				redirs: cw.redirs,
				segIdx: head,
				inherited: stdin,
			}),
			fallback: commandFallback(parsed, head, null),
		});
	const where = { parsed, segIdx: head, spans };
	if (cw.ran && !isRunApart(parsed, head))
		next = {
			...next,
			allexport: allexportAfter(next.allexport, knownCommand(cw, spans), {
				sure: isSureMove(parsed, head, {
					coprocRedefinable: next.bindings.coprocRedefinable,
					ownRun: true,
				}),
				functions: next.bindings.functions,
			}),
		};
	const losing = loseScriptWrites(next, cw, spans);
	const stepped = cw.ran
		? stepScript(losing, cw, where)
		: assignAlone(losing, cw.words, assigned, where);
	return {
		state: { ...stepped, ...withRebound(stepped, rebinding) },
		rebinding,
	};
}

/** #7214 #7246 @param {Pick<CommandWords, "words" | "wi" | "assignEnd">} cw @param {string[]} spans */
const launchedWords = ({ words, wi, assignEnd }, spans) =>
	words.slice(
		isExecEnvClear(words.slice(assignEnd, wi), spans) ? assignEnd : wi,
	);

/** #7214 @param {string[]} exec @param {string[]} spans */
function isExecEnvClear([head, ...flags], spans) {
	const exec = WRAPPERS.get("exec");
	if (!exec || head === undefined || literal(head, spans).text !== "exec")
		return false;
	for (let i = 0, flag = flags[0]; flag !== undefined; flag = flags[i]) {
		const { options, taken } = scanWrapperFlag(
			exec,
			[flag, flags[i + 1]],
			spans,
		);
		if (options.some(isExecEnvClearOption)) return true;
		i += 1 + taken;
	}
	return false;
}

/**
 * #7214
 * @param {ScriptState} state @param {string[]} prefix @param {string[]} spans
 * @returns {ScriptState}
 */
const losePrefixNames = (state, prefix, spans) =>
	prefix.length === 0
		? state
		: {
				...state,
				lost: settleLost(state.lost, prefixNames(prefix, spans), false),
			};

/** @param {ScriptState} state */
const heldNames = (state) => [...state.locals.keys(), ...state.exports.keys()];

/** #7214 @param {ScriptState} state @returns {ScriptState} */
const loseEveryName = (state) => ({
	...state,
	lost: settleLost(state.lost, heldNames(state), false),
});

/** #7214 @param {ScriptState} state */
function unreadExports(state) {
	const unsure = [...state.exports]
		.filter(([name, w]) => w === null || state.lost.includes(name))
		.map(([name]) => name);
	return withUnread(state, unsure).unread;
}

/**
 * #6952
 * @param {ScriptState} state @param {CommandWords} cw @param {string[]} spans
 * @returns {ScriptState}
 */
function loseScriptWrites(state, cw, spans) {
	const command = knownCommand(cw, spans);
	const names = writtenNames(cw, command).unmodelled;
	if (names.length === 0) return state;
	const lost = names.includes(null)
		? [...state.locals.keys()]
		: names.filter((name) => name !== null);
	return { ...state, lost: settleLost(state.lost, lost, false) };
}

/** @param {ScriptState} state @param {string} name @param {string[]} spans */
function isScriptNumberName({ locals, lost }, name, spans) {
	const w = lost.includes(name) ? undefined : locals.get(name);
	const text = w === undefined ? null : knownText(w, spans);
	return isKnownNumber(text?.slice(name.length + 1) ?? null);
}

/** @param {ScriptState} state @param {number} depth @returns {ScriptState} */
function settleScriptChain(state, depth) {
	if (!state.pending.some((p) => p.depth >= depth)) return state;
	const last = state.chdirs.at(-1);
	if (!last) throw new Error("a -c string's && chain is open with no cd");
	/** @type {Chdir} */
	const settled = { ...last, settles: Math.min(last.settles ?? depth, depth) };
	return {
		...state,
		chdirs: [...state.chdirs.slice(0, -1), settled],
		pending: state.pending.filter((p) => p.depth < depth),
	};
}

/**
 * #6995
 * @param {ScriptState} state @param {LaunchEnv} launch @returns {ScriptState}
 */
function enterScriptChildShell(state, launch) {
	const own = launchNames(launch);
	const crosses = crossesChildShell(launch, (name) => state.exports.has(name));
	const exports = new Map(
		[...state.exports].filter(([name]) => crosses(name) && !own.includes(name)),
	);
	return {
		...state,
		exports,
		allexport: childAllexport(
			launch,
			state.allexport,
			state.exports.has("SHELLOPTS"),
		),
		locals: new Map([...state.locals].filter(([name]) => exports.has(name))),
		lost: settleLost(
			state.lost,
			[...heldNames(state).filter((name) => !exports.has(name)), ...own],
			false,
		),
	};
}

/** @param {Map<string, string | null>} exports @returns {string[]} */
const exportedWords = (exports) =>
	[...exports.values()].filter((w) => w !== null);

/**
 * @param {ScriptState} state
 * @param {string[]} words
 * @param {string[]} assigned
 * @param {ScriptAt} where
 * @returns {ScriptState}
 */
function assignAlone(state, words, assigned, where) {
	const { spans } = where;
	const locals = new Map(state.locals);
	const exports = new Map(state.exports);
	for (const w of assigned) {
		const name = assignedName(w, spans);
		locals.set(name, w);
		if (exports.has(name) || state.allexport) setAsNewest(exports, name, w);
	}
	const { set, lostTo } = assignedNames(decodedWords(assigned, spans), false);
	const lost = settleLost(
		settleLost(
			state.lost,
			set,
			isSureAssignment(where, state.bindings.coprocRedefinable),
		),
		lostTo,
		false,
	);
	return markScriptUnread(
		{ ...state, locals, exports, lost },
		words,
		true,
		spans,
	);
}

const BARE_NAME_RE = /(?<![\w$])(?<!\$\{)[A-Za-z_]\w*/g;

const ELEMENT_ASSIGN_RE = /^(\w+)\[/;

/** @param {string[]} texts @param {boolean} empties */
function assignedNames(texts, empties) {
	/** @type {string[]} */
	const set = [];
	/** @type {string[]} */
	const lostTo = [];
	for (const t of texts) {
		const name = beforeFirst(t, "=").replace(/\+$/, "");
		const element = ELEMENT_ASSIGN_RE.exec(name);
		if (element) lostTo.push(requiredGroup(element, 1, ELEMENT_ASSIGN_RE));
		else if (empties || /^[^=]*\+=/.test(t)) lostTo.push(name);
		else if (t.includes("=")) set.push(name);
	}
	return { set, lostTo };
}

/**
 * @param {ScriptState} inner
 * @param {ScriptState} outer
 */
const changedNames = (inner, outer) => [
	...inner.lost,
	...[...inner.locals].flatMap(([name, w]) =>
		outer.locals.get(name) === w ? [] : [name],
	),
];

/**
 * @param {Pick<ScriptAt, "parsed" | "segIdx">} where
 * @param {boolean} coprocRedefinable
 */
const isSureAssignment = ({ parsed, segIdx }, coprocRedefinable) =>
	isSureMove(parsed, segIdx, { coprocRedefinable, ownRun: false });

/** @param {Walk} walk @param {number} segIdx @param {{ ownRun: boolean }} how */
const isSureWrite = ({ parsed, bindings }, segIdx, { ownRun }) =>
	isSureMove(parsed, segIdx, {
		coprocRedefinable: bindings.coprocRedefinable,
		ownRun,
	});

/** @param {string[]} lost @param {string[]} names @param {boolean} sure */
const settleLost = (lost, names, sure) =>
	sure
		? lost.filter((n) => !names.includes(n))
		: [...lost, ...names.filter((n) => !lost.includes(n))];

/**
 * @param {ScriptState} state
 * @param {CommandWords} cw
 * @param {ScriptAt} where
 * @returns {ScriptState}
 */
function stepScript(state, cw, where) {
	const { spans } = where;
	const own = cw.words.slice(cw.wi);
	const { head, rest } = splitHead(decodedWords(own, spans), "stepScript");
	const kind = exportKind(head, rest);
	if (kind !== null)
		return losePrefixNames(
			exportInScript(state, { head, kind }, own.slice(1), where),
			cw.words.slice(cw.assignStart, cw.assignEnd),
			spans,
		);
	const evaluated = head === "eval" && cw.assignStart === cw.assignEnd;
	const read = evaluated
		? evalText({ words: own, launched: null }, literalSettlers(spans))
		: NOT_EVAL;
	if (typeof read !== "symbol" && read.text !== null)
		return evalInScript(state, { own, text: read.text }, where);
	const texts = [head, ...rest];
	if (isCwdMovingCommand(texts)) return cdInScript(state, own, where, false);
	const stepped = isMaybeCd(own, {
		text: (w) => knownText(w, spans),
		argText: (w) => knownText(w, spans),
		spans,
		callerScope: null,
		vars: {},
		bindings: state.bindings,
		bodyMovesCwd: true,
	})
		? loseEveryName(cdInScript(state, own, where, true))
		: state;
	const runs = unwrap(own, spans);
	if (runs.every(isGitRun)) return stepped;
	const named = scriptWrites(
		buildReadCommand(own, spans, (w) => knownText(w, spans)),
	);
	return markScriptUnread(
		{ ...stepped, lost: settleLost(stepped.lost, named, false) },
		cw.words,
		false,
		spans,
	);
}

/**
 * #7521
 * @param {ScriptState} state
 * @param {{ own: string[], text: string }} evaluated
 * @param {ScriptAt} where
 * @returns {ScriptState}
 */
function evalInScript(state, { own, text }, where) {
	const { coprocRedefinable } = state.bindings;
	if (isNeverReached(where.parsed, where.segIdx, coprocRedefinable))
		return state;
	const { spans } = where;
	const inner = stepScriptParsed(parseCommand(text, {}, spans, false), state, {
		spans,
		into: [],
		stdin: null,
	});
	const after = atEvalPosition(state, inner, own, where);
	if (isSureAssignment(where, coprocRedefinable)) return after;
	return doubtScriptMoves(after, scriptMoves(after, scriptSnapshot(state)));
}

/**
 * #7521
 * @param {ScriptState} before
 * @param {ScriptState} inner
 * @param {string[]} own
 * @param {ScriptAt} where
 * @returns {ScriptState}
 */
function atEvalPosition(before, inner, own, where) {
	const added = inner.chdirs.slice(before.chdirs.length);
	if (added.length === 0)
		return { ...inner, pending: before.pending, cdAt: before.cdAt };
	const { afterFailed, chained, depth, cdAt } = classifyCd(
		where.parsed,
		where.segIdx,
		own,
		before,
	);
	const placed = added.map(({ afterFailed: _f, chained: _c, ...cd }) => ({
		...cd,
		depth,
		...(afterFailed ? { afterFailed } : {}),
		...(chained ? { chained } : {}),
	}));
	return {
		...inner,
		chdirs: [...before.chdirs, ...placed],
		pending: chained ? [...before.pending, { depth }] : before.pending,
		cdAt: added.some((cd) => cd.holds === "maybe") ? -1 : cdAt,
	};
}

/**
 * #7148
 * @param {ReadCommand} command
 * @returns {string[]}
 */
function scriptWrites(command) {
	const { words, texts, spans } = command;
	const bareFrom = (/** @type {number} */ at) =>
		words.slice(at).flatMap((w) => bareNames(literal(w, spans).text));
	/** @type {string[]} */
	const names = [];
	for (let at = 0; at < texts.length; at++) {
		if (isUnshownCodeRunner(texts, at)) return [...names, ...bareFrom(at)];
		const { harvested, unmodelled } = commandWrites({ ...command, at }, false);
		if (unmodelled.includes(null)) return [...names, ...bareFrom(at + 1)];
		for (const name of [...harvested, ...unmodelled]) {
			const base = beforeFirst(name ?? "", "[");
			if (isName(base)) names.push(base);
		}
	}
	return names;
}

/**
 * @param {ScriptState} state
 * @param {{ head: string, kind: "export" | "drop" }} command
 * @param {string[]} args
 * @param {ScriptAt} where
 * @returns {ScriptState}
 */
function exportInScript(state, command, args, where) {
	if (
		isNeverReached(where.parsed, where.segIdx, state.bindings.coprocRedefinable)
	)
		return state;
	const { spans } = where;
	const exported = exportArgs(args, spans);
	const { set, lostTo } = assignedNames(
		exported.map((a) => a.text),
		command.kind === "drop" && command.head === "unset",
	);
	const sure = isSureAssignment(where, state.bindings.coprocRedefinable);
	const lost = settleLost(settleLost(state.lost, set, sure), lostTo, false);
	const next = { ...exportWords(state, command, args, { spans, sure }), lost };
	if (sure) return next;
	return withUnread(
		next,
		exported.map((a) => a.name).filter((name) => GIT_ENV_NAME.test(name)),
	);
}

/**
 * @param {ScriptState} state
 * @param {{ head: string, kind: "export" | "drop" }} command
 * @param {string[]} args
 * @param {{ spans: string[], sure: boolean }} at
 * @returns {ScriptState}
 */
function exportWords(state, { head, kind }, args, { spans, sure }) {
	let { unread } = state;
	const exports = new Map(state.exports);
	const locals = new Map(state.locals);
	for (const arg of exportArgs(args, spans)) {
		const { w, text, name, appends } = arg;
		unread = unread.filter((n) => n !== name);
		if (kind === "drop") {
			exports.delete(name);
			if (head === "unset") locals.delete(name);
			continue;
		}
		if (appends) locals.delete(name);
		else if (text !== name) locals.set(name, w);
		const value = exportedWord(state.lost, locals, arg);
		if (value === null && GIT_ENV_NAME.test(name)) unread = [...unread, name];
		recordExport(exports, { name, value, sure });
	}
	return { ...state, exports, unread, locals };
}

/**
 * @param {Map<string, string | null>} exports
 * @param {{ name: string, value: string | null | undefined, sure: boolean }} exported
 */
function recordExport(exports, { name, value, sure }) {
	if (!sure) {
		if (exports.has(name)) exports.set(name, null);
	} else if (value !== undefined) setAsNewest(exports, name, value);
	else if (!exports.has(name)) exports.set(name, null);
}

/**
 * @param {Map<string, string | null>} exports
 * @param {string} name
 * @param {string | null} value
 */
function setAsNewest(exports, name, value) {
	exports.delete(name);
	exports.set(name, value);
}

/**
 * @param {string[]} lost
 * @param {Map<string, string>} locals
 * @param {ExportArg} arg
 */
const exportedWord = (lost, locals, { w, text, name, appends }) => {
	if (appends) return null;
	if (text !== name) return w;
	return lost.includes(name) ? null : locals.get(name);
};

/**
 * #7494
 * @param {ScriptState} state @param {Pick<ScriptAt, "parsed" | "segIdx">} where
 * @returns {Map<string, string | null>}
 */
function scriptVars(state, { parsed, segIdx }) {
	/** @type {Map<string, string | null>} */
	const vars = new Map(state.locals);
	for (const name of state.lost) vars.set(name, null);
	const { total, bySegment, rerun } = scriptMentions(parsed);
	const own = ownPrefixNames(parsed, segIdx);
	const names = new Set([
		...total.keys(),
		...bySegment.flatMap((c) => [...c.keys()]),
	]);
	for (const name of names) {
		if (vars.has(name)) continue;
		let attributed = 0;
		let mayBeWritten = entryAt(rerun, segIdx, "rerun mark");
		bySegment.forEach((counts, i) => {
			const n = counts.get(name) ?? 0;
			attributed += n;
			if (n > 0 && (i < segIdx || (i === segIdx && own.get(name) !== n)))
				mayBeWritten = true;
		});
		if (mayBeWritten || attributed < (total.get(name) ?? 0))
			vars.set(name, null);
	}
	return vars;
}

const BARE_NAME = /(?<![A-Za-z0-9_])[A-Za-z_][A-Za-z0-9_]*/g;

/** #7494 @param {string} text @returns {Map<string, number>} */
function bareNameCounts(text) {
	/** @type {Map<string, number>} */
	const counts = new Map();
	for (const m of text.matchAll(BARE_NAME)) {
		const before = text.slice(0, m.index);
		if (before.endsWith("$") || before.endsWith("${")) continue;
		counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
	}
	return counts;
}

/** @typedef {{ total: Map<string, number>, bySegment: Map<string, number>[], rerun: boolean[] }} ScriptMentions */

/** @type {WeakMap<Parsed, ScriptMentions>} */
const scriptMentionsMemo = new WeakMap();

/** #7494 @param {Parsed} parsed @returns {ScriptMentions} */
function scriptMentions(parsed) {
	const known = scriptMentionsMemo.get(parsed);
	if (known) return known;
	const readings = extglobReadings(parsed).map((on) =>
		compoundSpans(parsed, on),
	);
	const loops = readings.includes(null)
		? null
		: readings
				.flatMap((r) => r ?? [])
				.filter((c) => LOOP_OPENERS.has(c.opener));
	const { definitions } = shellDefinitions(parsed);
	const mentions = {
		total: bareNameCounts(parsed.subject),
		bySegment: parsed.segments.map((segment) =>
			bareNameCounts(asWritten(segment, parsed.spans)),
		),
		rerun: parsed.segments.map(
			(_, i) =>
				loops === null ||
				loops.some(({ from, to }) => isWithin(from, to, i)) ||
				definitions.some(({ at, end }) => isWithin(at, end, i)),
		),
	};
	scriptMentionsMemo.set(parsed, mentions);
	return mentions;
}

/** #7494 @param {Parsed} parsed @param {number} segIdx @returns {Map<string, number>} */
function ownPrefixNames(parsed, segIdx) {
	const cw = segmentWords(parsed, segIdx);
	/** @type {Map<string, number>} */
	const names = new Map();
	if (!cw.ran) return names;
	const prefix = cw.words
		.slice(cw.assignStart, cw.assignEnd)
		.map((w) => asWritten(w, parsed.spans));
	const values = prefix.map((w) => {
		const at = parseAssignment(w);
		if (at === null) return w;
		const name = w.slice(0, at.nameEnd);
		names.set(name, (names.get(name) ?? 0) + 1);
		return w.slice(at.nameEnd);
	});
	for (const [name] of values.join(" ").matchAll(BARE_NAME)) names.delete(name);
	return names;
}

/**
 * @param {ScriptState} state
 * @param {string[]} own
 * @param {ScriptAt} where
 * @param {boolean} mayMove
 * @returns {ScriptState}
 */
function cdInScript(state, own, where, mayMove) {
	if (
		isNeverReached(where.parsed, where.segIdx, state.bindings.coprocRedefinable)
	)
		return { ...state, cdAt: -1 };
	const texts = decodedWords(own, where.spans);
	const [head, arg] = texts;
	const known =
		!mayMove &&
		head === "cd" &&
		!isShadowed(state.bindings.functions, where.parsed, where.segIdx, head) &&
		arg !== undefined &&
		!arg.startsWith("-") &&
		own[1];
	const dir = known || `$(${texts.join(" ")})`;
	const { holds, afterFailed, chained, depth, cdAt } = classifyCd(
		where.parsed,
		where.segIdx,
		own,
		state,
	);
	/** @type {Chdir} */
	const cd = {
		dir,
		read: false,
		holds: mayMove ? "maybe" : holds,
		vars: scriptVars(state, where),
		depth,
	};
	if (afterFailed) cd.afterFailed = true;
	if (chained) cd.chained = true;
	if (state.subshellOpened) cd.opensScope = true;
	return {
		...state,
		chdirs: [...state.chdirs, cd],
		pending: chained ? [...state.pending, { depth }] : state.pending,
		subshellOpened: false,
		cdAt: mayMove ? -1 : cdAt,
	};
}

/**
 * @param {ScriptState} state
 * @param {string[]} words
 * @param {boolean} assigning
 * @param {string[]} spans
 * @returns {ScriptState}
 */
function markScriptUnread(state, words, assigning, spans) {
	return withUnread(state, repoVarsNamed(words, assigning, spans));
}

/** @typedef {{ w: string, text: string, name: string, appends: boolean }} ExportArg */

/**
 * @param {string[]} args
 * @param {string[]} spans
 * @returns {ExportArg[]}
 */
const exportArgs = (args, spans) =>
	args.flatMap((w) => {
		const text = literal(w, spans).text;
		if (text.startsWith("-")) return [];
		const name = assignedName(w, spans);
		return [{ w, text, name, appends: text.startsWith(`${name}+=`) }];
	});

/** @param {string} w @param {string[]} spans */
const assignedName = (w, spans) =>
	beforeFirst(literal(w, spans).text, "=").replace(/\+$/, "");

/** @param {string[]} prefix @param {string[]} spans */
const prefixNames = (prefix, spans) =>
	prefix.map((w) => assignedName(w, spans));

/** @param {{ words: string[] }} run */
function isGitRun({ words: [head] }) {
	return head !== undefined && commandName(head) === "git";
}

/**
 * @typedef {object} GitCall
 * @property {string} segment
 * @property {string[]} spans
 * @property {FallbackPath | null} fallback
 * @property {string} sub
 * @property {string} tree
 * @property {string[]} args
 * @property {string[]} emptyVars
 */

/**
 * @typedef {WalkBase & Judging<GitCall> & {
 *   treeClass: (dir: string) => "shared" | "linked" | "other" | "unknown",
 *   log: (what: string, detail?: string) => void,
 *   readFileAliases?: (dir: string) => import("./git-alias.js").FileAliases | null,
 * }} GitWalkPorts
 */

/**
 * @typedef {object} GitWalkOpts
 * @property {string[]} subs
 * @property {string} noun
 * @property {"shared" | "repo"} scope
 * @property {boolean} [strict]
 * @property {boolean} [emptyUnset]
 * @property {boolean} [unwrap]
 */

/**
 * @param {Parsed} parsed
 * @param {(call: GitCall) => void} fn
 * @param {GitWalkPorts} ports
 * @param {GitWalkOpts} opts
 * @returns {RefusedGitCall | null}
 */
function walkGit(parsed, fn, ports, opts) {
	const walk = buildWalk(parsed, ports.fallbackCwd, opts.emptyUnset ?? false);
	walk.replay = buildReplay(ports);
	/** @type {RefusedGitCall | null} */
	let refused = null;
	/** @param {GitCall} call */
	const judging = (call) => {
		if (refused === null) refused = visitGated(call, fn, ports, gitRefusalOf);
	};
	walkGitOver(walk, ports, opts, { judging, outer: null });
	return refused;
}

/**
 * #7755
 * @param {Walk} walk
 * @param {GitWalkPorts} ports
 * @param {GitWalkOpts} opts
 * @param {{ judging: (call: GitCall) => void, outer: FallbackPath | null }} at
 */
function walkGitOver(walk, ports, opts, { judging, outer }) {
	eachSegment(walk, (segment, cw, segIdx) => {
		const fallback = commandFallback(walk.parsed, segIdx, outer);
		const gits = parseGitSegment(walk, cw, segIdx, {
			unwrapped: opts.unwrap ?? false,
			isDir: ports.isDir,
			descend: (run, prefix) =>
				walkGitOver(buildScriptWalk(walk, run, prefix, ports), ports, opts, {
					judging,
					outer: fallback,
				}),
		});
		for (const git of gits)
			judgeGit(walk, segment, git, {
				fn: judging,
				ports,
				opts,
				fallback: likelierFallback(fallback, git.fallback),
			});
	});
}

/**
 * #7755
 * @param {Walk} walk @param {OpeningRun} run @param {LaunchPrefix} prefix
 * @param {GitWalkPorts} ports
 * @returns {Walk}
 */
function buildScriptWalk(walk, { launched, scriptEnv }, prefix, ports) {
	const { text, entry } = launched;
	const launch = buildLaunchEnv(prefix.leading, entry, {
		execClearsEnv: prefix.execClearsEnv,
		unplacedReset: false,
		allexport: entry.allexport,
	});
	const callerScope = buildChildScope(
		walk.scope,
		launch,
		"whole-command",
		scriptEnv?.typedWords ?? [],
	);
	const parsed = parseCommand(text, walk.parsed.vars, walk.scope.spans);
	const inner = buildWalk(
		entry.launch.lastpipe ? { ...parsed, launchedLastpipe: true } : parsed,
		cwdOf(walk),
		walk.scope.emptyUnset,
	);
	Object.assign(inner.scope, copyVars(callerScope));
	inner.dirs = startDirs(
		runCwd(walk.dirs.dirs, entry.chdirs, {
			scope: walk.scope,
			isDir: ports.isDir,
			prefix,
		}),
	);
	inner.gitEnv = childGitEnv(walk.gitEnv, callerScope, launchNames(launch));
	inner.replay = buildReplay(ports);
	return inner;
}

/**
 * #7755
 * @param {GitEnv} outer @param {ScopeVars} child @param {string[]} launched
 * @returns {GitEnv}
 */
function childGitEnv(outer, child, launched) {
	/** @type {GitEnv} */
	const env = new Map();
	for (const name of new Set([...outer.keys(), ...launched])) {
		if (!GIT_ENV_NAME.test(name) || !child.exported.has(name)) continue;
		const doubted =
			child.dead.has(name) ||
			child.exportDoubted.has(name) ||
			(outer.get(name) === null && !launched.includes(name));
		env.set(name, doubted ? null : `$${name}`);
	}
	return env;
}

/**
 * @param {GitCall} call
 * @param {((call: GitCall) => boolean) | null} judged
 * @returns {RefusedGitCall | null}
 */
function gitRefusalOf(call, judged) {
	if (judged === null || call.fallback === null || !judged(call)) return null;
	return /** @type {RefusedGitCall} */ (call);
}

/**
 * @param {Walk} walk
 * @param {string} segment
 * @param {GitTarget & { sub: string, args: string[] }} git
 * @param {{ fn: (call: GitCall) => void, ports: GitWalkPorts,
 *   opts: GitWalkOpts, fallback: FallbackPath | null }} with
 */
function judgeGit(walk, segment, git, { fn, ports, opts, fallback }) {
	const { subs, noun, scope, strict = false } = opts;
	const { sub, args } = expandAlias(git.sub, git.args, git.aliases, {
		subs,
		readFileAliases: () =>
			ports.readFileAliases
				? ports.readFileAliases(git.named || git.tree || ports.fallbackCwd)
				: new Map(),
	});
	if (sub === "config") markAliasWritten(walk, args);
	if (!subs.includes(sub)) return;
	const trees = [git.named, git.workTree, git.tree, ...git.doubted].filter(
		(t) => t !== null,
	);
	for (const tree of new Set(trees)) {
		/** @param {string} judged */
		const call = (judged) =>
			fn({
				segment,
				spans: walk.scope.spans,
				fallback,
				sub,
				tree: judged,
				args,
				emptyVars: [...new Set(git.names)],
			});
		judgeTree(tree, sub, call, {
			walk,
			git,
			ports,
			opts: { noun, scope, strict },
		});
	}
}

/**
 * @param {string} tree
 * @param {string} sub
 * @param {(tree: string) => void} call
 * @param {{ walk: Walk, git: GitTarget, ports: GitWalkPorts,
 *   opts: { noun: string, scope: "shared" | "repo", strict: boolean } }} from
 */
function judgeTree(tree, sub, call, { walk, git, ports, opts }) {
	if (!isResolvable(tree)) {
		if (opts.strict) call("");
		else
			ports.log(
				`could not resolve the working tree for a git ${sub} — ${opts.noun} allowed unchecked`,
				unresolvedDetail(git, walk, ports.fallbackCwd),
			);
		return;
	}
	const cls = ports.treeClass(tree);
	if (cls === "unknown")
		ports.log(
			`git could not answer for ${tree} — a git ${sub} there was allowed unchecked`,
		);
	else if (cls === "shared" || (opts.scope === "repo" && cls === "linked"))
		call(tree);
}

/**
 * @typedef {object} GitTarget
 * @property {string} tree
 * @property {string | null} named
 * @property {string | null} workTree
 * @property {string[]} doubted
 * @property {ReturnType<typeof pathArg>[]} dirMoves
 * @property {string[]} names
 * @property {string} written
 * @property {import("./git-alias.js").AliasTable} aliases
 */

/** @typedef {Unwrapped & { launched: Launched }} OpeningRun */

/** @param {Unwrapped} run @returns {run is OpeningRun} */
const isOpeningRun = (run) => run.launched?.opens === true;

/**
 * @typedef {{ unwrapped: boolean, isDir: (path: string) => boolean,
 *   descend: (run: OpeningRun, prefix: LaunchPrefix) => void }} GitSegmentHow
 */

/**
 * @param {Walk} walk
 * @param {CommandWords} cw
 * @param {number} segIdx
 * @param {GitSegmentHow} how
 * @returns {(GitTarget & { sub: string, args: string[], fallback: FallbackPath | null })[]}
 */
function parseGitSegment(
	walk,
	{ words, wi, assignStart, assignEnd, redirs, ran, execClearsEnv },
	segIdx,
	how,
) {
	if (!ran) {
		markRepoVarsUnread(walk, words, true);
		return [];
	}
	const own = words.slice(wi);
	if (stepCwd(walk, own, segIdx, how.isDir)) return [];
	const gits = parseGitRuns(
		walk,
		{ words, wi, assignStart, assignEnd, redirs, execClearsEnv },
		segIdx,
		how,
	);
	stepCodeCwd(walk, own, segIdx, how.isDir);
	return gits;
}

/**
 * @param {Walk} walk
 * @param {Pick<CommandWords, "words" | "wi" | "assignStart" | "assignEnd" | "redirs" | "execClearsEnv">} cw
 * @param {number} segIdx
 * @param {GitSegmentHow} how
 * @returns {(GitTarget & { sub: string, args: string[], fallback: FallbackPath | null })[]}
 */
function parseGitRuns(
	walk,
	{ words, wi, assignStart, assignEnd, redirs, execClearsEnv },
	segIdx,
	how,
) {
	const own = words.slice(wi);
	const prefix = words.slice(assignStart, assignEnd);
	if (trackExport(walk, own, { segIdx, prefix })) return [];
	const leading = words.slice(0, assignEnd);
	const scopes = leadingScopes(walk, leading);
	const stdin = commandStdin(walk.parsed, walk.scope, { redirs, segIdx });
	const unwrapped = unwrap(
		launchedWords({ words, wi, assignEnd }, walk.scope.spans),
		walk.scope.spans,
		[],
		{ stdin },
	);
	const scripts = unwrapped.filter((run) => run.launched !== null);
	const runs = how.unwrapped
		? unwrapped.filter((run) => run.launched === null)
		: [buildBareRun(own)];
	const gitRuns = runs.filter(isGitRun);
	const gits = gitRuns.flatMap((run) => {
		const git = parseGitRun(
			walk,
			run,
			{ leading, execClearsEnv, scopes },
			how.isDir,
		);
		return git ? [{ ...git, fallback: run.fallback }] : [];
	});
	const opening = scripts.find(isOpeningRun);
	if (opening) how.descend(opening, { leading, execClearsEnv });
	if (gitRuns.length < runs.length || !scripts.every(isGitRun))
		markRepoVarsUnread(walk, words, false);
	return gits;
}

/**
 * @typedef {Pick<Unwrapped, "words" | "wrapperWords" | "chdirs" | "unread"
 *   | "envClears" | "scriptVars" | "scriptEnv" | "launched" | "unplacedReset">} GitRun
 */

/**
 * @param {Walk} walk
 * @param {GitRun} run
 * @param {LaunchPrefix & { scopes: Map<string, Scope> }} prefix
 * @param {(path: string) => boolean} isDir
 * @returns {(GitTarget & { sub: string, args: string[] }) | null}
 */
function parseGitRun(walk, run, prefix, isDir) {
	const { words: own, chdirs } = run;
	const scope = buildGitRunScope(walk.scope, run, prefix);
	const dirEnv = buildGitDirEnv(walk, run, prefix, scope);
	/** @type {GitEnv} */
	const env = new Map([...dirEnv].map(([name, dir]) => [name, dir.word]));
	const { spans } = walk.scope;
	/** @type {GitTarget} */
	const target = {
		tree: cwdOf(walk),
		named: null,
		workTree: null,
		doubted: [],
		dirMoves: [],
		names: walk.cwdNames,
		written: "",
		aliases: emptyAliasTable(),
	};
	target.aliases.anyUnread = walk.aliasWritten;
	defineFromEnv(target.aliases, env, spans);
	const moves = chdirs.map((cd) => {
		const { resolved, emptyNames } = chdirArg(cd, walk.scope, prefix);
		moveGitTarget(target, resolved, cd.dir, emptyNames);
		return chdirMove(cd, resolved);
	});
	const i = parseGitOptions(own, target, {
		scope,
		dirEnv,
		isDir,
	});
	const word = own[i];
	if (word === undefined) return null;
	/** @type {import("./shell-dirs.js").Move[]} */
	const dashC = target.dirMoves.map((resolved) => ({
		resolved,
		holds: "always",
	}));
	[, ...target.doubted] = dirsAfter(
		walk.dirs.dirs,
		[...moves, ...dashC],
		isDir,
	);
	target.aliases.anyUnread ||= target.doubted.length > 0;
	const args = own.slice(i + 1);
	const spelt = literal(word, spans);
	if (!spelt.known)
		return {
			...target,
			named: target.named ?? "",
			sub: UNREAD_ALIAS,
			args: [],
		};
	return { ...target, sub: spelt.text, args };
}

/** @param {Scope} outer @param {GitRun} run @param {LaunchPrefix} prefix @returns {Scope} */
function buildGitRunScope(outer, run, prefix) {
	if (run.scriptEnv === null) return outer;
	const unread = new Map(run.unread.map((name) => [name, null]));
	return buildScriptScope(
		{
			vars: new Map([...unread, ...(run.scriptVars ?? [])]),
			launch: run.scriptEnv,
			unplacedReset: run.unplacedReset,
		},
		outer,
		prefix,
	);
}

/**
 * #7255
 * @param {Walk} walk @param {GitRun} run
 * @param {LaunchPrefix & { scopes: Map<string, Scope> }} prefix
 * @param {Scope} scriptScope
 * @returns {Map<string, GitDirWord>}
 */
function buildGitDirEnv(
	walk,
	run,
	{ leading, execClearsEnv, scopes },
	scriptScope,
) {
	const clears = [...(execClearsEnv ? [CLEAR_ALL] : []), ...run.envClears];
	/** @type {Map<string, GitDirWord>} */
	const dirEnv = new Map();
	/** @param {string} name @param {number} at @param {GitDirWord} dir */
	const place = (name, at, dir) => {
		const hits = clears.filter((c) => c.at > at && clearsName(c, name));
		if (hits.some((c) => !c.inScript)) dirEnv.delete(name);
		else dirEnv.set(name, hits.length > 0 ? { ...dir, word: null } : dir);
	};
	for (const [name, word] of walk.gitEnv)
		place(name, -1, {
			word: run.scriptVars?.has(name) ? null : word,
			scope: walk.scope,
		});
	for (const [name, word] of leading.flatMap(parseGitEnvWord)) {
		const scope = scopes.get(name);
		if (scope === undefined) throw new Error(`no leading scope for ${name}`);
		place(name, -1, { word, scope });
	}
	const ownFrom = run.launched?.innermost.ownEnvFrom ?? run.wrapperWords.length;
	const middleFrom =
		run.scriptEnv?.outermost === false
			? (run.launched?.entry.wrapperWords.length ?? 0)
			: ownFrom;
	run.wrapperWords.forEach((w, at) => {
		for (const [name, word] of parseGitEnvWord(w))
			place(name, at, {
				word:
					at >= middleFrom &&
					at < ownFrom &&
					!literal(word, walk.scope.spans).known
						? null
						: word,
				scope: at < ownFrom ? walk.scope : scriptScope,
			});
	});
	for (const name of run.unread)
		dirEnv.set(name, { word: null, scope: walk.scope });
	return dirEnv;
}

/** @param {Parsed} parsed @param {number} segIdx */
function nextInList(parsed, segIdx) {
	if (isLifted(parsed.lifted, segIdx)) return segIdx + 1;
	let i = chainAt(parsed, segIdx).end + 1;
	while (isLiftedWithin(parsed.lifted, i)) i++;
	return i;
}

/**
 * @param {Parsed} parsed
 * @param {number} segIdx
 * @returns {Chain}
 */
const chainAt = ({ chains }, segIdx) =>
	chains.get(segIdx) ?? {
		head: segIdx,
		members: [segIdx],
		openEnd: false,
		end: segIdx,
		kinds: [],
	};

/**
 * @param {Parsed} parsed @param {boolean[]} possibleRuns
 * @param {number} segIdx @param {unknown[]} bodyMoves
 * @returns {Chain | null}
 */
function callEndingAt(parsed, possibleRuns, segIdx, bodyMoves) {
	const chain = chainAt(parsed, segIdx);
	return chain.end === segIdx &&
		bodyMoves.length > 0 &&
		chain.members.some((m) => entryAt(possibleRuns, m, "possible-run mark"))
		? chain
		: null;
}

/** @param {Parsed} parsed @param {number} segIdx */
function prevInList(parsed, segIdx) {
	let i = segIdx - 1;
	if (isLifted(parsed.lifted, segIdx)) return i;
	while (isLiftedWithin(parsed.lifted, i)) i--;
	return i;
}

/** @param {Parsed} parsed @param {number} segIdx */
const joinAfter = (parsed, segIdx) =>
	joinWithin(parsed.joins, nextInList(parsed, segIdx));

/**
 * #6614
 * @param {Parsed} parsed
 * @param {number} segIdx
 */
function isRunApart(parsed, segIdx) {
	return (
		isSurelyApart(parsed, segIdx) ||
		(isPipeFed(parsed, segIdx) && !isLastpipeMaybeOn(parsed))
	);
}

/** @type {WeakMap<Parsed, boolean>} */
const lastpipeMemo = new WeakMap();

/** @param {Parsed} parsed */
function isLastpipeMaybeOn(parsed) {
	const known = lastpipeMemo.get(parsed);
	if (known !== undefined) return known;
	const exports = isLastpipeEnvExportedIn(parsed);
	let may = parsed.launchedLastpipe === true;
	for (let i = 0; !may && i < parsed.segments.length; i++) {
		const read = buildSegmentCommand(parsed, i);
		if (read === null) continue;
		const launch = scriptLaunchOf(read.command, read.prefix);
		may =
			isShoptLastpipe(read.command) ||
			launch === "lastpipe" ||
			(exports && launch !== null);
	}
	lastpipeMemo.set(parsed, may);
	return may;
}

/** @type {WeakMap<Parsed, boolean>} */
const lastpipeExportMemo = new WeakMap();

/** @param {Parsed} parsed */
function isLastpipeEnvExportedIn(parsed) {
	const known = lastpipeExportMemo.get(parsed);
	if (known !== undefined) return known;
	const exports = parsed.segments.some((_, i) => {
		const read = buildSegmentCommand(parsed, i);
		return read !== null && isLastpipeEnvExport(read.command);
	});
	lastpipeExportMemo.set(parsed, exports);
	return exports;
}

/** @param {Parsed} parsed @param {number} segIdx */
function buildSegmentCommand(parsed, segIdx) {
	const segment = segmentAt(parsed.segments, segIdx);
	if (isMarkSegment(segment)) return null;
	const cw = segmentWords(parsed, segIdx);
	return {
		command: literalCommand(cw, parsed.spans),
		prefix: cw.words.slice(0, cw.wi),
	};
}

/** @param {ReadCommand} command */
function isShoptLastpipe({ texts, at }) {
	const args = texts.slice(at + 1);
	return (
		(texts[at] === null || texts[at] === "shopt") &&
		(args.includes(null) || args.includes("lastpipe"))
	);
}

/** @param {ReadCommand} command */
function isLastpipeEnvExport({ words, texts, at, spans }) {
	const head = texts[at];
	if (head === null || head === undefined) return false;
	const args = texts.slice(at + 1).map((a) => a ?? "");
	return (
		exportKind(head, args) === "export" &&
		exportArgs(words.slice(at + 1), spans).some(
			({ name }) => !isName(name) || LASTPIPE_ENV_NAMES.includes(name),
		)
	);
}

/**
 * @param {ReadCommand} command
 * @param {string[]} prefix
 * @returns {"lastpipe" | "plain" | null}
 */
function scriptLaunchOf({ words, texts, at, spans }, prefix) {
	if (texts[at] === null) return null;
	const scratch = [...spans];
	const st = buildStrip(
		{ ...buildBareRun(words), wrapperWords: prefix },
		[],
		[],
	);
	for (let first = st.ws[0]; first !== undefined; first = st.ws[0]) {
		const shell = afterSlash(literal(first, scratch).text);
		if (SHELLS.includes(shell)) {
			const args = st.ws.slice(1);
			if (isShellFileRun(shell, args, scratch)) return null;
			return hasLastpipeAssignment(st.wrapperWords, scratch) ||
				isLastpipeMaybeFlagged(args.map(unglobbedText(scratch)))
				? "lastpipe"
				: "plain";
		}
		if (stripOne(st, first, scratch) !== "next") return null;
	}
	return null;
}

/** @param {Parsed} parsed @param {number} segIdx */
function isSurelyApart(parsed, segIdx) {
	const after = joinAfter(parsed, segIdx);
	return after === JOIN.PIPE || after === JOIN.BACKGROUND;
}

/**
 * @param {Parsed} parsed
 * @param {Span} span
 * @param {boolean} extglobOn
 */
const isPipedIn = (parsed, { from, to }, extglobOn) =>
	isPipeFed(parsed, from) && closingCompound(parsed, from, extglobOn) === to;

/** @typedef {Span & { last: boolean, body: boolean }} ApartSpan */
/** @typedef {ApartSpan & { coproc: boolean }} FoundSpan */

/**
 * #6634
 * @template {ApartSpan} T
 * @param {T[]} stack
 * @param {Parsed} parsed
 * @param {number} segIdx
 * @param {{ snapshot: () => Omit<T, keyof ApartSpan>, coprocRedefinable: boolean }} walker
 */
function pushApart(stack, parsed, segIdx, { snapshot, coprocRedefinable }) {
	const spans = apartSpans(parsed).get(segIdx) ?? [];
	const saved = spans.length > 0 ? snapshot() : null;
	for (const { coproc, ...span } of spans) {
		const last = span.last || (coproc && coprocRedefinable);
		stack.push(/** @type {T} */ ({ ...saved, ...span, last }));
	}
}

/**
 * @template {Span} T
 * @param {T[]} stack
 * @param {number} segIdx
 * @returns {T[]}
 */
function popEndingAt(stack, segIdx) {
	const left = stack.filter((span) => span.to === segIdx).reverse();
	const kept = stack.filter((span) => span.to !== segIdx);
	stack.splice(0, stack.length, ...kept);
	return left;
}

/** @type {WeakMap<Parsed, Map<number, FoundSpan[]>>} */
const apartMemo = new WeakMap();

/**
 * #6456
 * @param {Parsed} parsed
 * @returns {Map<number, FoundSpan[]>}
 */
function apartSpans(parsed) {
	const known = apartMemo.get(parsed);
	if (known) return known;
	const readings = extglobReadings(parsed).map((extglobOn) =>
		apartSpansUnder(parsed, extglobOn),
	);
	/** @type {Map<string, FoundSpan>} */
	const merged = new Map();
	for (const spans of readings)
		for (const [key, span] of spans) {
			const sure = readings.every((other) => other.has(key));
			const last = !sure || span.last || merged.get(key)?.last === true;
			const coproc = span.coproc || merged.get(key)?.coproc === true;
			merged.set(key, { ...span, last, coproc });
		}
	/** @type {Map<number, FoundSpan[]>} */
	const byFrom = new Map();
	const found = [...merged.values(), ...shellDefinitions(parsed).bodies];
	for (const span of found.sort((x, y) => x.from - y.from || y.to - x.to))
		byFrom.set(span.from, [...(byFrom.get(span.from) ?? []), span]);
	apartMemo.set(parsed, byFrom);
	return byFrom;
}

/**
 * #6469
 * @param {Parsed} parsed
 * @param {boolean} extglobOn
 * @returns {Map<string, FoundSpan>}
 */
function apartSpansUnder(parsed, extglobOn) {
	/** @type {FoundSpan[]} */
	const found = [];
	const compounds = compoundSpans(parsed, extglobOn) ?? [];
	const starts = commandStarts(parsed, extglobOn);
	for (const { from, to } of [
		...compounds,
		...simpleCommands(parsed, compounds, starts),
	]) {
		const pipedIn = isPipedIn(parsed, { from, to }, extglobOn);
		if (pipedIn || joinAfter(parsed, to) === JOIN.PIPE)
			found.push({
				from,
				to,
				last: pipedIn && !isSurelyApart(parsed, to),
				body: false,
				coproc: false,
			});
	}
	found.push(...backgroundedLists(parsed, extglobOn, { compounds, starts }));
	found.push(...coprocesses(parsed, compounds, starts));
	/** @type {Map<string, FoundSpan>} */
	const byKey = new Map();
	for (const span of found) {
		const key = `${span.from}:${span.to}`;
		const last = span.last && byKey.get(key)?.last !== false;
		const coproc = span.coproc && byKey.get(key)?.coproc !== false;
		byKey.set(key, { ...span, last, coproc });
	}
	return byKey;
}

/**
 * @param {Parsed} parsed
 * @param {Compound[]} compounds
 * @param {boolean[]} starts
 * @returns {Span[]}
 */
const simpleCommands = (parsed, compounds, starts) =>
	starts.flatMap((start, i) => {
		if (!start || compounds.some(({ to }) => to === i)) return [];
		if (compounds.some(({ from }) => from === i))
			return joinAfter(parsed, i) === JOIN.PIPE ? [{ from: i, to: i }] : [];
		return chainHeadedAt(parsed, i);
	});

/**
 * @param {Parsed} parsed @param {number} segIdx
 * @returns {Span[]}
 */
function chainHeadedAt(parsed, segIdx) {
	const { head, end } = chainAt(parsed, segIdx);
	return head === segIdx ? [{ from: segIdx, to: end }] : [];
}

/**
 * @param {Parsed} parsed
 * @param {Compound[]} compounds
 * @param {boolean[]} starts
 * @returns {FoundSpan[]}
 */
function coprocesses(parsed, compounds, starts) {
	const commands = parsed.segments.flatMap((segment, i) =>
		entryAt(starts, i, "command-start mark") &&
		segment.includes("coproc") &&
		compoundWords(segment).coprocWrapsCommand
			? chainHeadedAt(parsed, i)
			: [],
	);
	return [...compounds.filter(({ coproc }) => coproc), ...commands].map(
		({ from, to }) => ({ from, to, last: false, body: false, coproc: true }),
	);
}

/**
 * @param {Parsed} parsed
 * @param {boolean} extglobOn
 * @param {{ compounds: Compound[], starts: boolean[] }} found
 * @returns {FoundSpan[]}
 */
function backgroundedLists(parsed, extglobOn, { compounds, starts }) {
	const reading = buildTypedReading(parsed, extglobOn);
	/** @type {FoundSpan[]} */
	const spans = [];
	parsed.segments.forEach((_, from) => {
		if (
			!entryAt(starts, from, "command-start mark") ||
			compounds.some(({ to }) => to === from)
		)
			return;
		const outer = commandEnd(parsed, from, extglobOn);
		const inner = compounds
			.filter(({ from: start }) => start === from)
			.map(({ to }) => to);
		for (const first of new Set([from, ...inner, outer])) {
			if (first === outer && isInList(joinAt(parsed.joins, from))) continue;
			const { end, after } = listTail(reading, first);
			if (after?.op === "&")
				spans.push({ from, to: end, last: false, body: false, coproc: false });
		}
	});
	return spans;
}

/** @param {Join[]} joins @param {number} segIdx */
function isListOpener(joins, segIdx) {
	const join = joinAt(joins, segIdx);
	return join !== JOIN.AND && join !== JOIN.OR;
}

/**
 * #6569
 * @param {Parsed} parsed @param {number} segIdx
 * @param {boolean} coprocRedefinable
 */
const isAfterSureCoproc = (parsed, segIdx, coprocRedefinable) =>
	!coprocRedefinable &&
	extglobReadings(parsed).every((extglobOn) =>
		sureCoprocEnds(parsed, extglobOn).has(prevInList(parsed, segIdx)),
	);

/** @type {WeakMap<Parsed, Map<boolean, ReadonlySet<number>>>} */
const sureCoprocEndsMemo = new WeakMap();

/**
 * @param {Parsed} parsed @param {boolean} extglobOn
 * @returns {ReadonlySet<number>}
 */
function sureCoprocEnds(parsed, extglobOn) {
	return memoPerReading(sureCoprocEndsMemo, parsed, extglobOn, () => {
		const compounds = compoundSpans(parsed, extglobOn) ?? [];
		const starts = commandStarts(parsed, extglobOn);
		return new Set(
			coprocesses(parsed, compounds, starts)
				.filter(
					({ from, to }) =>
						(from === to ||
							compounds.some((span) => span.from === from && span.to === to)) &&
						!isInList(joinAt(parsed.joins, from)) &&
						isBareCoproc(parsed, from),
				)
				.map(({ from, to }) =>
					from === to ? commandEnd(parsed, from, extglobOn) : to,
				),
		);
	});
}

/**
 * @template T
 * @param {WeakMap<Parsed, Map<boolean, T>>} memo
 * @param {Parsed} parsed @param {boolean} extglobOn
 * @param {() => T} compute
 * @returns {T}
 */
function memoPerReading(memo, parsed, extglobOn, compute) {
	let byReading = memo.get(parsed);
	if (!byReading) {
		byReading = new Map();
		memo.set(parsed, byReading);
	}
	if (byReading.has(extglobOn))
		return /** @type {T} */ (byReading.get(extglobOn));
	const value = compute();
	byReading.set(extglobOn, value);
	return value;
}

/**
 * #6569, #6635
 * @param {Parsed} parsed @param {number} segIdx
 */
function isBareCoproc(parsed, segIdx) {
	const words = leadWords(parsed.segments, segIdx);
	const [head, name] = words;
	if (head !== "coproc" || name === undefined) return head === "coproc";
	const subshellNext =
		parsed.segments[segIdx + 1] === SCOPE_OPEN &&
		joinAt(parsed.joins, segIdx + 1) === JOIN.NONE &&
		!isLifted(parsed.lifted, segIdx + 1);
	const named =
		subshellNext ||
		reservedWidth(words, 0, buildSegmentPlace(parsed, segIdx)) === 2;
	return !named || isName(name);
}

/** @param {string[]} segments @param {number} segIdx */
const leadWords = (segments, segIdx) =>
	segmentAt(segments, segIdx).trim().split(/\s+/);

/**
 * @param {Parsed} parsed @param {number} segIdx
 * @param {boolean} coprocRedefinable
 */
const isSurelyReached = (parsed, segIdx, coprocRedefinable) =>
	isListOpener(parsed.joins, segIdx) ||
	(joinAt(parsed.joins, segIdx) === JOIN.AND &&
		isAfterSureCoproc(parsed, segIdx, coprocRedefinable));

/**
 * @param {Parsed} parsed @param {number} segIdx
 * @param {boolean} coprocRedefinable
 */
const isNeverReached = (parsed, segIdx, coprocRedefinable) =>
	joinAt(parsed.joins, segIdx) === JOIN.OR &&
	isAfterSureCoproc(parsed, segIdx, coprocRedefinable);

/** @param {Parsed} parsed @param {number} segIdx @param {number} cdAt */
const isAfterCd = (parsed, segIdx, cdAt) =>
	joinAt(parsed.joins, segIdx) === JOIN.OR &&
	cdAt === prevInList(parsed, segIdx);

/** @param {string[]} segments @param {number} segIdx */
function isNegated(segments, segIdx) {
	return leadWords(segments, segIdx).find((w) => w !== "{") === "!";
}

/** @param {Parsed} parsed @param {number} segIdx */
const isChainedOff = (parsed, segIdx) =>
	joinAfter(parsed, segIdx) === JOIN.AND &&
	joinAt(parsed.joins, segIdx) !== JOIN.OR &&
	!isNegated(parsed.segments, segIdx);

/** @type {readonly Join[]} */
const IN_LIST = [JOIN.AND, JOIN.OR, JOIN.PIPE];

/** @param {Join} join */
const isInList = (join) => IN_LIST.includes(join);

/** @param {Parsed} parsed @param {number} segIdx @param {boolean} extglobOn */
const isListBackgroundedUnder = (parsed, segIdx, extglobOn) =>
	listBackground(buildTypedReading(parsed, extglobOn), segIdx) !== null;

/** @param {Parsed} parsed @param {number} segIdx */
const isBackgroundedUnderSomeReading = (parsed, segIdx) =>
	extglobReadings(parsed).some((extglobOn) =>
		isListBackgroundedUnder(parsed, segIdx, extglobOn),
	);

/**
 * @typedef {object} TypedReading
 * @property {Parsed} parsed
 * @property {(Place | null)[]} places
 * @property {string} text
 * @property {boolean} extglobOn
 */

/** @param {Parsed} parsed @param {boolean} extglobOn @returns {TypedReading} */
const buildTypedReading = (parsed, extglobOn) => ({
	parsed,
	places: typedPlaces(parsed),
	text: parsed.subject,
	extglobOn,
});

/** @type {WeakMap<Parsed, (Place | null)[]>} */
const placeMemo = new WeakMap();

/** @param {Parsed} parsed */
function typedPlaces(parsed) {
	const known = placeMemo.get(parsed);
	if (known) return known;
	const places = placeSegments(parsed);
	placeMemo.set(parsed, places);
	return places;
}

const OPERATORS = ["&&", "||", "|&", ";;", "|", "&", ";", "\n", ")", "`"];

const LIST_OPERATORS = ["&&", "||", "|&", "|"];

const LEADING_BLANKS = /^(?:\\\n|[ \t])*/;

/**
 * @param {string} text
 * @param {{ to: number } | null | undefined} place
 * @returns {{ op: string, from: number, to: number } | null}
 */
function operatorAfter(text, place) {
	if (!place) return null;
	const rest = text.slice(place.to);
	const blanks = rest.length - rest.replace(LEADING_BLANKS, "").length;
	const from = place.to + blanks;
	const op = operatorAt(OPERATORS, text, from);
	return op === undefined
		? { op: "", from: place.to, to: place.to }
		: { op, from, to: from + op.length };
}

/**
 * @param {(Place | null)[]} places
 * @param {string} text
 * @param {number} at
 */
const isFollowedByScopeOpener = (places, text, at) => {
	const place = places[at];
	return place != null && /[(`]/.test(text.charAt(place.to));
};

/**
 * @param {Parsed} parsed
 * @param {(Place | null)[]} places
 * @param {string} text
 * @param {number} at
 */
function substitutionTail(parsed, places, text, at) {
	const { segments, joins, lifted } = parsed;
	const inLifted = isLiftedWithin(lifted, at);
	let end = at;
	while (
		segments[end + 1] === SCOPE_OPEN &&
		isLifted(lifted, end + 1) === inLifted &&
		(!inLifted || isFollowedByScopeOpener(places, text, end))
	) {
		const close = closingBracket(parsed, end + 1);
		const tail = inLifted
			? places[close + 1]?.from === endPlace(parsed, places, text, close)?.to
			: joinWithin(joins, close + 1) === JOIN.AFTER_CLOSE;
		if (!tail) return close;
		end = close + 1;
	}
	return end;
}

/**
 * @param {Parsed} parsed
 * @param {(Place | null)[]} places
 * @param {string} text
 * @param {number} at
 * @returns {{ to: number } | null}
 */
function endPlace(parsed, places, text, at) {
	const { segments, joins } = parsed;
	if (segments[at] === "" && joinAt(joins, at) === JOIN.AFTER_CLOSE)
		return endPlace(parsed, places, text, at - 1);
	if (segments[at] !== SCOPE_CLOSE) return places[at] ?? null;
	const lastPlace = places.slice(0, at).findLast((place) => place != null);
	if (!lastPlace) return null;
	const from = lastPlace.to;
	const close = /^[\s;&]*[)`]/.exec(text.slice(from));
	return close ? { to: from + close[0].length } : null;
}

/** @param {TypedReading} reading @param {number} segIdx */
function listBackground(reading, segIdx) {
	const { after } = listTail(reading, segIdx);
	return after?.op === "&" ? after : null;
}

/** @param {TypedReading} reading @param {number} segIdx */
function listTail({ parsed, places, text, extglobOn }, segIdx) {
	let end = substitutionTail(parsed, places, text, segIdx);
	while (true) {
		const after = operatorAfter(text, endPlace(parsed, places, text, end));
		if (!after || after.op === "&" || !LIST_OPERATORS.includes(after.op))
			return { end, after };
		end = substitutionTail(
			parsed,
			places,
			text,
			commandEnd(parsed, nextInList(parsed, end), extglobOn),
		);
	}
}

/** @param {TypedReading} reading @param {number} segIdx @returns {number[]} */
function enclosingEnds({ parsed, places, text, extglobOn }, segIdx) {
	const ends = enclosingOpens(parsed, segIdx).map((open) =>
		isLifted(parsed.lifted, open) &&
		!(
			isLiftedWithin(parsed.lifted, open - 1) &&
			isFollowedByScopeOpener(places, text, open - 1)
		)
			? liftedHolder(parsed, open)
			: substitutionTail(parsed, places, text, open - 1),
	);
	if (isLifted(parsed.lifted, segIdx)) return ends;
	for (const { from } of spansAround(
		compoundSpans(parsed, extglobOn) ?? [],
		segIdx,
	))
		ends.push(
			substitutionTail(
				parsed,
				places,
				text,
				commandEnd(parsed, from, extglobOn),
			),
		);
	return ends;
}

/** @param {Compound[]} spans @param {number} segIdx */
const spansAround = (spans, segIdx) =>
	spans.filter(({ from, to }) => from <= segIdx && segIdx <= to);

/** @param {Parsed} parsed @param {number} segIdx */
function enclosingOpens(parsed, segIdx) {
	/** @type {number[]} */
	const opens = [];
	let depth = 0;
	for (let i = segIdx - 1; i >= 0; i--) {
		const mark = scopeMarkAt(parsed, i);
		if (mark === "close") depth++;
		else if (mark !== "open") continue;
		else if (depth > 0) depth--;
		else opens.push(i);
	}
	return opens;
}

/**
 * @param {Parsed} parsed
 * @param {number} segIdx
 * @returns {{ open: number, tail: number }[]}
 */
function enclosingLevels(parsed, segIdx) {
	const memo = enclosingLevelsMemo.get(parsed) ?? new Map();
	enclosingLevelsMemo.set(parsed, memo);
	const known = memo.get(segIdx);
	if (known) return known;
	const levels = readEnclosingLevels(parsed, segIdx);
	memo.set(segIdx, levels);
	return levels;
}

/** @type {WeakMap<Parsed, Map<number, { open: number, tail: number }[]>>} */
const enclosingLevelsMemo = new WeakMap();

/**
 * @param {Parsed} parsed
 * @param {number} segIdx
 * @returns {{ open: number, tail: number }[]}
 */
function readEnclosingLevels(parsed, segIdx) {
	const { segments, lifted } = parsed;
	const levels = spansAround(spansUnderEveryReading(parsed), segIdx).map(
		({ from: open, to: tail }) => ({ open, tail }),
	);
	for (const open of enclosingOpens(parsed, segIdx))
		if (
			!isLifted(lifted, open) &&
			isCommandBracket(segments, open) &&
			!SUBSTITUTION_SIGIL.test(textBefore(segments, open))
		)
			levels.push({ open, tail: closingBracket(parsed, open) + 1 });
	return levels.sort((a, b) => a.tail - b.tail);
}

/** @param {Parsed} parsed @param {number} segIdx @returns {number[]} */
const enclosingTails = (parsed, segIdx) =>
	enclosingLevels(parsed, segIdx).map(({ tail }) => tail);

/**
 * @param {Parsed} parsed
 * @param {number} open
 */
function liftedHolder(parsed, open) {
	const { segments, lifted } = parsed;
	let holder = closingBracket(parsed, open) + 1;
	while (segments[holder] === SCOPE_OPEN && isLifted(lifted, holder))
		holder = closingBracket(parsed, holder) + 1;
	return holder;
}

/**
 * @param {Parsed} parsed
 * @param {number} segIdx
 * @returns {{ from: number, to: number }[]}
 */
function backgroundPlaces(parsed, segIdx) {
	/** @type {Map<number, { from: number, to: number }>} */
	const found = new Map();
	for (const extglobOn of extglobReadings(parsed)) {
		const reading = buildTypedReading(parsed, extglobOn);
		for (const end of [segIdx, ...enclosingEnds(reading, segIdx)]) {
			const amp = listBackground(reading, end);
			if (amp) found.set(amp.from, { from: amp.from, to: amp.to });
		}
	}
	return [...found.values()];
}

/** @typedef {Span & { put: string }} TextEdit */

/**
 * @param {string} text
 * @param {TextEdit[]} edits
 * @returns {string | null}
 */
function reemit(text, edits) {
	const sorted = [
		...new Map(edits.map((e) => [`${e.from}:${e.to}:${e.put}`, e])).values(),
	].sort((a, b) => a.from - b.from || a.to - b.to);
	let out = "";
	let at = 0;
	for (const { from, to, put } of sorted) {
		if (from < at) return null;
		out += text.slice(at, from) + put;
		at = to;
	}
	return out + text.slice(at);
}

/** @type {WeakMap<Parsed, Map<boolean, Compound[] | null>>} */
const compoundMemo = new WeakMap();

/**
 * @typedef {{ from: number, to: number }} Span
 * @typedef {Span & { opener: string, body: boolean, coproc: boolean }} Compound
 */

const CLOSERS = new Map([
	["}", ["{"]],
	["fi", ["if"]],
	["done", ["while", "until", "for", "select"]],
	["esac", ["case"]],
]);

const OPENERS = new Set([...CLOSERS.values()].flat());

const HEADER_OPENERS = new Set(
	[...OPENERS].filter((w) => !COMMAND_OPENING_WORDS.includes(w)),
);

/** @param {string[]} words @param {number} at @param {SegmentPlace} place */
function isNamedCoprocOpener(words, at, { spans, subshellNext }) {
	const name = words[at - 1];
	if (name === undefined || name === "[[" || OPENERS.has(name)) return false;
	const word = words[at];
	if (word === undefined) return subshellNext;
	return (
		word === "[[" ||
		OPENERS.has(word) ||
		parseArithmeticCommand(word, spans) !== null
	);
}

/** @param {Parsed} parsed @param {number} segIdx */
const isSubshellNext = ({ segments, lifted }, segIdx) =>
	/[\w \t]$/.test(segmentAt(segments, segIdx)) &&
	segments[segIdx + 1] === SCOPE_OPEN &&
	!isLifted(lifted, segIdx + 1);

/** @param {Parsed} parsed @param {number} segIdx */
const isFunctionName = ({ segments }, segIdx) => {
	if (segments[segIdx + 3] !== SCOPE_CLOSE) return false;
	const { kind } = functionParens(segments, segIdx + 3);
	return EXTGLOB_STATES.every((extglobOn) =>
		isFunctionDefinition(kind, extglobOn),
	);
};

/** @param {Parsed} parsed @param {number} segIdx @returns {SegmentPlace} */
const buildSegmentPlace = (parsed, segIdx) => ({
	spans: parsed.spans,
	subshellNext: isSubshellNext(parsed, segIdx),
	caseWord: entryAt(caseWordMarks(parsed), segIdx, "case-word mark"),
	namesFunction: isFunctionName(parsed, segIdx),
});

/** @type {WeakMap<SegmentRead, boolean[]>} */
const caseWordMemo = new WeakMap();

/** @typedef {"open" | "close" | "pattern" | "none"} ScopeMark */

/** @type {ReadonlyMap<string, ScopeMark>} */
const SCOPE_EDGES = new Map([
	[SCOPE_OPEN, "open"],
	[SCOPE_CLOSE, "close"],
]);

/** @type {WeakMap<SegmentRead, ScopeMark[]>} */
const scopeMarkMemo = new WeakMap();

/** #6418 @param {SegmentRead} parsed @returns {ScopeMark[]} */
function scopeMarks(parsed) {
	const known = scopeMarkMemo.get(parsed);
	if (known) return known;
	const caseWords = caseWordMarks(parsed);
	const marks = parsed.segments.map((segment, i) => {
		const edge = SCOPE_EDGES.get(segment);
		if (edge === undefined) return "none";
		return entryAt(caseWords, i, "case-word mark") ? "pattern" : edge;
	});
	scopeMarkMemo.set(parsed, marks);
	return marks;
}

/** @param {SegmentRead} parsed @param {number} at */
const scopeMarkAt = (parsed, at) =>
	entryAt(scopeMarks(parsed), at, "scope mark");

/** @type {Readonly<Record<ScopeMark, number>>} */
const SCOPE_STEPS = { open: 1, close: -1, pattern: 0, none: 0 };

/** @param {ScopeMark} mark */
const scopeStep = (mark) => SCOPE_STEPS[mark];

/**
 * @typedef {object} CaseFrame
 * @property {number} depth
 * @property {"header" | "pattern" | "arm"} at
 * @property {boolean} subjectRead
 * @property {boolean} atListStart
 * @property {number} openGlobs
 */

/**
 * @typedef {object} CaseScan
 * @property {CaseFrame[]} cases
 * @property {number} depth
 * @property {boolean} commandNext
 * @property {boolean} extglobOn
 */

const SUBSTITUTION_SIGIL = /[$<>]$/;

const EXTGLOB_SIGIL_CLASS = `[${EXTGLOB_SIGILS}]`;

const GROUP_WORD_SIGIL = new RegExp(`[$<>=]|${EXTGLOB_SIGIL_CLASS}`);

const EXTGLOB_SIGIL = new RegExp(`${EXTGLOB_SIGIL_CLASS}$`);

const UNESCAPED_EXTGLOB_SIGIL = new RegExp(
	`(?:^|[^\\\\])(?:\\\\\\\\)*${EXTGLOB_SIGIL_CLASS}$`,
);

/** @param {SegmentRead} parsed @returns {boolean[]} */
function caseWordMarks(parsed) {
	const known = caseWordMemo.get(parsed);
	if (known) return known;
	const marks = caseWordReadings(parsed).reduce(markedInBoth);
	caseWordMemo.set(parsed, marks);
	return marks;
}

/** @type {WeakMap<SegmentRead, boolean[][]>} */
const caseReadingsMemo = new WeakMap();

/** @param {SegmentRead} parsed @returns {boolean[][]} */
function caseWordReadings(parsed) {
	const known = caseReadingsMemo.get(parsed);
	if (known) return known;
	const readings = extglobReadings(parsed).map((extglobOn) =>
		scanCaseWords(parsed, extglobOn),
	);
	caseReadingsMemo.set(parsed, readings);
	return readings;
}

/** @param {SegmentList} parsed @param {number} at */
const isMaybeCaseWord = (parsed, at) =>
	caseWordReadings(parsed).some((marks) =>
		entryAt(marks, at, "case-word mark"),
	);

/** @param {boolean[]} offMarks @param {boolean[]} onMarks */
function markedInBoth(offMarks, onMarks) {
	return offMarks.map(
		(caseWord, i) => caseWord && entryAt(onMarks, i, "case-word mark"),
	);
}

/** @param {SegmentRead} parsed @param {boolean} extglobOn */
function scanCaseWords(parsed, extglobOn) {
	/** @type {CaseScan} */
	const scan = {
		cases: [],
		depth: 0,
		commandNext: false,
		extglobOn,
	};
	return parsed.segments.map((segment, i) =>
		markCaseWord(scan, parsed, segment, i),
	);
}

/**
 * @param {CaseScan} scan @param {SegmentRead} parsed
 * @param {string} segment @param {number} i
 */
function markCaseWord(
	scan,
	{ segments, joins, substitutionOpens },
	segment,
	i,
) {
	const startsCommand = scan.commandNext;
	scan.commandNext = false;
	if (segment === SCOPE_OPEN)
		return patternOpen(scan, textBefore(segments, i), substitutionOpens.has(i));
	if (segment === SCOPE_CLOSE) {
		const { kind } = functionParens(segments, i);
		return patternClose(scan, isFunctionDefinition(kind, scan.extglobOn));
	}
	const join = joinAt(joins, i);
	const own = ownCase(scan);
	if (own?.at === "arm" && join === JOIN.ARM_END) {
		own.at = "pattern";
		own.atListStart = true;
	}
	if (own && own.at !== "arm") {
		const glued = join === JOIN.AFTER_CLOSE && /^\S/.test(segment);
		return stepCaseWords(scan, segment.trim().split(/\s+/), glued);
	}
	if (join !== JOIN.AFTER_CLOSE || startsCommand) caseCommand(scan, segment);
	return false;
}

/** @param {CaseScan} scan */
function ownCase({ cases, depth }) {
	const top = cases.at(-1);
	return top?.depth === depth ? top : undefined;
}

/** #7358 @param {CaseScan} scan @param {string} before @param {boolean} opensLift */
function patternOpen(scan, before, opensLift) {
	const own = ownCase(scan);
	if (own?.at !== "pattern" || opensLift || SUBSTITUTION_SIGIL.test(before)) {
		scan.depth++;
		return false;
	}
	if (EXTGLOB_SIGIL.test(before)) own.openGlobs++;
	own.atListStart = false;
	return true;
}

/** @param {CaseScan} scan @param {boolean} closesFunctionParens */
function patternClose(scan, closesFunctionParens) {
	const own = ownCase(scan);
	if (own?.at === "pattern") {
		if (own.openGlobs > 0) own.openGlobs--;
		else {
			own.at = "arm";
			scan.commandNext = true;
		}
		return true;
	}
	scan.depth = Math.max(0, scan.depth - 1);
	scan.commandNext = closesFunctionParens;
	while (scan.cases.some(({ depth }) => depth > scan.depth)) scan.cases.pop();
	return false;
}

/** @param {CaseScan} scan @param {string[]} words @param {boolean} gluedFirst */
function stepCaseWords(scan, words, gluedFirst) {
	const own = ownCase(scan);
	if (!own) return false;
	for (const [n, word] of words.entries()) {
		if (word === "") continue;
		if (own.at === "header") {
			const opens =
				own.subjectRead && word === "in" && !(gluedFirst && n === 0);
			if (opens) own.at = "pattern";
			own.atListStart = opens;
			own.subjectRead = true;
			continue;
		}
		if (own.atListStart && closerOf(word) === "esac") {
			scan.cases.pop();
			return false;
		}
		own.atListStart = false;
	}
	return true;
}

/** @param {CaseScan} scan @param {string} segment */
function caseCommand(scan, segment) {
	const { closes, opens, words } = compoundWords(segment);
	for (const closer of closes)
		if (closer === "esac" && ownCase(scan)) scan.cases.pop();
	if (opens.at(-1) !== "case") return;
	scan.cases.push({
		depth: scan.depth,
		at: "header",
		subjectRead: false,
		atListStart: false,
		openGlobs: 0,
	});
	stepCaseWords(scan, words.slice(1), false);
}

/** @param {string} word */
function closerOf(word) {
	const at = redirectStartIn(word);
	const head = at < 0 ? word : word.slice(0, at);
	return CLOSERS.has(head) ? head : undefined;
}

/** @param {string[]} words */
function leadingClosers(words) {
	/** @type {string[]} */
	const closes = [];
	let at = 0;
	for (let w = words[at]; w !== undefined; w = words[++at]) {
		const c = closerOf(w);
		if (!c) break;
		closes.push(c);
	}
	return { closes, at };
}

/** @param {string[]} words @param {number} at */
function loopHeaderOpens(words, at) {
	const end = at + 3;
	const [opener, , body] = words.slice(at, end);
	if (
		opener === undefined ||
		body === undefined ||
		!VARIABLE_LOOPS.includes(opener) ||
		!LOOP_BODIES.includes(body)
	)
		return null;
	return { opener, braceBody: body === "{", end };
}

/** @typedef {{ form: "keyword", name: string, opensBefore: number }} KeywordDefinition */
/** @typedef {Omit<KeywordDefinition, "name"> & { name: string | null }} KeywordHead */

/** @param {string[]} words @param {SegmentPlace} place */
function commandHead(words, place) {
	let { closes, at } = leadingClosers(words);
	/** @type {string[]} */
	const opens = [];
	/** @type {Set<number>} */
	const loopBraces = new Set();
	/** @type {KeywordHead[]} */
	const definitions = [];
	/** @type {Set<number>} */
	const coprocs = new Set();
	let keywordStripped = false;
	while (true) {
		at = skipReserved(words, at, place, { opens, coprocs });
		const loop = loopHeaderOpens(words, at);
		if (loop) {
			opens.push(loop.opener);
			if (loop.braceBody) loopBraces.add(opens.push("{") - 1);
			at = loop.end;
			continue;
		}
		if (words[at] !== "function") break;
		definitions.push({
			form: "keyword",
			name: words[at + 1] ?? null,
			opensBefore: opens.length,
		});
		if (words.length - at === 2) {
			keywordStripped = true;
			at++;
		}
		if (words.length - at <= 2) break;
		at += 2;
	}
	return {
		closes,
		opens,
		loopBraces,
		coprocs,
		definitions,
		keywordStripped,
		namesOnly: keywordStripped || place.namesFunction,
		at,
		words: words.slice(at),
	};
}

/** @param {string} segment */
function segmentHead(segment) {
	const words = segment.trim().split(/\s+/);
	return {
		...commandHead(words, UNPLACED_SEGMENT),
		firstWord: entryAt(words, 0, "segment word"),
	};
}

/** @param {string | undefined} head @param {boolean} pendingBody @returns {BodyAwaited} */
function awaitedNext(head, pendingBody) {
	if (head !== undefined && VARIABLE_LOOPS.includes(head)) return "loop";
	return pendingBody ? "body" : "none";
}

/** @param {string} segment */
function compoundWords(segment) {
	const { closes, opens, loopBraces, coprocs, firstWord, definitions, words } =
		segmentHead(segment);
	const [head] = words;
	if (head !== undefined && HEADER_OPENERS.has(head)) opens.push(head);
	const bodies = new Set(definitions.map((d) => d.opensBefore));
	const awaits = awaitedNext(head, bodies.has(opens.length));
	return {
		closes,
		opens,
		loopBraces,
		bodies,
		coprocs,
		coprocWrapsCommand: coprocs.has(opens.length),
		firstWord,
		awaits,
		words,
	};
}

/** @param {readonly Join[]} joins @param {number} at */
const joinAt = (joins, at) => entryAt(joins, at, "join");

/** @param {Parsed} parsed @param {number} segIdx */
const isPipeFed = (parsed, segIdx) =>
	joinAt(parsed.joins, segIdx) === JOIN.PIPE;

/** @param {readonly boolean[]} lifted @param {number} at */
const isLifted = (lifted, at) => entryAt(lifted, at, "lifted mark");

/**
 * @param {readonly Join[]} joins @param {number} at
 * @returns {Join | null}
 */
const joinWithin = (joins, at) =>
	at < 0 || at >= joins.length ? null : joinAt(joins, at);

/** @param {readonly boolean[]} lifted @param {number} at */
const isLiftedWithin = (lifted, at) =>
	at >= 0 && at < lifted.length && isLifted(lifted, at);

/**
 * @param {readonly string[]} words @param {string} who
 * @returns {{ head: string, rest: string[] }}
 */
function splitHead(words, who) {
	return {
		head: entryAt(words, 0, `${who} command word`),
		rest: words.slice(1),
	};
}

/** @param {string[]} segments @param {number} at */
const segmentAt = (segments, at) => entryAt(segments, at, "segment");

/** @param {string[]} segments @param {number} at */
const textBefore = (segments, at) =>
	at === 0 ? "" : segmentAt(segments, at - 1);

/** @param {string | undefined} word */
const isHeaderOpener = (word) => word !== undefined && HEADER_OPENERS.has(word);

/** @param {string[]} segments @param {number} at */
function isCommandBracket(segments, at) {
	const before = textBefore(segments, at);
	if (/[=]\s*$/.test(before)) return false;
	return !(before.trim() === "" && segments[at - 2] === SCOPE_OPEN);
}

/**
 * @param {string[]} segments @param {number} from @param {number} to
 * @param {boolean} extglobOn
 */
function isFunctionParens(segments, from, to, extglobOn) {
	return (
		to === from + 2 &&
		isFunctionDefinition(functionParens(segments, to).kind, extglobOn) &&
		functionParensName(segments, to) !== ""
	);
}

/** @param {string[]} segments @param {number} close */
function functionParensName(segments, close) {
	const { kind, name } = functionParens(segments, close);
	const defines = EXTGLOB_STATES.some((on) => isFunctionDefinition(kind, on));
	return defines && FUNCTION_NAME.test(name) ? name : "";
}

/** @param {FunctionParens} kind @param {boolean} extglobOn */
const isFunctionDefinition = (kind, extglobOn) =>
	kind === "function" || (kind === "extglob-dependent" && !extglobOn);

/** @type {WeakMap<SegmentRead, readonly boolean[]>} */
const extglobReadingsMemo = new WeakMap();

/** @param {SegmentRead} parsed @returns {readonly boolean[]} */
function extglobReadings(parsed) {
	const known = extglobReadingsMemo.get(parsed);
	if (known) return known;
	const { segments } = parsed;
	const dependent = segments.some(
		(segment, i) =>
			segment === SCOPE_CLOSE &&
			functionParens(segments, i).kind === "extglob-dependent",
	);
	const readings = dependent ? EXTGLOB_STATES : EXTGLOB_OFF_ONLY;
	extglobReadingsMemo.set(parsed, readings);
	return readings;
}

/** @param {Parsed} parsed */
const spansUnderEveryReading = (parsed) =>
	extglobReadings(parsed).flatMap(
		(extglobOn) => compoundSpans(parsed, extglobOn) ?? [],
	);

const EXTGLOB_OFF = false;

const EXTGLOB_STATES = Object.freeze([EXTGLOB_OFF, true]);

const EXTGLOB_OFF_ONLY = Object.freeze([EXTGLOB_OFF]);

/** @param {string} before */
function functionHead(before) {
	const { keywordStripped, words } = segmentHead(before);
	return { keywordStripped, name: words };
}

/** @typedef {"function" | "extglob-dependent" | "none"} FunctionParens */

/**
 * @param {string[]} segments @param {number} close
 * @returns {{ kind: FunctionParens, name: string }}
 */
function functionParens(segments, close) {
	const open = close - 2;
	const inside = segments[open + 1];
	if (
		segments[open] !== SCOPE_OPEN ||
		inside === undefined ||
		inside.trim() !== ""
	)
		return { kind: "none", name: "" };
	const before = textBefore(segments, open).trimEnd();
	if (SUBSTITUTION_SIGIL.test(before)) return { kind: "none", name: "" };
	const { keywordStripped, name: words } = functionHead(before);
	const [name, ...more] = words;
	if (name === undefined || more.length > 0 || name.includes("="))
		return { kind: "none", name: "" };
	if (keywordStripped || !UNESCAPED_EXTGLOB_SIGIL.test(name))
		return { kind: "function", name };
	return { kind: "extglob-dependent", name };
}

const FUNCTION_NAME = /^[^\s$=<>|&;`'"]+$/;

/** @typedef {KeywordDefinition | { form: "parens", name: string }} SegmentDefinition */

/** @type {WeakMap<Parsed, SegmentDefinition[][]>} */
const definitionsMemo = new WeakMap();

/** @param {Parsed} parsed @returns {SegmentDefinition[][]} */
function segmentDefinitions(parsed) {
	const known = definitionsMemo.get(parsed);
	if (known) return known;
	const { segments } = parsed;
	const all = segments.map((segment, i) => {
		const { definitions, keywordStripped } = segmentHead(segment);
		const parens =
			segments[i + 3] === SCOPE_CLOSE
				? functionParensName(segments, i + 3)
				: "";
		/** @type {SegmentDefinition[]} */
		const named = definitions.flatMap((d) =>
			d.name ? [{ ...d, name: d.name }] : [],
		);
		if (!parens) return named;
		const outer = keywordStripped ? named.slice(0, -1) : named;
		return [...outer, { form: /** @type {const} */ ("parens"), name: parens }];
	});
	definitionsMemo.set(parsed, all);
	return all;
}

/** @param {Parsed} parsed @param {number} segIdx */
function hasDefinitionAt(parsed, segIdx) {
	return (
		entryAt(segmentDefinitions(parsed), segIdx, "segment's definitions")
			.length > 0
	);
}

/**
 * @typedef {object} ShellDefinitions
 * @property {Map<number, string>} shellLevelDefs
 * @property {Map<string, string[]>} bodyDefs
 * @property {boolean[]} inBody
 * @property {Set<string>} bodyVisibleNames
 * @property {boolean[]} inLoopOrApartCompound
 * @property {number} firstShellRun
 * @property {boolean[]} possibleRuns
 * @property {Definition[]} definitions
 * @property {FoundSpan[]} bodies
 */

/** @typedef {{ name: string, at: number, end: number, opensBefore: number }} Definition */

/** @type {WeakMap<Parsed, ShellDefinitions>} */
const shellDefinitionsMemo = new WeakMap();

const LOOP_OPENERS = new Set(["for", "while", "until", "select"]);

/** @param {Parsed} parsed @returns {ShellDefinitions} */
function shellDefinitions(parsed) {
	const known = shellDefinitionsMemo.get(parsed);
	if (known) return known;
	/** @type {Definition[]} */
	const defs = segmentDefinitions(parsed).flatMap((definitions, at) =>
		definitions.map((definition) => ({
			name: definition.name,
			at,
			end: definitionEnd(parsed, at, definition),
			opensBefore:
				definition.form === "keyword"
					? definition.opensBefore
					: Number.POSITIVE_INFINITY,
		})),
	);
	const holdsFirst = parsed.segments.map((segment) =>
		holdsFirstBodyCommand(segment),
	);
	const inBody = parsed.segments.map(
		(_, i) =>
			entryAt(holdsFirst, i, "first-command mark") ||
			defs.some(({ at, end }) => at < i && i <= end),
	);
	const readings = extglobReadings(parsed);
	const endsUntrusted =
		readings.length > 1 || compoundSpans(parsed, EXTGLOB_OFF) === null;
	const loops = spansUnderEveryReading(parsed).filter(({ opener }) =>
		LOOP_OPENERS.has(opener),
	);
	const apartByReading = compoundsRunApartByReading(parsed);
	const { possibleRuns, shellRuns } = possibleRunsOf(parsed, defs, {
		inBody,
		holdsFirst,
	});
	/** @type {ShellDefinitions} */
	const out = {
		shellLevelDefs: new Map(),
		bodyDefs: new Map(),
		inBody,
		bodyVisibleNames: new Set(),
		inLoopOrApartCompound: parsed.segments.map(
			(_, i) =>
				endsUntrusted ||
				isHeldBy(loops, i, i) ||
				isHeldBy(apartByReading.flat(), i, i),
		),
		firstShellRun: firstShellRun(shellRuns, inBody),
		possibleRuns,
		definitions: defs,
		bodies: defs.map(({ at, end }) => ({
			from: at,
			to: end,
			last: endsUntrusted,
			body: true,
			coproc: false,
		})),
	};
	defs.forEach((def, k) => {
		if (!endsUntrusted && isSurelyRunApart(parsed, def.end)) return;
		out.bodyVisibleNames.add(def.name);
		if (apartByReading.every((spans) => isHeldBy(spans, def.at, def.end)))
			return;
		const owner = defs.slice(0, k).findLast(({ end }) => end >= def.at);
		if (!owner) out.shellLevelDefs.set(def.at, def.name);
		else if (!isInSubshell(parsed, owner, def)) {
			const names = out.bodyDefs.get(owner.name) ?? [];
			out.bodyDefs.set(owner.name, [...names, def.name]);
		}
	});
	shellDefinitionsMemo.set(parsed, out);
	return out;
}

/**
 * #7520
 * @param {Parsed} parsed @param {Definition} owner @param {Definition} def
 */
const isInCoproc = (parsed, owner, def) =>
	extglobReadings(parsed).every((extglobOn) =>
		(compoundSpans(parsed, extglobOn) ?? []).some(
			({ from, to, coproc }) =>
				coproc &&
				owner.at < from &&
				(from < def.at ||
					(from === def.at && isCoprocOpenedBefore(parsed, def))) &&
				def.end <= to &&
				to <= owner.end,
		),
	);

/** @param {Parsed} parsed @param {Definition} def */
const isCoprocOpenedBefore = ({ segments }, { at, opensBefore }) =>
	[...compoundWords(segmentAt(segments, at)).coprocs].some(
		(n) => n < opensBefore,
	);

/** @type {WeakMap<Parsed, Compound[][]>} */
const runApartMemo = new WeakMap();

/** @param {Parsed} parsed @returns {Compound[][]} */
function compoundsRunApartByReading(parsed) {
	const known = runApartMemo.get(parsed);
	if (known) return known;
	const apart = extglobReadings(parsed).map((extglobOn) =>
		(compoundSpans(parsed, extglobOn) ?? []).filter(({ to }) =>
			isRunApartUnder(parsed, extendEnd(parsed, to, extglobOn), extglobOn),
		),
	);
	runApartMemo.set(parsed, apart);
	return apart;
}

/** @param {Compound[]} spans @param {number} from @param {number} to */
const isHeldBy = (spans, from, to) =>
	spans.some((span) => span.from <= from && to <= span.to);

/** @param {Definition[]} defs */
const topLevelNames = (defs) =>
	new Set(
		defs
			.filter((def, k) => !defs.slice(0, k).some((o) => def.at <= o.end))
			.map(({ name }) => name),
	);

/**
 * #7254
 * @param {string} segment
 */
function holdsFirstBodyCommand(segment) {
	const { definitions, keywordStripped, words } = segmentHead(segment);
	return !keywordStripped && definitions.length > 0 && words.length > 0;
}

/**
 * #6499 #7488
 * @param {Parsed} parsed @param {Definition[]} defs
 * @param {{ inBody: boolean[], holdsFirst: boolean[] }} marks
 * @returns {{ possibleRuns: boolean[], shellRuns: boolean[] }}
 */
function possibleRunsOf(parsed, defs, { inBody, holdsFirst }) {
	if (defs.length === 0) return { possibleRuns: [], shellRuns: [] };
	const allNames = new Set(defs.map(({ name }) => name));
	let names = topLevelNames(defs);
	let armed = false;
	/** @param {SegmentReach} reach */
	const runs = (reach) =>
		reach === "call" || reach === "arms" || (armed && reach === "plain");
	const reaches = parsed.segments.map((segment, i) => {
		if (
			hasDefinitionAt(parsed, i) &&
			!entryAt(holdsFirst, i, "first-command mark")
		)
			return { run: false, shellRun: false };
		const reach = segmentReach(parsed, segment, i, names);
		const shellRun = runs(reach);
		armed ||= reach === "arms";
		if (shellRun && !entryAt(inBody, i, "body mark")) names = allNames;
		const run = shellRun || runs(ownListReach(parsed, segment, i, names));
		return { run, shellRun };
	});
	return {
		possibleRuns: reaches.map(({ run }) => run),
		shellRuns: reaches.map(({ shellRun }) => shellRun),
	};
}

/** @param {boolean[]} shellRuns @param {boolean[]} inBody */
function firstShellRun(shellRuns, inBody) {
	const at = shellRuns.findIndex(
		(run, i) => run && !entryAt(inBody, i, "body mark"),
	);
	return at < 0 ? Number.POSITIVE_INFINITY : at;
}

/** @typedef {"none" | "plain" | "call" | "arms"} SegmentReach */

const TEST_BRACKETS = new Set(["[", "[[", "]", "]]"]);

/** @param {string[]} spans @returns {(word: string) => string | null} */
const unglobbedText = (spans) => (word) =>
	isGlobPattern(word) && !TEST_BRACKETS.has(word)
		? null
		: knownText(word, spans);

/**
 * @param {Parsed} parsed
 * @param {string} segment
 * @param {number} i
 * @param {ReadonlySet<string>} names
 * @returns {SegmentReach}
 */
function segmentReach(parsed, segment, i, names) {
	if (isMarkSegment(segment)) return "none";
	const { opens } = compoundWords(segment);
	if (opens.some((o) => LOOP_OPENERS.has(o))) return "call";
	if (isSurelyRunApart(parsed, i)) return "none";
	return commandReach(parsed, segment, i, { opens, names });
}

/**
 * #7488
 * @param {Parsed} parsed
 * @param {string} segment
 * @param {number} i
 * @param {ReadonlySet<string>} names
 * @returns {SegmentReach}
 */
function ownListReach(parsed, segment, i, names) {
	if (
		isMarkSegment(segment) ||
		isSurelyApart(parsed, i) ||
		!isSurelyRunApart(parsed, i)
	)
		return "none";
	const { opens } = compoundWords(segment);
	return commandReach(parsed, segment, i, { opens, names });
}

/**
 * @param {Parsed} parsed
 * @param {string} segment
 * @param {number} i
 * @param {{ opens: string[], names: ReadonlySet<string> }} read
 * @returns {SegmentReach}
 */
function commandReach(parsed, segment, i, { opens, names }) {
	const place = buildSegmentPlace(parsed, i);
	const cw = commandWords(segment, { place });
	const command = literalCommand(cw, parsed.spans);
	if (isArmingLaterCommands(parsed, segment, i, { opens, cw, command }))
		return "arms";
	if (!cw.ran) return "none";
	return isDefinedCall(command, names) ? "call" : "plain";
}

const FUNSUB_OPEN = /\$\{[\s|]/;

/** @param {string} text */
const maskEscapes = (text) => text.replace(/\\[\\$]/g, "\0");

/** @param {string} text */
const hasLiveFunsubOpener = (text) => FUNSUB_OPEN.test(maskEscapes(text));

/** @param {Parsed} parsed @param {string} segment @param {number} i */
const hasFunsub = (parsed, segment, i) =>
	hasLiveFunsubOpener(segment) ||
	expandingBodies(parsed, i).some(hasLiveFunsubOpener) ||
	spanIndices(segment).some((idx) => {
		const span = entryAt(parsed.spans, idx, `span segment ${i} names`);
		return !span.startsWith("'") && hasLiveFunsubOpener(span);
	});

/** @param {Parsed} parsed @param {number} end @param {boolean} extglobOn */
const isRunApartUnder = (parsed, end, extglobOn) =>
	isSurelyApart(parsed, end) || isListBackgroundedUnder(parsed, end, extglobOn);

/** @param {Parsed} parsed @param {number} end */
const isSurelyRunApart = (parsed, end) =>
	extglobReadings(parsed).every((extglobOn) =>
		isRunApartUnder(parsed, end, extglobOn),
	);

const COMMAND_START = new RegExp(
	`(?:^|(?:^|\\s)(?:${buildCommandOpenerAlternation([])}|${NAMED_COPROC_SOURCE}))$`,
);

/** @param {string} before */
const isSubshellOpen = (before) =>
	SUBSTITUTION_SIGIL.test(before) || COMMAND_START.test(before.trimEnd());

/**
 * @param {Parsed} parsed
 * @param {Definition} owner
 * @param {Definition} def
 */
function isInSubshell(parsed, owner, def) {
	const { segments } = parsed;
	const { at } = def;
	return (
		isInCoproc(parsed, owner, def) ||
		scopeMarks(parsed).some((mark, i) => {
			if (i <= owner.at || i >= at || mark !== "open") return false;
			if (
				!parsed.substitutionOpens.has(i) &&
				!isSubshellOpen(textBefore(segments, i))
			)
				return false;
			const close = closingBracket(parsed, i);
			return close >= at && close <= owner.end;
		})
	);
}

/**
 * @param {ReadonlySet<string>} functions
 * @param {Parsed} parsed
 * @param {number} segIdx
 * @param {string} head
 */
function isShadowed(functions, parsed, segIdx, head) {
	const { inBody, bodyVisibleNames, inLoopOrApartCompound } =
		shellDefinitions(parsed);
	return (
		functions.has(head) ||
		((entryAt(inBody, segIdx, "body mark") ||
			entryAt(inLoopOrApartCompound, segIdx, "loop or apart mark")) &&
			bodyVisibleNames.has(head))
	);
}

/**
 * @param {ReadonlySet<string>} functions
 * @param {Parsed} parsed
 * @param {number} segIdx
 * @returns {ReadonlySet<string>}
 */
function withDefinitions(functions, parsed, segIdx) {
	const defs = shellDefinitions(parsed);
	const own = defs.shellLevelDefs.get(segIdx);
	const defined = own ? new Set([...functions, own]) : functions;
	const reached =
		segIdx >= defs.firstShellRun && !entryAt(defs.inBody, segIdx, "body mark")
			? withBodyDefinitions(defs.bodyDefs, defined)
			: defined;
	return reached.size > functions.size ? reached : functions;
}

/**
 * @typedef {{ words: string[], texts: (string | null)[], at: number,
 *   spans: string[] }} ReadCommand
 */

/** @param {ReadCommand} command @param {ReadonlySet<string>} names */
function isDefinedCall({ texts, at }, names) {
	return (
		texts[at] !== undefined &&
		texts.slice(0, at + 1).some((word) => word !== null && names.has(word))
	);
}

/**
 * @param {Parsed} parsed @param {string} segment @param {number} i
 * @param {{ opens: string[], cw: CommandWords, command: ReadCommand }} read
 */
function isArmingLaterCommands(parsed, segment, i, { opens, cw, command }) {
	const { spans } = parsed;
	const written = cw.words.map((word) => asWritten(word, spans));
	return (
		hasFunsub(parsed, segment, i) ||
		(!opens.includes("case") && written.some(hasLiveFunsubOpener)) ||
		isAliasTableMaybeWritten(cw, command) ||
		isEvaluatingSegment(
			parsed,
			{ segment, at: i, head: command.texts[command.at] },
			() => false,
		) ||
		isUnshownCodeRunner(command.texts, command.at) ||
		isHiddenNameMaybeWritten(command) ||
		isHiddenNameTest(command) ||
		isAssignEvaluationMaybeOn(command)
	);
}

/** @param {Parsed} parsed @param {number} i */
function arrayLiteral(parsed, i) {
	const { segments } = parsed;
	if (
		segments[i + 1] !== SCOPE_OPEN ||
		!isArrayAssignEnd(segmentAt(segments, i))
	)
		return "";
	const close = closingBracket(parsed, i + 1);
	return `(${segments.slice(i + 2, close).join(" ")})`;
}

/** @param {string} span */
const evaluatedSpan = (span) =>
	span.startsWith("'") || span.startsWith("$'") ? "''" : span;

/** @typedef {(name: string) => boolean} IsNumberName */

const KNOWN_NUMBER = /^(?:[+-]?\d+)?$/;

/** @param {string | null} value */
const isKnownNumber = (value) => value !== null && KNOWN_NUMBER.test(value);

const NAME_EVALUATIONS = [/\$\{![A-Za-z_0-9]+(?![\w[*@])/, /\$\{[\s\S]*?@P\}/];

const EXPANSION_REGIONS = [
	/\$\{\w+\[([^\]]*)/g,
	/\$\{[\w@*]+:(?![-=+?])([^}]*)/g,
	/\$\{\w+\[[@*]\]:(?![-=+?])([^}]*)/g,
];

const ASSIGNMENT_REGIONS = [
	/(?:^|[\s(])\[([^\]]*)\]\+?=/g,
	/(?:^|\s)\w+\[([^\]]*)\]\+?=/g,
];

const EXPANSION_OPENERS = [
	{ open: "$((", nests: "(", close: ")" },
	EXPANSION_PAIRS.B,
];

const ARITHMETIC_COMMAND = { open: "((", nests: "(", close: ")" };

const TEST_HEADS = new Set(["[[", "[", "test"]);

const CONDITIONAL_HEAD = "[[";

const ARITHMETIC_OPERATORS = new Set([
	"-eq",
	"-ne",
	"-lt",
	"-le",
	"-gt",
	"-ge",
]);

const ARITHMETIC_TOKEN =
	/\d\w*(?:#[\w@]+)?|\$(?:[#?$!]|\{[#?$!]\}|\{#\w+(?:\[[@*]\])?\})|\$\{(\w+)\}|\$(\w+)|([A-Za-z_]\w*)|[$`]/g;

/** @param {string} text @param {IsNumberName} isNumberName */
function isInertArithmetic(text, isNumberName) {
	for (const [token, inBraces, bare, name] of text.matchAll(ARITHMETIC_TOKEN)) {
		const read = inBraces ?? bare ?? name;
		if (read === undefined ? /^[$`]$/.test(token) : !isNumberName(read))
			return false;
	}
	return true;
}

/**
 * @param {string} text @param {RegExp[]} regions @param {IsNumberName} isNumberName
 */
const hasEvaluatingRegion = (text, regions, isNumberName) =>
	regions.some((re) =>
		[...text.matchAll(re)].some(
			(m) => !isInertArithmetic(requiredGroup(m, 1, re), isNumberName),
		),
	);

/** @param {string} text @param {IsNumberName} isNumberName */
function isEvaluatingExpansion(text, isNumberName) {
	const unescaped = maskEscapes(text);
	return (
		NAME_EVALUATIONS.some((re) => re.test(unescaped)) ||
		hasEvaluatingRegion(unescaped, EXPANSION_REGIONS, isNumberName) ||
		EXPANSION_OPENERS.some((opener) =>
			hasEvaluatingArithmetic(unescaped, opener, isNumberName),
		)
	);
}

/**
 * @param {string} text @param {string | null | undefined} head
 * @param {IsNumberName} isNumberName
 */
function isEvaluatingValue(text, head, isNumberName) {
	if (isEvaluatingExpansion(text, isNumberName)) return true;
	if (hasEvaluatingRegion(text, ASSIGNMENT_REGIONS, isNumberName)) return true;
	if (hasEvaluatingArithmetic(text, ARITHMETIC_COMMAND, isNumberName))
		return true;
	if (head !== CONDITIONAL_HEAD && !text.includes("]]")) return false;
	const words = text.trim().split(/\s+/);
	return words.some(
		(word, k) =>
			ARITHMETIC_OPERATORS.has(word) &&
			[words[k - 1], words[k + 1]].some(
				(operand) =>
					operand === undefined ||
					operand.includes("'") ||
					!isInertArithmetic(operand, isNumberName),
			),
	);
}

/**
 * @param {Parsed} parsed
 * @param {{ segment: string, at: number, head: string | null | undefined }} read
 * @param {IsNumberName} isNumberName
 */
function isEvaluatingSegment(parsed, { segment, at, head }, isNumberName) {
	const heldSubstitutionSpans = new Set(
		parsed.chains.get(at)?.substitutionSpans,
	);
	const spans = parsed.spans.map((span, idx) =>
		heldSubstitutionSpans.has(idx) ? EMPTY_SUBSTITUTION : evaluatedSpan(span),
	);
	return (
		isEvaluatingValue(
			asWritten(segment + arrayLiteral(parsed, at), spans),
			head,
			isNumberName,
		) ||
		expandingBodies(parsed, at).some((body) =>
			isEvaluatingExpansion(body, isNumberName),
		)
	);
}

/** @param {ReadCommand} command @param {IsNumberName} isNumberName */
function isEvaluatingLet({ texts, at }, isNumberName) {
	const head = texts[at];
	const args = texts.slice(at + 1);
	const evaluates = (/** @type {string | null} */ arg) =>
		arg === null || !isInertArithmetic(arg, isNumberName);
	return (
		head === "let" &&
		args.some((arg) =>
			evaluates(arg?.replace(/^[A-Za-z_]\w*=(?!=)/, "") ?? null),
		)
	);
}

const ANY_NAME = "*";

/** @param {string | null | undefined} text */
const isOptionWord = (text) => text != null && /^[-+]/.test(text);

/** @param {ReadCommand} command */
const isAttributeSetter = ({ texts, at }) => {
	const word = texts[at];
	return word != null && ATTRIBUTE_SETTERS.has(word);
};

/** @param {ReadCommand} command @returns {string[]} */
function integerNames({ texts, at }) {
	const args = texts.slice(at + 1);
	if (!isIntegerDeclaration(texts[at], args)) return [];
	return args.flatMap((arg) => {
		if (arg === null) return [ANY_NAME];
		return isOptionWord(arg) ? [] : [beforeFirst(beforeFirst(arg, "="), "[")];
	});
}

/** @typedef {{ name: string | null, value: string | null }} WrittenAssignment */

/** @param {string} written @returns {WrittenAssignment[]} */
function assignmentsIn(written) {
	const at = parseAssignment(written);
	if (at !== null)
		return [
			{
				name: written.slice(0, at.nameEnd),
				value: written.slice(at.valueStart),
			},
		];
	return isName(written) ? [] : [{ name: null, value: null }];
}

const DEFAULT_ASSIGNMENT = /\$\{(\w+)(?:\[[^\]]*\])?:?=([^}]*)/g;

/** @typedef {{ head: number, cw: CommandWords, command: ReadCommand }} AssigningCommand */

/** @param {Parsed} parsed @param {AssigningCommand} at @returns {WrittenAssignment[]} */
const writtenAssignments = (parsed, at) => [
	...wordAssignments(parsed, at),
	...defaultAssignments(parsed, at),
	...loopAssignments(parsed, at),
	...arrayLiteralAssignments(parsed, at),
];

/** @param {Parsed} parsed @param {AssigningCommand} at @returns {WrittenAssignment[]} */
function wordAssignments({ spans }, { cw, command }) {
	const { words, texts, at } = command;
	const declared = isAttributeSetter(command)
		? words.slice(at + 1).filter((_, k) => !isOptionWord(texts[at + 1 + k]))
		: [];
	return [...cw.words.slice(cw.assignStart, cw.assignEnd), ...declared]
		.map((w) => asWritten(w, spans))
		.flatMap(assignmentsIn);
}

/** @param {Parsed} parsed @param {AssigningCommand} at @returns {WrittenAssignment[]} */
const defaultAssignments = ({ spans }, { cw }) =>
	cw.words.flatMap((w) =>
		[...asWritten(w, spans).matchAll(DEFAULT_ASSIGNMENT)].map(
			([, name, value]) => ({ name: name ?? null, value: value ?? null }),
		),
	);

/** @param {Parsed} parsed @param {AssigningCommand} at @returns {WrittenAssignment[]} */
function loopAssignments({ spans }, { cw }) {
	const loop = loopAt(cw, spans);
	if (loop === null) return [];
	const written = cw.words.map((w) => asWritten(w, spans));
	const list = written.indexOf("in", cw.assignStart + 2);
	return [
		{
			name: loop.name,
			value: list < 0 ? null : written.slice(list + 1).join(" "),
		},
	];
}

/** @param {Parsed} parsed @param {AssigningCommand} at @returns {WrittenAssignment[]} */
function arrayLiteralAssignments(parsed, { head, cw }) {
	const elements = arrayLiteral(parsed, head);
	const last = cw.words.at(-1);
	if (elements === "" || last === undefined) return [];
	const [target] = assignmentsIn(asWritten(last, parsed.spans));
	return [
		{
			name: target?.name ?? null,
			value: asWritten(elements, parsed.spans),
		},
	];
}

/**
 * @param {CommandWords} cw @param {string[]} spans
 * @returns {{ name: string | null } | null}
 */
function loopAt({ ran, words, assignStart }, spans) {
	const opener = words[assignStart];
	if (ran || opener === undefined) return null;
	const head = knownText(opener, spans);
	return head !== null && LOOP_NAMERS.has(head)
		? { name: loopName(words[assignStart + 1], spans) }
		: null;
}

/**
 * #6736
 * @param {Parsed} parsed
 * @param {AssigningCommand} at
 * @param {{ integers: readonly string[], isNumberName: IsNumberName }} reading
 */
function isIntegerArithmeticWrite(parsed, at, { integers, isNumberName }) {
	if (integers.length === 0) return false;
	const isIntegerName = (/** @type {string | null | undefined} */ name) =>
		isUnknownName(name) ||
		integers.includes(name) ||
		integers.includes(ANY_NAME);
	return (
		writtenAssignments(parsed, at).some(
			({ name, value }) =>
				isIntegerName(name) &&
				(value === null || !isInertArithmetic(value, isNumberName)),
		) ||
		(!isAttributeSetter(at.command) &&
			isNameMaybeWritten(at.command, isIntegerName))
	);
}

/** @typedef {import("./shell-words.js").MatchedPair} ArithmeticOpener */

/**
 * @param {string} text @param {ArithmeticOpener} opener
 * @param {IsNumberName} isNumberName
 */
function hasEvaluatingArithmetic(text, opener, isNumberName) {
	const { open } = opener;
	for (let at = text.indexOf(open); at >= 0; at = text.indexOf(open, at + 1)) {
		const opensWord = open !== "((" || /^$|[\s(]$/.test(text.slice(at - 1, at));
		if (
			opensWord &&
			!isInertArithmetic(
				bodyBeforeClose(text, at + open.length, opener),
				isNumberName,
			)
		)
			return true;
	}
	return false;
}

/** @param {string} text @param {number} from @param {ArithmeticOpener} opener */
function bodyBeforeClose(text, from, { nests, close }) {
	let depth = 1;
	for (let k = from; k < text.length; k++) {
		const c = text.charAt(k);
		if (nests.includes(c)) depth++;
		else if (c === close && --depth === 0) return text.slice(from, k);
	}
	return text.slice(from);
}

/** @param {ReadCommand} command */
function isHiddenNameTest({ texts, at }) {
	const head = texts[at];
	if (typeof head !== "string" || !TEST_HEADS.has(head)) return false;
	return texts.some((text, k) => text === "-v" && isHiddenName(texts[k + 1]));
}

/** @param {string | null | undefined} name */
const isHiddenName = (name) =>
	name === null || name === undefined || /\[[^\]]*[^\]\d]/.test(name);

/** @param {(string | null)[]} texts @param {number} at */
function isUnshownCodeRunner(texts, at) {
	const head = texts[at];
	if (head === undefined) return false;
	if (head === "trap") {
		const args = texts.slice(at + 1);
		return !(args.every((arg) => arg !== null) && isExitOnlyTrap(args));
	}
	return head === null || CODE_RUNNERS.has(head);
}

const NAME_DECLARERS = new Set(["declare", "typeset", "local"]);

const ATTRIBUTE_SETTERS = new Set([...NAME_DECLARERS, "export", "readonly"]);

const READ_VALUED_OPTIONS = "adinNptu";

/** @param {ReadCommand} command */
const isHiddenNameMaybeWritten = (command) =>
	isHiddenNameUnset(command) || isNameMaybeWritten(command, isHiddenName);

/** @param {string | null | undefined} name */
const isUnknownName = (name) => name === null || name === undefined;

/** @param {ReadCommand} command */
function isHiddenNameUnset({ texts, at }) {
	const args = texts.slice(at + 1);
	return texts[at] === "unset" && unsetOperands(args).some(isHiddenName);
}

/**
 * @param {ReadCommand} command
 * @param {(name: string | null | undefined) => boolean} isTarget
 */
function isNameMaybeWritten(command, isTarget) {
	const { texts, at } = command;
	const head = texts[at];
	const args = () => texts.slice(at + 1);
	const optionNames = (/** @type {string} */ letter) => {
		const name = lastOptionValue(command, letter);
		return name !== undefined && isTarget(name);
	};
	if (head === "printf") return optionNames("v");
	if (head === "wait") return optionNames("p");
	if (head === "read") {
		return readNames(args()).some(isTarget);
	}
	if (head === "getopts")
		return texts.length > at + 2 && isTarget(texts[at + 2]);
	if (head === "mapfile" || head === "readarray")
		return mapfileNames(args()).some(isTarget);
	return isNameDeclaration(command, isTarget);
}

const MAPFILE_VALUED_OPTIONS = "dnOsuCc";

/** @param {(string | null)[]} args */
const mapfileNames = (args) =>
	builtinNames(args, MAPFILE_VALUED_OPTIONS, ({ operands }) => [
		operands[0] ?? "MAPFILE",
	]);

/** @typedef {{ harvested: string[], unmodelled: (string | null)[] }} WrittenNames */

/**
 * #6734
 * @param {CommandWords} cw
 * @param {ReadCommand} command
 * @returns {WrittenNames}
 */
function writtenNames(cw, command) {
	if (cw.ran) return commandWrites(command, cw.headExpanded === true);
	const { words, assignStart, assignEnd } = cw;
	const out = assignmentWrites(
		words.slice(assignStart, assignEnd),
		command.spans,
	);
	const loop = loopAt(cw, command.spans);
	if (loop !== null) out.unmodelled.push(loop.name);
	return out;
}

/** @param {string[]} words @param {string[]} spans @returns {WrittenNames} */
function assignmentWrites(words, spans) {
	/** @type {WrittenNames} */
	const out = { harvested: [], unmodelled: [] };
	for (const w of words) {
		const at = parseAssignment(w);
		if (at === null) continue;
		const name = w.slice(0, at.nameEnd);
		if (ASSIGNMENT.test(w) || parseArrayAssignment(w, spans))
			out.harvested.push(name);
		else out.unmodelled.push(name);
	}
	return out;
}

const LOOP_NAMERS = new Set(["for", "select"]);

/** @param {string | undefined} word @param {string[]} spans */
function loopName(word, spans) {
	if (word === undefined) return null;
	const name = knownText(word, spans);
	return name !== null && isName(name) ? name : null;
}

/**
 * @param {ReadCommand} command @param {boolean} headExpanded
 * @returns {WrittenNames}
 */
function commandWrites(command, headExpanded) {
	const { texts, at } = command;
	const head = texts[at];
	const args = () => texts.slice(at + 1);
	if (head === "let")
		return { harvested: [], unmodelled: namesOrUnknown(args(), bareNames) };
	if (head === "unset") {
		const given = args();
		return {
			harvested: [],
			unmodelled: unsetNames(given),
		};
	}
	if (isAttributeSetter(command)) {
		const declArgs = declarationArgs(command, headExpanded);
		if (isPlainDeclaration(head, declArgs)) return declaredWrites(declArgs);
	}
	if (typeof head === "string" && SOURCERS.has(head))
		return { harvested: [], unmodelled: [null] };
	/** @type {(string | null)[]} */
	const unmodelled = [];
	const collect = (/** @type {string | null | undefined} */ name) => {
		unmodelled.push(name ?? null);
		return false;
	};
	if (isNameMaybeWritten(command, collect)) unmodelled.push(null);
	return { harvested: [], unmodelled };
}

/**
 * #6842
 * @param {string | undefined} typed @param {string | null | undefined} head
 */
const isBareDeclarer = (typed, head) =>
	typeof head === "string" && typed === head && ATTRIBUTE_SETTERS.has(head);

/**
 * #6842
 * @param {ReadCommand} command @param {boolean} headExpanded
 * @returns {(string | null)[]}
 */
function declarationArgs({ words, texts, at }, headExpanded) {
	const args = texts.slice(at + 1);
	if (headExpanded || at !== 0 || !isBareDeclarer(words[0], texts[0]))
		return args;
	return args.map((text, k) => {
		const word = entryAt(words, k + 1, "declaration word");
		const assign = text === null ? parseAssignment(word) : null;
		return assign === null ? text : word.slice(0, assign.valueStart);
	});
}

/**
 * @param {(string | null)[]} args @param {(arg: string) => string[]} names
 * @returns {(string | null)[]}
 */
const namesOrUnknown = (args, names) =>
	args.flatMap((arg) => (arg === null ? [null] : names(arg)));

/** @param {string} text */
const bareNames = (text) => text.match(BARE_NAME_RE) ?? [];

/** @param {(string | null)[]} args */
const unsetOperands = (args) =>
	builtinNames(args, "", ({ operands, letters }) =>
		letters.includes("f") ? [] : operands,
	);

/** @param {(string | null)[]} args */
const unsetNames = (args) =>
	namesOrUnknown(unsetOperands(args), (arg) => [beforeFirst(arg, "[")]);

/** @param {string[]} args @returns {WrittenNames} */
function declaredWrites(args) {
	/** @type {WrittenNames} */
	const out = { harvested: [], unmodelled: [] };
	for (const arg of args) {
		if (/^[-+]/.test(arg)) continue;
		if (isName(arg) || ASSIGNMENT.test(arg))
			out.harvested.push(beforeFirst(arg, "="));
		else out.unmodelled.push(beforeFirst(beforeFirst(arg, "+="), "["));
	}
	return out;
}

/**
 * #6734
 * @param {string | null | undefined} head @param {(string | null)[]} args
 * @returns {args is string[]}
 */
function isPlainDeclaration(head, args) {
	if (typeof head !== "string" || !ATTRIBUTE_SETTERS.has(head)) return false;
	const neutral = head === "export" ? /^-[fnp]*$/ : /^[-+][xrgtfFpa]*$/;
	return args.every(
		(arg) =>
			arg !== null && (arg === "--" || !/^[-+]/.test(arg) || neutral.test(arg)),
	);
}

/**
 * @param {ReadCommand} command
 * @param {(name: string | null | undefined) => boolean} isTarget
 */
function isNameDeclaration({ words, texts, at, spans }, isTarget) {
	const head = texts[at];
	if (typeof head !== "string" || !ATTRIBUTE_SETTERS.has(head)) return false;
	const args = texts.slice(at + 1);
	return words.slice(at + 1).some((word, k) => {
		const arg = entryAt(args, k, "word text");
		const name =
			arg === null
				? knownText(beforeFirst(word, "="), spans)
				: beforeFirst(arg, "=");
		return (
			isTarget(name) ||
			(NAME_DECLARERS.has(head) && arg !== null && /^-[^-]*n/.test(arg))
		);
	});
}

/**
 * @param {ReadCommand} command @param {string} letter
 * @returns {string | null | undefined}
 */
function lastOptionValue(command, letter) {
	const args = command.texts.slice(command.at + 1);
	/** @type {string | null | undefined} */
	let value;
	for (let k = 0; k < args.length; k++) {
		const given = optionWord(command, k);
		if (given === undefined) break;
		if (given === null) return null;
		const flag = given.indexOf(letter, 1);
		if (flag < 0) continue;
		value = given.slice(flag + 1) || (args[++k] ?? null);
	}
	return value;
}

/** @param {string} text */
const isOptionLead = (text) => /^-(?!-)/.test(text);

/**
 * @param {ReadCommand} command @param {number} k
 * @returns {string | null | undefined}
 */
function optionWord({ words, texts, at, spans }, k) {
	const arg = entryAt(texts, at + 1 + k, "word text");
	if (arg === null) {
		const head = literal(entryAt(words, at + 1 + k, "word"), spans).head ?? "";
		return head === "" || isOptionLead(head) ? null : undefined;
	}
	return arg !== "-" && isOptionLead(arg) ? arg : undefined;
}

/** @param {(string | null)[]} args */
const readNames = (args) =>
	builtinNames(args, READ_VALUED_OPTIONS, ({ values, operands }) => {
		const names = [
			...values.filter(([letter]) => letter === "a").map(([, v]) => v),
			...operands,
		];
		return names.length > 0 ? names : ["REPLY"];
	});

/**
 * @param {(string | null)[]} args
 * @param {string} valuedLetters
 * @param {(options: { values: [string, string | null][], operands: (string | null)[], letters: string }) => (string | null)[]} written
 * @returns {(string | null)[]}
 */
function builtinNames(args, valuedLetters, written) {
	/** @type {[string, string | null][]} */
	const values = [];
	let letters = "";
	for (let k = 0; k < args.length; k++) {
		const arg = entryAt(args, k, "builtin argument");
		if (arg === null) return [null];
		if (arg === "--")
			return written({ values, operands: args.slice(k + 1), letters });
		// #6964
		if (arg.startsWith("--")) return [];
		if (arg === "-" || !isOptionLead(arg))
			return written({ values, operands: args.slice(k), letters });
		const { letters: own, valued } = parseOptionWord(arg, valuedLetters);
		letters += own;
		if (valued !== null)
			values.push([valued.letter, valued.attached || (args[++k] ?? null)]);
	}
	return written({ values, operands: [], letters });
}

/** @param {string} arg @param {string} valuedLetters */
function parseOptionWord(arg, valuedLetters) {
	const at = [...arg.slice(1)].findIndex((c) => valuedLetters.includes(c));
	if (at < 0) return { letters: arg.slice(1), valued: null };
	return {
		letters: arg.slice(1, at + 2),
		valued: { letter: arg.charAt(at + 1), attached: arg.slice(at + 2) },
	};
}

/** @param {ReadCommand} command */
function isAssignEvaluationMaybeOn({ texts, at }) {
	const head = texts[at];
	const args = texts.slice(at + 1);
	if (head === "let") return true;
	if (head === "set") return isXtraceMaybeSet(optionWords(args));
	if (head === "shopt")
		return (
			args.includes(null) ||
			(args.some((arg) => arg !== null && /^-[a-z]*o/.test(arg)) &&
				args.includes("xtrace"))
		);
	return isIntegerDeclaration(head, args);
}

/** @param {string | null | undefined} head @param {(string | null)[]} args */
const isIntegerDeclaration = (head, args) =>
	typeof head === "string" &&
	NAME_DECLARERS.has(head) &&
	args.some((arg) => arg === null || /^-[^-]*i/.test(arg));

/** @param {(string | null)[]} args */
function optionWords(args) {
	const end = args.findIndex(
		(arg, k) =>
			arg === "--" ||
			(arg !== null && !/^[-+]/.test(arg) && !isOptionNameFlag(args[k - 1])),
	);
	return end < 0 ? args : args.slice(0, end);
}

/** @param {string | null | undefined} arg */
const isOptionNameFlag = (arg) =>
	typeof arg === "string" && /^[-+][A-Za-z]*o$/.test(arg);

/**
 * #6978
 * @param {boolean} on @param {ReadCommand} command
 * @param {{ sure: boolean, functions: ReadonlySet<string> }} at
 */
function allexportAfter(on, { texts, at }, { sure, functions }) {
	const head = texts[at];
	const args = texts.slice(at + 1);
	if (isUnshownCodeRunner(texts, at) || (head && functions.has(head)))
		return false;
	const read = head ? ALLEXPORT_PARSERS.get(head) : undefined;
	const after = read ? read(args) : null;
	if (after === null) return on;
	return sure ? after : on && after;
}

/** @type {Map<string, (args: (string | null)[]) => boolean | null>} */
const ALLEXPORT_PARSERS = new Map([
	["set", (args) => parseSetAllexport(optionWords(args))],
	["shopt", (args) => parseShoptAllexport(args)],
]);

/** @param {(string | null)[]} options @returns {boolean | null} */
function parseSetAllexport(options) {
	/** @type {boolean | null} */
	let on = null;
	options.forEach((arg, k) => {
		if (arg === null) {
			on = false;
			return;
		}
		if (/^[-+][A-Za-z]*a/.test(arg)) on = arg.startsWith("-");
		if (!isOptionNameFlag(arg)) return;
		const name = options[k + 1];
		if (name === null) on = false;
		else if (name === "allexport") on = arg.startsWith("-");
	});
	return on;
}

/** @param {(string | null)[]} args @returns {boolean | null} */
function parseShoptAllexport(args) {
	if (args.includes(null)) return false;
	const flags = args.filter((a) => a?.startsWith("-")).join("");
	if (!flags.includes("o") || !args.includes("allexport")) return null;
	if (flags.includes("s") && flags.includes("u")) return null;
	if (flags.includes("s")) return true;
	return flags.includes("u") ? false : null;
}

const KEYWORD_QUOTE_MARKS = /\\\n|\$(?=")|['"\\]/g;
const KEYWORD_SETTER = new RegExp(
	[
		"(^|[^A-Za-z0-9_])(keyword|SHELLOPTS|trap)([^A-Za-z0-9_]|$)",
		"(^|[\\s=;&|(`])-[A-Za-z]*[k$`{]",
		"(^|[\\s;&|(`/])set[ \\t][^;&|\\n)]*[$`{*?[]",
	].join("|"),
);
/**
 * #7357
 * @param {Parsed} parsed
 */
const isKeywordMaybeOn = ({ subject, vars }) =>
	/(^|:)keyword(:|$)/.test(vars.SHELLOPTS ?? "") ||
	KEYWORD_SETTER.test(subject.replace(KEYWORD_QUOTE_MARKS, ""));

const KEYWORD_OPTION_SETTERS = new Set(["set", "shopt"]);
const SOURCERS = new Set([".", "source"]);
const SAME_SHELL_RUNNERS = new Set([...SOURCERS, "eval"]);

/**
 * #7357
 * @param {Command} cmd
 */
const mayTurnKeywordOn = (cmd) =>
	isSourcing(cmd) ||
	cmd.runs().some(({ words, launched }) => {
		if (launched !== null) return false;
		const [head, ...args] = words.map((w) =>
			settledWordText(w, cmd.spans, cmd.settleWord),
		);
		if (head === undefined) return false;
		if (head === null || UNREAD_EXPANSION.test(head)) return true;
		const name = afterSlash(head);
		if (SAME_SHELL_RUNNERS.has(name)) return true;
		return (
			KEYWORD_OPTION_SETTERS.has(name) &&
			args.some(
				(arg) =>
					arg === null ||
					UNREAD_EXPANSION.test(arg) ||
					arg === "keyword" ||
					/^-[A-Za-z]*k/.test(arg),
			)
		);
	});

/**
 * #7640
 * @param {Command} cmd
 */
function isSourcing(cmd) {
	const texts = cmd.words.map((w) =>
		settledWordText(w, cmd.spans, cmd.settleWord),
	);
	const head = texts[commandHeadAt(texts)];
	return typeof head === "string" && SOURCERS.has(head);
}

/** @param {(string | null)[]} options */
const isXtraceMaybeSet = (options) =>
	options.some(
		(arg, k) =>
			arg === null ||
			/^-[A-Za-z]*x/.test(arg) ||
			(isOptionNameFlag(arg) &&
				arg.startsWith("-") &&
				options[k + 1] === "xtrace"),
	);

/** @param {(string | null)[]} words */
function commandHeadAt(words) {
	let at = 0;
	for (
		let w = words[at];
		typeof w === "string" && BUILTIN_WRAPPERS.has(w);
		w = words[at]
	) {
		at++;
		for (
			let o = words[at];
			typeof o === "string" && o.startsWith("-");
			o = words[at]
		) {
			if (LOOKUP_OPTION.test(o)) return words.length;
			at++;
		}
	}
	return at;
}

const LOOKUP_OPTION = /^-[^-]*[vV]/;

/**
 * @param {Map<string, string[]>} bodyDefs
 * @param {ReadonlySet<string>} functions
 * @returns {Set<string>}
 */
function withBodyDefinitions(bodyDefs, functions) {
	const reached = new Set(functions);
	for (let size = -1; size !== reached.size; ) {
		size = reached.size;
		for (const name of [...reached])
			for (const inner of bodyDefs.get(name) ?? []) reached.add(inner);
	}
	return reached;
}

const CODE_RUNNERS = new Set([
	"eval",
	"source",
	".",
	"trap",
	"enable",
	"compgen",
	"mapfile",
	"readarray",
	"fc",
	"alias",
]);

/** #6569 */
const UNSHOWN_REDEFINABLE = ["cd", "coproc"];

/**
 * @param {string[]} words @param {string[]} spans
 * @param {(word: string) => string | null} text
 * @returns {ReadCommand}
 */
function buildReadCommand(words, spans, text) {
	const texts = words.map(text);
	return { words, texts, at: commandHeadAt(texts), spans };
}

/**
 * @param {Parsed} parsed
 * @param {{ segment: string, head: number, cw: CommandWords }} at
 * @param {{ bindings: AliasBindings, integers: ReadonlySet<string>,
 *   text: (word: string) => string | null, isNumberName: IsNumberName }} reading
 * @returns {Rebinding}
 */
function rebindingAt(parsed, { segment, head, cw }, reading) {
	const command = buildReadCommand(
		cw.words.slice(cw.wi),
		parsed.spans,
		reading.text,
	);
	const called = [
		...cw.words.slice(0, cw.wi).map(reading.text),
		...command.texts.slice(0, command.at + 1),
	].filter((word) => word !== null);
	const isRunByCall = (/** @type {(word: string) => boolean} */ runner) =>
		called.some((word) =>
			isRunByAlias(word, reading.bindings, runner, new Set()),
		);
	if (called.some((word) => isAliasCall(word, reading.bindings)))
		return {
			...UNBOUND,
			commands: UNSHOWN_REDEFINABLE,
			reachesEnclosing: true,
			movesCwd: isAliasCallMovingCwd(called, reading.bindings),
			aliasesUnread: isRunByCall(isAliasDefiner),
		};
	if (isRunApart(parsed, head)) return UNBOUND;
	const reassigned = new Set(
		cw.words
			.slice(cw.assignStart, cw.assignEnd - 1)
			.map((w) => beforeFirst(assignedName(w, parsed.spans), "[")),
	);
	/** @type {IsNumberName} */
	const isNumberName = (name) =>
		!reassigned.has(name) && reading.isNumberName(name);
	const defined = literalAliases(command);
	const aliases = defined?.map(({ name }) => name) ?? null;
	const aliasValues = defined ?? [];
	const { aliasesUnread, wholeNameAliases } = unreadAliasWrites(
		cw,
		command,
		aliases !== null,
	);
	const integers = integerNames(command);
	if (
		isEvaluatingLet(command, isNumberName) ||
		isIntegerArithmeticWrite(
			parsed,
			{ head, cw, command },
			{ integers: [...reading.integers, ...integers], isNumberName },
		) ||
		isEvaluatingSegment(
			parsed,
			{ segment, at: head, head: command.texts[command.at] },
			isNumberName,
		)
	)
		return {
			...UNBOUND,
			commands: UNSHOWN_REDEFINABLE,
			aliases: aliases ?? wholeNameAliases,
			aliasValues,
			aliasesUnread,
			integers,
		};
	if (aliases !== null)
		return {
			...UNBOUND,
			commands: UNSHOWN_REDEFINABLE.filter((name) => aliases.includes(name)),
			aliases,
			aliasValues,
			aliasesUnread,
			integers,
		};
	return {
		...UNBOUND,
		commands:
			aliasesUnread || isUnshownCodeRunner(command.texts, command.at)
				? UNSHOWN_REDEFINABLE
				: [],
		aliases: wholeNameAliases,
		aliasesUnread,
		integers,
	};
}

/**
 * @typedef {{ commands: readonly string[], aliases: readonly string[],
 *   aliasValues: readonly AliasValue[], aliasesUnread: boolean,
 *   reachesEnclosing: boolean, movesCwd: boolean,
 *   integers: readonly string[] }} Rebinding
 */

/** @type {Rebinding} */
const UNBOUND = {
	commands: [],
	aliases: [],
	aliasValues: [],
	aliasesUnread: false,
	reachesEnclosing: false,
	movesCwd: false,
	integers: [],
};

const UNREAD_ALIAS_OPTION = /^-(?!p$|-$)/;

/**
 * @param {ReadCommand} command
 * @returns {AliasValue[] | null}
 */
function literalAliases({ words, texts, at, spans }) {
	if (texts[at] !== "alias") return null;
	const operands = texts.slice(at + 1);
	const args = words
		.slice(at + 1)
		.map((word, i) => (fansOut(word, spans) ? null : (operands[i] ?? null)));
	if (args.some((arg) => arg === null || UNREAD_ALIAS_OPTION.test(arg)))
		return null;
	return /** @type {string[]} */ (args)
		.filter((arg) => arg.includes("="))
		.map((arg) => ({
			name: beforeFirst(arg, "="),
			value: arg.slice(arg.indexOf("=") + 1),
		}));
}

/** #6753 */
const UNREAD_ALIAS_VALUE = /["'\\$`]|\s$/;
const ALIAS_VALUE_BREAK = /[\s;&|()<>{}!]+/;
const CWD_MOVERS = new Set(["cd", "pushd", "popd", ...CODE_RUNNERS]);
/** #6982 */
const ALIAS_NAME = /^[^\s/$`\\'"|&;()<>]+$/;

/** @param {string} word */
const isCwdMover = (word) => CWD_MOVERS.has(word);

/** @typedef {Pick<Bindings, "aliases" | "aliasValues" | "aliasesUnread">} AliasBindings */

const NOT_ALIAS = Symbol("not an alias");

/**
 * @param {string} word @param {AliasBindings} bindings
 * @returns {readonly string[] | null | typeof NOT_ALIAS}
 */
function aliasLookup(word, bindings) {
	if (bindings.aliases.has(word)) return bindings.aliasValues.get(word) ?? null;
	return bindings.aliasesUnread && ALIAS_NAME.test(word) ? null : NOT_ALIAS;
}

/**
 * @param {string | undefined} word @param {string[]} spans @param {AliasBindings} bindings
 */
function unquotedAliasLookup(word, spans, bindings) {
	if (word === undefined) return NOT_ALIAS;
	const { text, known } = literal(word, spans);
	return known && text === word ? aliasLookup(word, bindings) : NOT_ALIAS;
}

/** @param {string} word @param {AliasBindings} bindings */
const isAliasCall = (word, bindings) =>
	aliasLookup(word, bindings) !== NOT_ALIAS;

/** @param {string[]} called @param {AliasBindings} bindings */
const isAliasCallMovingCwd = (called, bindings) =>
	called.some((word) => isAliasCall(word, bindings)) &&
	(bindings.aliasesUnread ||
		called.some((word) => isRunByAlias(word, bindings, isCwdMover, new Set())));

/** @param {string} word */
const isAliasDefiner = (word) => word === "alias" || isAliasTableWord(word);

/** @param {string} word */
const isAliasTableWord = (word) => word.includes("BASH_ALIASES");

/**
 * @param {string} name
 * @param {Pick<Bindings, "aliases" | "aliasValues">} bindings
 * @param {(word: string) => boolean} runner
 * @param {Set<string>} seen
 * @returns {boolean}
 */
function isRunByAlias(name, bindings, runner, seen) {
	if (seen.has(name) || !bindings.aliases.has(name)) return false;
	seen.add(name);
	const values = bindings.aliasValues.get(name);
	if (values === undefined) return true;
	return values.some(
		(value) =>
			UNREAD_ALIAS_VALUE.test(value) ||
			value
				.split(ALIAS_VALUE_BREAK)
				.some(
					(word) => runner(word) || isRunByAlias(word, bindings, runner, seen),
				),
	);
}

/**
 * @param {ReadonlySet<string>} set @param {readonly string[]} names
 * @returns {ReadonlySet<string>}
 */
const withNames = (set, names) =>
	names.every((name) => set.has(name)) ? set : new Set([...set, ...names]);

/**
 * @param {ReadonlyMap<string, readonly string[]>} map
 * @param {readonly AliasValue[]} added
 * @returns {ReadonlyMap<string, readonly string[]>}
 */
function withValues(map, added) {
	if (added.length === 0) return map;
	const next = new Map(map);
	for (const { name, value } of added)
		next.set(name, [...(next.get(name) ?? []), value]);
	return next;
}

/**
 * @typedef {{ functions: ReadonlySet<string>, coprocRedefinable: boolean,
 *   aliases: ReadonlySet<string>,
 *   aliasValues: ReadonlyMap<string, readonly string[]>,
 *   aliasesUnread: boolean }} Bindings
 * @typedef {{ bindings: Bindings, integers: ReadonlySet<string> }} Bound
 * @typedef {{ name: string, value: string }} AliasValue
 */

/** @returns {Bound} */
const emptyBound = () => ({
	bindings: {
		functions: new Set(),
		coprocRedefinable: false,
		aliases: new Set(),
		aliasValues: new Map(),
		aliasesUnread: false,
	},
	integers: new Set(),
});

/** @param {Bindings} bindings @param {Rebinding} rebinding @returns {Bindings} */
const withRebinding = (
	{ functions, coprocRedefinable, aliases, aliasValues, aliasesUnread },
	rebinding,
) => ({
	functions: withNames(functions, rebinding.commands),
	coprocRedefinable: coprocRedefinable || rebinding.commands.includes("coproc"),
	aliases: withNames(aliases, rebinding.aliases),
	aliasValues: withValues(aliasValues, rebinding.aliasValues),
	aliasesUnread: aliasesUnread || rebinding.aliasesUnread,
});

/** @param {Bound} bound @param {Rebinding} rebinding @returns {Bound} */
const withRebound = ({ bindings, integers }, rebinding) => ({
	bindings: withRebinding(bindings, rebinding),
	integers: withNames(integers, rebinding.integers),
});

/**
 * @template {{ bindings: Bindings }} F
 * @param {readonly F[]} frames @param {Rebinding} rebinding
 * @returns {F[]}
 */
const withEnclosingRebinding = (frames, rebinding) =>
	rebinding.reachesEnclosing
		? frames.map((frame) => ({
				...frame,
				bindings: withRebinding(frame.bindings, rebinding),
			}))
		: [...frames];

/** @param {CommandWords} cw @param {ReadCommand} command */
const isNamingAliasTable = (cw, command) =>
	[...cw.words.map((w) => asWritten(w, command.spans)), ...command.texts].some(
		(w) => typeof w === "string" && isAliasTableWord(w),
	);

/** @param {CommandWords} cw @param {ReadCommand} command */
const isAliasTableMaybeWritten = (cw, command) =>
	isNamingAliasTable(cw, command) || isNameMaybeWritten(command, isUnknownName);

/** #6982 */
const WHOLE_NAME_SETTERS = new Set(["export", "readonly"]);

/**
 * #6982
 * @param {CommandWords} cw @param {ReadCommand} command
 * @param {boolean} aliasOperandsRead
 */
function unreadAliasWrites(cw, command, aliasOperandsRead) {
	const verb = command.texts[command.at];
	const writes = isAliasTableMaybeWritten(cw, command);
	const setsWholeName =
		typeof verb === "string" &&
		WHOLE_NAME_SETTERS.has(verb) &&
		!isNamingAliasTable(cw, command) &&
		!hasArrayOrUnreadOption(command.texts.slice(command.at + 1));
	return {
		aliasesUnread:
			(!aliasOperandsRead && verb === "alias") || (writes && !setsWholeName),
		wholeNameAliases: writes && setsWholeName ? ["0"] : [],
	};
}

/**
 * #6982
 * @param {(string | null)[]} args
 */
function hasArrayOrUnreadOption(args) {
	for (const arg of args) {
		if (arg === null) return true;
		if (arg === "--" || !isOptionWord(arg)) return false;
		if (/[aA]/.test(arg)) return true;
	}
	return false;
}

const EXIT_SIGNALS = new Set(["EXIT", "SIGEXIT", "0"]);

/** @param {(string | null)[]} args */
function isExitOnlyTrap(args) {
	const [, ...signals] = args[0] === "--" ? args.slice(1) : args;
	return (
		signals.length > 0 &&
		signals.every((sig) => sig !== null && EXIT_SIGNALS.has(sig))
	);
}

/** @param {Parsed} parsed @param {boolean} extglobOn @returns {boolean[]} */
function commandStarts(parsed, extglobOn) {
	const { segments, joins } = parsed;
	const caseWords = caseWordMarks(parsed);
	/** @type {{ from: number, holds: boolean, afterBracketAtOpen: boolean }[]} */
	const brackets = [];
	let afterBracket = false;
	return scopeMarks(parsed).map((mark, i) => {
		if (mark === "open") {
			brackets.push({
				from: i,
				holds: isCommandBracket(segments, i),
				afterBracketAtOpen: afterBracket,
			});
			return false;
		}
		if (mark === "close") {
			const closed = brackets.pop();
			if (closed === undefined) afterBracket = false;
			else if (parsed.substitutionOpens.has(closed.from))
				afterBracket = closed.afterBracketAtOpen;
			else
				afterBracket = !isFunctionParens(segments, closed.from, i, extglobOn);
			return false;
		}
		if (entryAt(caseWords, i, "case-word mark")) {
			afterBracket = false;
			return false;
		}
		const rest = joinAt(joins, i) === JOIN.AFTER_CLOSE && afterBracket;
		return !rest && brackets.every((b) => b.holds);
	});
}

/**
 * @param {Parsed} parsed @param {boolean} extglobOn
 * @returns {Compound[] | null}
 */
function compoundSpans(parsed, extglobOn) {
	return memoPerReading(compoundMemo, parsed, extglobOn, () =>
		pairCompounds(parsed, commandStarts(parsed, extglobOn)),
	);
}

/** @typedef {{ at: number, opener: string, loop: CompoundOpen | undefined, body: boolean, coproc: boolean }} CompoundOpen */

/** @typedef {"none" | "loop" | "body"} BodyAwaited */

/**
 * @param {Parsed} parsed @param {boolean[]} starts
 * @returns {Compound[] | null}
 */
function pairCompounds(parsed, starts) {
	/** @type {CompoundOpen[]} */
	const open = [];
	/** @type {Compound[]} */
	const groups = [];
	/** @type {BodyAwaited[]} */
	const awaitedByDepth = ["none"];
	for (const [i, segment] of parsed.segments.entries()) {
		stepAwaitedDepth(awaitedByDepth, scopeMarkAt(parsed, i));
		if (!entryAt(starts, i, "command-start mark") || segment.trim() === "")
			continue;
		const { closes, opens, loopBraces, bodies, coprocs, firstWord, awaits } =
			compoundWords(segment);
		for (const closer of closes)
			if (!closeCompound(open, groups, closer, i)) return null;
		markAwaited(lastEntry(awaitedByDepth, "awaited depth"), firstWord, {
			loopBraces,
			bodies,
		});
		openCompounds(open, i, opens, { loopBraces, bodies, coprocs });
		awaitedByDepth[awaitedByDepth.length - 1] = awaits;
	}
	return open.length > 0 ? null : groups;
}

/**
 * @param {BodyAwaited} awaited @param {string} firstWord
 * @param {{ loopBraces: Set<number>, bodies: Set<number> }} marks
 */
function markAwaited(awaited, firstWord, { loopBraces, bodies }) {
	if (awaited === "loop" && firstWord === "{") loopBraces.add(0);
	if (awaited === "body" && OPENERS.has(firstWord)) bodies.add(0);
}

/** @param {BodyAwaited[]} awaitedByDepth @param {ScopeMark} mark */
function stepAwaitedDepth(awaitedByDepth, mark) {
	if (mark === "open") awaitedByDepth.push("none");
	if (mark === "close" && awaitedByDepth.length > 1) awaitedByDepth.pop();
}

/**
 * @param {CompoundOpen[]} open @param {number} at @param {string[]} opens
 * @param {{ loopBraces: Set<number>, bodies: Set<number>, coprocs: Set<number> }} marks
 */
function openCompounds(open, at, opens, { loopBraces, bodies, coprocs }) {
	for (const [n, opener] of opens.entries())
		open.push({
			at,
			opener,
			loop: loopBraces.has(n) ? open.at(-1) : undefined,
			body: bodies.has(n),
			coproc: coprocs.has(n),
		});
}

/**
 * @param {CompoundOpen[]} open @param {Compound[]} groups
 * @param {string} closer @param {number} at
 */
function closeCompound(open, groups, closer, at) {
	const openers = CLOSERS.get(closer);
	if (openers === undefined) throw new Error(`no openers for closer ${closer}`);
	const top = open.pop();
	if (!top || !openers.includes(top.opener)) return false;
	groups.push(buildClosedCompound(top, at));
	if (top.loop) {
		open.pop();
		groups.push(buildClosedCompound(top.loop, at));
	}
	return true;
}

/** @param {CompoundOpen} opened @param {number} to @returns {Compound} */
const buildClosedCompound = ({ at: from, opener, body, coproc }, to) => ({
	from,
	to,
	opener,
	body,
	coproc,
});

/** @param {Parsed} parsed @param {number} segIdx @returns {ForLoop[]} */
function forLoopsAround(parsed, segIdx) {
	const heads = new Set(
		spansUnderEveryReading(parsed)
			.filter(
				({ from, to, opener }) =>
					opener === "for" && from < segIdx && segIdx < to,
			)
			.map(({ from }) => from),
	);
	return [...heads]
		.sort((a, b) => a - b)
		.flatMap((from) => {
			const chain = parsed.chains.get(from);
			const header =
				chain?.head === from ? chain.segment : segmentAt(parsed.segments, from);
			const { words, assignStart } = commandWords(header, {
				place: buildSegmentPlace(parsed, from),
			});
			const [opener, name, keyword, ...list] = words.slice(assignStart);
			return opener === "for" && name !== undefined && keyword === "in"
				? [{ name, list }]
				: [];
		});
}

/**
 * @param {Parsed} parsed
 * @param {(compound: Compound) => boolean} isEnclosing
 */
const readingDepths = (parsed, isEnclosing) =>
	extglobReadings(parsed).map(
		(extglobOn) =>
			(compoundSpans(parsed, extglobOn) ?? []).filter(isEnclosing).length,
	);

/** @param {Parsed} parsed @param {number} segIdx */
const runDepth = (parsed, segIdx) =>
	Math.max(
		...readingDepths(parsed, ({ from, to }) => from <= segIdx && segIdx < to),
	);

/** @param {Parsed} parsed @param {number} segIdx */
function chainEndDepth(parsed, segIdx) {
	if (!isChainEnd(parsed.joins, segIdx)) return;
	return Math.min(
		...readingDepths(parsed, ({ from, to }) => from < segIdx && segIdx <= to),
	);
}

/** @param {Parsed} parsed @param {number} segIdx @param {boolean} extglobOn */
const commandEnd = (parsed, segIdx, extglobOn) =>
	extendEnd(parsed, groupEnd(parsed, segIdx, extglobOn), extglobOn);

/**
 * @param {Parsed} parsed @param {number} at
 * @param {SegmentDefinition} definition
 */
function definitionEnd(parsed, at, definition) {
	if (definition.form === "parens") return extendEnd(parsed, at, EXTGLOB_OFF);
	const spans = compoundSpans(parsed, EXTGLOB_OFF) ?? [];
	const atDepth = outermostFirst(spans, at)[definition.opensBefore]?.to;
	const body =
		atDepth === undefined ? nextLineBodyEnd(parsed, spans, at) : atDepth;
	return body === undefined
		? commandEnd(parsed, at, EXTGLOB_OFF)
		: extendEnd(parsed, body, EXTGLOB_OFF);
}

/** @param {Parsed} parsed @param {Compound[]} spans @param {number} at */
function nextLineBodyEnd(parsed, spans, at) {
	let next = at + 1;
	while (
		next < parsed.segments.length - 1 &&
		!segmentAt(parsed.segments, next).trim()
	)
		next++;
	const [outermost] = outermostFirst(spans, next);
	return outermost?.body ? outermost.to : undefined;
}

/** @param {Compound[]} spans @param {number} at */
const outermostFirst = (spans, at) =>
	spans.filter(({ from }) => from === at).sort((a, b) => b.to - a.to);

/** @param {Parsed} parsed @param {number} from @param {boolean} extglobOn */
function extendEnd(parsed, from, extglobOn) {
	let end = from;
	for (
		let next = stepPast(parsed, end, extglobOn);
		next !== end;
		next = stepPast(parsed, end, extglobOn)
	)
		end = next;
	return end;
}

/** @param {Parsed} parsed @param {number} segIdx @param {boolean} extglobOn */
const groupEnd = (parsed, segIdx, extglobOn) =>
	parsed.segments[segIdx] === SCOPE_OPEN
		? closingBracket(parsed, segIdx)
		: closingCompound(parsed, segIdx, extglobOn);

/** @param {Parsed} parsed @param {number} end @param {boolean} extglobOn */
function stepPast(parsed, end, extglobOn) {
	const { segments } = parsed;
	const next = end + 1;
	const join = joinWithin(parsed.joins, next);
	if (join === JOIN.AFTER_CLOSE)
		return closingCompound(parsed, next, extglobOn);
	if (segments[next] !== SCOPE_OPEN || join !== JOIN.NONE) return end;
	const close = closingBracket(parsed, next);
	if (!isFunctionParens(segments, next, close, extglobOn))
		return segmentAt(segments, end).trim() ? close : end;
	let body = close + 1;
	while (body < segments.length - 1 && !segmentAt(segments, body).trim())
		body++;
	return groupEnd(parsed, body, extglobOn);
}

/** @param {SegmentList} parsed @param {number} openIdx */
function closingBracket(parsed, openIdx) {
	const { segments } = parsed;
	let depth = 1;
	for (let i = openIdx + 1; i < segments.length; i++) {
		depth += scopeStep(scopeMarkAt(parsed, i));
		if (depth === 0) return i;
	}
	return segments.length - 1;
}

/** @param {string} segment */
function isSubstitutionOpener(segment) {
	if (/[<>]$/.test(segment)) return isLastTokenStart(segment);
	const dollars = endRun(segment, "$").length;
	const escaped = hasOddTrailingBackslashes(
		segment.slice(0, segment.length - dollars),
	);
	return (dollars - (escaped ? 1 : 0)) % 2 === 1;
}

const OPERATOR_PREFIXES = [...REDIRECT_OPERATORS, ...LIST_OPERATORS];

/** @param {string} segment */
function isLastTokenStart(segment) {
	const last = segment.length - 1;
	let at = last;
	while (at > 0 && "<>&|".includes(segment.charAt(at - 1))) at--;
	if (hasOddTrailingBackslashes(segment.slice(0, at))) at++;
	while (at < last) at += operatorLength(segment, at);
	return at === last;
}

/** @param {string} text @param {number} at */
const operatorLength = (text, at) =>
	operatorAt(OPERATOR_PREFIXES, text, at)?.length ?? 1;

/** @param {Place} place */
const substitutionStart = (place) => (place.backtick ? place.to : place.to - 1);

/** @param {string} text @param {Place} place */
function substitutionEnd(text, place) {
	const start = substitutionStart(place);
	if (place.backtick === "escaped") return -1;
	const end = place.backtick
		? backtickEnd(text, start + 1)
		: Lexer.substitutionEnd(text, start + 2);
	const close = place.backtickClose;
	return close === undefined || (end >= 0 && end <= close) ? end : close;
}

/**
 * @typedef {object} HeldKind
 * @property {(place: Place) => number} start
 * @property {(text: string, place: Place) => number} end
 * @property {string} unplaced
 * @property {(opener: string) => string} kept
 * @property {(place: Place) => number[]} keptAt
 */

/** @type {HeldKind} */
const HELD_SUBSTITUTION = {
	start: substitutionStart,
	end: substitutionEnd,
	unplaced: EMPTY_SUBSTITUTION,
	kept: (opener) => opener.slice(0, -1),
	keptAt: (place) =>
		place.backtick ? place.textAt : place.textAt.slice(0, -1),
};

/** @type {HeldKind} */
const HELD_ARRAY = {
	start: (place) => place.to,
	end: (text, place) => Lexer.frameEnd(text, place.to + 1, "G"),
	unplaced: "()",
	kept: (opener) => opener,
	keptAt: (place) => place.textAt,
};

/**
 * @typedef {object} Chain
 * @property {number} head
 * @property {number[]} members
 * @property {boolean} openEnd
 * @property {number} end
 * @property {HeldKind[]} kinds
 * @typedef {Chain & { segment: string, substitutionSpans: number[] }} HeldChain
 * @typedef {{ at: number, opener: string, kind: HeldKind, close: number, next: number | null, tail: string }} HeldStep
 */

/**
 * @param {SegmentList} parsed
 * @returns {Map<number, HeldStep[]>}
 */
function heldSteps(parsed) {
	/** @type {Map<number, HeldStep[]>} */
	const byHead = new Map();
	/** @type {Set<number>} */
	const tails = new Set();
	parsed.segments.forEach((_, head) => {
		if (isLifted(parsed.lifted, head) || tails.has(head)) return;
		/** @type {HeldStep[]} */
		const steps = [];
		for (let sub = heldAfter(parsed, head); sub; ) {
			steps.push(sub);
			if (sub.next === null) break;
			tails.add(sub.next);
			sub = heldAfter(parsed, sub.next);
		}
		if (steps.length > 0) byHead.set(head, steps);
	});
	return byHead;
}

/**
 * @param {SegmentList} parsed
 * @param {string[]} spans
 * @param {Map<number, HeldChain>} chains
 */
function addChains(parsed, spans, chains) {
	const steps = heldSteps(parsed);
	if (steps.size === 0) return;
	const { subject } = parsed;
	const places = placeSegments(parsed);
	/** @param {number} at @param {HeldKind} kind */
	const hold = (at, kind) => {
		const from = places[at];
		const end = from ? kind.end(subject, from) : -1;
		if (!from || end <= 0) return spans.push(kind.unplaced) - 1;
		return spans.push(subject.slice(kind.start(from), end)) - 1;
	};
	for (const [head, chainSteps] of steps)
		addChain(chains, buildChain(head, chainSteps, hold));
}

/**
 * @param {number} head
 * @param {HeldStep[]} steps
 * @param {(at: number, kind: HeldKind) => number} hold
 * @returns {HeldChain}
 */
function buildChain(head, steps, hold) {
	const last = steps.at(-1);
	if (!last) throw new Error("a held chain holds no step");
	const members = [head];
	/** @type {number[]} */
	const substitutionSpans = [];
	let segment = "";
	for (const { at, opener, kind, next } of steps) {
		const idx = hold(at, kind);
		if (kind === HELD_SUBSTITUTION) substitutionSpans.push(idx);
		segment += `${kind.kept(opener)}${buildSpanWord(idx)}`;
		if (next !== null) members.push(next);
	}
	const openEnd = last.next === null;
	const end = last.next ?? last.close;
	const kinds = steps.map(({ kind }) => kind);
	return {
		head,
		members,
		segment: segment + last.tail,
		openEnd,
		end,
		kinds,
		substitutionSpans,
	};
}

/** @param {string} opener @returns {HeldKind | null} */
function heldKind(opener) {
	if (isArrayAssignEnd(opener)) return HELD_ARRAY;
	return isSubstitutionOpener(opener) ? HELD_SUBSTITUTION : null;
}

/** @param {SegmentList} parsed @param {number} at */
function heldAfter(parsed, at) {
	const { segments, joins, lifted } = parsed;
	const opener = segments[at];
	const open = at + 1;
	if (opener === undefined) return null;
	const kind = heldKind(opener);
	if (!kind) return null;
	if (segments[open] !== SCOPE_OPEN || isLifted(lifted, open)) return null;
	const close = closingBracket(parsed, open);
	if (segments[close] !== SCOPE_CLOSE || isMaybeCaseWord(parsed, close))
		return null;
	let next = close + 1;
	while (isLiftedWithin(lifted, next)) next++;
	const tail = segments[next];
	if (tail === undefined)
		return { at, opener, kind, close, next: null, tail: "" };
	return joinAt(joins, next) === JOIN.AFTER_CLOSE
		? { at, opener, kind, close, next, tail }
		: null;
}

/** @param {string} segment */
function spanIndices(segment) {
	/** @type {number[]} */
	const found = [];
	scanSentinels(segment, (_lit, idx) => {
		if (idx !== null) found.push(idx);
		return { text: "", stepPast: true };
	});
	return found;
}

/**
 * @param {(Place | null)[]} places
 * @param {Chain} chain
 * @param {string} text
 * @returns {Place | null}
 */
function joinPlaces(places, { members, openEnd, kinds }, text) {
	const placed = members.map((m) => places[m] ?? null);
	const [first, ...more] = placed;
	if (first === undefined || first === null) return null;
	if (more.length === 0 && !openEnd) return first;
	/** @type {number[]} */
	const textAt = [];
	/** @param {Place} place @param {number} to @param {HeldKind} kind */
	const through = (place, to, kind) => {
		for (const at of kind.keptAt(place)) textAt.push(at);
		for (let at = kind.start(place); at < to; at++) textAt.push(at);
	};
	let last = first;
	for (const [k, next] of more.entries()) {
		if (next === null) return null;
		through(last, next.from, entryAt(kinds, k, "held kind"));
		last = next;
	}
	if (!openEnd) {
		for (const at of last.textAt) textAt.push(at);
		return {
			from: first.from,
			to: last.to,
			backtick: last.backtick,
			textAt,
			backtickClose: last.backtickClose,
		};
	}
	const lastKind = lastEntry(kinds, "held kind");
	const end = lastKind.end(text, last);
	if (end < 0) return null;
	through(last, end, lastKind);
	return {
		from: first.from,
		to: end,
		backtick: null,
		textAt,
		backtickClose: last.backtickClose,
	};
}

/** @param {Parsed} parsed @param {number} segIdx @param {boolean} extglobOn */
function closingCompound(parsed, segIdx, extglobOn) {
	let end = segIdx;
	for (const { from, to } of compoundSpans(parsed, extglobOn) ?? [])
		if (from === segIdx && to > end) end = to;
	return end;
}

/**
 * #6815
 * @param {Parsed} parsed @param {number} segIdx @param {boolean} ownRun
 */
const isEnclosedSure = (parsed, segIdx, ownRun) =>
	extglobReadings(parsed).every((extglobOn) =>
		isEnclosedSureUnder(parsed, segIdx, extglobOn, ownRun),
	);

/**
 * @param {Parsed} parsed @param {number} segIdx @param {boolean} extglobOn
 * @param {boolean} ownRun
 */
function isEnclosedSureUnder(parsed, segIdx, extglobOn, ownRun) {
	const groups = compoundSpans(parsed, extglobOn);
	if (!groups) return false;
	const enclosing = spansAround(groups, segIdx);
	const floor = ownRun
		? enclosing
				.filter(
					(span) =>
						span.opener === "(" ||
						LOOP_OPENERS.has(span.opener) ||
						(span.opener === "{" && isDefinedBody(parsed, groups, span)),
				)
				.reduce(
					(/** @type {Compound | null} */ inner, span) =>
						inner === null ||
						span.from > inner.from ||
						(span.from === inner.from && span.to < inner.to)
							? span
							: inner,
					null,
				)
		: null;
	return enclosing.every((span) => {
		const { from, to, opener } = span;
		if (floor !== null && from <= floor.from && to >= floor.to) return true;
		if (opener !== "{") return false;
		const before = joinAt(parsed.joins, from);
		return (
			!isDefinedBody(parsed, groups, span) &&
			!isInList(before) &&
			joinAfter(parsed, to) !== JOIN.PIPE &&
			!isListBackgroundedUnder(parsed, to, extglobOn)
		);
	});
}

/**
 * @param {Parsed} parsed @param {Compound[]} groups
 * @param {Compound} span
 */
function isDefinedBody(parsed, groups, { from, to, body }) {
	if (body) return true;
	if (groups.some((g) => g.from === from && g.to > to)) return false;
	const before = joinAt(parsed.joins, from);
	if (before !== JOIN.NONE && before !== JOIN.AFTER_CLOSE) return false;
	let prev = prevInList(parsed, from);
	while (prev >= 0 && segmentAt(parsed.segments, prev).trim() === "")
		prev = prevInList(parsed, prev);
	return parsed.segments[prev] === SCOPE_CLOSE;
}

/**
 * @param {Parsed} parsed @param {number} segIdx @param {string[]} own
 * @param {boolean} ownRun
 */
const isSureOnceReached = (parsed, segIdx, own, ownRun) =>
	!isBackgroundedUnderSomeReading(parsed, segIdx) &&
	own.length <= 2 &&
	isEnclosedSure(parsed, segIdx, ownRun);

/**
 * @param {Parsed} parsed @param {number} segIdx
 * @param {{ coprocRedefinable: boolean, ownRun: boolean }} how
 */
function isSureMove(parsed, segIdx, how) {
	return (
		!isBackgroundedUnderSomeReading(parsed, segIdx) &&
		isSureInOwnList(parsed, segIdx, how)
	);
}

/**
 * @param {Parsed} parsed @param {number} segIdx
 * @param {{ coprocRedefinable: boolean, ownRun: boolean }} how
 */
function isSureInOwnList(parsed, segIdx, { coprocRedefinable, ownRun }) {
	return (
		isSurelyReached(parsed, segIdx, coprocRedefinable) &&
		isEnclosedSure(parsed, segIdx, ownRun)
	);
}

/**
 * @param {Parsed} parsed
 * @param {number} segIdx
 * @param {string[]} own
 * @param {{ cdAt: number, bindings: Pick<Bindings, "coprocRedefinable"> }} at
 * @returns {{ holds: "if-dir" | "maybe", afterFailed: boolean,
 *   chained: boolean, depth: number, cdAt: number }}
 */
function classifyCd(parsed, segIdx, own, { cdAt, bindings }) {
	const opens = isSurelyReached(parsed, segIdx, bindings.coprocRedefinable);
	const afterFailed = isAfterCd(parsed, segIdx, cdAt);
	return {
		holds:
			(opens || afterFailed) && isSureOnceReached(parsed, segIdx, own, false)
				? "if-dir"
				: "maybe",
		afterFailed,
		chained: isChainedOff(parsed, segIdx),
		depth: runDepth(parsed, segIdx),
		cdAt: opens && !isNegated(parsed.segments, segIdx) ? segIdx : -1,
	};
}

/** @param {Walk} walk @param {number} segIdx */
function settleCwdDoubt(walk, segIdx) {
	const { parsed } = walk;
	const ends = chainEndDepth(parsed, segIdx);
	if (ends === undefined) return;
	const settled = settleDirs(walk.dirs, ends);
	if (settled !== walk.dirs) forgetCdSets(walk.scope);
	walk.dirs = settled;
}

const CD_SETS = ["PWD", "OLDPWD"];

/** @param {Scope} scope */
const forgetCdSets = (scope) => {
	for (const name of CD_SETS) recordAssignment(scope, name, null);
};

/**
 * #6952
 * @param {Scope} scope
 * @param {import("./shell-dirs.js").Dirs} before
 * @param {import("./shell-dirs.js").Dirs} after
 */
function setCdSets(scope, before, after) {
	const [pwd, ...extraDirs] = after;
	if (!pwd || extraDirs.length > 0) return forgetCdSets(scope);
	const pwdAssigned = scope.locals.has("PWD") || scope.dead.has("PWD");
	const [was, ...otherStarts] = before;
	const old = pwdAssigned
		? lookupVar("PWD", scope)
		: (otherStarts.length === 0 && was) || null;
	recordAssignment(scope, "OLDPWD", old);
	recordAssignment(scope, "PWD", pwd);
}

/**
 * @param {Walk} walk
 * @param {string[]} own
 * @param {number} segIdx
 * @param {(path: string) => boolean} isDir
 */
function stepCwd(walk, own, segIdx, isDir) {
	if (!isCwdMovingCommand(literalTexts(own, walk.scope.spans))) return false;
	if (isNeverReached(walk.parsed, segIdx, walk.bindings.coprocRedefinable)) {
		walk.cdAt = -1;
		return true;
	}
	const resolved = moveCwd(walk, own, segIdx);
	const { cdAt, ...move } = classifyCd(walk.parsed, segIdx, own, walk);
	const before = walk.dirs;
	const step = { resolved, ...move };
	walk.dirs = stepDirs(before, step, isDir);
	walk.cdAt = cdAt;
	const { parsed } = walk;
	const sure = isSureStep(before, step, isDir);
	const chainEnd = sure || !move.chained ? null : andChainEnd(walk, segIdx);
	if (
		resolved &&
		(sure || chainEnd !== null) &&
		!hasCdSetsPrefix(parsed, segIdx) &&
		!isCdSetMaybeFrozen(parsed)
	) {
		setCdSets(walk.scope, before.dirs, walk.dirs.dirs);
		if (chainEnd !== null)
			holdOver(walk, {
				from: segIdx,
				to: chainEnd,
				moves: { ...NO_MOVES, vars: CD_SETS },
			});
	} else forgetCdSets(walk.scope);
	return true;
}

/**
 * @param {Walk} walk
 * @param {string[]} own
 * @param {number} segIdx
 * @param {(path: string) => boolean} isDir
 */
function stepRunCwd(walk, own, segIdx, isDir) {
	if (!stepCwd(walk, own, segIdx, isDir)) stepCodeCwd(walk, own, segIdx, isDir);
}

/**
 * @param {Walk} walk
 * @param {string[]} own
 * @param {number} segIdx
 * @param {(path: string) => boolean} isDir
 */
function stepCodeCwd(walk, own, segIdx, isDir) {
	const { scope } = walk;
	if (
		!isMaybeCd(own, codeReading(walk, segIdx)) ||
		isNeverReached(walk.parsed, segIdx, walk.bindings.coprocRedefinable)
	)
		return;
	const { cdAt, ...move } = classifyCd(walk.parsed, segIdx, own, walk);
	loseCwd(walk, own);
	walk.dirs = stepDirs(
		walk.dirs,
		{ ...move, resolved: null, holds: "maybe" },
		isDir,
	);
	walk.cdAt = -1;
	forgetCdSets(scope);
}

/** @param {Walk} walk @param {number} segIdx @returns {CodeReading} */
function codeReading(walk, segIdx) {
	const { scope } = walk;
	return {
		text: (w) => headText(w, scope),
		argText: (w) => scopeEvalText(w, scope),
		spans: walk.parsed.spans,
		callerScope: {
			...copyVars(scope),
			inFunction: isInFunction(scope, walk.parsed, segIdx),
		},
		vars: scope.vars,
		bindings: walk.bindings,
		bodyMovesCwd: walk.bodyMoves.some((moves) => moves.cwd !== null),
	};
}

/**
 * @typedef {{ bindings: Bindings,
 *   text: (word: string) => string | null,
 *   argText: (word: string) => string | null,
 *   spans: string[],
 *   callerScope: ScopeVars | null,
 *   vars: Record<string, string | undefined>,
 *   bodyMovesCwd: boolean }} CodeReading
 */

/** @param {string[]} own @param {CodeReading} reading */
function isMaybeCd(own, reading) {
	const texts = own.map(reading.text);
	const at = commandHeadAt(texts);
	const head = texts[at];
	if (head === null || !isUnshownCodeRunner(texts, at)) return false;
	if (head === "alias")
		return (
			literalAliases(buildReadCommand(own, reading.spans, reading.text)) ===
			null
		);
	return head !== "eval" || !isCwdKeepingEval(own.slice(at + 1), reading);
}

/** @param {string[]} args @param {CodeReading} reading */
function isCwdKeepingEval(args, reading) {
	if (args.some(hasOpenQuote)) return false;
	const text = evalArgsText(args, reading.argText);
	if (text === null) return false;
	const parsed = parseCommand(text, reading.vars);
	const inner = buildWalk(parsed, EVAL_START, false);
	if (reading.callerScope)
		Object.assign(inner.scope, copyVars(reading.callerScope));
	inner.bindings = reading.bindings;
	let callsOuter = false;
	eachSegment(inner, (_segment, cw, segIdx) => {
		const own = cw.words.slice(cw.wi);
		const command = buildReadCommand(own, parsed.spans, (w) =>
			headText(w, inner.scope),
		);
		callsOuter ||= isAliasTableMaybeWritten(cw, command);
		if (!cw.ran) return;
		const head = command.texts[command.at];
		callsOuter ||=
			head === "alias" ||
			(typeof head === "string" &&
				reading.bodyMovesCwd &&
				reading.bindings.functions.has(head));
		stepRunCwd(inner, own, segIdx, () => false);
	});
	return (
		!callsOuter &&
		segmentDefinitions(parsed).every((defs) => defs.length === 0) &&
		inner.dirs.dirs.length === 1 &&
		cwdOf(inner) === EVAL_START
	);
}

const EVAL_START = "/\0eval";

/**
 * #6952
 * @param {Parsed} parsed @param {number} segIdx
 */
function hasCdSetsPrefix(parsed, segIdx) {
	const { words, assignStart, assignEnd } = segmentWords(parsed, segIdx);
	const { harvested, unmodelled } = assignmentWrites(
		words.slice(assignStart, assignEnd),
		parsed.spans,
	);
	return [...harvested, ...unmodelled].some((name) =>
		CD_SETS.includes(name ?? ""),
	);
}

const READONLY_FLAG = "[-+]\\w*r";
const READONLY_FLAG_RE = new RegExp(`^${READONLY_FLAG}`);
const FREEZES_RE = new RegExp(
	`\\breadonly\\b|\\b(?:${[...NAME_DECLARERS].map(escapeRe).join("|")})\\b[^;&|\\n]*\\s${READONLY_FLAG}`,
);

/** @type {WeakMap<Parsed, boolean>} */
const cdSetFrozenMemo = new WeakMap();

/**
 * #6952
 * @param {Parsed} parsed
 */
function isCdSetMaybeFrozen(parsed) {
	const known = cdSetFrozenMemo.get(parsed);
	if (known !== undefined) return known;
	const frozen = parsed.segments.some((_, i) => {
		const cw = segmentWords(parsed, i);
		const { texts, at } = literalCommand(cw, parsed.spans);
		const head = texts[at];
		if (head === undefined) return false;
		if (head === null || head === "eval")
			return FREEZES_RE.test(texts.join(" "));
		const args = texts.slice(at + 1);
		return (
			head === "readonly" ||
			(NAME_DECLARERS.has(head) &&
				args.some((arg) => arg === null || READONLY_FLAG_RE.test(arg)))
		);
	});
	cdSetFrozenMemo.set(parsed, frozen);
	return frozen;
}

/** @param {Walk} walk */
const cwdOf = (walk) => walk.dirs.dirs[0];

/**
 * #7152
 * @param {number} until @param {Parsed} parsed @param {number} segIdx
 * @param {{ scope: Scope, launch?: Scope }} scopes
 * @returns {number}
 */
function widenSpliceDoubt(until, parsed, segIdx, { scope, launch = scope }) {
	const unread = parsed.unreadSplices.get(segIdx);
	return unread && isSpliceUnread(parsed, segIdx, scope, launch)
		? Math.max(until, unread.scriptEnd)
		: until;
}

/**
 * @param {Parsed} parsed @param {number} segIdx @param {Scope} scope
 * @param {Scope} [launch]
 */
const isSpliceUnread = (parsed, segIdx, scope, launch = scope) =>
	(parsed.unreadSplices.get(segIdx)?.splices ?? []).some(
		(splice) => !isEnvWord(splice, scope, launch),
	);

/**
 * #7152, #7270
 * @param {EnvSplice} splice @param {Scope} scope @param {Scope} launch
 */
function isEnvWord(splice, scope, launch) {
	if (splice.kind === "unread") return false;
	const { name, before, after } = splice;
	const value = launch.vars[name];
	if (value === undefined || launch.locals.has(name) || launch.dead.has(name))
		return false;
	const childAgrees =
		scope.dead.has(name) ||
		(scope.vars[name] === value && !scope.locals.has(name));
	return (
		childAgrees &&
		Boolean(literalValue(value, launch, "strict")) &&
		/^[\w./:+%@-]+$/.test(value) &&
		!RESERVED_WORDS.has(`${before}${value}${after}`)
	);
}

/** https://www.gnu.org/software/bash/manual/html_node/Reserved-Words.html */
const RESERVED_WORDS = new Set(
	"if then elif else fi time for in until while do done case esac coproc select function".split(
		" ",
	),
);

/** @param {Walk} walk @param {number} segIdx @param {string} segment */
function doubtSplicedCwd(walk, segIdx, segment) {
	const { parsed } = walk;
	const launchAt = parsed.unreadSplices.get(segIdx)?.launchAt ?? -1;
	const scopes = { scope: walk.scope, launch: walk.launchScopes.get(launchAt) };
	walk.spliceDoubtUntil = widenSpliceDoubt(
		walk.spliceDoubtUntil,
		parsed,
		segIdx,
		scopes,
	);
	if (isSpliceUnread(parsed, segIdx, scopes.scope, scopes.launch))
		doubtEscapingMove(walk, segIdx, segment);
	else if (segIdx < walk.spliceDoubtUntil) doubtCwdAt(walk, segIdx, segment);
}

/** @param {Walk} walk @param {number} segIdx @param {string} segment */
function doubtCwdAt(walk, segIdx, segment) {
	const { parsed } = walk;
	loseCwd(walk, [unmask(segment, parsed.spans)]);
	walk.dirs = stepDirs(
		walk.dirs,
		{
			...LOST_MOVE,
			chained: isChainedOff(parsed, segIdx),
			depth: runDepth(parsed, segIdx),
		},
		() => false,
	);
}

/**
 * #6753, #7258
 * @param {Walk} walk @param {number} segIdx @param {string} segment
 */
function doubtEscapingMove(walk, segIdx, segment) {
	doubtCwdAt(walk, segIdx, segment);
	walk.stack = walk.stack.map((frame) => ({
		...frame,
		dirs: stepDirs(frame.dirs, LOST_MOVE, () => false),
		names: [],
	}));
	walk.apart = walk.apart.map((span) => ({ ...span, last: true }));
}

/**
 * @param {import("./shell-dirs.js").Dirs} cwds
 * @param {Chdir[]} chdirs
 * @param {{ scope: Scope, isDir: (path: string) => boolean, prefix: LaunchPrefix }} at
 * @returns {import("./shell-dirs.js").Dirs}
 */
function runCwd(cwds, chdirs, { scope, isDir, prefix }) {
	const moves = chdirs.map((cd) =>
		chdirMove(cd, chdirArg(cd, scope, prefix).resolved),
	);
	return dirsAfter(cwds, moves, isDir);
}

/**
 * @param {Chdir} cd
 * @param {import("./shell-dirs.js").Resolved | null} resolved
 * @returns {import("./shell-dirs.js").Move}
 */
const chdirMove = (
	{ dir, read, vars, launch, unplacedReset, ...move },
	resolved,
) => ({
	resolved,
	...move,
});

const CONFIG_READ = /^(?:--get|--list$|-l$)/;

/** @param {Walk} walk @param {string[]} args */
function markAliasWritten(walk, args) {
	const read = args.map((w) => literal(w, walk.scope.spans));
	if (read.some((l) => CONFIG_READ.test(l.text))) return;
	walk.aliasWritten ||= read.some((l, i) =>
		l.known ? isAliasKey(l.text) : i === 0 || i < read.length - 1,
	);
}

const REPO_VARS = ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE"];

const GIT_ENV_NAME = new RegExp(
	`^(?:${[...REPO_VARS, ...CONFIG_FILE_VARS].join("|")}|GIT_CONFIG_COUNT|GIT_CONFIG_PARAMETERS|GIT_CONFIG_(?:KEY|VALUE)_\\d+)$`,
);

/**
 * @param {string} word
 * @returns {[string, string][]}
 */
function parseGitEnvWord(word) {
	const eq = word.indexOf("=");
	const name = word.slice(0, eq);
	return eq > 0 && GIT_ENV_NAME.test(name) ? [[name, word.slice(eq + 1)]] : [];
}

/** @param {Walk} walk @param {string[]} words @param {boolean} assigning */
function markRepoVarsUnread(walk, words, assigning) {
	const named = repoVarsNamed(words, assigning, walk.scope.spans);
	if (named.length === 0) return;
	walk.gitEnv = new Map(walk.gitEnv);
	for (const name of named) walk.gitEnv.set(name, null);
}

/**
 * @param {string[]} words
 * @param {boolean} assigning
 * @param {string[]} spans
 */
function repoVarsNamed(words, assigning, spans) {
	const text = decodedWords(words, spans).join(" ");
	const candidates = [
		...REPO_VARS,
		...CONFIG_FILE_VARS.filter((name) => assigning || name.startsWith("GIT_")),
	];
	return candidates.filter((name) => new RegExp(`\\b${name}\\b`).test(text));
}

/**
 * @param {string} head
 * @param {string[]} rest
 * @returns {"export" | "drop" | null}
 */
function exportKind(head, rest) {
	if (head === "unset") return "drop";
	const declares =
		(head === "declare" || head === "typeset") &&
		rest.some((w) => /^-\w*x/.test(w));
	const undeclares =
		(head === "declare" || head === "typeset") &&
		rest.some((w) => /^\+\w*x/.test(w));
	if (head !== "export" && !declares && !undeclares) return null;
	return rest.includes("-n") || undeclares ? "drop" : "export";
}

/**
 * @param {Walk} walk @param {string[]} own
 * @param {{ segIdx: number, prefix: string[] }} write
 */
function trackExport(walk, own, { segIdx, prefix }) {
	const { head, rest } = splitHead(own, "trackExport");
	const kind = exportKind(head, rest);
	if (kind === null) return false;
	if (isNeverReached(walk.parsed, segIdx, walk.bindings.coprocRedefinable))
		return true;
	const shadowed = isShadowed(
		walk.bindings.functions,
		walk.parsed,
		segIdx,
		literalTexts(own, walk.scope.spans)[0] ?? head,
	);
	const sure = !shadowed && isSureWrite(walk, segIdx, { ownRun: true });
	const chainEnd = sure || shadowed ? null : andChainEnd(walk, segIdx);
	const args = exportArgs(rest, walk.scope.spans).filter(({ name }) =>
		GIT_ENV_NAME.test(name),
	);
	walk.gitEnv = exportedGitEnv(walk.gitEnv, args, {
		kind,
		sure: sure || chainEnd !== null,
		named: prefixNames(prefix, walk.scope.spans),
		dropAssigns: head === "export",
	});
	if (chainEnd !== null && args.length > 0)
		holdOver(walk, {
			from: segIdx,
			to: chainEnd,
			moves: { ...NO_MOVES, gitEnv: args.map(({ name }) => name) },
		});
	return true;
}

/**
 * @param {GitEnv} gitEnv @param {ExportArg[]} args
 * @param {{ kind: "export" | "drop", sure: boolean, named: string[], dropAssigns: boolean }} how
 * @returns {GitEnv}
 */
function exportedGitEnv(gitEnv, args, { kind, sure, named, dropAssigns }) {
	const env = new Map(gitEnv);
	for (const { text, name, appends } of args) {
		const value = text === name ? `$${name}` : text.slice(name.length + 1);
		const assignsExported =
			dropAssigns && text !== name && env.get(name) != null;
		if (!sure || appends) env.set(name, null);
		else if (kind === "export") env.set(name, value);
		else if (!named.includes(name)) env.delete(name);
		else if (assignsExported) env.set(name, value);
	}
	return env;
}

/**
 * @param {string} w
 * @param {string} next
 * @param {GitTarget} target
 * @param {{ scope: Scope, dirs: GitDirs }} from
 */
function stepGitOption(w, next, target, { scope, dirs }) {
	const { spans } = scope;
	if (w === "--git-dir") dirs.gitDir = { word: next, scope };
	else if (w.startsWith("--git-dir="))
		dirs.gitDir = { word: w.slice("--git-dir=".length), scope };
	else if (w === "--work-tree") dirs.workTree = { word: next, scope };
	else if (w.startsWith("--work-tree="))
		dirs.workTree = { word: w.slice("--work-tree=".length), scope };
	else if (w === "-C") moveGitTargetTo(next, target, scope);
	else if (w === "-c") defineFromConfigWord(target.aliases, next, spans);
	else if (w === "--config-env")
		defineFromConfigEnvWord(target.aliases, next, spans);
	else if (w.startsWith("--config-env="))
		defineFromConfigEnvWord(
			target.aliases,
			w.slice("--config-env=".length),
			spans,
		);
}

/**
 * @param {string[]} own
 * @param {GitTarget} target
 * @param {{ scope: Scope, dirEnv: Map<string, GitDirWord>,
 *   isDir: (path: string) => boolean }} from
 */
function parseGitOptions(own, target, { scope, dirEnv, isDir }) {
	/** @type {GitDirs} */
	const dirs = {
		gitDir: dirEnv.get("GIT_DIR"),
		workTree: dirEnv.get("GIT_WORK_TREE"),
	};
	const i = stepGitOptions(own, scope.spans, (w, next) =>
		stepGitOption(w, next ?? "", target, { scope, dirs }),
	);
	nameRepoTree(dirs.gitDir, dirEnv.get("GIT_COMMON_DIR"), target, isDir);
	nameWorkTree(dirs.workTree, target);
	return i;
}

/**
 * @typedef {{ word: string | null, scope: Scope }} GitDirWord
 * @typedef {{ gitDir?: GitDirWord, workTree?: GitDirWord }} GitDirs
 */

/** @param {string} word @param {GitTarget} target @param {Scope} scope */
function absFromTree(word, target, scope) {
	const r = pathArg(word, scope);
	const path = r && "path" in r ? r.path : "";
	const abs =
		path.startsWith("/") || !path || !target.tree
			? path
			: `${target.tree}/${path}`;
	return abs.startsWith("/") ? abs : "";
}

/** @param {GitDirWord | undefined} named @param {GitTarget} target */
function nameWorkTree(named, target) {
	if (named === undefined) return;
	const { word, scope } = named;
	const abs = word === null ? "" : absFromTree(word, target, scope);
	target.workTree = abs && normAbs(abs);
	if (!abs) target.written = `--work-tree ${word}`;
}

/**
 * @param {GitDirWord | undefined} gitDir
 * @param {GitDirWord | undefined} commonDir
 * @param {GitTarget} target
 * @param {(path: string) => boolean} isDir
 */
function nameRepoTree(gitDir, commonDir, target, isDir) {
	const named = gitDir === undefined ? commonDir : gitDir;
	if (named === undefined) return;
	const { word, scope } = named;
	const both = gitDir !== undefined && commonDir !== undefined;
	const abs = both || word === null ? "" : absFromTree(word, target, scope);
	const tree = abs ? treeOfGitDir(abs) : "";
	const readable = tree !== "" && (tree !== normAbs(abs) || isDir(abs));
	target.named = readable ? tree : "";
	if (!readable) target.written = `--git-dir ${word}`;
}

/** @param {string} dir */
const treeOfGitDir = (dir) => normAbs(dir).replace(/\/\.git$/, "") || "/";

/** @param {string} word @param {GitTarget} target @param {Scope} scope */
function moveGitTargetTo(word, target, scope) {
	const r = pathArg(word, scope);
	target.dirMoves.push(r);
	moveGitTarget(target, r, word, scope.emptyNames);
}

/**
 * @param {GitTarget} target
 * @param {ReturnType<typeof pathArg>} r
 * @param {string} word
 * @param {string[]} emptyNames
 */
function moveGitTarget(target, r, word, emptyNames) {
	const from = target.tree;
	target.tree = moveDir(from, r);
	if (!r) target.written = `-C ${word}`;
	else if ("path" in r && r.path.startsWith("/")) {
		target.names = [...emptyNames];
		target.written = "";
	} else if ("empty" in r || from)
		target.names = [...target.names, ...emptyNames];
}

/**
 * #6995
 * @typedef {{ leading: string[], execClearsEnv: boolean }} LaunchPrefix
 */

/**
 * @param {Chdir} cd
 * @param {Scope} scope
 * @param {LaunchPrefix} prefix
 * @returns {{ resolved: ReturnType<typeof pathArg>, emptyNames: string[] }}
 */
function chdirArg(cd, scope, prefix) {
	const none = { resolved: null, emptyNames: [] };
	if (cd.read && cd.dir.startsWith("-")) return none;
	if (cd.read)
		return {
			resolved: cd.dir ? { path: cd.dir } : { empty: true },
			emptyNames: [],
		};
	if (fansOut(cd.dir, scope.spans)) return none;
	const inner = cd.vars ? buildScriptScope(cd, scope, prefix) : scope;
	const r = pathArg(cd.dir, inner);
	if (r && "path" in r && r.path.startsWith("-")) return none;
	return { resolved: r, emptyNames: inner.emptyNames };
}

/**
 * @param {string[]} spans
 * @returns {Scope}
 */
const buildBareScope = (spans) => ({
	spans,
	locals: new Map(),
	dead: new Set(),
	exported: new Set(),
	exportDoubted: new Set(),
	allexport: false,
	harvested: new Map(),
	vars: {},
	subject: "",
	conditional: -1,
	emptyUnset: false,
	emptyNames: [],
	inFunction: false,
});

const SHELL_SET = [...CD_SETS, "_"];
const SHELL_START = new Map([["IFS", DEFAULT_IFS]]);

/**
 * #6995
 * @param {Pick<Chdir, "vars" | "launch" | "unplacedReset">} cd @param {Scope} outer @param {LaunchPrefix} prefix
 * @returns {Scope}
 */
function buildScriptScope(
	{ vars = new Map(), launch, unplacedReset = false },
	outer,
	{ leading, execClearsEnv },
) {
	const outermost = launch?.outermost === true;
	const child = buildChildScope(
		outer,
		buildLaunchEnv(outermost ? leading : [], launch ?? NO_RUN_ENV, {
			execClearsEnv,
			unplacedReset,
			allexport: null,
		}),
		"whole-command",
		launch?.typedWords ?? [],
	);
	/** @type {Scope} */
	const scope = {
		...buildBareScope(outer.spans),
		vars: outer.vars,
		...child,
		dead: new Set([...child.dead, ...vars.keys()]),
	};
	const locals = new Map(child.locals);
	const dead = new Set(child.dead);
	for (const [name, word] of vars) {
		const raw = word?.slice(word.indexOf("=") + 1);
		const val = raw === undefined ? null : assignedValue(raw, scope);
		if (val) {
			locals.set(name, val);
			dead.delete(name);
		} else {
			locals.delete(name);
			dead.add(name);
		}
	}
	return { ...scope, locals, dead, emptyNames: [] };
}

/**
 * #6814, #6995
 * @param {Scope} outer @param {LaunchEnv} launch
 * @param {InheritedReading} reading
 * @param {string[]} typedWords
 * @returns {Map<string, string | null>}
 */
function buildInheritedEnv(outer, launch, reading, typedWords) {
	/** @type {Map<string, string | null>} */
	const env = new Map();
	const wholeCommand = reading === "whole-command";
	if (wholeCommand && SOURCING_RE.test(outer.subject)) return env;
	const childValue = wholeCommand
		? (/** @type {Scope} */ o, /** @type {string} */ name) =>
				inheritedValue(o, name, typedWords)
		: atLaunchValue;
	const isPort = (/** @type {string} */ name) =>
		outer.vars[name] !== undefined && !outer.dead.has(name);
	const crosses = crossesChildShell(
		launch,
		(name) => outer.exported.has(name) || isPort(name),
	);
	for (const name of new Set([...Object.keys(outer.vars), ...outer.exported]))
		if (crosses(name)) env.set(name, childValue(outer, name));
	return env;
}

/** #7038 @param {Scope} outer @param {string} name @returns {string | null} */
function atLaunchValue(outer, name) {
	if (!outer.exported.has(name))
		return outer.locals.has(name) ? null : (outer.vars[name] ?? null);
	return Array.isArray(outer.locals.get(name))
		? null
		: lookupVar(name, outer, "verbatim");
}

/**
 * #6814 #7494
 * @param {Scope} outer @param {string} name @param {string[]} typedWords
 * @returns {string | null}
 */
function inheritedValue(outer, name, typedWords) {
	const unharvested = outer.exported.has(name)
		? (outer.harvested.get(name) ?? 0)
		: 0;
	const typed = typedWords.reduce((n, w) => n + bareMentions(name, w), 0);
	return bareMentions(name, outer.subject) - typed === unharvested
		? atLaunchValue(outer, name)
		: null;
}

/** @param {GitTarget} git @param {Walk} walk @param {string} pwd */
function unresolvedDetail(git, walk, pwd) {
	const t = git.written || git.tree || walk.cwdLost;
	const typed = asWritten(t || "<unknown>", walk.scope.spans);
	return `target=${typed} pwd=${pwd} cwd=${cwdOf(walk) || "<unknown>"}`;
}

/** @param {string[]} emptyVars */
function unsetText(emptyVars) {
	const names = [...new Set(emptyVars)];
	if (names.length === 0) return "";
	const list = names.map((n) => `\`$${n}\``).join(", ");
	const verb = names.length === 1 ? "is" : "are";
	return `${list} ${verb} unset in this call; shell variables do not carry over between Bash calls.\n\n`;
}

/**
 * @param {RedirectEntry[]} redirs
 * @param {Scope} scope
 * @param {(word: string) => string} resolveAbs
 * @returns {Redirect[]}
 */
function parseRedirects(redirs, scope, resolveAbs) {
	return redirs.map((entry) => parseRedirect(entry, scope, resolveAbs));
}

/**
 * @param {RedirectEntry} entry
 * @param {Scope} scope
 * @param {(word: string) => string} resolveAbs
 * @returns {Redirect}
 */
function parseRedirect({ fd: written, op, target }, scope, resolveAbs) {
	const operatorKind = REDIRECT_OPERATOR_KINDS[op];
	const { kind, fd: given } =
		operatorKind === "descriptor-copy"
			? parseDescriptorCopy(op, written, target, scope)
			: { kind: operatorKind, fd: written };
	const fd = given || (op.startsWith("<") ? "0" : "1");
	if (kind !== "read" && !isWriteRedirect(kind))
		return { fd, kind, target, path: "" };
	const held = heldSpan(target, scope.spans);
	if (held !== undefined && isProcessSubstitution(held))
		return { fd, kind: "pipe", target, path: "" };
	return { fd, kind, target, path: resolveAbs(target) };
}

/**
 * @param {string} op
 * @param {string} fd
 * @param {string} target
 * @param {Scope} scope
 * @returns {{ kind: RedirectKind, fd: string }}
 */
function parseDescriptorCopy(op, fd, target, scope) {
	const word = resolveWord(target, scope) ?? "1";
	if (word === "-") return { kind: "close", fd };
	if (/^[0-9]+-?$/.test(word)) return { kind: "copy", fd };
	if (op === ">&" && !fd) return { kind: "truncate", fd: "&" };
	return { kind: "read", fd };
}

/** @param {string} raw @param {Scope} scope */
function assignedValue(raw, scope) {
	if (!raw) return "";
	const whole = wholeArrayRef(raw, scope.spans);
	if (whole !== null) return lookupVar(whole, scope, "assign");
	const r = pathArg(raw, scope);
	if (!r) return assignedText(raw, scope);
	return "path" in r ? r.path : "";
}

/**
 * #6852
 * @param {string} raw @param {Scope} scope
 */
function assignedText(raw, scope) {
	const opened = openWord(raw, scope);
	if (opened === null || opened.includes("\\")) return null;
	return expandMasked(opened, scope, "verbatim") || null;
}

const WHOLE_ARRAY_RE = new RegExp(`^\\$\\{(${NAME}\\[[@*]\\])\\}$`);

/**
 * #6832
 * @param {string} raw @param {string[]} spans
 */
function wholeArrayRef(raw, spans) {
	const held = heldSpan(raw, spans) ?? raw;
	const opened = held.startsWith('"') ? held.slice(1) : held;
	const m = WHOLE_ARRAY_RE.exec(opened);
	return m === null ? null : requiredGroup(m, 1, WHOLE_ARRAY_RE);
}

/**
 * #6847
 * @param {Scope} scope @param {string} name @param {ScopeValue | null} val
 */
function recordAssignment(scope, name, val) {
	if (val === null) {
		scope.locals.delete(name);
		scope.dead.add(name);
		return;
	}
	scope.dead.delete(name);
	scope.locals.set(name, val);
}

/**
 * @param {string[]} words
 * @param {Redirect[]} redirects
 * @param {{ spans: string[], resolveAbs: (w: string) => string, resolve: (w: string) => string | null, isDir: (p: string) => boolean }} ctx
 * @param {TargetOpts} [opts]
 * @returns {WriteTarget[]}
 */
function writeTargets(
	words,
	redirects,
	ctx,
	{ creates = false, redirects: withRedirects = true } = {},
) {
	/** @type {WriteTarget[]} */
	const rows = [];
	let route = "redirect";
	/** @type {AddTarget} */
	const add = (mode, target, path = ctx.resolveAbs(target)) => {
		rows.push({ mode, route, target, path });
	};
	if (withRedirects)
		for (const r of redirects)
			if (isWriteRedirect(r.kind)) add("write", r.target, r.path);
	const [command, ...args] = words;
	if (command === undefined) return rows;
	const head = literal(command, ctx.spans);
	if (!head.known) return rows;
	const base = basename(head.text);
	if (base === "git") {
		const git = gitRunAt(words, ctx);
		const [sub] = git.args;
		route = sub === undefined ? base : `git ${typedText(sub, ctx)}`;
		gitTargets(
			git.args,
			(mode, target, path = git.resolveAbs(target)) => add(mode, target, path),
			ctx,
		);
		return rows;
	}
	route = base;
	COMMAND_TARGETS.get(base)?.(args, add, ctx);
	if (creates) CREATE_TARGETS.get(base)?.(args, add, ctx);
	return rows;
}

/**
 * #7678
 * @param {string[]} words @param {TargetCtx} ctx
 */
function gitRunAt(words, ctx) {
	/** @type {string[]} */
	const dirs = [];
	const at = stepGitOptions(words, ctx.spans, (w, next) => {
		if (w === "-C" && next !== undefined) dirs.push(next);
	});
	return {
		args: words.slice(at),
		/** @param {string} target */
		resolveAbs: (target) => resolveUnderDirs(dirs, target, ctx),
	};
}

/**
 * @param {string[]} dirs @param {string} target @param {TargetCtx} ctx
 * @returns {string}
 */
function resolveUnderDirs(dirs, target, ctx) {
	/** @type {string | null} */
	let base = null;
	for (const dir of dirs) {
		const p = ctx.resolve(dir);
		if (p === null) return "";
		if (p === "") continue;
		base =
			base === null || p.startsWith("/")
				? ctx.resolveAbs(dir)
				: normAbs(`${base}/${p}`);
		if (!base) return "";
	}
	if (base === null) return ctx.resolveAbs(target);
	const p = ctx.resolve(target);
	if (!p) return "";
	return p.startsWith("/") ? normAbs(p) : normAbs(`${base}/${p}`);
}

/**
 * @typedef {{ spans: string[], resolveAbs: (w: string) => string, resolve: (w: string) => string | null, isDir: (p: string) => boolean }} TargetCtx
 */

/**
 * @typedef {(mode: WriteTarget["mode"], target: string, path?: string) => void} AddTarget
 */

/**
 * @type {Map<string, (args: string[], add: AddTarget, ctx: TargetCtx) => void>}
 */
const COMMAND_TARGETS = new Map([
	["cp", (args, add, ctx) => copyTargets("cp", args, add, ctx)],
	["mv", (args, add, ctx) => copyTargets("mv", args, add, ctx)],
	["sed", (args, add, ctx) => editTargets(SED_SYNTAX, args, add, ctx)],
	["perl", (args, add, ctx) => editTargets(PERL_SYNTAX, args, add, ctx)],
	[
		"truncate",
		(args, add, ctx) =>
			bareTargets(
				{ mode: "write", skip: ["-s", "--size", "-r", "--reference"] },
				args,
				add,
				ctx,
			),
	],
	[
		"tee",
		(args, add, ctx) =>
			bareTargets({ mode: "write", skip: [] }, args, add, ctx),
	],
	["rm", (args, add, ctx) => bareTargets(DELETES, args, add, ctx)],
]);

/**
 * @type {Map<string, (args: string[], add: AddTarget, ctx: TargetCtx) => void>}
 */
const CREATE_TARGETS = new Map([
	["ln", (args, add, ctx) => linkTargets(args, add, ctx)],
	[
		"mkdir",
		(args, add, ctx) =>
			bareTargets(
				{ mode: "write", skip: ["-m", "--mode", "--context"] },
				args,
				add,
				ctx,
			),
	],
	["npm", (args, add, ctx) => npmPrefixTargets(args, add, ctx)],
]);

/** @param {string[]} args @param {AddTarget} add @param {TargetCtx} ctx */
function linkTargets(args, add, ctx) {
	const { dest, srcs } = parseCopyArgs(args, ctx);
	const [only, ...more] = srcs;
	if (dest || only === undefined || more.length > 0)
		return copyTargets("ln", args, add, ctx);
	addIntoTarget(only, { base: ".", dpath: ctx.resolveAbs(".") }, add, ctx);
}

const PREFIX_INSTALLS = new Set([
	"install",
	"ci",
	"install-test",
	"install-ci-test",
	"update",
]);

const PREFIX_OPTION = "--prefix=";

/** @param {string[]} args @param {AddTarget} add @param {TargetCtx} ctx */
function npmPrefixTargets(args, add, ctx) {
	const { npmCanon, treeCommandOf, verbOf } = require("./npm-options.js");
	const canon = npmCanon(args.map((w) => typedText(w, ctx)));
	const verb = verbOf(canon);
	if (verb === undefined) return;
	if (!PREFIX_INSTALLS.has(treeCommandOf(verb.value) ?? "")) return;
	for (const opt of canon) {
		if (!opt.startsWith(PREFIX_OPTION)) continue;
		const target = `${opt.slice(PREFIX_OPTION.length)}/node_modules`;
		add("write", target, /[$`]/.test(target) ? "" : ctx.resolveAbs(target));
	}
}

/** @param {string} w @param {TargetCtx} ctx */
const typedText = (w, ctx) => typedWord(w, ctx.spans);

/** @param {string[]} args @param {AddTarget} add @param {TargetCtx} ctx */
function gitTargets(args, add, ctx) {
	const [sub, ...rest] = args;
	const texts = rest.map((w) => typedText(w, ctx));
	const verb = sub === undefined ? "" : typedText(sub, ctx);
	if (verb === "restore") {
		const staged = texts.includes("--staged") || texts.includes("-S");
		const worktree = texts.includes("--worktree") || texts.includes("-W");
		if (!staged || worktree)
			bareTargets(
				{ mode: "write", skip: ["-s", "--source", "--pathspec-from-file"] },
				rest,
				add,
				ctx,
			);
	} else if (verb === "checkout") {
		const sep = texts.indexOf("--");
		if (sep >= 0) for (const w of rest.slice(sep + 1)) add("write", w);
	} else if (verb === "mv" || verb === "rm")
		bareTargets(DELETES, rest, add, ctx);
}

/** @typedef {{ mode: "write" | "delete", skip: string[] }} BareReading */

/** @type {BareReading} */
const DELETES = { mode: "delete", skip: [] };

/**
 * @param {BareReading} reading @param {string[]} ws @param {AddTarget} add @param {TargetCtx} ctx
 */
function bareTargets({ mode, skip }, ws, add, ctx) {
	let value = false;
	let sep = false;
	for (const w of ws) {
		const text = typedText(w, ctx);
		if (value) {
			value = false;
			continue;
		}
		if (!sep && text === "--") {
			sep = true;
			continue;
		}
		if (!sep && text.startsWith("-")) {
			value = skip.includes(text);
			continue;
		}
		add(mode, w);
	}
}

/**
 * @typedef {{ takesWord: boolean, givesProgram: boolean, inPlace: boolean }} LongOption
 * @typedef {{ inPlace: boolean, givesProgram: boolean, takesNext: boolean }} OptionRead
 * @typedef {{ takesWord: string, takesRest: string, takesDigits: string,
 *   takesModule: string, endsAtSpace: string, spaceResumes: boolean,
 *   givesProgram: string, permutes: boolean,
 *   long: Map<string, LongOption> }} EditorSyntax
 */

/** @type {LongOption} */
const LONG_FLAG = { takesWord: false, givesProgram: false, inPlace: false };

/** @type {EditorSyntax} */
const SED_SYNTAX = {
	takesWord: "efl",
	takesRest: "i",
	takesDigits: "",
	takesModule: "",
	endsAtSpace: "",
	spaceResumes: false,
	givesProgram: "ef",
	permutes: true,
	long: new Map([
		["--expression", { ...LONG_FLAG, takesWord: true, givesProgram: true }],
		["--file", { ...LONG_FLAG, takesWord: true, givesProgram: true }],
		["--line-length", { ...LONG_FLAG, takesWord: true }],
		["--in-place", { ...LONG_FLAG, inPlace: true }],
		...[
			"--binary",
			"--debug",
			"--follow-symlinks",
			"--help",
			"--null-data",
			"--posix",
			"--quiet",
			"--regexp-extended",
			"--sandbox",
			"--separate",
			"--silent",
			"--unbuffered",
			"--version",
			"--zero-terminated",
		].map((name) => /** @type {[string, LongOption]} */ ([name, LONG_FLAG])),
	]),
};

/** @type {EditorSyntax} */
const PERL_SYNTAX = {
	takesWord: "eEI",
	takesRest: "imMx",
	takesDigits: "0l",
	takesModule: "d",
	endsAtSpace: "CDF",
	spaceResumes: true,
	givesProgram: "eE",
	permutes: false,
	long: new Map(),
};

/**
 * @param {EditorSyntax} syntax @param {string[]} ws @param {AddTarget} add
 * @param {TargetCtx} ctx
 */
function editTargets(syntax, ws, add, ctx) {
	/** @type {OptionRead} */
	const seen = { inPlace: false, givesProgram: false, takesNext: false };
	let options = true;
	/** @type {string[]} */
	const operands = [];
	for (const w of ws) {
		const text = typedText(w, ctx);
		if (seen.takesNext) {
			seen.takesNext = false;
		} else if (!options || text === "-" || !text.startsWith("-")) {
			operands.push(w);
			options &&= syntax.permutes;
		} else if (text === "--") {
			options = false;
		} else {
			const opt = parseOption(syntax, text);
			seen.inPlace ||= opt.inPlace;
			seen.givesProgram ||= opt.givesProgram;
			seen.takesNext = opt.takesNext;
		}
	}
	if (!seen.inPlace) return;
	// #5942
	for (const w of seen.givesProgram ? operands : operands.slice(1))
		add("write", w);
}

/** @param {EditorSyntax} syntax @param {string} w @returns {OptionRead} */
function parseOption(syntax, w) {
	if (!w.startsWith("--")) return parseBundle(syntax, w);
	const eq = w.indexOf("=");
	const opt = longOption(syntax.long, eq < 0 ? w : w.slice(0, eq));
	if (!opt) return { inPlace: false, givesProgram: true, takesNext: false };
	return {
		inPlace: opt.inPlace,
		givesProgram: opt.givesProgram,
		takesNext: opt.takesWord && eq < 0,
	};
}

/** @param {Map<string, LongOption>} long @param {string} name */
function longOption(long, name) {
	const exact = long.get(name);
	if (exact) return exact;
	const [only, ...more] = [...long.keys()].filter((k) => k.startsWith(name));
	return only && more.length === 0 ? long.get(only) : undefined;
}

/** @param {EditorSyntax} syntax @param {string} w @returns {OptionRead} */
function parseBundle(syntax, w) {
	const read = { inPlace: false, givesProgram: false, takesNext: false };
	for (let i = 1; i < w.length; i = nextSwitch(syntax, w, i)) {
		const ch = w.charAt(i);
		read.inPlace ||= ch === "i";
		if (syntax.takesWord.includes(ch)) {
			read.givesProgram = syntax.givesProgram.includes(ch);
			read.takesNext = i === w.length - 1;
			break;
		}
	}
	return read;
}

/** @param {EditorSyntax} syntax @param {string} w @param {number} at */
function nextSwitch(syntax, w, at) {
	const ch = w.charAt(at);
	const end = w.length;
	if (syntax.takesRest.includes(ch)) return end;
	if (syntax.takesModule.includes(ch) && /^t?[:=]/.test(w.slice(at + 1)))
		return end;
	if (syntax.takesDigits.includes(ch)) return digitsEnd(w, at);
	if (syntax.endsAtSpace.includes(ch)) {
		const space = w.indexOf(" ", at);
		return space < 0 ? end : space;
	}
	if (ch !== " " || !syntax.spaceResumes) return at + 1;
	let i = at;
	while (w.charAt(i) === " ") i++;
	return w.charAt(i) === "-" ? i + 1 : end;
}

/** @param {string} w @param {number} at */
function digitsEnd(w, at) {
	const hex = w.charAt(at) === "0" && /[xX]/.test(w.charAt(at + 1));
	const digit = hex ? /[0-9a-fA-F]/ : /[0-7]/;
	let end = at + (hex ? 2 : 1);
	while (end < w.length && digit.test(w.charAt(end))) end++;
	return end;
}

/**
 * @param {string} prog
 * @param {string[]} args
 * @param {AddTarget} add
 * @param {TargetCtx} ctx
 */
function copyTargets(prog, args, add, ctx) {
	const picked = pickDestination(parseCopyArgs(args, ctx));
	if (!picked) return;
	const { srcs, dest } = picked;
	const dpath =
		dest.typed && EXPANDS.test(dest.text) ? "" : ctx.resolveAbs(dest.text);
	const lit = literal(dest.text, ctx.spans).text;
	if (!lit && !dpath) return;
	const into = isDirectoryDest(dpath, lit, ctx) || dest.into;
	const dir = { base: dest.text.replace(/\/$/, ""), dpath };
	for (const src of srcs) {
		if (into) addIntoTarget(src, dir, add, ctx);
		if (prog === "mv") add("move-source", src);
	}
	if (!into) add("write", dest.text, dpath);
}

const EXPANDS = /[$~`\\'"*?[{\s]/;

/** @typedef {"target" | "skip"} CopyValue */

/** @type {{ name: string, min: number, value: CopyValue }[]} */
const COPY_LONG_VALUE_FLAGS = [
	{ name: "--target-directory", min: 3, value: "target" },
	{ name: "--suffix", min: 4, value: "skip" },
];

/** @type {Map<string, CopyValue>} */
const COPY_SHORT_VALUE_FLAGS = new Map([
	["t", "target"],
	["S", "skip"],
]);

/**
 * @param {string} text
 * @returns {{ value: CopyValue | null, attached: string | null }}
 */
function parseCopyOption(text) {
	if (text.startsWith("--")) {
		const eq = text.indexOf("=");
		const name = eq < 0 ? text : text.slice(0, eq);
		const flag = COPY_LONG_VALUE_FLAGS.find(
			(f) => name.length >= f.min && f.name.startsWith(name),
		);
		return {
			value: flag ? flag.value : null,
			attached: eq < 0 ? null : text.slice(eq + 1),
		};
	}
	for (let i = 1; i < text.length; i++) {
		const value = COPY_SHORT_VALUE_FLAGS.get(text.charAt(i));
		if (value) return { value, attached: text.slice(i + 1) || null };
	}
	return { value: null, attached: null };
}

/** @param {string[]} args @param {TargetCtx} ctx */
function parseCopyArgs(args, ctx) {
	let target = { dest: "", typed: false };
	/** @type {string[]} */
	const srcs = [];
	/** @type {CopyValue | null} */
	let pending = null;
	let operands = false;
	for (const w of args) {
		if (pending) {
			if (pending === "target") target = { dest: w, typed: false };
			pending = null;
			continue;
		}
		const text = typedText(w, ctx);
		if (operands || !text.startsWith("-")) {
			srcs.push(w);
			continue;
		}
		if (text === "--") operands = true;
		const { value, attached } = parseCopyOption(text);
		if (attached === null) pending = value;
		else if (value === "target") target = attachedTarget(w, text, attached);
	}
	return { ...target, srcs };
}

/** @param {string} w @param {string} text @param {string} attached */
function attachedTarget(w, text, attached) {
	const at = text.length - attached.length;
	const typed = !w.startsWith(text.slice(0, at));
	return { dest: typed ? attached : w.slice(at), typed };
}

/** @param {{ dest: string, typed: boolean, srcs: string[] }} parsed */
function pickDestination({ dest, typed, srcs }) {
	if (dest) return { srcs, dest: { text: dest, typed, into: true } };
	if (srcs.length < 2) return null;
	const last = srcs.pop();
	if (last === undefined) return null;
	return { srcs, dest: { text: last, typed: false, into: srcs.length >= 2 } };
}

/** @param {string} dpath @param {string} lit @param {TargetCtx} ctx */
const isDirectoryDest = (dpath, lit, ctx) =>
	Boolean(dpath && ctx.isDir(dpath)) || lit.endsWith("/");

/**
 * @param {string} src
 * @param {{ base: string, dpath: string }} dir
 * @param {AddTarget} add
 * @param {TargetCtx} ctx
 */
function addIntoTarget(src, { base, dpath }, add, ctx) {
	const name = literal(src, ctx.spans);
	const tgt = `${base}/${basename(name.known ? name.text : src)}`;
	const rsrc = ctx.resolve(src) ?? name.text;
	add("write", tgt, dpath && rsrc ? normAbs(`${dpath}/${basename(rsrc)}`) : "");
}

/**
 * @typedef {import("./shell-words.js").Unwrapped} Unwrapped
 * @typedef {import("./shell-words.js").WordRead} WordRead
 * @typedef {import("./shell-words.js").EnvClear} EnvClear
 * @typedef {import("./shell-words.js").RunEnv} RunEnv
 * @typedef {import("./shell-words.js").ChdirLaunch} ChdirLaunch
 * @typedef {import("./shell-words.js").WrapperGrammar} WrapperGrammar
 * @typedef {import("./shell-words.js").WrapperOption} WrapperOption
 * @typedef {import("./shell-words.js").Launched} Launched
 * @typedef {import("./shell-words.js").ScriptLaunch} ScriptLaunch
 */

/** @typedef {Unwrapped & { stdin: string | null, wordAt?: (number | null)[], keyword?: true }} PendingRun */

/**
 * @param {string[]} words
 * @param {string[]} spans
 * @param {string[]} [judged]
 * @param {{ stdin?: string | null, lastpipeEnv?: boolean, fromArgv?: boolean, keyword?: boolean }} [launch]
 * @returns {[Unwrapped, ...Unwrapped[]]}
 */
function unwrap(
	words,
	spans,
	judged = [],
	{ stdin = null, lastpipeEnv = false, fromArgv = false, keyword = false } = {},
) {
	/** @type {PendingRun[]} */
	const pending = [];
	const bare = buildBareRun(words);
	const launched = lastpipeEnv
		? { ...bare, lastpipeEnv: /** @type {const} */ (true) }
		: bare;
	const first = stripRun(launched, {
		spans,
		judged,
		pending,
		stdin,
		fromArgv,
		keyword,
	});
	/** @type {Unwrapped[]} */
	const later = [];
	for (let run = pending.shift(); run !== undefined; run = pending.shift())
		later.push(
			stripRun(run, {
				spans,
				judged,
				pending,
				stdin: run.stdin,
				fromArgv,
				keyword,
			}),
		);
	return [first, ...later];
}

/** @param {string[]} argv @returns {Unwrapped[]} */
function unwrapArgv(argv) {
	/** @type {string[]} */
	const spans = [];
	return unwrap(argv, spans, [], { fromArgv: true });
}

/**
 * @param {Unwrapped & Pick<PendingRun, "wordAt" | "keyword">} run
 * @param {{ spans: string[], judged: string[], pending: PendingRun[], stdin: string | null, fromArgv: boolean, keyword: boolean }} with
 * @returns {Unwrapped}
 */
function stripRun(run, { spans, judged, pending, stdin, fromArgv, keyword }) {
	const st = buildStrip(run, judged, pending, { stdin, fromArgv, keyword });
	stripWrappers(st, spans);
	return {
		words: fromArgv ? argvRunWords(st, spans) : st.ws,
		wrapperWords: st.wrapperWords,
		typedWrappers: st.typedWrappers,
		chdirs: st.chdirs,
		unread: st.unread,
		watched: st.watched,
		launched: st.launched,
		fallback: st.fallback,
		envClears: st.envClears,
		scriptVars: st.scriptVars,
		scriptEnv: st.scriptEnv,
		...(st.stdinScriptUnread && {
			stdinScriptUnread: /** @type {const} */ (true),
		}),
	};
}

/**
 * #7495
 * @param {Strip} st
 * @param {string[]} spans
 */
const argvRunWords = (st, spans) =>
	st.ws.map((_, k) => stripWordRead(st, k, spans).text);

/** @param {Strip} st @param {string[]} spans */
function stripWrappers(st, spans) {
	for (let first = st.ws[0]; first !== undefined; first = st.ws[0]) {
		st.stepAt = st.wordAt;
		const step = stripOne(st, first, spans);
		noteWrapper(st, st.wordAt);
		if (step === "cut") drop(st, st.ws.length);
		if (step !== "next") break;
	}
}

/** @param {Strip} st @param {(number | null)[]} left */
function noteWrapper(st, left) {
	const kept = new Set(left);
	const took = typedIndices(st.stepAt).filter((i) => !kept.has(i));
	if (took.length > 0) st.typedWrappers = [...st.typedWrappers, took];
	st.stepAt = left;
}

/** @param {string[]} words @param {string[]} spans */
function buildStrippedRun(words, spans) {
	const st = buildStrip(buildBareRun(words), [], []);
	stripWrappers(st, [...spans]);
	return st;
}

/** @param {string[]} words @param {string[]} spans */
const isScriptNext = (words, spans) =>
	buildStrippedRun(words, spans).awaitsScript;

/** @param {string[]} words @param {string[]} spans */
function isShellScriptNext(words, spans) {
	return isShellScriptHead(buildStrippedRun(words, spans), spans);
}

/** @param {Strip} st @param {string[]} spans @returns {boolean} */
function isShellScriptHead(st, spans) {
	const [head] = decodedWords(st.ws, spans);
	return (
		head !== undefined &&
		isShellStringAwaited(
			afterSlash(head),
			st.ws.slice(1).map(unglobbedText(spans)),
		)
	);
}

/**
 * @param {string[]} words
 * @returns {Unwrapped}
 */
const buildBareRun = (words) => ({
	words,
	wrapperWords: [],
	typedWrappers: [],
	chdirs: [],
	unread: [],
	watched: false,
	launched: null,
	fallback: null,
	envClears: [],
	scriptVars: null,
	scriptEnv: null,
});

/**
 * @param {Unwrapped & Pick<PendingRun, "wordAt" | "keyword">} run
 * @param {string[]} judged
 * @param {PendingRun[]} pending
 * @param {{ stdin?: string | null, fromArgv?: boolean, keyword?: boolean }} [launch]
 * @returns {Strip}
 */
const buildStrip = (
	run,
	judged,
	pending,
	{ stdin = null, fromArgv = false, keyword = false } = {},
) => ({
	ws: [...run.words],
	keyword: keyword || run.keyword === true,
	wordAt:
		run.wordAt ?? run.words.map((_, i) => (run.launched === null ? i : null)),
	fromArgv,
	judged,
	inEnv: false,
	unplacedReset: run.unplacedReset ?? false,
	lastpipeEnv: run.lastpipeEnv ?? false,
	execs: false,
	awaitsScript: false,
	script: null,
	wrapperWords: [...run.wrapperWords],
	typedWrappers: run.typedWrappers,
	stepAt: [],
	chdirs: [...run.chdirs],
	unread: [...run.unread],
	watched: run.watched,
	launched: run.launched,
	envClears: [...run.envClears],
	keepsEnv: false,
	preserved: [],
	unitOptions: [],
	scriptVars: run.scriptVars,
	scriptEnv: run.scriptEnv,
	stdin,
	stdinScriptUnread: false,
	pending,
	fallback: run.fallback,
});

/** @param {Strip} st @param {number} n */
function drop(st, n) {
	st.ws = st.ws.slice(n);
	st.wordAt = st.wordAt.slice(n);
}

/**
 * @param {Strip} st
 * @param {string[]} words
 * @param {number | null} wordAt
 */
function prepend(st, words, wordAt) {
	st.ws = [...words, ...st.ws];
	st.wordAt = [...words.map(() => wordAt), ...st.wordAt];
}

/** @param {Strip} st @param {string[]} words */
function replaceWithScript(st, words) {
	st.ws = words;
	st.wordAt = words.map(() => null);
}

/** @param {(number | null)[]} wordAt @returns {number[]} */
const typedIndices = (wordAt) => wordAt.flatMap((i) => (i === null ? [] : [i]));

/**
 * @typedef {object} Strip
 * @property {string[]} ws
 * @property {(number | null)[]} wordAt
 * @property {boolean} fromArgv #7250
 * @property {boolean} keyword #7357
 * @property {number[][]} typedWrappers
 * @property {(number | null)[]} stepAt
 * @property {string[]} judged
 * @property {boolean} inEnv
 * @property {boolean} unplacedReset
 * @property {boolean} lastpipeEnv
 * @property {EnvClear[]} envClears
 * @property {boolean} keepsEnv
 * @property {string[]} preserved
 * @property {string[]} unitOptions
 * @property {string[]} wrapperWords
 * @property {Chdir[]} chdirs
 * @property {string[]} unread
 * @property {boolean} watched
 * @property {PendingRun[]} pending
 * @property {boolean} execs
 * @property {boolean} awaitsScript
 * @property {string | null} script
 * @property {Launched | null} launched
 * @property {Map<string, string | null> | null} scriptVars
 * @property {ChdirLaunch | null} scriptEnv
 * @property {string | null} stdin
 * @property {boolean} stdinScriptUnread
 * @property {FallbackPath | null} fallback
 */

/**
 * @param {Strip} st
 * @param {string} first
 * @param {string[]} spans
 * @returns {"next" | "done" | "cut"}
 */
function stripOne(st, first, spans) {
	const { text } = literal(first, spans);
	if (st.inEnv && text.includes("=")) {
		st.wrapperWords.push(isAssignment(first) ? first : text);
		drop(st, 1);
		return "next";
	}
	const w = isAssignment(text) ? text : afterSlash(text);
	if (w === "bg-run.sh") {
		if (st.ws[1] !== "run" || st.ws.length < 3) return "done";
		st.inEnv = false;
		drop(st, 3);
		return "next";
	}
	const ended = stripFindIn(st, w, spans);
	if (ended !== null) return ended;
	const shell = stripShellIn(st, w, spans);
	if (shell !== null) return shell;
	const wrapper = WRAPPERS.get(w);
	if (!wrapper) return queuePastVanishableHead(st, first, spans);
	st.inEnv = w === "env" || w === "sudo";
	drop(st, 1);
	if (!sweepWrapperFlags(st, wrapper, spans)) return "cut";
	if (st.ws.length < wrapper.positionals) return "cut";
	drop(st, wrapper.positionals);
	return stepAfterFlags(st, wrapper, spans);
}

const LONE_PARAM = new RegExp(`^\\$(\\{?)(${NAME})(\\}?)$`);

const PLAIN_VALUE = /^[A-Za-z0-9_./:@%+,-]+$/;

/**
 * #7277
 * @param {Map<string, string | null> | null} vars @param {string} head
 */
function isSetInScript(vars, head) {
	const m = LONE_PARAM.exec(head);
	if (m === null) return false;
	const opensBrace = requiredGroup(m, 1, LONE_PARAM) === "{";
	if (opensBrace !== (requiredGroup(m, 3, LONE_PARAM) === "}")) return false;
	const assigned = vars?.get(requiredGroup(m, 2, LONE_PARAM));
	if (typeof assigned !== "string") return false;
	const at = parseAssignment(assigned);
	return at !== null && PLAIN_VALUE.test(assigned.slice(at.valueStart));
}

/**
 * #7349
 * @param {string} head
 */
const hasNoOuterExpansion = (head) => !head.includes(UNKNOWN_IN_SCRIPT);

/**
 * #7209, #7349, #7357
 * @param {Strip} st @param {string} first @param {string[]} spans
 * @returns {"done"}
 */
function queuePastVanishableHead(st, first, spans) {
	if (
		st.ws.length < 2 ||
		(!st.keyword &&
			parseAssignment(entryAt(st.ws, 1, "word")) !== null &&
			hasNoOuterExpansion(first)) ||
		!isVanishable(first, spans) ||
		isSetInScript(st.scriptVars, first)
	)
		return "done";
	st.pending.unshift({
		...buildPendingRun(st, {
			words: st.ws.slice(1),
			wordAt: st.wordAt.slice(1),
			leading: [],
			chdirs: [],
			unread: [],
			stdin: st.stdin,
			lastpipeEnv: st.lastpipeEnv,
			fallback: null,
			envClears: [],
			vars: st.scriptVars,
		}),
		keyword: true,
	});
	return "done";
}

/**
 * @param {Strip} st
 * @param {string} w
 * @param {string[]} spans
 * @returns {"done" | null}
 */
function stripFindIn(st, w, spans) {
	if (w === "find") queueFindExecs(st, spans);
	return w === "find" || st.judged.includes(w) ? "done" : null;
}

const FIND_EXEC_ACTIONS = ["-exec", "-ok", "-execdir", "-okdir"];
const FIND_DIR_ACTIONS = ["-execdir", "-okdir"];
const FIND_BATCH_ACTIONS = ["-exec", "-execdir"];

const FIND_VALUED = new Set(
	"-amin -anewer -f -xattrname -atime -cmin -cnewer -context -ctime -files0-from -fls -fprint -fprint0 -fstype -gid -group -ilname -iname -inum -ipath -iregex -iwholename -links -lname -maxdepth -mindepth -mmin -mtime -name -newer -path -perm -printf -regex -regextype -samefile -size -type -uid -used -user -wholename -xtype".split(
		" ",
	),
);

/** @param {string} primary @returns {number} */
function findValueCount(primary) {
	if (primary === "-fprintf") return 2;
	return FIND_VALUED.has(primary) || /^-newer[aBcmt][aBcmt]$/.test(primary)
		? 1
		: 0;
}

/**
 * find refuses an action not ended by `;` (or `{} +` on -exec, -execdir):
 * https://www.gnu.org/software/findutils/manual/html_node/find_html/Single-File.html
 * @param {Strip} st
 * @param {string[]} spans
 */
function queueFindExecs(st, spans) {
	const lits = st.ws.map((_, k) => stripWordRead(st, k, spans));
	const texts = lits.map((l) => l.text);
	const [startsFrom, startsEnd] = findStartRange(st.ws.slice(1), spans);
	const starts = st.ws.slice(1 + startsFrom, 1 + startsEnd).map((word, k) => ({
		word,
		read: stripWordRead(st, 1 + startsFrom + k, spans),
	}));
	const execDirs = buildStartDirs(starts);
	/** @type {PendingRun[]} */
	const runs = [];
	for (let i = 1; i < texts.length; i++) {
		const action = texts[i];
		if (action === undefined) break;
		if (!FIND_EXEC_ACTIONS.includes(action)) {
			i += findValueCount(action);
			continue;
		}
		const ends = findActionEnds(lits, i, FIND_BATCH_ACTIONS.includes(action));
		const [first] = ends;
		if (first === undefined) return;
		const moves = FIND_DIR_ACTIONS.includes(action) ? execDirs : [[]];
		for (const end of ends)
			for (const chdirs of moves)
				runs.push(
					buildPendingRun(st, {
						words: st.ws.slice(i + 1, end),
						leading: [],
						chdirs,
						unread: [],
						stdin: null,
						lastpipeEnv: st.lastpipeEnv,
						fallback: null,
						envClears: [],
						vars: st.scriptVars,
					}),
				);
		i = first;
	}
	st.pending.unshift(...runs);
}

/**
 * @param {WordRead[]} read
 * @param {number} at
 * @param {boolean} batches
 * @returns {number[]}
 */
function findActionEnds(read, at, batches) {
	/** @type {number[]} */
	const ends = [];
	for (let j = at + 1; j < read.length; j++) {
		const { text, known } = read[j] ?? { text: "", known: true };
		if (!known) ends.push(j);
		else if (
			text === ";" ||
			(batches && text === "+" && read[j - 1]?.text === "{}")
		)
			return [...ends, j];
	}
	return ends;
}

/**
 * #7256
 * @param {Strip} st
 * @param {number} k
 * @param {string[]} spans
 * @returns {WordRead}
 */
function stripWordRead(st, k, spans) {
	const word = st.ws[k] ?? "";
	return isArgvWord(st, k) ? { text: word, known: true } : literal(word, spans);
}

/** @param {Strip} st @param {number} k */
const isArgvWord = (st, k) => st.fromArgv && st.wordAt[k] != null;

/**
 * @param {{ word: string, read: WordRead }[]} starts
 * @returns {Chdir[][]}
 */
function buildStartDirs(starts) {
	/** @type {Map<string, Chdir[]>} */
	const moves = new Map();
	const dot = { word: ".", read: { text: ".", known: true } };
	for (const { word: start, read } of starts.length > 0 ? starts : [dot]) {
		moves.set(start, [{ dir: start, read: false, holds: "always" }]);
		const { text, known } = read;
		const parent = posix.dirname(text);
		if (known && parent !== text)
			moves.set(`/${parent}`, [{ dir: parent, read: true, holds: "always" }]);
	}
	return [...moves.values()];
}

/**
 * @param {Strip} st
 * @param {{ words: string[], leading: string[], chdirs: Chdir[], unread: string[],
 *   stdin: string | null, lastpipeEnv: boolean, fallback: FallbackPath | null,
 *   envClears: EnvClear[],
 *   vars: Map<string, string | null> | null, wordAt?: (number | null)[] }} run
 * @returns {PendingRun}
 */
const buildPendingRun = (
	st,
	{
		words,
		leading,
		chdirs,
		unread,
		stdin,
		lastpipeEnv,
		fallback,
		envClears,
		vars,
		wordAt,
	},
) => ({
	envClears: [...st.envClears, ...envClears],
	words,
	wrapperWords: [...st.wrapperWords, ...leading],
	typedWrappers: st.typedWrappers,
	chdirs: [
		...st.chdirs,
		...chdirs.map((cd) =>
			st.unplacedReset ? { ...cd, unplacedReset: true } : cd,
		),
	],
	unread: [...st.unread, ...unread],
	watched: st.watched,
	launched: st.launched && { ...st.launched, opens: false },
	stdin,
	...(st.unplacedReset && { unplacedReset: /** @type {const} */ (true) }),
	...(lastpipeEnv && { lastpipeEnv: /** @type {const} */ (true) }),
	...(st.keyword && { keyword: /** @type {const} */ (true) }),
	scriptVars: vars,
	scriptEnv: st.scriptEnv,
	fallback: likelierFallback(st.fallback, fallback),
	...(wordAt && { wordAt }),
});

/** @param {Strip} st @param {string} w @param {string[]} spans */
const shellStringIn = (st, w, spans) =>
	shellStringAt(w, st.ws.slice(1).map(unglobbedText(spans)));

/**
 * #6642, #7136
 * @param {Strip} st
 * @param {number} start
 * @param {number | undefined} end
 * @param {string[]} spans
 * @returns {TypedScript}
 */
function receivedScript(st, start, end, spans) {
	const words = st.ws.slice(start, end);
	const outerWrote = st.wordAt
		.slice(start, end)
		.map((i) => i !== null && !st.fromArgv);
	/** @param {SpliceWord | null} outer */
	const scriptText = (outer) =>
		words
			.map((w, k) =>
				isArgvWord(st, start + k)
					? w
					: closedPiecesValue(w, spans, outerWrote[k] ? outer : null).text,
			)
			.join(" ");
	return {
		script: scriptText(null),
		marked: scriptText(() => UNREAD_SPLICE),
		typedWords:
			outerWrote.every(Boolean) && words.every((w) => literal(w, spans).known)
				? words.map((w) => asWritten(w, spans))
				: null,
	};
}

/** @typedef {{ script: string, marked: string }} ReceivedScript */

/** #7494 @typedef {ReceivedScript & { typedWords: string[] | null }} TypedScript */

/**
 * #6047
 * @param {Strip} st
 * @param {number} at
 * @param {string[]} spans
 * @returns {"next"}
 */
function stripShell(st, at, spans) {
	st.inEnv = false;
	entryAt(st.ws, at, "-c script word");
	const received = receivedScript(st, at, at + 1, spans);
	unreadKeywordArgs(st, st.ws.slice(at + 1), spans);
	runScript(
		st,
		{
			...received,
			from: typedIndices(st.wordAt.slice(at, at + 1)),
			flags: st.ws.slice(1, at).map(unglobbedText(spans)),
		},
		spans,
	);
	return "next";
}

/** #7214 @param {Strip} st @param {string[]} args @param {string[]} spans */
function unreadKeywordArgs(st, args, spans) {
	const named = args.filter(isAssignment).map((w) => assignedName(w, spans));
	st.unread = [...new Set([...st.unread, ...named])];
}

/** @param {string} shell @param {string[]} args @param {string[]} spans */
const isShellFileRun = (shell, args, spans) =>
	programSource(shell, decodedWords(args, spans))?.source === "script";

// #6737
const LASTPIPE_ENV_NAMES = ["BASHOPTS", "BASH_ENV"];

/** @param {string[]} words @param {string[]} spans */
const hasLastpipeAssignment = (words, spans) =>
	words.some((w) => isLastpipeAssignment(w, spans));

/**
 * Bash reads `BASHOPTS` and sources `BASH_ENV` at startup: https://www.gnu.org/software/bash/manual/html_node/Bash-Variables.html
 * @param {string} word
 * @param {string[]} spans
 */
function isLastpipeAssignment(word, spans) {
	const { text, known } = literal(word, spans);
	const eq = text.indexOf("=");
	if (eq < 0) return false;
	const name = text.slice(0, eq);
	if (!isName(name)) return !known;
	return LASTPIPE_ENV_NAMES.includes(name);
}

/**
 * @param {Strip} st
 * @param {string} w
 * @param {string[]} spans
 * @returns {"next" | "done" | null}
 */
function stripShellIn(st, w, spans) {
	const at = shellStringIn(st, w, spans);
	if (at !== null) return stripShell(st, at + 1, spans);
	const args = decodedWords(st.ws.slice(1), spans);
	const sourced = isStdinSourced(w, args);
	if (!sourced && !isStdinShell(w, args)) return null;
	const startup = sourced ? [] : st.ws.slice(1);
	if (st.stdin !== null) return stripStdinShell(st, st.stdin, startup, spans);
	st.stdinScriptUnread = true;
	return "done";
}

/**
 * #7640
 * @param {string} head @param {string[]} args
 */
const isStdinSourced = (head, args) => {
	if (!SOURCERS.has(head)) return false;
	const file = parseSourcedFile(args);
	return file !== null && STDIN_PATHS.has(file);
};

/**
 * `source [-p path] [--] filename`: https://www.gnu.org/software/bash/manual/html_node/Bash-Builtins.html
 * @param {string[]} args
 * @returns {string | null}
 */
function parseSourcedFile(args) {
	for (let at = 0; at < args.length; at++) {
		const arg = entryAt(args, at, "source argument");
		if (arg === "--") return args[at + 1] ?? null;
		if (arg === "-p") at++;
		else if (!arg.startsWith("-p")) return arg;
	}
	return null;
}

/**
 * @param {Strip} st
 * @param {string} stdin
 * @param {string[]} startup
 * @param {string[]} spans
 * @returns {"next"}
 */
function stripStdinShell(st, stdin, startup, spans) {
	st.inEnv = false;
	st.stdin = null;
	unreadKeywordArgs(st, startup, spans);
	runScript(
		st,
		{
			script: stdin,
			marked: stdin,
			typedWords: null,
			from: [],
			flags: startup.map(unglobbedText(spans)),
		},
		spans,
	);
	return "next";
}

/**
 * @param {Strip} st
 * @param {WrapperGrammar} wrapper
 * @param {string[]} spans
 * @returns {"next" | "cut"}
 */
function stepAfterFlags(st, wrapper, spans) {
	const [head, ...tail] = st.ws;
	if (wrapper.command === "flock-command" && head !== undefined) {
		const f = literal(head, spans).text;
		if (f === "-c" || f === "--command") {
			const [string] = tail;
			if (string === undefined) {
				st.awaitsScript = true;
				return "cut";
			}
			const received = receivedScript(st, 1, 2, spans);
			runScript(
				st,
				{
					...received,
					from: typedIndices(st.wordAt.slice(1, 2)),
					flags: [],
				},
				spans,
			);
		}
	}
	if (wrapper.command === "sh-string") {
		st.watched = true;
		if (st.ws.length === 0) {
			st.awaitsScript = !st.execs;
			return "cut";
		}
		if (!st.execs) {
			const received = receivedScript(st, 0, undefined, spans);
			runScript(
				st,
				{ ...received, from: typedIndices(st.wordAt), flags: [] },
				spans,
			);
		}
		if (st.ws.length === 0) return "cut";
	}
	return "next";
}

/**
 * @param {EnvClear[]} envClears
 * @param {number} at
 * @returns {(words: string[], spans: string[]) => EnvClear[]}
 */
function buildStatementClears(envClears, at) {
	const clears = [...envClears];
	return (words, spans) => {
		const before = [...clears];
		clears.push(
			...unexportedNames(words, spans).map((only) => ({
				at,
				only,
				except: [],
				inScript: /** @type {const} */ (true),
			})),
		);
		return before;
	};
}

/**
 * @param {string[]} words
 * @param {string[]} spans
 * @returns {(string | null)[]}
 */
function unexportedNames(words, spans) {
	const typed = words.map((w) => literal(w, spans));
	let at = 0;
	while (["command", "builtin"].includes(typed[at]?.text ?? ""))
		for (at++; typed[at]?.text.startsWith("-"); ) at++;
	const [head, ...args] = typed.slice(at);
	const isFlag = (/** @type {{ text: string }} */ a) => /^[-+]/.test(a.text);
	const flags = args.filter(isFlag).map((a) => a.text);
	if (head === undefined || !isUnexport(head.text, flags)) return [];
	return args
		.filter((a) => !isFlag(a))
		.map((a) => (a.known ? beforeFirst(a.text, "=") : null));
}

/** @param {string} head @param {string[]} flags */
const isUnexport = (head, flags) =>
	(head === "unset" && !flags.some((f) => /^-\w*f/.test(f))) ||
	(head === "export" && flags.some((f) => /^-\w*n/.test(f))) ||
	(["declare", "typeset", "local"].includes(head) &&
		flags.some((f) => /^\+\w*x/.test(f)));

/**
 * #7357
 * @param {string} w @param {string[]} spans
 */
function passesShellopts(w, spans) {
	const at = parseAssignment(w);
	if (at !== null) return w.slice(0, at.nameEnd) === "SHELLOPTS";
	const { text, known } = literal(w, spans);
	return !known || UNREAD_EXPANSION.test(text) || text.startsWith("SHELLOPTS=");
}

/**
 * @param {Strip} st
 * @param {TypedScript & { from: number[], flags: (string | null)[] }} source
 * @param {string[]} spans
 */
function runScript(st, { script, marked, typedWords, from, flags }, spans) {
	st.script = script;
	const outer = st.launched;
	const launchedLastpipe =
		isLastpipeMaybeFlagged(flags) ||
		st.lastpipeEnv ||
		hasLastpipeAssignment(st.wrapperWords, spans);
	const launchedKeyword =
		st.keyword ||
		keywordFlagged(flags) ||
		st.wrapperWords.some((w) => passesShellopts(w, spans));
	const entry = outer?.entry ?? {
		wrapperWords: [...st.wrapperWords],
		envClears: [...st.envClears],
		chdirs: [...st.chdirs],
		launch: {
			lastpipe: launchedLastpipe,
			lastpipeEnv: st.lastpipeEnv,
			keyword: launchedKeyword,
		},
		allexport: allexportFlagged(flags),
	};
	noteWrapper(st, []);
	const parsedScript = parseScript({ script, marked }, spans, st.stdin, {
		lastpipe: launchedLastpipe,
		allexport: allexportFlagged(flags) === true,
	});
	const lastpipeEnv = st.lastpipeEnv || parsedScript.lastpipeEnv;
	const clearsBefore = buildStatementClears([], st.wrapperWords.length);
	const scriptEnv = buildScriptEnv(st, typedWords);
	const launchedChdir = buildLaunchedChdirs(scriptEnv, st.unread);
	st.launched = {
		wordIndices: outer?.wordIndices ?? from,
		text: outer?.text ?? script,
		entry,
		innermost: {
			lastpipe: parsedScript.lastpipe,
			lastpipeEnv,
			keyword: launchedKeyword,
			ownEnvFrom: st.wrapperWords.length,
		},
		opens: outer?.opens ?? true,
	};
	st.scriptEnv = scriptEnv;
	/** @type {PendingRun[]} */
	const runs = parsedScript.commands.map((cmd) =>
		buildPendingRun(st, {
			...cmd,
			chdirs: cmd.chdirs.map(launchedChdir),
			lastpipeEnv,
			envClears: clearsBefore(cmd.words, spans),
		}),
	);
	const [first, ...later] = runs;
	replaceWithScript(st, first?.words ?? []);
	if (first)
		Object.assign(st, {
			lastpipeEnv,
			wrapperWords: first.wrapperWords,
			chdirs: first.chdirs,
			unread: first.unread,
			scriptVars: first.scriptVars,
			stdin: first.stdin,
			fallback: first.fallback,
		});
	st.pending.unshift(...later);
}

/**
 * #7214 #6995
 * @param {Pick<Strip, "wrapperWords" | "envClears" | "launched">} st
 * @param {string[] | null} typedWords
 * @returns {ChdirLaunch}
 */
function buildScriptEnv({ wrapperWords, envClears, launched }, typedWords) {
	const from = launched?.innermost.ownEnvFrom ?? 0;
	return {
		wrapperWords: wrapperWords.slice(from),
		envClears: envClears.map((c) => ({ ...c, at: Math.max(0, c.at - from) })),
		outermost: launched === null,
		typedWords: launched === null ? typedWords : null,
	};
}

/**
 * #7214 #6995
 * @param {ChdirLaunch} launch @param {string[]} unread
 * @returns {(cd: Chdir) => Chdir}
 */
function buildLaunchedChdirs(launch, unread) {
	/** @type {Map<Chdir, Chdir>} */
	const seen = new Map();
	return (cd) => {
		if (!cd.vars) return cd;
		const known = seen.get(cd);
		if (known) return known;
		const vars = new Map(unread.map((name) => [name, null]));
		const moved = { ...cd, launch, vars: new Map([...vars, ...cd.vars]) };
		seen.set(cd, moved);
		return moved;
	};
}

/**
 * @param {Strip} st
 * @param {WrapperGrammar} wrapper
 * @param {string[]} spans
 */
function sweepFlags(st, wrapper, spans) {
	for (let raw = st.ws[0]; raw !== undefined; raw = st.ws[0]) {
		const f = literal(raw, spans).text;
		if (!f.startsWith("-") || (f === "-" && !wrapper.splits)) break;
		if (f === "--") {
			drop(st, 1);
			break;
		}
		const { options, taken, read } = scanWrapperFlag(
			wrapper,
			[raw, st.ws[1]],
			spans,
		);
		const valueAt = st.wordAt[taken];
		drop(st, 1 + taken);
		for (const option of options)
			if (!takeOption(st, wrapper, option, { read, valueAt })) return false;
	}
	return true;
}

/** @param {Strip} st @param {WrapperGrammar} wrapper @param {string[]} spans */
function sweepWrapperFlags(st, wrapper, spans) {
	st.keepsEnv = false;
	st.preserved = [];
	st.unitOptions = [];
	if (!sweepFlags(st, wrapper, spans)) return false;
	if (wrapper === WRAPPERS.get("systemd-run")) noteUnitStart(st);
	if (wrapper !== WRAPPERS.get("sudo")) return true;
	if (st.keepsEnv) st.unplacedReset = true;
	else clearEnv(st, null, { except: st.preserved, possible: true });
	return true;
}

/**
 * A service unit's WorkingDirectory defaults to / or, under --user, home:
 * https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html
 * @param {Strip} st
 */
function noteUnitStart(st) {
	/** @param {string} name */
	const has = (name) => st.unitOptions.includes(name);
	if (has("--scope")) return;
	clearEnv(st, null, { possible: true });
	if (has("-d") || has("--same-dir") || has("--working-directory")) return;
	st.chdirs.push(
		has("--user")
			? { dir: "$HOME", read: false, holds: "always" }
			: { dir: "/", read: true, holds: "always" },
	);
}

/**
 * @param {Strip} st
 * @param {string | null} only
 * @param {{ except?: string[], possible?: boolean }} [how]
 */
function clearEnv(st, only, { except = [], possible = false } = {}) {
	st.envClears.push({
		at: st.wrapperWords.length,
		only,
		except,
		...(possible ? { possible: true } : {}),
	});
}

/** @param {Strip} st @param {WrapperGrammar} wrapper @param {WrapperOption} option @param {boolean} read */
function noteEnvOption(st, wrapper, option, read) {
	const { name, value } = option;
	if (wrapper === WRAPPERS.get("exec")) noteExecOption(st, option);
	if (wrapper === WRAPPERS.get("env")) {
		if (["-", "-i", "--ignore-environment"].includes(name)) clearEnv(st, null);
		if (name === "-u" || name === "--unset")
			clearEnv(st, read ? value : null, { possible: !read });
	}
	if (wrapper !== WRAPPERS.get("sudo")) return;
	if (name === "-E" || (name === "--preserve-env" && value === ""))
		st.keepsEnv = true;
	else if (name === "--preserve-env") st.preserved.push(...value.split(","));
}

/** #7214 @param {Strip} st @param {WrapperOption} option */
function noteExecOption(st, option) {
	if (isExecEnvClearOption(option)) clearEnv(st, null);
}

/** @param {WrapperOption} option */
const isExecEnvClearOption = ({ name }) => name === "-c";

/**
 * @param {Strip} st
 * @param {WrapperGrammar} wrapper
 * @param {WrapperOption} option
 * @param {{ read: boolean, valueAt: number | null | undefined }} from
 */
function takeOption(st, wrapper, option, { read, valueAt }) {
	const { kind, name, value } = option;
	if (kind === "dangling") return false;
	if (wrapper === WRAPPERS.get("systemd-run")) st.unitOptions.push(name);
	noteEnvOption(st, wrapper, option, read);
	if (wrapper.command === "sh-string" && (name === "-x" || name === "--exec"))
		st.execs = true;
	if (kind !== "opt") return true;
	if (wrapper.splits && (name === "-S" || name === "--split-string")) {
		if (valueAt === undefined)
			throw new Error(`${name} took a value from no word`);
		prepend(st, splitEnvString(value), valueAt);
	} else if (name === wrapper.chdir || name === "--chdir")
		st.chdirs.push({
			dir: value,
			read,
			holds: "always",
			...(st.scriptVars && { vars: st.scriptVars }),
		});
	return true;
}

/**
 * @param {Command} cmd
 * @returns {{ sub: string, args: string[] }[]}
 */
const gitWords = (cmd) =>
	cmd.runs().flatMap((run) => {
		const git = gitRunWords(run.words, cmd.spans);
		return git ? [git] : [];
	});

/**
 * @typedef {import("./shell-words.js").GhCall
 *   & import("./shell-words.js").RunEnv & { cwd: string }} GhWords
 */

/**
 * @param {Command} cmd
 * @returns {GhWords[]}
 */
const ghWords = (cmd) =>
	cmd.runs().flatMap((run) => {
		const gh = dispatchingGhCall(run.words, cmd.spans);
		return gh
			? [
					{
						...gh,
						wrapperWords: run.wrapperWords,
						envClears: run.envClears,
						cwd: run.dirs()[0],
					},
				]
			: [];
	});

/**
 * @param {string} w
 * @param {string[]} spans
 * @param {(word: string) => string | null} settle
 * @returns {string | null}
 */
function settledWordText(w, spans, settle) {
	const { text, known } = literal(w, spans);
	return settledText(settle(w)) ?? (known ? text : null);
}

/** @param {string} w @param {Scope} scope */
const scopeEvalText = (w, scope) =>
	settledWordText(w, scope.spans, (word) => settleWord(word, scope, "eval"));

/** @param {(string | null)[]} texts */
const joinedOrNull = (texts) =>
	texts.some((t) => t === null) ? null : texts.join(" ");

/** @param {string[]} args @param {(word: string) => string | null} toText */
function evalArgsText(args, toText) {
	const texts = args.map(toText);
	if (texts[0] === "--") texts.shift();
	return joinedOrNull(texts);
}

const NOT_EVAL = Symbol("not eval");

/**
 * @param {string[]} words @param {Settlers} settlers
 * @returns {{ head: string | null, rest: string[] } | null}
 */
function runHead(words, settlers) {
	const [first, ...rest] = words;
	if (first === undefined) return null;
	return {
		head: settledWordText(first, settlers.spans, settlers.settleWord),
		rest,
	};
}

/** @param {string[]} spans @returns {Settlers} */
const literalSettlers = (spans) => ({
	spans,
	settleWord: () => null,
	settleScriptWord: () => null,
});

/**
 * #6032 #6790 #6999
 * @param {Pick<CommandRun, "words" | "launched">} run
 * @param {Settlers} settlers
 * @param {{ keepUnsettled?: boolean }} [opts]
 * @returns {ScriptRead | typeof NOT_EVAL}
 */
function evalText({ words, launched }, settlers, opts = {}) {
	const { spans } = settlers;
	const ran = runHead(words, settlers);
	if (ran === null) return NOT_EVAL;
	const { head, rest } = ran;
	if (head !== "eval")
		return head === null && launched === null
			? { text: null, unread: true }
			: NOT_EVAL;
	return readScript(rest, settlers, {
		join: evalArgsText,
		scriptFallback: opts.keepUnsettled
			? (w) => literal(w, spans).text
			: undefined,
	});
}

const MAPFILE_NAMES = new Set(["mapfile", "readarray"]);
const MAPFILE_OPTION_RE = /^-t*(?:([duOnsCc])([\s\S]*))?$/;
const NO_CALLBACK = Symbol("no callback");

/**
 * #7555
 * @param {Pick<CommandRun, "words">} run
 * @param {Settlers} settlers
 * @returns {ScriptRead | typeof NO_CALLBACK}
 */
function mapfileCallbackText({ words }, settlers) {
	const { spans } = settlers;
	const ran = runHead(words, settlers);
	if (ran === null || ran.head === null || !MAPFILE_NAMES.has(ran.head))
		return NO_CALLBACK;
	const { rest } = ran;
	const callback = mapfileCallbackAt(
		rest.map((w) => settledWordText(w, spans, settlers.settleWord)),
	);
	if (callback.kind === "none") return NO_CALLBACK;
	if (callback.kind === "unread") return { text: null, unread: true };
	const word = entryAt(rest, callback.at, "mapfile callback word");
	return callbackRead(word, callback.skip, settlers);
}

/**
 * @typedef {{ kind: "found", at: number, skip: number } | { kind: "unread" } | { kind: "none" }} CallbackAt
 */

/** @param {(string | null)[]} texts @returns {CallbackAt} */
function mapfileCallbackAt(texts) {
	/** @type {CallbackAt} */
	let callback = { kind: "none" };
	for (let i = 0; i < texts.length; i++) {
		const text = texts[i];
		if (typeof text !== "string") return { kind: "unread" };
		const option = mapfileOption(text);
		if (option.kind === "end") break;
		if (option.kind === "invalid") return { kind: "none" };
		if (option.kind === "flags") continue;
		const at = option.skip === 0 ? ++i : i;
		if (at >= texts.length) return { kind: "none" };
		if (option.letter === "C")
			callback = { kind: "found", at, skip: option.skip };
	}
	return callback;
}

/**
 * @param {string} text
 * @returns {{ kind: "end" } | { kind: "invalid" } | { kind: "flags" } | { kind: "argument", letter: string, skip: number }}
 */
function mapfileOption(text) {
	if (text === "--" || text === "-" || !text.startsWith("-"))
		return { kind: "end" };
	const option = MAPFILE_OPTION_RE.exec(text);
	if (option === null) return { kind: "invalid" };
	const [, letter, stuck = ""] = option;
	if (letter === undefined) return { kind: "flags" };
	const skip = stuck === "" ? 0 : text.length - stuck.length;
	return { kind: "argument", letter, skip };
}

/**
 * @param {string} word @param {number} skip @param {Settlers} settlers
 * @returns {ScriptRead}
 */
function callbackRead(word, skip, settlers) {
	const read = unreadWordRead(word, settlers);
	return read.text === null
		? read
		: { text: `${read.text.slice(skip)} 0 ''`, unread: true };
}

/**
 * @param {string} word @param {Settlers} settlers
 * @returns {ScriptRead}
 */
function unreadWordRead(word, settlers) {
	const read = readScript([word], settlers, {
		join: joinedWords,
		scriptFallback: (w) => literal(w, settlers.spans).text,
	});
	return read.text === null ? read : { text: read.text, unread: true };
}

const NO_TRAP_ACTION = Symbol("no trap action");

/**
 * #7548
 * @param {Pick<CommandRun, "words">} run
 * @param {Settlers} settlers
 * @returns {ScriptRead | typeof NO_TRAP_ACTION}
 */
function trapActionText({ words }, settlers) {
	const ran = runHead(words, settlers);
	if (ran === null || ran.head !== "trap") return NO_TRAP_ACTION;
	const { rest } = ran;
	const action = trapActionAt(
		rest.map((w) => settledWordText(w, settlers.spans, settlers.settleWord)),
	);
	if (action.kind === "none") return NO_TRAP_ACTION;
	if (action.kind === "unread") return { text: null, unread: true };
	const word = entryAt(rest, action.at, "trap action word");
	return unreadWordRead(word, settlers);
}

/**
 * @typedef {{ kind: "found", at: number } | { kind: "unread" } | { kind: "none" }} TrapActionAt
 */

/** @param {(string | null)[]} texts @returns {TrapActionAt} */
function trapActionAt(texts) {
	const [first] = texts;
	if (first === null) {
		if (texts.length > 2) return { kind: "found", at: 1 };
		return texts.length > 1 ? { kind: "unread" } : { kind: "none" };
	}
	const at = first === "--" ? 1 : 0;
	if (texts.length <= at + 1) return { kind: "none" };
	const action = texts[at];
	if (typeof action !== "string") return { kind: "unread" };
	const option = at === 0 && action.length > 1 && action.startsWith("-");
	return option || action === "" || action === "-" || /^\d+$/.test(action)
		? { kind: "none" }
		: { kind: "found", at };
}

/** @typedef {{ text: string, unread: boolean } | { text: null, unread: true }} ScriptRead */

/** @param {string[]} words @param {(word: string) => string | null} toText */
const joinedWords = (words, toText) => joinedOrNull(words.map(toText));

/**
 * @param {string[]} words
 * @param {Settlers} settlers
 * @param {{ join: typeof joinedWords, scriptFallback?: (word: string) => string | null }} reading
 * @returns {ScriptRead}
 */
function readScript(words, settlers, { join, scriptFallback = () => null }) {
	/** @param {ScriptWordMode} mode */
	const read = (mode) =>
		join(
			words,
			(w) =>
				settledWordText(w, settlers.spans, (word) =>
					settlers.settleScriptWord(word, mode),
				) ?? (mode === "script" ? scriptFallback(w) : null),
		);
	const text = read("script");
	return text === null
		? { text, unread: true }
		: { text, unread: read("eval") === null };
}

const NOT_IN_VARIABLE = Symbol("not in a variable");

/**
 * @param {Launched} launched
 * @param {WalkedCommand} cmd
 * @returns {ScriptRead | typeof NOT_IN_VARIABLE}
 */
function scriptInVariable(launched, cmd) {
	const { spans } = cmd;
	const words = cmd.words.filter((_, i) => launched.wordIndices.includes(i));
	if (words.length === 0 || words.every((w) => literal(w, spans).known))
		return NOT_IN_VARIABLE;
	return readScript(words, cmd, { join: joinedWords });
}

/**
 * @typedef {object} ScriptContext
 * @property {ScopeVars | undefined} callerScope
 * @property {FallbackPath | null} fallback
 * @property {string[]} wrapperWords
 * @property {EnvClear[]} envClears
 * @property {import("./shell-dirs.js").Dirs} cwds
 * @property {ScriptLaunch} launch
 * @property {boolean} unread
 * @property {AliasBindings | undefined} aliases
 * @property {number[] | null} words
 */

/** @typedef {ScriptContext & { text: string }} ReadScript */

/** @typedef {ReadScript | (ScriptContext & { text: null })} RunScript */

/**
 * #6840
 * @param {Launched} launched
 * @param {CommandRun} run
 * @param {WalkedCommand} cmd
 * @returns {RunScript[]}
 */
function firstRunScript(launched, run, cmd) {
	const { entry, wordIndices } = launched;
	const env = nestRun(NO_RUN_ENV, cmd.leading, entry);
	return [
		{
			text: launched.text,
			unread: false,
			aliases: undefined,
			callerScope: cmd.childScope(entry),
			fallback: cmd.fallback,
			...env,
			cwds: run.entryDirs(),
			launch: entry.launch,
			words: wordIndices.length > 0 ? wordIndices : null,
		},
	];
}

/** @param {ScriptRead | symbol} read @returns {read is ScriptRead} */
const isScriptRead = (read) => typeof read !== "symbol";

/**
 * #6828, #6904, #7008
 * @param {CommandRun} run
 * @param {WalkedCommand} cmd
 * @returns {RunScript[]}
 */
function runScripts(run, cmd) {
	const sameShell = [
		evalText(run, cmd, { keepUnsettled: true }),
		mapfileCallbackText(run, cmd),
		trapActionText(run, cmd),
	].filter(isScriptRead);
	const context = buildRunContext(run, cmd);
	const shellLaunch = () => run.launched?.innermost ?? cmd.shellLaunch();
	return [
		...sameShell.map((read) => ({
			...read,
			callerScope: cmd.evalScope(),
			...context,
			launch: shellLaunch(),
			aliases: cmd.aliases,
		})),
		...(run.stdinScriptUnread
			? [
					{
						text: null,
						unread: true,
						callerScope: undefined,
						aliases: undefined,
						...context,
						launch: shellLaunch(),
					},
				]
			: []),
		...shellScripts(run, cmd, context),
	];
}

/**
 * #7556
 * @param {WalkedCommand} cmd
 * @returns {RunScript[]}
 */
function aliasScripts(cmd) {
	const head = cmd.words[0];
	const values = unquotedAliasLookup(head, cmd.spans, cmd.aliases);
	if (head === undefined || values === NOT_ALIAS) return [];
	const rest = cmd.words.slice(1).map((w) => asWritten(w, cmd.spans));
	const bodies =
		values === null ? [null] : aliasBodies(values, rest, cmd.aliases);
	const context = {
		fallback: cmd.fallback,
		...nestRun(NO_RUN_ENV, cmd.leading, NO_RUN_ENV),
		cwds: cmd.cwds,
		words: null,
	};
	const aliases = withoutAlias(cmd.aliases, head);
	return bodies.map((text) => ({
		text,
		unread: text === null,
		callerScope: cmd.evalScope(),
		...context,
		launch: cmd.shellLaunch(),
		aliases,
	}));
}

const ALIAS_CHAINS_NEXT_WORD = /\s$/;

/**
 * @param {readonly string[]} values
 * @param {string[]} writtenRest
 * @param {AliasBindings} bindings
 * @returns {(string | null)[]}
 */
function aliasBodies(values, writtenRest, bindings) {
	const next = writtenRest[0];
	const nextValues = unquotedAliasLookup(next, [], bindings);
	return values.flatMap((value) => {
		if (
			next === undefined ||
			nextValues === NOT_ALIAS ||
			!ALIAS_CHAINS_NEXT_WORD.test(value)
		)
			return [[value, ...writtenRest].join(" ")];
		if (nextValues === null) return [null];
		return aliasBodies(nextValues, writtenRest.slice(1), bindings).map(
			(body) => (body === null ? null : value + body),
		);
	});
}

/**
 * @param {AliasBindings} bindings @param {string} name
 * @returns {AliasBindings}
 */
function withoutAlias(bindings, name) {
	const aliasValues = new Map(bindings.aliasValues);
	aliasValues.delete(name);
	return {
		aliases: new Set([...bindings.aliases].filter((n) => n !== name)),
		aliasValues,
		aliasesUnread: bindings.aliasesUnread,
	};
}

/** @param {CommandRun} run @param {Command} cmd */
function buildRunContext(run, cmd) {
	const env = nestRun(NO_RUN_ENV, cmd.leading, run);
	return { fallback: cmd.fallback, ...env, cwds: run.dirs(), words: null };
}

/**
 * #7346
 * @param {CommandRun} run
 * @param {WalkedCommand} cmd
 * @param {ReturnType<typeof buildRunContext>} [context]
 * @returns {RunScript[]}
 */
function shellScripts(run, cmd, context = buildRunContext(run, cmd)) {
	const { launched } = run;
	if (launched?.opens !== true) return [];
	const script = scriptInVariable(launched, cmd);
	if (script === NOT_IN_VARIABLE) return firstRunScript(launched, run, cmd);
	return [
		{
			...script,
			callerScope: cmd.childScope({
				...run,
				allexport: launched.entry.allexport,
			}),
			...context,
			launch: launched.entry.launch,
			aliases: undefined,
		},
	];
}

/**
 * @typedef {object} GhRun
 * @property {import("./shell-words.js").GhCall} gh
 * @property {string} segment
 * @property {string} cwd
 */

/**
 * @param {Command} cmd
 * @returns {GhRun[]}
 */
const ghRuns = (cmd) =>
	cmd.runs().flatMap((run) => {
		const gh = ghCall(run.words, cmd.spans);
		return gh
			? [{ gh, segment: runText(run, cmd.segment), cwd: run.dirs()[0] }]
			: [];
	});

/** @param {Command} cmd @returns {string[][]} */
const commitPathsArgs = (cmd) =>
	cmd.runs().flatMap((run) => {
		const args = nodeScriptArgs(run.words, cmd.spans, "commit-paths.js");
		return args ? [args] : [];
	});

module.exports = {
	unwrap,
	behindUnknownHead,
	isMarkSegment,
	commandHead,
	unredirectedWords,
	buildSegmentPlace,
	unwrapArgv,
	gitWords,
	ghWords,
	settledWordText,
	ghRuns,
	commitPathsArgs,
	parseCommand,
	parseCommandWords,
	countSteps,
	parseCommandNaming,
	placeSegments,
	typedPlaces,
	operatorAfter,
	backgroundPlaces,
	enclosingTails,
	reemit,
	joinPlaces,
	chainAt,
	commandFallback,
	walkCommands,
	walkStart,
	isPipeFed,
	TEXT_ONLY_PORTS,
	unmask,
	asWritten,
	normAbs,
	walkGit,
	unsetText,
	wordBeforeRedirect,
	isRedirectOpener,
	isStuckRedirectOpener,
	isBareRedirect,
	isTruncatingRedirect,
	isWriteRedirect,
	BASH_SPACE: SPACE,
};
