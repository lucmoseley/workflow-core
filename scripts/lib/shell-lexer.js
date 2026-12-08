const {
	buildSpanWord,
	MARK_BYTES,
	BARE_BODY,
	EXTGLOB_SIGILS,
	backtickEscapes,
	isAssignment,
	REDIRECT_FD,
	redirectOperatorAt,
	restoreSpans,
} = require("./shell-words.js");
const { NAME_CHAR, isName } = require("./assignment-word.js");
const { endRun, trimEndRun } = require("./trim-run.mts");
const { requiredGroup } = require("./regex-group.mts");
const {
	BodyWords,
	buildCommandOpenerAlternation,
} = require("./shell-body-words.mts");
const { TopScopes } = require("./shell-top-scopes.mts");

/** @typedef {InstanceType<typeof BodyWords>} Body */

const SPACE = " \t\n\v\f\r";

const METACHARACTERS = `${SPACE};&|<>()`;

const OPEN_TAIL_RE = new RegExp(`[${MARK_BYTES}\`]`, "g");

const IN_COMMAND_FRAMES = /CP*$/;

const UNQUOTED_SUBST_FRAMES = /^C+$/;

const PLAIN_WORD_HEAD = /^[\w.,:/=+@%~-]*$/;

const COPROC_NAME_END = new RegExp(
	`coproc[${SPACE}]+(?:\\\\[^]|\`[^\`]*\`|[^${SPACE};&|()<>\`\\\\])+$`,
);

const COMMAND_STOP = ";&|(\n";

const ARITHMETIC_FOR = "for";

const COMMAND_OPENER_END = new RegExp(
	`(?:${buildCommandOpenerAlternation([ARITHMETIC_FOR])})$`,
);

const TOP_STOPS = `'"\\#(){[\`${MARK_BYTES}`;

const SUBSCRIPT_STOPS = `'"\\{[]\`${MARK_BYTES}${METACHARACTERS}`;

const FD_PREFIX = new RegExp(`^${REDIRECT_FD}`);

const REDIRECT_START = /^(?:[<>]|&>)/;

/** @param {string} text @param {string} chars @param {number} from */
function indexOfAny(text, chars, from) {
	for (let j = from; j < text.length; j++)
		if (chars.includes(text.charAt(j))) return j;
	return -1;
}

/** @param {string} text @param {number} [end] */
function wordStart(text, end = text.length) {
	let start = end;
	while (start > 0 && !WORD_END.test(text.charAt(start - 1))) start--;
	return start;
}

/** @param {string} text @param {number} from */
function backtickEnd(text, from) {
	for (let j = from; j < text.length; j++) {
		const c = text.charAt(j);
		if (c === "`") return j + 1;
		if (c === "\\") j++;
	}
	return -1;
}

/**
 * @param {number} run
 * @returns {number}
 */
function backtickLevel(run) {
	return run % 2 === 0 ? 0 : 1 + backtickLevel((run - 1) / 2);
}

/** @param {number} level */
const escapeRun = (level) => "\\".repeat(2 ** level - 1);

/** @param {string} text @param {number} from @param {number} level */
function escapedBacktickEnd(text, from, level) {
	for (let j = from; j < text.length; j++) {
		let run = 0;
		while (text.charAt(j + run) === "\\") run++;
		if (text.charAt(j + run) !== "`") {
			j += run;
			continue;
		}
		const delimits = backtickLevel(run);
		if (delimits === level) return j + run + 1;
		if (delimits < level) return -1;
		j += run;
	}
	return -1;
}

/** @type {Record<string, string>} */
const DOLLAR_FRAMES = { "(": "C", "{": "P", "[": "B" };

/** @type {Record<"P" | "B" | "G", { open: string, close: string, nests: string }>} */
const MATCHED_PAIRS = {
	P: { open: "${", close: "}", nests: "" },
	B: { open: "$[", close: "]", nests: "[" },
	G: { open: "(", close: ")", nests: "(" },
};

const QUOTE_FRAMES = "SDE";

/** @type {Record<string, string>} */
const FRAME_CLOSERS = {
	C: ")",
	P: MATCHED_PAIRS.P.close,
	B: MATCHED_PAIRS.B.close,
	G: MATCHED_PAIRS.G.close,
	T: "`",
	D: '"',
	S: "'",
	E: "'",
};

/** @type {Record<string, string>} */
const FRAME_OPENERS = {
	C: "$(",
	P: MATCHED_PAIRS.P.open,
	B: MATCHED_PAIRS.B.open,
	T: "`",
	D: '"',
	S: "'",
	E: "$'",
};

const SPAN_FORCING = new RegExp(`[${METACHARACTERS}\`${MARK_BYTES}]`);

/** @typedef {{ term: string, dash: string, inSubst: boolean }} Heredoc */
/** @typedef {{ quoted: boolean }} BacktickFrame */

/** @param {string} frames @param {number} at @returns {BacktickFrame} */
const backtickFrameAt = (frames, at) => ({
	quoted: frames.charAt(at - 1) === "D",
});

/** @typedef {{ term: string, dash: string, expands: boolean }} OpenedHeredoc */

const HEREDOC_OPENER_REST = /^<(-?)[ \t\n\v\f\r]*/;

const SUBST_SIGILS = "$<>";

// #6554
const OPEN_DELIMITER_AT_SIGIL = new RegExp(
	`^<<-?[${SPACE}]*(?:\\\\[^]|[^${METACHARACTERS}\\\\])*[${SUBST_SIGILS}]$`,
);

// #6554
const PRINTED_WORD = "[\\w./=:,+@%^-]+";

const PRINTED_SUBST_BODY = new RegExp(`^${PRINTED_WORD}(?: ${PRINTED_WORD})*$`);

const RESHAPED_HEAD = /^(?:time|coproc)(?: |$)/;

const NESTED_SUBST = /[$<>]\(/;

/** @param {string} text @param {number} j */
function printedSubstitutionEnd(text, j) {
	if (text.startsWith("$((", j)) {
		const inner = Lexer.arithmeticBodyEnd(text, j + 3);
		if (text.charAt(inner) === ")")
			return NESTED_SUBST.test(text.slice(j + 3, inner)) ? -1 : inner + 1;
	}
	const end = Lexer.substitutionEnd(text, j + 2);
	if (end < 0) return -1;
	const body = text.slice(j + 2, end - 1);
	const printed = PRINTED_SUBST_BODY.test(body) && !RESHAPED_HEAD.test(body);
	return printed ? end : -1;
}

/** @param {string} inner */
function isQuotedPrintedAsWritten(inner) {
	for (let k = inner.indexOf("$("); k >= 0; k = inner.indexOf("$(", k)) {
		if (endRun(inner.slice(0, k), "\\").length % 2 === 1) k += 2;
		else {
			k = printedSubstitutionEnd(inner, k);
			if (k < 0) return false;
		}
	}
	return true;
}

/** @param {string} text @param {number} j */
const isSubstitutionOpen = (text, j) =>
	SUBST_SIGILS.includes(text.charAt(j)) && text.charAt(j + 1) === "(";

/** @param {string} text @param {number} j */
function parseDelimiterPiece(text, j) {
	const c = text.charAt(j);
	if (c === "'") {
		const end = text.indexOf("'", j + 1) + 1;
		return end > j ? { piece: text.slice(j + 1, end - 1), end } : null;
	}
	if (c === '"') {
		const end = Lexer.frameEnd(text, j + 1, "D");
		const inner = text.slice(j + 1, end - 1);
		return end > j && isQuotedPrintedAsWritten(inner)
			? { piece: inner.replace(/\\([\\"$`\n])/g, "$1"), end }
			: null;
	}
	if (isSubstitutionOpen(text, j)) {
		const end = printedSubstitutionEnd(text, j);
		return end < 0 ? null : { piece: text.slice(j, end), end };
	}
	const end = j + (c === "\\" ? 2 : 1);
	return { piece: text.slice(end - 1, end), end };
}

/** @param {string} text @param {number} from */
function parseHeredocDelimiter(text, from) {
	let word = "";
	let j = from;
	while (
		j < text.length &&
		(!METACHARACTERS.includes(text.charAt(j)) || isSubstitutionOpen(text, j))
	) {
		const next = parseDelimiterPiece(text, j);
		if (!next) return null;
		word += next.piece;
		j = next.end;
	}
	return j > from ? { word, end: j } : null;
}

/** @param {string} written */
const isExpandingDelimiter = (written) => !/['"\\]/.test(written);

/** #6439 @param {string} line @param {Heredoc} heredoc */
function heredocEnd(line, { term, dash, inSubst }) {
	const body = dash ? line.replace(/^\t+/, "") : line;
	const at = line.length - body.length + term.length;
	if (body === term) return at;
	const closes = body.startsWith(term) && body.slice(term.length).includes(")");
	return inSubst && closes ? at : -1;
}

/**
 * @typedef {object} LexState
 * @property {string} frames
 * @property {string} out
 * @property {string} span
 * @property {number[]} quotedTicks
 * @property {(number | undefined)[]} quoteWordStarts
 * @property {QuoteWord[]} quoteWords
 * @property {string} quote
 * @property {string} prefix
 * @property {boolean} escaped
 * @property {boolean} inComment
 * @property {boolean} inBackticks
 * @property {boolean} heredocBodiesStripped
 * @property {string} heredocLine
 * @property {{ from: LexState, text: string } | null} arith
 * @property {(Body | undefined)[]} bodies
 * @property {(OpenedHeredoc | undefined)[]} heredocs
 * @property {OpenedHeredoc[][]} opened
 * @property {(LexState | undefined)[]} backtickCommands
 * @property {InstanceType<typeof TopScopes>} scopes
 * @property {LexState[]} substitutions
 * @property {string[]} substitutionCloses
 * @property {string[]} arrayCloses
 * @property {Subscript[]} subscripts
 */

/** @typedef {{ depth: number, openedInSubstitutions: number }} Subscript */

/** @typedef {{ start: number, closeAt: number }} QuoteWord */

const WORD_END = new RegExp(`[${METACHARACTERS}]`);

/** @typedef {{ word: string, start: number }} LexedWord */

/** @param {string} lexed @returns {LexedWord | null} */
function previousWord(lexed) {
	const end = trimEndRun(lexed, " \t").length;
	const start = wordStartBefore(lexed, end);
	return start < end ? { word: lexed.slice(start, end), start } : null;
}

/** @type {Record<string, number>} */
const PAREN_STEP = { ")": 1, "(": -1 };

/** @param {string} lexed @param {number} end */
function wordStartBefore(lexed, end) {
	let depth = 0;
	let i = end;
	while (i > 0) {
		const c = lexed.charAt(i - 1);
		if (depth === 0 && c === "`") {
			const open = lexed.lastIndexOf("`", i - 2);
			if (open < 0) return i;
			i = open;
			continue;
		}
		if (depth === 0 && c !== ")" && isWordBreak(lexed, i - 1)) return i;
		depth += PAREN_STEP[c] ?? 0;
		i--;
	}
	return 0;
}

/** #6664 @param {string} word @returns {"operator" | "joined" | null} */
function redirectKind(word) {
	const rest = word.replace(FD_PREFIX, "");
	if (!REDIRECT_START.test(rest)) return null;
	const op = redirectOperatorAt(rest);
	const after = rest.slice(op.length);
	if (after.startsWith("(")) return null;
	if (op.endsWith("&") && after.startsWith("-") && after.length > 1)
		return null;
	return after ? "joined" : "operator";
}

/** @param {string} lexed @param {LexedWord} last @returns {LexedWord | null} */
function redirectEndingWith(lexed, last) {
	const operator = previousWord(lexed.slice(0, last.start));
	if (operator && redirectKind(operator.word) === "operator") return operator;
	return redirectKind(last.word) === "joined" ? last : null;
}

/** @param {string} lexed @param {number} k */
function isWordBreak(lexed, k) {
	const c = lexed.charAt(k);
	if (c === "|") return lexed.charAt(k - 1) !== ">";
	if (c === "&")
		return !"<>".includes(lexed.charAt(k - 1)) && lexed.charAt(k + 1) !== ">";
	return `${SPACE};()`.includes(c);
}

/** @param {string} text @returns {string | null} */
function closersAfter(text) {
	const lx = new Lexer([]);
	const bodyLexer = Lexer.buildSubst(false);
	let heredocClosers = "";
	for (const [i, line] of text.split("\n").entries()) {
		if (i > 0) {
			lx.lex("\n");
			bodyLexer.lex("\n");
		}
		const inHeredoc = bodyLexer.frames.endsWith("H");
		bodyLexer.lex(line);
		lx.lex(line);
		const unquoted = [...lx.frames]
			.filter((frame) => !QUOTE_FRAMES.includes(frame))
			.join("");
		if (!inHeredoc || unquoted === lx.frames) continue;
		const kept = closersOf(unquoted, []);
		if (kept === null) return null;
		heredocClosers = `${kept}${heredocClosers}`;
		lx.reset(lx.inBackticks);
	}
	const closers = closersOf(lx.frames, []);
	if (closers === null) return null;
	return `${closers}${heredocClosers}${lx.inBackticks ? "`" : ""}`;
}

/** @param {string} frames @param {string[]} bodies @returns {string | null} */
function closersOf(frames, bodies) {
	let closers = "";
	for (const [i, frame] of [...frames].entries()) {
		const closer = FRAME_CLOSERS[frame];
		const body = bodies[i];
		const left = frame === "C" && body !== undefined ? closersAfter(body) : "";
		if (closer === undefined || left === null) return null;
		closers = `${left}${closer}${closers}`;
	}
	return closers;
}

class Lexer {
	/** @param {string[]} spans @param {{ heredocBodiesStripped?: boolean }} [options] */
	constructor(spans, { heredocBodiesStripped = false } = {}) {
		this.spans = spans;
		this.opens = 0;
		this.heredocBodiesStripped = heredocBodiesStripped;
	}

	frames = "";
	out = "";
	span = "";
	/** @type {number[]} */
	quotedTicks = [];
	/** @type {(number | undefined)[]} */
	quoteWordStarts = [];
	/** #6751 @type {QuoteWord[]} */
	quoteWords = [];
	quote = "";
	prefix = "";
	escaped = false;
	inComment = false;
	inBackticks = false;
	heredocLine = "";
	/** @type {LexState["arith"]} */
	arith = null;
	/** @type {(Body | undefined)[]} */
	bodies = [];
	/** @type {(OpenedHeredoc | undefined)[]} */
	heredocs = [];
	/** #6932 @type {OpenedHeredoc[][]} */
	opened = [];
	/** #6521 @type {(Lexer | undefined)[]} */
	backtickCommands = [];
	scopes = new TopScopes();
	/** #6623 */
	carriedScopes = new TopScopes();
	/** #6738 @type {Lexer[]} */
	substitutions = [];
	/** @type {LexState[]} */
	carriedSubstitutions = [];
	/** #6738 @type {string[]} */
	substitutionCloses = [];
	/** @type {string[]} */
	arrayCloses = [];
	/** @type {Subscript[]} */
	subscripts = [];
	replayed = false;
	isOverRead = false;

	reset(inBackticks = false) {
		const { heredocBodiesStripped } = this;
		this.load(new Lexer(this.spans, { heredocBodiesStripped }).save());
		this.inBackticks = inBackticks;
		this.startInside(this.carriedScopes, this.carriedSubstitutions);
	}

	/**
	 * @param {InstanceType<typeof TopScopes>} scopes
	 * @param {LexState[]} substitutions
	 */
	startInside(scopes, substitutions) {
		this.carriedScopes = scopes;
		this.scopes = scopes.clone();
		this.carriedSubstitutions = substitutions;
		this.substitutions = Lexer.buildLoadedSubstitutions(substitutions);
	}

	saveSubstitutions() {
		return this.substitutions.map((body) => body.save());
	}

	/** #6742 */
	endLineInSubstitutions() {
		for (const body of this.substitutions) body.lex("\n");
	}

	carryScopesAndSubstitutions() {
		this.carriedScopes = this.scopes.buildCarried();
		this.carriedSubstitutions = this.saveSubstitutions();
	}

	/** #6623 #6817 @param {string} text */
	keepScopesAndSubstitutionsOf(text) {
		const walk = this.buildCarrying([]);
		walk.lex(text);
		this.carriedScopes = walk.scopes.buildCarried({
			out: walk.out,
			restore: (lexed) => restoreSpans(lexed, walk.spans),
		});
		this.carriedSubstitutions = walk.saveSubstitutions();
	}

	/** @param {string[]} spans */
	buildCarrying(spans) {
		const { heredocBodiesStripped } = this;
		const lx = new Lexer(spans, { heredocBodiesStripped });
		lx.startInside(this.carriedScopes, this.carriedSubstitutions);
		return lx;
	}

	/** #6592 @param {number} floor */
	buildOverRead(floor) {
		const { heredocBodiesStripped } = this;
		const lx = new Lexer(this.spans, { heredocBodiesStripped });
		lx.startInside(TopScopes.buildOverRead(floor), []);
		lx.isOverRead = true;
		return lx;
	}

	isInArray() {
		return this.scopes.isInArray();
	}

	isInScope() {
		return this.scopes.depth > 0;
	}

	/** @param {string} prefix */
	blankedViews(prefix) {
		return this.scopes.blankedViews(prefix);
	}

	openSubstitutionStarts() {
		return this.scopes.openSubstitutionStarts();
	}

	/** @param {number} floor */
	closersAbove(floor) {
		return this.scopes.closersAbove(floor);
	}

	/** @returns {LexState} */
	save() {
		const {
			frames,
			out,
			span,
			quote,
			prefix,
			escaped,
			inComment,
			inBackticks,
			heredocBodiesStripped,
			heredocLine,
			arith,
			subscripts,
		} = this;
		return {
			frames,
			out,
			span,
			quotedTicks: [...this.quotedTicks],
			quoteWordStarts: [...this.quoteWordStarts],
			quoteWords: [...this.quoteWords],
			quote,
			prefix,
			escaped,
			inComment,
			inBackticks,
			heredocBodiesStripped,
			heredocLine,
			arith,
			subscripts,
			bodies: this.bodies.map((b) => b?.clone()),
			heredocs: [...this.heredocs],
			opened: this.opened.map((queue) => [...queue]),
			backtickCommands: this.backtickCommands.map((command) => command?.save()),
			scopes: this.scopes.clone(),
			substitutions: this.saveSubstitutions(),
			substitutionCloses: [...this.substitutionCloses],
			arrayCloses: [...this.arrayCloses],
		};
	}

	clone() {
		const copy = new Lexer([...this.spans]);
		copy.load(this.save());
		copy.carriedScopes = this.carriedScopes;
		copy.carriedSubstitutions = this.carriedSubstitutions;
		copy.isOverRead = this.isOverRead;
		return copy;
	}

	/** @param {LexState} saved */
	load(saved) {
		Object.assign(this, {
			...saved,
			bodies: saved.bodies.map((b) => b?.clone()),
			heredocs: [...saved.heredocs],
			opened: saved.opened.map((queue) => [...queue]),
			quotedTicks: [...saved.quotedTicks],
			quoteWordStarts: [...saved.quoteWordStarts],
			quoteWords: [...saved.quoteWords],
			backtickCommands: saved.backtickCommands.map(
				(command) => command && Lexer.buildLoaded(command),
			),
			scopes: saved.scopes.clone(),
			substitutions: Lexer.buildLoadedSubstitutions(saved.substitutions),
			substitutionCloses: [...saved.substitutionCloses],
			arrayCloses: [...saved.arrayCloses],
		});
	}

	/** @param {LexState} saved */
	static buildLoaded(saved) {
		const lx = new Lexer([]);
		lx.load(saved);
		return lx;
	}

	/** @param {LexState[]} saved */
	static buildLoadedSubstitutions(saved) {
		return saved.map((body) => Lexer.buildLoaded(body));
	}

	/** @param {boolean} arithmetic @param {boolean} [heredocBodiesStripped] */
	static buildSubst(arithmetic, heredocBodiesStripped = false) {
		const lx = new Lexer([], { heredocBodiesStripped });
		lx.pushSubst(arithmetic);
		return lx;
	}

	/** @param {string} frame @param {OpenedHeredoc} [heredoc] */
	push(frame, heredoc) {
		const n = this.frames.length;
		this.frames += frame;
		this.bodies[n] = frame === "C" ? new BodyWords() : undefined;
		this.backtickCommands[n] =
			frame === "T" ? Lexer.buildSubst(false) : undefined;
		this.heredocs[n] = heredoc;
		this.opened[n] = [];
		this.quoteWordStarts[n] = undefined;
	}

	/** @param {boolean} arithmetic */
	pushSubst(arithmetic) {
		this.push("C");
		const body = this.bodies.at(-1);
		if (body) body.arithmetic = arithmetic;
	}

	/** @param {string} p */
	single(p) {
		this.push(this.isDollarOpen(p) ? "E" : "S");
	}

	/** @param {string} recorded */
	recordSpan(recorded) {
		this.spans.push(recorded);
		return buildSpanWord(this.spans.length - 1);
	}

	/** @param {string} c */
	pop(c) {
		const closedFrame = this.frames.slice(-1);
		const start = this.quoteWordStarts[this.frames.length - 1];
		this.frames = this.frames.slice(0, -1);
		if (this.frames) {
			this.span += c;
			if (start !== undefined) this.keepQuoteWord(start);
			return;
		}
		const closer = QUOTE_FRAMES.includes(closedFrame) ? "" : c;
		this.out += this.recordSpan(this.quote + this.span + closer);
		this.span = "";
		this.quotedTicks = [];
		this.quoteWords = [];
	}

	/** @param {string} quote @param {string} p */
	openQuoteWord(quote, p) {
		const inCommand = IN_COMMAND_FRAMES.test(this.frames);
		if (quote === "'") this.single(p);
		else this.push("D");
		if (inCommand)
			this.quoteWordStarts[this.frames.length - 1] = this.span.length - 1;
	}

	/** @param {number} start */
	keepQuoteWord(start) {
		this.quoteWords = this.quoteWords.filter((word) => word.start < start);
		this.quoteWords.push({ start, closeAt: this.span.length - 1 });
	}

	/** @param {string} piece */
	spanQuoted(piece) {
		if (this.isInPlainWordQuote()) {
			const stop = this.frames === "E" ? /[[\\]/ : /\[/;
			for (let k = piece.indexOf("`"); k >= 0; k = piece.indexOf("`", k + 1)) {
				if (stop.test(this.span + piece.slice(0, k))) break;
				this.quotedTicks.push(this.span.length + k);
			}
		}
		this.span += piece;
	}

	isInPlainWordQuote() {
		if (!this.isInTopSingleQuote() || this.isInArray()) return false;
		const head = this.prefix.slice(wordStart(this.prefix));
		return PLAIN_WORD_HEAD.test(this.frames === "E" ? head.slice(0, -1) : head);
	}

	isInTopSingleQuote() {
		return !this.isOverRead && (this.frames === "S" || this.frames === "E");
	}

	/** @param {string} text @param {number} [alreadyFed] */
	lex(text, alreadyFed = 0) {
		if (this.arith)
			this.arith = { ...this.arith, text: this.arith.text + text };
		let i = 0;
		while (i >= 0 && i < text.length)
			i = this.lexStepFeeding(text, i, alreadyFed);
	}

	/** #6738 @param {string} text @param {number} i @param {number} [alreadyFed] */
	lexStepFeeding(text, i, alreadyFed = 0) {
		const openBefore = this.substitutions.length;
		this.replayed = false;
		const next = this.lexStep(text, i);
		const step = text.slice(i, next < 0 ? undefined : next);
		if (!this.replayed) this.feedSubstitutions(step, alreadyFed, openBefore);
		return next;
	}

	/** #6738 @param {string} step @param {number} from @param {number} to */
	feedSubstitutions(step, from, to) {
		for (let n = to - 1; n >= from; n--) {
			const body = this.substitutions[n];
			if (!body) throw new Error("a substitution index with no body lexer");
			const end = body.lexFrameEnd(step, 0);
			if (end < 0) continue;
			this.substitutions.splice(n, 1);
			if (n === to - 1 && end === step.length && this.out.endsWith(")"))
				this.substitutionCloses.push(this.out);
		}
	}

	/** @param {string} text @param {number} i */
	lexStep(text, i) {
		if (this.inBackticks) return this.lexBareBody(text, i);
		if (this.escaped) return this.lexEscaped(text, i);
		const f = this.frames.slice(-1);
		const n = this.frames.length - 1;
		switch (f) {
			case "":
				return this.lexTop(text, i);
			case "S":
				return this.lexSingle(text, i);
			case "E":
			case "D":
				return this.lexQuoted(text, i, f);
			case "A":
				return this.closeArithmetic(text, i);
			case "C":
				return this.lexSubst(text, i, n);
			case "P":
			case "B":
			case "G":
				return this.lexMatchedPair(text, i, f);
			case "T":
				return this.lexBacktickBody(text, i);
			default:
				return this.lexHeredoc(text, i, n);
		}
	}

	/** @param {string} text @param {number} i */
	lexEscaped(text, i) {
		this.escaped = false;
		const c = text.charAt(i);
		this.openBacktickCommand()?.lex(this.unescapeInBacktick(c));
		if (this.frames) this.span += c;
		else if (c === "\n") return i + 1;
		else {
			this.scopes.markQuoted(c);
			this.out += this.recordSpan(`\\${c}`);
		}
		return i + 1;
	}

	/** @param {string} text @param {number} from */
	lexTop(text, from) {
		const i = this.inComment ? this.skipComment(text, from) : from;
		if (i < 0) return -1;
		const subscript = this.isAtSubscriptLevel();
		const j = indexOfAny(text, subscript ? SUBSCRIPT_STOPS : TOP_STOPS, i);
		if (j < 0) {
			this.addTop(text.slice(i));
			return -1;
		}
		const p = text.slice(i, j);
		this.addTop(p);
		const resumeAt = subscript ? this.lexSubscriptStop(text, j) : null;
		return resumeAt ?? this.lexTopStop(text, j, p);
	}

	/** @param {string} text @param {number} j @param {string} plain */
	lexTopStop(text, j, plain) {
		const c = text.charAt(j);
		if (c === "`") {
			this.stepBareBody();
			this.out += c;
		} else if (c === "#") {
			if (this.isAtWordStart()) this.inComment = true;
			else this.addTop("#");
		} else if (c === "\\") this.escaped = true;
		else if (c === "(") return this.lexOpenParen(text, j);
		else if (c === ")") this.lexCloseParen();
		else if (c === "{") return this.lexBrace(text, j);
		else if (c === "[") return this.lexBracket(text, j);
		else if (MARK_BYTES.includes(c)) this.addSpan(c);
		else this.openQuote(c, plain);
		return j + 1;
	}

	lexCloseParen() {
		const array = this.scopes.isInArray();
		this.out += this.scopes.closeParen(this.out.length);
		if (array) this.arrayCloses.push(this.out);
	}

	/** @param {string} text */
	addTop(text) {
		this.out += text;
		this.scopes.feed(text);
	}

	/** @param {string} recorded */
	addSpan(recorded) {
		this.scopes.markQuoted(recorded.charAt(0));
		this.out += this.recordSpan(recorded);
	}

	/** @param {string} text @param {number} from */
	skipComment(text, from) {
		const end = text.indexOf("\n", from);
		if (end >= 0) this.inComment = false;
		return end;
	}

	isAtWordStart(lexed = this.out) {
		const last = lexed.slice(-1);
		return last === "" || `${SPACE};&|()`.includes(last);
	}

	/** @param {RegExp} wordEnd */
	isAfterWord(wordEnd) {
		const m = wordEnd.exec(this.out);
		return m !== null && this.isAtWordStart(this.out.slice(0, m.index));
	}

	isDollarOpen(lexed = this.out) {
		const dollars = endRun(lexed, "$").length;
		const escaped = endRun(lexed.slice(0, -dollars), "\\").length % 2;
		return dollars > 0 && (dollars - escaped) % 2 === 1;
	}

	/** @param {string} text @param {number} j */
	lexBrace(text, j) {
		const dollar = this.isDollarOpen();
		const end = dollar ? Lexer.frameEnd(text, j + 1, "P") : -1;
		if (dollar && end < 0) return this.openExpansion(j, "P");
		const body = end < 0 ? "" : text.slice(j, end);
		const hidesBracket = this.isAtSubscriptLevel() && /[[\]]/.test(body);
		if (!SPAN_FORCING.test(body) && !hidesBracket) {
			this.addTop("{");
			return j + 1;
		}
		this.out = this.out.slice(0, -1);
		this.addSpan(`$${body}`);
		return end;
	}

	/** @param {string} text @param {number} j */
	lexBracket(text, j) {
		const open = this.isDollarOpen() && Lexer.frameEnd(text, j + 1, "B") < 0;
		if (open) return this.openExpansion(j, "B");
		if (this.isAtSubscriptLevel()) this.stepSubscriptDepth(1);
		else if (this.isAtSubscriptName())
			this.subscripts = [
				...this.subscripts,
				{
					depth: 1,
					openedInSubstitutions: this.substitutions.length,
				},
			];
		this.addTop("[");
		return j + 1;
	}

	/** #6664 */
	isAtSubscriptName() {
		let start = this.out.length;
		while (start > 0 && NAME_CHAR.test(this.out.charAt(start - 1))) start--;
		if (!isName(this.out.slice(start))) return false;
		const before = this.out.slice(0, start);
		return (
			this.isAtWordStart(before) &&
			!this.isAfterWordPart(before) &&
			this.isAssignmentPosition(before)
		);
	}

	/** @param {string} lexed */
	isAfterWordPart(lexed) {
		return (
			this.substitutionCloses.includes(lexed) ||
			this.arrayCloses.includes(lexed)
		);
	}

	/** @param {string} lexed */
	isAssignmentPosition(lexed) {
		let before = lexed;
		let redirected = false;
		while (!this.isAtCommandStart(before)) {
			const prev = previousWord(before);
			if (!prev || redirectKind(prev.word) === "operator") return false;
			const redirect = redirectEndingWith(before, prev);
			if (redirect) redirected = true;
			else if (redirected || !isAssignment(prev.word)) return false;
			before = before.slice(0, (redirect ?? prev).start);
		}
		return true;
	}

	isAtSubscriptLevel() {
		const open = this.subscripts.at(-1);
		return (
			open !== undefined &&
			open.openedInSubstitutions === this.substitutions.length &&
			!this.inBackticks
		);
	}

	/** @param {number} by */
	stepSubscriptDepth(by) {
		const open = this.subscripts.at(-1);
		if (!open) throw new Error("a subscript step with no subscript open");
		const depth = open.depth + by;
		this.subscripts = [
			...this.subscripts.slice(0, -1),
			...(depth > 0 ? [{ ...open, depth }] : []),
		];
	}

	/** #6664 @param {string} text @param {number} j @returns {number | null} */
	lexSubscriptStop(text, j) {
		const c = text.charAt(j);
		if (c === "]") {
			this.stepSubscriptDepth(-1);
			this.addTop(c);
			return j + 1;
		}
		if (c === "[" || (c === "(" && this.isDollarOpen())) return null;
		if (!METACHARACTERS.includes(c)) return null;
		this.addSpan(c);
		return j + 1;
	}

	/** @param {number} j @param {"P" | "B"} frame */
	openExpansion(j, frame) {
		this.out = this.out.slice(0, -1);
		this.openFrame(MATCHED_PAIRS[frame].open, this.out);
		this.push(frame);
		return j + 1;
	}

	/** @param {string} text @param {number} i @param {"P" | "B" | "G"} f */
	lexMatchedPair(text, i, f) {
		const { close, nests } = MATCHED_PAIRS[f];
		const j = indexOfAny(text, `'"\\\`$${close}${nests}`, i);
		if (j < 0) {
			this.span += text.slice(i);
			return -1;
		}
		const c = text.charAt(j);
		this.span += text.slice(i, j);
		if (c === close) {
			this.pop(c);
			return j + 1;
		}
		this.span += c;
		const nested = c === "$" ? DOLLAR_FRAMES[text.charAt(j + 1)] : undefined;
		if (nested) {
			this.span += text.charAt(j + 1);
			this.push(nested);
			return j + 2;
		}
		if (c === "\\") this.escaped = true;
		else if (c === "'" || c === '"')
			this.openQuoteWord(c, this.span.slice(0, -1));
		else if (c === "`") this.push("T");
		else if (nests.includes(c)) this.push(f);
		return j + 1;
	}

	/** #6762 @param {string} text @param {number} i */
	lexBareBody(text, i) {
		if (this.escaped) {
			this.escaped = false;
			const c = text.charAt(i);
			if (c !== "\n") this.addBareText(`\\${c}`);
			return i + 1;
		}
		const j = indexOfAny(text, "`\\\n", i);
		this.addBareText(text.slice(i, j < 0 ? undefined : j));
		if (j < 0) return -1;
		const c = text.charAt(j);
		if (c === "\\") this.escaped = true;
		else {
			if (c === "`") this.stepBareBody();
			this.out += c;
		}
		return j + 1;
	}

	/** @param {string} text */
	addBareText(text) {
		if (text) this.out += this.recordSpan(`${BARE_BODY}${text}`);
	}

	stepBareBody() {
		this.scopes.backtick(this.out.length);
		this.inBackticks = !this.inBackticks;
	}

	/** @param {string} text @param {number} i */
	lexBacktickBody(text, i) {
		const command = this.openBacktickCommand();
		if (!command) throw new Error("a backtick frame with no command");
		const { piece, end: j } = this.parseBacktickRun(text, i);
		this.span += text.slice(i, j);
		command.lex(piece);
		if (j >= text.length) return -1;
		const c = text.charAt(j);
		if (c === "`") this.pop(c);
		else {
			this.span += c;
			this.escaped = true;
		}
		return j + 1;
	}

	/** @param {string} c */
	unescapeInBacktick(c) {
		const quoted = this.backtickFrame()?.quoted ?? false;
		return backtickEscapes(quoted).includes(c) ? c : `\\${c}`;
	}

	/**
	 * @param {string} text @param {number} i
	 * @returns {{ piece: string, rawAt: number[], end: number }}
	 */
	parseBacktickRun(text, i) {
		let piece = "";
		/** @type {number[]} */
		const rawAt = [];
		let j = i;
		for (; j < text.length; j++) {
			const c = text.charAt(j);
			if (c === "`" || (c === "\\" && j === text.length - 1)) break;
			const at = j;
			let read = c;
			if (c === "\\") read = this.unescapeInBacktick(text.charAt(++j));
			for (const _ of read) rawAt.push(at);
			piece += read;
		}
		rawAt.push(j);
		return { piece, rawAt, end: j };
	}

	/** @param {string} text @param {number} j */
	lexParen(text, j) {
		const head = this.out.slice(0, -1);
		const dollar = this.isDollarOpen();
		const double = text.charAt(j + 1) === "(";
		const afterOpener =
			double &&
			(this.isAfterWord(COPROC_NAME_END) ||
				this.isAfterWord(COMMAND_OPENER_END));
		if (!double || !(dollar || afterOpener || this.isAtWordStart()))
			return this.lexLiteralParen(j);
		const inner = Lexer.arithmeticBodyEnd(text, j + 2);
		const quote = `${dollar ? "$" : ""}((`;
		const prefix = `${dollar ? head : this.out}${afterOpener ? " " : ""}`;
		if (inner < 0) return this.openArithmetic(text, j, quote, prefix);
		if (text.charAt(inner) !== ")") return this.lexLiteralParen(j);
		this.out = prefix;
		this.addSpan(quote + text.slice(j + 2, inner + 1));
		return inner + 1;
	}

	/** @param {string} text @param {number} j */
	lexOpenParen(text, j) {
		const group = this.extglobGroup(text, j);
		if (group?.open) return this.openGroup(j);
		const end = group ? group.end : this.delimiterSubstitutionEnd(text, j);
		if (end < 0) return this.lexParen(text, j);
		const sigil = this.out.slice(-1);
		this.out = this.out.slice(0, -1);
		this.addSpan(sigil + text.slice(j, end));
		return end;
	}

	/** @param {string} text @param {number} j */
	delimiterSubstitutionEnd(text, j) {
		return this.isAtDelimiterSigil() ? Lexer.substitutionEnd(text, j + 1) : -1;
	}

	/**
	 * #6596 @param {string} text @param {number} j
	 * @returns {{ open: true } | { open: false, end: number } | null}
	 */
	extglobGroup(text, j) {
		if (!this.isAtExtglobSigil()) return null;
		const end = Lexer.frameEnd(text, j + 1, "G");
		const body = text.slice(j + 1, end < 0 ? text.length : end - 1);
		if (body.trim() === "" && this.isInCommandName()) return null;
		return end < 0 ? { open: true } : { open: false, end };
	}

	/** @param {number} j */
	openGroup(j) {
		const sigil = this.out.slice(-1);
		this.out = this.out.slice(0, -1);
		this.openFrame(`${sigil}(`, this.out);
		this.push("G");
		return j + 1;
	}

	isInCommandName() {
		const start = wordStart(this.out, this.out.length - 1);
		return this.isAtCommandStart(this.out.slice(0, start));
	}

	isAtExtglobSigil() {
		const sigil = this.out.slice(-1);
		if (sigil === "" || !EXTGLOB_SIGILS.includes(sigil)) return false;
		return sigil !== "!" || !this.isAtCommandStart(this.out.slice(0, -1));
	}

	/** @param {string} lexed @returns {boolean} */
	isAtCommandStart(lexed) {
		const before = trimEndRun(lexed, " \t");
		const last = before.slice(-1);
		if (last === "" || COMMAND_STOP.includes(last)) return true;
		if (last === ")") return !this.substitutionCloses.includes(before);
		const opener = COMMAND_OPENER_END.exec(before);
		return opener !== null && this.isAtWordStart(before.slice(0, opener.index));
	}

	isAtDelimiterSigil() {
		const sigil = this.out.slice(-1);
		if (!sigil || !SUBST_SIGILS.includes(sigil)) return false;
		const opener = this.out.lastIndexOf("<<");
		const before = this.out.slice(0, opener);
		return (
			opener >= 0 &&
			!before.endsWith("<") &&
			endRun(before, "\\").length % 2 === 0 &&
			OPEN_DELIMITER_AT_SIGIL.test(this.out.slice(opener))
		);
	}

	/** @param {number} j */
	lexLiteralParen(j) {
		this.openLiteralParen();
		return j + 1;
	}

	openLiteralParen() {
		const sigil = this.out.slice(-1);
		const opens =
			sigil === "$" ? this.isDollarOpen() : SUBST_SIGILS.includes(sigil);
		if (sigil && opens)
			this.substitutions.push(
				Lexer.buildSubst(false, this.heredocBodiesStripped),
			);
		this.scopes.openParen(this.out.length, this.out);
		this.out += "(";
	}

	/** @param {string} text @param {number} j @param {string} quote @param {string} prefix */
	openArithmetic(text, j, quote, prefix) {
		this.arith = { from: this.save(), text: text.slice(j) };
		this.out = prefix;
		this.openFrame(quote, prefix);
		this.push("A");
		this.pushSubst(true);
		return j + 2;
	}

	/** @param {string} quote @param {string} prefix */
	openFrame(quote, prefix) {
		this.scopes.markQuoted(quote.charAt(0));
		this.prefix = prefix;
		this.quote = quote;
		this.opens++;
	}

	/** @param {string} text @param {number} i */
	closeArithmetic(text, i) {
		if (text.charAt(i) !== ")") return this.relexAsSubshells();
		this.arith = null;
		this.pop(")");
		return i + 1;
	}

	relexAsSubshells() {
		const { arith } = this;
		if (!arith) throw new Error("an arithmetic frame holds no opener state");
		this.load(arith.from);
		this.openLiteralParen();
		this.lex(arith.text.slice(1));
		this.replayed = true;
		return -1;
	}

	/** @param {number} n */
	isArithmeticBody(n) {
		return this.frames.charAt(n - 1) === "A";
	}

	/** @param {string} c @param {string} p */
	openQuote(c, p) {
		this.openFrame(c, this.out);
		if (c === '"') this.push("D");
		else this.single(p);
	}

	/** @param {string} text @param {number} i */
	lexSingle(text, i) {
		const j = text.indexOf("'", i);
		if (j < 0) {
			this.spanQuoted(text.slice(i));
			return -1;
		}
		this.spanQuoted(text.slice(i, j));
		this.pop("'");
		return j + 1;
	}

	/** @param {string} text @param {number} i @param {string} f */
	lexQuoted(text, i, f) {
		const j = indexOfAny(text, f === "E" ? "'\\" : '"\\$`', i);
		if (j < 0) {
			this.spanQuoted(text.slice(i));
			return -1;
		}
		this.spanQuoted(text.slice(i, j));
		const c = text.charAt(j);
		const k = j + 1;
		if (c === "\\") {
			this.span += c;
			this.escaped = true;
		} else if (c === "$") {
			this.span += c;
			const nested = { "(": "C", "{": "P" }[text.charAt(k)];
			if (nested) {
				this.span += text.charAt(k);
				this.push(nested);
				return k + 1;
			}
		} else if (c === "`") {
			this.span += c;
			this.push("T");
		} else this.pop(c);
		return k;
	}

	/** @param {string} text @param {number} i @param {number} n */
	lexSubst(text, i, n) {
		const j = indexOfAny(text, "(){'\"`\\<\n", i);
		const body = this.bodies[n];
		if (!body) throw new Error("a substitution frame with no body");
		const p = text.slice(i, j < 0 ? undefined : j);
		body.feed(p);
		if (j < 0) {
			this.span += p;
			return -1;
		}
		const c = text.charAt(j);
		const k = j + 1;
		this.span += p + c;
		if (body.inComment && c !== "\n") return k;
		switch (c) {
			case "(":
				if (body.feedOpenParen() === "body")
					this.pushSubst(body.arithmetic && !this.span.endsWith("$("));
				break;
			case ")":
				if (body.feedCloseParen() === "body") this.closeSubst(n);
				break;
			case "{":
				if (this.isDollarOpen(this.span.slice(0, -1))) {
					body.markQuoted(c);
					this.push("P");
				} else body.feed(c);
				break;
			case "\\":
				body.markQuoted(c);
				this.escaped = true;
				break;
			case "'":
			case '"':
				body.markQuoted(c);
				this.openQuoteWord(c, p);
				break;
			case "`":
				body.markQuoted(c);
				this.push("T");
				break;
			case "<":
				body.feed(c);
				return this.isArithmeticBody(n) ? k : this.lexHeredocOpener(text, k, n);
			default:
				body.endWord(true);
				this.openHeredocBody(n);
		}
		return k;
	}

	/** @param {string} text @param {number} i @param {number} n */
	lexHeredocOpener(text, i, n) {
		if (text.startsWith("<<", i)) {
			this.span += "<<";
			return i + 2;
		}
		const m = HEREDOC_OPENER_REST.exec(text.slice(i));
		if (!m) return i;
		const delimiter = parseHeredocDelimiter(text, i + m[0].length);
		if (!delimiter) return i;
		this.openedAt(n).push({
			term: delimiter.word,
			dash: requiredGroup(m, 1, HEREDOC_OPENER_REST),
			expands: isExpandingDelimiter(text.slice(i + m[0].length, delimiter.end)),
		});
		this.span += text.slice(i, delimiter.end);
		return delimiter.end;
	}

	/** @param {number} n */
	openedAt(n) {
		const queue = this.opened[n];
		if (!queue) throw new Error("a substitution frame with no heredoc queue");
		return queue;
	}

	/** @param {number} n */
	openHeredocBody(n) {
		if (
			this.heredocBodiesStripped &&
			UNQUOTED_SUBST_FRAMES.test(this.frames.slice(0, n + 1))
		) {
			this.openedAt(n).length = 0;
			return;
		}
		const next = this.openedAt(n).shift();
		if (!next) return;
		this.push("H", next);
		this.heredocLine = "";
	}

	/** @param {string} text @param {number} i @param {number} n */
	lexHeredoc(text, i, n) {
		const j = text.indexOf("\n", i);
		const p = text.slice(i, j < 0 ? undefined : j);
		const carried = this.heredocLine;
		const line = carried + p;
		const end = heredocEnd(line, this.substHeredoc(n));
		const delimiterOnly = end === line.length;
		if (end < 0 || (delimiterOnly && j < 0)) {
			this.span += p;
			this.heredocLine = j < 0 ? line : "";
			if (j < 0) return -1;
			this.span += "\n";
			return j + 1;
		}
		this.frames = this.frames.slice(0, -1);
		this.heredocLine = "";
		if (delimiterOnly) {
			this.span += `${p}\n`;
			this.openHeredocBody(n - 1);
			return j + 1;
		}
		const endInPiece = end - carried.length;
		if (endInPiece >= 0) {
			this.span += p.slice(0, endInPiece);
			return i + endInPiece;
		}
		this.span = this.span.slice(0, endInPiece);
		this.lex(carried.slice(end), this.substitutions.length);
		return i;
	}

	/** @param {number} n */
	closeSubst(n) {
		this.frames = this.frames.slice(0, -1);
		this.bodies[n - 1]?.feedChildClose();
	}

	/** @param {string} text @param {number} from */
	static substitutionEnd(text, from) {
		return Lexer.frameEnd(text, from, "C");
	}

	/** @param {string} text @param {number} from @param {string} frame */
	static frameEnd(text, from, frame) {
		const lx = new Lexer([]);
		lx.push(frame);
		return lx.lexFrameEnd(text, from);
	}

	/** @param {string} text @param {number} from */
	static arithmeticBodyEnd(text, from) {
		return Lexer.buildSubst(true).lexFrameEnd(text, from);
	}

	/** @param {string} text @param {number} from @param {number} [depth] */
	lexFrameEnd(text, from, depth = 0) {
		let i = from;
		while (this.nestedDepth() > depth && i >= 0 && i < text.length)
			i = this.lexStepToCrossing(text, i, depth + 1, (t, j) =>
				this.lexStep(t, j),
			);
		return this.nestedDepth() > depth ? -1 : i;
	}

	/** @param {string} text @param {number} depth */
	lexOpenAt(text, depth) {
		let opened = -1;
		let i = 0;
		while (i >= 0 && i < text.length) {
			const before = this.nestedDepth();
			const next = this.lexStepToCrossing(text, i, depth, (t, j) =>
				this.lexStepFeeding(t, j),
			);
			if (before < depth && this.nestedDepth() >= depth) opened = next - 1;
			i = next;
		}
		return this.nestedDepth() >= depth ? opened : -1;
	}

	/**
	 * #6644
	 * @param {string} text @param {number} i @param {number} depth
	 * @param {(text: string, i: number) => number} step
	 */
	lexStepToCrossing(text, i, depth, step) {
		const cut = this.crossingCut(text, i, depth);
		if (cut === null) return step(text, i);
		const next = step(text.slice(0, cut), i);
		return next < 0 ? cut : next;
	}

	/** #6644 @param {string} text @param {number} i @param {number} depth @returns {number | null} */
	crossingCut(text, i, depth) {
		const command = this.openBacktickCommand();
		const ownDepth = this.frames.length;
		if (!command || this.escaped || depth <= ownDepth) return null;
		const { piece: body, rawAt, end } = this.parseBacktickRun(text, i);
		if (end === i) return null;
		const commandDepth = depth - ownDepth + 1;
		const probe = command.clone();
		const above = probe.nestedDepth() >= commandDepth;
		let k = 0;
		while (
			k >= 0 &&
			k < body.length &&
			probe.nestedDepth() >= commandDepth === above
		)
			k = probe.lexStepToCrossing(body, k, commandDepth, (t, j) =>
				probe.lexStepFeeding(t, j),
			);
		const cut = k < 0 ? body.length : k;
		return cut < body.length ? (rawAt[cut] ?? null) : null;
	}

	/** @param {string} text */
	lexWordEnd(text) {
		const floor = this.scopes.depth;
		const isInWordPart = () =>
			this.frames !== "" || this.escaped || this.scopes.depth > floor;
		let i = 0;
		while (i >= 0 && i < text.length) {
			const end = isInWordPart() ? null : this.plainWordEnd(text, i);
			if (end !== null) return end;
			i = this.lexStep(text, i);
		}
		return isInWordPart() ? -1 : text.length;
	}

	/** @param {string} text @param {number} i @returns {number | null} */
	plainWordEnd(text, i) {
		const found = text.slice(i).search(WORD_END);
		const end = found < 0 ? -1 : i + found;
		const quoted = indexOfAny(text, "'\"\\`", i);
		if (end >= 0 && this.isSubstitutionAt(text, i, end)) return null;
		if (quoted >= 0 && (end < 0 || end > quoted)) return null;
		return end < 0 ? text.length : end;
	}

	/** @param {string} text @param {number} from @param {number} at */
	isSubstitutionAt(text, from, at) {
		if (text.charAt(at) === "(")
			return this.isDollarOpen(this.out + text.slice(from, at));
		return isSubstitutionOpen(text, at);
	}

	/** @param {string} line @returns {boolean} */
	isHeredocEnd(line) {
		return this.heredocEndIn(line) >= 0;
	}

	/** @param {string} line @returns {number} */
	heredocEndIn(line) {
		const command = this.openBacktickCommand();
		if (command) {
			const close = this.backtickCloseIn(line);
			return command.heredocEndIn(close < 0 ? line : line.slice(0, close));
		}
		if (!this.frames.endsWith("H")) return -1;
		const heredoc = this.substHeredoc(this.frames.length - 1);
		const end = heredocEnd(this.heredocLine + line, heredoc);
		return end < 0 ? -1 : Math.max(0, end - this.heredocLine.length);
	}

	/** @param {string} line @returns {{ bodyEnd: number, restStart: number } | null} */
	heredocLineEnd(line) {
		const end = this.heredocEndIn(line);
		if (end >= 0) return { bodyEnd: 0, restStart: end };
		const close = this.backtickCloseIn(line);
		return close < 0 ? null : { bodyEnd: close, restStart: close };
	}

	/** @param {string} line @returns {number} */
	backtickCloseIn(line) {
		if (!this.openBacktickCommand()) return -1;
		const closed = backtickEnd(line, 0);
		return closed < 0 ? -1 : closed - 1;
	}

	/** @param {number} n @returns {Heredoc} */
	substHeredoc(n) {
		const { term, dash } = this.heredocAt(n);
		return { term, dash, inSubst: true };
	}

	/** @param {number} n */
	heredocAt(n) {
		const heredoc = this.heredocs[n];
		if (!heredoc) throw new Error("a heredoc frame with no delimiter");
		return heredoc;
	}

	openBacktickCommand() {
		return this.backtickCommands[this.frames.length - 1];
	}

	isInAnsiCQuote() {
		return this.frames.endsWith("E");
	}

	isInDoubleQuote() {
		return this.frames.endsWith("D");
	}

	/** #6726 */
	isInJoinlessText() {
		return this.inComment || /[SE]$/.test(this.nestedFrames());
	}

	isInBacktickFrame() {
		return this.frames.endsWith("T");
	}

	/** #6590 @returns {number} */
	continuationWidth() {
		if (this.escaped) return this.isInAnsiCQuote() ? 0 : 1;
		return 2 * (this.openBacktickCommand()?.continuationWidth() ?? 0);
	}

	/** @returns {BacktickFrame | null} */
	backtickFrame() {
		if (!this.isInBacktickFrame()) return null;
		return backtickFrameAt(this.frames, this.frames.length - 1);
	}

	/** #6590 */
	outerOpeners() {
		const outer = this.isInBacktickFrame()
			? this.frames.slice(0, -1)
			: this.frames;
		const openers = [...outer].map((frame) => FRAME_OPENERS[frame]);
		return openers.every((opener) => opener !== undefined)
			? openers.join("")
			: "";
	}

	isInSubstitutionBody() {
		return this.frames.endsWith("C") || this.isInBacktickFrame();
	}

	/** #6717 @returns {string | null} */
	substitutionBodyAroundOpenFrame() {
		const depth = this.frames.lastIndexOf("C") + 1;
		if (depth === 0 || depth === this.frames.length) return null;
		const text = this.quote + this.span;
		const opened = new Lexer([]).lexOpenAt(text, depth);
		return opened < 0 ? null : text.slice(opened + 1);
	}

	/** @returns {{ expands: boolean } | null} */
	heredocFrame() {
		const command = this.openBacktickCommand();
		if (command) return command.heredocFrame();
		if (!this.frames.endsWith("H")) return null;
		return { expands: this.heredocAt(this.frames.length - 1).expands };
	}

	/** @returns {BacktickFrame[]} */
	nestedBacktickFrames() {
		const frames = this.nestedFrames();
		return [...frames].flatMap((frame, i) =>
			frame === "T" ? [backtickFrameAt(frames, i)] : [],
		);
	}

	/** @param {string} letters */
	countFrames(letters) {
		return [...this.frames].filter((frame) => letters.includes(frame)).length;
	}

	substitutionDepth() {
		return this.countFrames("CT");
	}

	backtickPasses() {
		return this.countFrames("T");
	}

	/** #6644 @returns {string} */
	nestedFrames() {
		const command = this.openBacktickCommand();
		return command
			? this.frames + command.nestedFrames().slice(1)
			: this.frames;
	}

	nestedDepth() {
		return this.nestedFrames().length;
	}

	isInNestedQuote() {
		const frames = this.nestedFrames();
		return (
			frames.length > 1 &&
			QUOTE_FRAMES.includes(frames.charAt(0)) &&
			QUOTE_FRAMES.includes(frames.slice(-1))
		);
	}

	/** @param {string} opener @returns {{ replay: string, closers: string } | null} */
	nestedQuoteReopening(opener) {
		const written = `${opener}${this.quote}${this.span}`;
		const frames = this.nestedFrames();
		const depth = frames.length;
		const opens = Array.from({ length: depth }, (_, i) =>
			new Lexer([]).lexOpenAt(written, i + 1),
		);
		if (opens.includes(-1)) return null;
		const bodies = opens
			.slice(0, -1)
			.map((at, i) => written.slice(at + 1, opens[i + 1]));
		const closers = closersOf(frames.slice(1, -1), bodies.slice(1));
		if (closers === null) return null;
		return { replay: written.slice(0, opens[depth - 1]), closers };
	}

	hasOpenSubscript() {
		return this.subscripts.length > 0;
	}

	open() {
		if (this.inBackticks) return "`";
		if (this.frames) return this.quote;
		if (this.hasOpenSubscript()) return "[";
		return this.escaped ? "\\" : "";
	}

	/** @returns {{ out: string, spans: string[] }} */
	closedOutput() {
		if (!this.frames) return { out: this.out, spans: this.spans };
		const open = this.clone();
		return {
			out: open.prefix + open.recordSpan(open.quote + open.span),
			spans: open.spans,
		};
	}

	masked() {
		if (!this.frames) return this.out;
		const literal = new Set(this.quotedTicks);
		/** @param {number} from @param {number} to */
		const maskTail = (from, to) =>
			this.span
				.slice(from, to)
				.replace(OPEN_TAIL_RE, (c, at) =>
					c === "`" && !literal.has(from + at) ? c : this.recordSpan(c),
				);
		let tail = "";
		let next = 0;
		for (const word of this.quoteWords) {
			tail +=
				maskTail(next, word.start) +
				this.recordSpan(this.span.slice(word.start, word.closeAt));
			next = word.closeAt + 1;
		}
		return this.prefix + this.quote + tail + maskTail(next, this.span.length);
	}
}

module.exports = {
	Lexer,
	SPACE,
	METACHARACTERS,
	backtickEnd,
	backtickLevel,
	escapeRun,
	escapedBacktickEnd,
	isExpandingDelimiter,
	parseHeredocDelimiter,
	heredocEnd,
};
