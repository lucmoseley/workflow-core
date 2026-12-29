const { escapeRe } = require("./regex-group.mts");

const KEYWORDS_BEFORE_EXPRESSION = new Set([
	"return",
	"typeof",
	"instanceof",
	"in",
	"of",
	"new",
	"delete",
	"void",
	"throw",
	"case",
	"do",
	"else",
	"yield",
	"await",
]);

const STATEMENT_HEADS = new Set(["if", "while", "for", "with"]);

const BLOCK_AFTER = new Set([
	")",
	"=>",
	";",
	"}",
	">",
	"",
	"else",
	"do",
	"try",
	"finally",
]);

/** @type {BraceKind} */
const BLOCK = "block";
/** @type {BraceKind} */
const OBJECT = "object";
/** @type {BraceKind} */
const EXPRESSION_BODY = "expression body";

const BODY_HEAD_END = new Set([")", "]", "}", ">"]);

const TYPE_OPERATOR_WORDS = new Set([
	"asserts",
	"extends",
	"implements",
	"infer",
	"is",
	"keyof",
	"readonly",
	"typeof",
	"unique",
]);

const LONG_PUNCTUATOR_STARTS = new Set([".", "+", "-", "?", "="]);

const OPERAND = "operand";
const EMBED_START = "${";

const WORD_START = /[A-Za-z_$]/;
const WORD = /[\w$]/;
const WORD_RUN = /[\w$]*/y;
const BLANK_RUN = /\s*/y;
const JSX_NAME = /[\w$.:-]/;

/**
 * @typedef {{ at: number, raw: string }} Literal
 * @typedef {"block" | "object" | "expression body"} BraceKind
 * @typedef {{
 *   comments: [number, number][],
 *   literals: Literal[],
 *   inert: [number, number][],
 *   textSpans: [number, number][],
 * }} Scan
 * @typedef {{
 *   source: string,
 *   comments: [number, number][],
 *   literals: Literal[],
 *   inert: [number, number][],
 *   textSpans: [number, number][],
 *   placeholders: number[],
 *   templateAt: number,
 *   regexOk: boolean,
 *   prev: string,
 *   parens: boolean[],
 *   braces: BraceKind[],
 *   questions: number[],
 *   bodies: { parens: number, braces: number }[],
 *   asyncExpression: boolean,
 * }} State
 */

/** @param {string} c */
const isBlank = (c) => c === " " || c === "\n" || /\s/.test(c);

/** @param {string} source @param {number} i */
function commentEnd(source, i) {
	if (i > 0 && source.charAt(i) !== "/") return -1;
	if ((i === 0 && source.startsWith("#!")) || source.startsWith("//", i)) {
		const end = source.indexOf("\n", i);
		return end < 0 ? source.length : end;
	}
	if (!source.startsWith("/*", i)) return -1;
	const end = source.indexOf("*/", i + 2);
	return end < 0 ? source.length : end + 2;
}

/** @param {string} source @param {number} i */
function quotedEnd(source, i) {
	const quote = source.charAt(i);
	let j = i + 1;
	while (j < source.length && !`${quote}\n`.includes(source.charAt(j)))
		j += source.charAt(j) === "\\" ? 2 : 1;
	return Math.min(j + 1, source.length);
}

/** @param {string} source @param {number} i */
function regexEnd(source, i) {
	let j = i + 1;
	let inClass = false;
	while (j < source.length && source.charAt(j) !== "\n") {
		const r = source.charAt(j);
		if (r === "/" && !inClass) break;
		if (r === "[") inClass = true;
		else if (r === "]") inClass = false;
		j += r === "\\" ? 2 : 1;
	}
	return wordEnd(source, Math.min(j + 1, source.length));
}

/**
 * @param {string} source
 * @param {number} i
 */
function wordEnd(source, i) {
	return runEnd(WORD_RUN, source, i);
}

/** @param {RegExp} run @param {string} source @param {number} i */
function runEnd(run, source, i) {
	run.lastIndex = i;
	run.test(source);
	return run.lastIndex;
}

/** @param {State} st @param {number} j */
function templateTextEnd(st, j) {
	const end = templatePieceEnd(st, j);
	st.textSpans.push([j - 1, end]);
	return end;
}

/** @param {State} st @param {number} j */
function templatePieceEnd(st, j) {
	const { source } = st;
	while (j < source.length) {
		const c = source.charAt(j);
		if (c === "\\") j += 2;
		else if (c === "`") {
			if (st.placeholders.length === 0) {
				st.literals.push({
					at: st.templateAt,
					raw: source.slice(st.templateAt, j + 1),
				});
				st.inert.push([st.templateAt, j + 1]);
				st.templateAt = -1;
			}
			endOperand(st);
			return j + 1;
		} else if (c === "$" && source.charAt(j + 1) === "{") {
			st.placeholders.push(0);
			st.regexOk = true;
			st.prev = EMBED_START;
			return j + 2;
		} else j++;
	}
	return j;
}

/** @param {State} st */
function endOperand(st) {
	st.regexOk = false;
	st.prev = OPERAND;
}

/** @param {State} st @param {number} i */
function longPunctuatorEnd(st, i) {
	const { source } = st;
	if (source.startsWith("...", i)) {
		st.regexOk = true;
		st.prev = "...";
		return i + 3;
	}
	const pair = source.slice(i, i + 2);
	if (pair === "++" || pair === "--") st.prev = pair;
	else if (pair === "??") {
		st.regexOk = true;
		st.prev = pair;
	} else if (
		pair === "=>" ||
		(pair === "?." && !/\d/.test(source.charAt(i + 2)))
	) {
		st.regexOk = true;
		st.prev = pair === "=>" ? pair : ".";
	} else return -1;
	return i + 2;
}

/** @param {State} st @param {number} i */
function isStatementStart(st, i) {
	if (st.prev === "{" || st.prev === ":") return st.braces.at(-1) !== OBJECT;
	if (st.prev === "return" || st.prev === "yield")
		return hasLineBreakBefore(st, i);
	return BLOCK_AFTER.has(st.prev) || !st.regexOk;
}

/** @param {State} st @param {number} i */
function isExpressionStart(st, i) {
	if (st.prev === "async")
		return st.asyncExpression && !hasLineBreakBefore(st, i);
	return st.prev === "=>" || !isStatementStart(st, i);
}

/** @param {string} prev */
function isBodyHeadEnd(prev) {
	if (BODY_HEAD_END.has(prev)) return true;
	return WORD.test(prev.charAt(0)) && !TYPE_OPERATOR_WORDS.has(prev);
}

/** @param {State} st @param {number} i */
function takeBraceKind(st, i) {
	const body = st.bodies.at(-1);
	if (
		body?.parens === st.parens.length &&
		body.braces === st.braces.length &&
		isBodyHeadEnd(st.prev)
	) {
		st.bodies.pop();
		return EXPRESSION_BODY;
	}
	return isStatementStart(st, i) ? BLOCK : OBJECT;
}

/** @param {State} st */
function dropUnopenedBodies(st) {
	let body = st.bodies.at(-1);
	while (
		body &&
		(body.parens > st.parens.length || body.braces > st.braces.length)
	) {
		st.bodies.pop();
		body = st.bodies.at(-1);
	}
}

/** @param {State} st @param {number} i */
function hasLineBreakBefore(st, i) {
	const { source, comments } = st;
	let c = comments.length - 1;
	let j = i - 1;
	while (j >= 0) {
		const comment = comments[c];
		if (comment?.[1] === j + 1) {
			if (source.slice(comment[0], comment[1]).includes("\n")) return true;
			j = comment[0] - 1;
			c--;
		} else if (/\s/.test(source.charAt(j))) {
			if (source.charAt(j) === "\n") return true;
			j--;
		} else return false;
	}
	return false;
}

/** @param {State} st @param {string} c */
function ternaryToken(st, c) {
	const open = st.questions.length - 1;
	const pending = st.questions[open] ?? 0;
	if (c === "?") st.questions[open] = pending + 1;
	else if (c === ":" && pending > 0) {
		st.questions[open] = pending - 1;
		return "?:";
	}
	return c;
}

/** @param {State} st @param {string} c @param {number} i */
function readPunctuator(st, c, i) {
	if (c === "(") st.parens.push(STATEMENT_HEADS.has(st.prev));
	else if (c === "{") {
		st.braces.push(takeBraceKind(st, i));
		st.questions.push(0);
	}
	if (c === ")") st.regexOk = st.parens.pop() === true;
	else if (c === "}") {
		const kind = st.braces.pop();
		st.regexOk = kind !== OBJECT && kind !== EXPRESSION_BODY;
		if (st.questions.length > 1) st.questions.pop();
	} else st.regexOk = c !== "]";
	if (c === ")" || c === "}") dropUnopenedBodies(st);
}

/** @param {State} st @param {number} i */
function punctuatorEnd(st, i) {
	const { source } = st;
	const c = source.charAt(i);
	const depth = st.placeholders.at(-1);
	if (depth !== undefined && (c === "{" || c === "}")) {
		st.placeholders.pop();
		if (c === "}" && depth === 0) return templateTextEnd(st, i + 1);
		st.placeholders.push(c === "{" ? depth + 1 : depth - 1);
	}
	const long = LONG_PUNCTUATOR_STARTS.has(c) ? longPunctuatorEnd(st, i) : -1;
	if (long >= 0) return long;
	const postfixBang =
		c === "!" && source.charAt(i + 1) !== "=" && !hasLineBreakBefore(st, i);
	if (!postfixBang) readPunctuator(st, c, i);
	st.prev = ternaryToken(st, c);
	return i + 1;
}

/** @param {State} st @param {number} start @param {number} end */
function pushJsxText(st, start, end) {
	if (!/\S/.test(st.source.slice(start, end))) return;
	st.textSpans.push([start, end]);
	pushInert(st, start, end);
}

/** @param {State} st @param {number} i */
function jsxExpressionEnd(st, i) {
	const { source } = st;
	const base = st.placeholders.length;
	st.regexOk = true;
	st.prev = EMBED_START;
	let depth = 0;
	let j = i + 1;
	while (j < source.length) {
		const c = source.charAt(j);
		if (st.placeholders.length === base && (c === "{" || c === "}")) {
			if (c === "}" && depth === 0) return j + 1;
			depth += c === "{" ? 1 : -1;
		}
		j = step(st, j);
	}
	return j;
}

/** @param {State} st @param {number} i */
function jsxTagEnd(st, i) {
	const { source } = st;
	let j = i;
	while (j < source.length) {
		const c = source.charAt(j);
		if (c === ">") return j + 1;
		if (source.startsWith("/>", j)) return j + 2;
		if (c === '"' || c === "'") {
			const close = source.indexOf(c, j + 1);
			j = literalEnd(st, j, close < 0 ? source.length : close + 1);
		} else j = c === "{" ? jsxExpressionEnd(st, j) : step(st, j);
	}
	return j;
}

/** @param {State} st @param {number} i */
function jsxChildrenEnd(st, i) {
	const { source } = st;
	let text = i;
	let j = i;
	while (j < source.length) {
		const c = source.charAt(j);
		if (c !== "<" && c !== "{") {
			j++;
			continue;
		}
		pushJsxText(st, text, j);
		if (source.startsWith("</", j)) {
			const close = source.indexOf(">", j);
			return close < 0 ? source.length : close + 1;
		}
		j = c === "{" ? jsxExpressionEnd(st, j) : jsxEnd(st, j, true);
		text = j;
	}
	pushJsxText(st, text, j);
	return j;
}

/** @param {string} source @param {number} i @param {number} nameEnd */
function isTypeParametersHead(source, i, nameEnd) {
	const name = source.slice(i + 1, nameEnd);
	const after = source.slice(nameEnd, nameEnd + 9);
	return name === "const" || /^(?:,|\s*=(?!>)|\s+extends\s)/.test(after);
}

/** @param {string} source @param {number} i @param {number} nameEnd */
function hasClosingTag(source, i, nameEnd) {
	const name = escapeRe(source.slice(i + 1, nameEnd));
	const closing = new RegExp(`</\\s*${name}\\s*>`, "g");
	closing.lastIndex = nameEnd;
	return closing.test(source);
}

/** @param {string} source @param {number} i */
function typeArgumentsEnd(source, i) {
	let depth = 0;
	for (let j = i; j < source.length; j++) {
		const c = source.charAt(j);
		if (c === '"' || c === "'") j = quotedEnd(source, j) - 1;
		else if (c === "<") depth++;
		else if (c === ">" && source.charAt(j - 1) !== "=" && --depth === 0)
			return j + 1;
	}
	return source.length;
}

/** @type {("comments" | "literals" | "inert" | "textSpans")[]} */
const OUTPUT_FIELDS = ["comments", "literals", "inert", "textSpans"];
const OUTPUT_FIELD_SET = new Set(/** @type {string[]} */ (OUTPUT_FIELDS));

/** @param {State} st */
function checkpoint(st) {
	const lengths = OUTPUT_FIELDS.map((field) => ({
		field,
		length: st[field].length,
	}));
	const saved = Object.fromEntries(
		Object.entries(st).map(([key, value]) => [
			key,
			Array.isArray(value) && !OUTPUT_FIELD_SET.has(key) ? [...value] : value,
		]),
	);
	return () => {
		Object.assign(st, saved);
		for (const { field, length } of lengths) st[field].length = length;
	};
}

/**
 * @param {State} st
 * @param {number} i
 * @param {boolean} nested
 */
function jsxEnd(st, i, nested) {
	const { source } = st;
	let nameEnd = i + 1;
	while (nameEnd < source.length && JSX_NAME.test(source.charAt(nameEnd)))
		nameEnd++;
	if (!nested && isTypeParametersHead(source, i, nameEnd)) return -1;
	const restore =
		nested || hasClosingTag(source, i, nameEnd) ? null : checkpoint(st);
	const j =
		source.charAt(nameEnd) === "<"
			? typeArgumentsEnd(source, nameEnd)
			: nameEnd;
	const tag = jsxTagEnd(st, j);
	const selfClosing = source.startsWith("/>", tag - 2);
	if (restore && !selfClosing) {
		restore();
		return -1;
	}
	const end = selfClosing ? tag : jsxChildrenEnd(st, tag);
	endOperand(st);
	return end;
}

/** @param {State} st @param {number} start @param {number} end */
function pushInert(st, start, end) {
	if (st.templateAt < 0) st.inert.push([start, end]);
}

/** @param {State} st @param {number} i @param {number} end */
function literalEnd(st, i, end) {
	if (st.placeholders.length === 0 && st.templateAt < 0)
		st.literals.push({ at: i, raw: st.source.slice(i, end) });
	st.textSpans.push([i, end]);
	pushInert(st, i, end);
	endOperand(st);
	return end;
}

/** @param {State} st @param {number} i */
function wordTokenEnd(st, i) {
	const end = wordEnd(st.source, i);
	const word = st.prev === "." ? OPERAND : st.source.slice(i, end);
	if ((word === "function" || word === "class") && isExpressionStart(st, i))
		st.bodies.push({ parens: st.parens.length, braces: st.braces.length });
	if (word === "async") st.asyncExpression = isExpressionStart(st, i);
	st.regexOk =
		WORD_START.test(st.source.charAt(i)) &&
		KEYWORDS_BEFORE_EXPRESSION.has(word);
	st.prev = word === "await" && st.prev === "for" ? "for" : word;
	return end;
}

/** @param {State} st @param {number} i */
function step(st, i) {
	const { source } = st;
	const c = source.charAt(i);
	if (isBlank(c)) return runEnd(BLANK_RUN, source, i);
	const comment = commentEnd(source, i);
	if (comment >= 0) {
		st.comments.push([i, comment]);
		st.textSpans.push([i, comment]);
		pushInert(st, i, comment);
		return comment;
	}
	if (c === '"' || c === "'") return literalEnd(st, i, quotedEnd(source, i));
	if (c === "`") {
		if (st.templateAt < 0) st.templateAt = i;
		return templateTextEnd(st, i + 1);
	}
	if (c === "/" && st.regexOk) {
		endOperand(st);
		const end = regexEnd(source, i);
		pushInert(st, i, end);
		return end;
	}
	if (c === "<" && st.regexOk && /[A-Za-z>]/.test(source.charAt(i + 1))) {
		const end = jsxEnd(st, i, false);
		if (end >= 0) return end;
	}
	if (WORD.test(c)) return wordTokenEnd(st, i);
	return punctuatorEnd(st, i);
}

/** @param {string} source @returns {State} */
const startState = (source) => ({
	source,
	comments: [],
	literals: [],
	inert: [],
	textSpans: [],
	placeholders: [],
	templateAt: -1,
	regexOk: true,
	prev: "",
	parens: [],
	braces: [],
	questions: [0],
	bodies: [],
	asyncExpression: false,
});

let lexed = 0;

/** @param {number} n */
const countLexed = (n) => {
	lexed += n;
};

const lexedSoFar = () => lexed;

/** @param {string} source @returns {Scan} */
function scanJs(source) {
	countLexed(source.length);
	return scan(source);
}

// workflow-core#7924
/** @param {string} source @returns {Scan} */
function scan(source) {
	const st = startState(source);
	for (let i = 0; i < source.length; ) i = step(st, i);
	if (st.templateAt >= 0) st.inert.push([st.templateAt, source.length]);
	return {
		comments: st.comments,
		literals: st.literals,
		inert: st.inert,
		textSpans: st.textSpans,
	};
}

/**
 * @param {string} source
 * @returns {number}
 */
function bracketClose(source) {
	const st = startState(source);
	let depth = 0;
	for (let i = 0; i < source.length; ) {
		const c = source.charAt(i);
		const inCode = st.templateAt < 0;
		const next = step(st, i);
		if (inCode && st.templateAt < 0 && next === i + 1) {
			if ("([{".includes(c)) depth++;
			else if (")]}".includes(c) && --depth === 0) {
				countLexed(i + 1);
				return i + 1;
			}
		}
		i = next;
	}
	countLexed(source.length);
	return -1;
}

/** @param {string} source */
function stripComments(source) {
	let out = "";
	let from = 0;
	for (const [start, end] of scan(source).comments) {
		out += source.slice(from, start);
		from = end;
	}
	return out + source.slice(from);
}

/** @param {string} source @param {[number, number][]} ranges */
function blankRanges(source, ranges) {
	let out = "";
	let from = 0;
	for (const [start, end] of ranges) {
		out +=
			source.slice(from, start) +
			source
				.slice(start, end)
				.replace(/[^\n]+/g, (line) => " ".repeat(line.length));
		from = end;
	}
	return out + source.slice(from);
}

/** @param {string} source */
const blankComments = (source) => blankedCode(source).code;

/** @param {string} source */
function blankedCode(source) {
	const { comments, textSpans } = scan(source);
	return { code: blankRanges(source, comments), textSpans };
}

/** @param {string} source */
const blankInert = (source) => blankRanges(source, scan(source).inert);

module.exports = {
	blankComments,
	blankedCode,
	blankInert,
	bracketClose,
	lexedSoFar,
	scanJs,
	stripComments,
};
