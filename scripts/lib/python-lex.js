/**
 * @typedef {{ type: "name" | "num" | "str" | "op" | "nl", text: string,
 *  at: number, f?: boolean, indent?: number }} Token
 * @typedef {{ at: number, text: string }} Comment
 * @typedef {{ source: string, i: number, depth: number, lineStart: boolean,
 *  indent: number, tokens: Token[], comments: Comment[] }} LexState
 */

const PREFIX = /^[rRbBuUfF]{1,2}$/;

const IDENT_CHAR = /[A-Za-z0-9_]/;

const OPENERS = new Set(["(", "[", "{"]);

const CLOSERS = new Set([")", "]", "}"]);

const TWO_CHAR_OPS = new Set(["==", "!=", "<=", ">=", "->", ":=", "**", "//"]);

/**
 * @param {string} source
 * @param {number} i
 * @returns {string | null}
 */
function prefixBefore(source, i) {
	let start = i;
	while (start > 0 && /[rRbBuUfF]/.test(source.charAt(start - 1))) start--;
	const prefix = source.slice(start, i);
	if (!prefix) return "";
	if (!PREFIX.test(prefix) || IDENT_CHAR.test(source.charAt(start - 1)))
		return null;
	return prefix;
}

/**
 * @param {string} source
 * @param {number} i
 * @returns {{ end: number, text: string, f: boolean } | null}
 */
function readString(source, i) {
	const prefix = prefixBefore(source, i);
	if (prefix === null) return null;
	const q = source.charAt(i);
	const triple = source.startsWith(q.repeat(3), i);
	const close = triple ? q.repeat(3) : q;
	let j = i + close.length;
	while (j < source.length && !source.startsWith(close, j)) {
		if (source.charAt(j) === "\\") j++;
		else if (!triple && source.charAt(j) === "\n") break;
		j++;
	}
	return {
		end: Math.min(j + close.length, source.length),
		text: source.slice(i + close.length, j),
		f: /[fF]/.test(prefix),
	};
}

/** @param {LexState} st */
function endLine(st) {
	const last = st.tokens.at(-1);
	if (st.depth === 0 && last && last.type !== "nl")
		st.tokens.push({ type: "nl", text: "\n", at: st.i });
}

/** @param {LexState} st @returns {Token | null} */
function lexString(st) {
	const s = readString(st.source, st.i);
	if (!s) {
		st.i++;
		return null;
	}
	const prev = st.tokens.at(-1);
	const glued = prev?.type === "name" && prev.at + prev.text.length === st.i;
	if (glued) st.tokens.pop();
	const at = glued && prev ? prev.at : st.i;
	st.i = s.end;
	return { type: "str", text: s.text, at, f: s.f };
}

/** @param {LexState} st @returns {Token} */
function lexWord(st) {
	let j = st.i;
	while (j < st.source.length && IDENT_CHAR.test(st.source.charAt(j))) j++;
	const text = st.source.slice(st.i, j);
	const at = st.i;
	st.i = j;
	return { type: /^\d/.test(text) ? "num" : "name", text, at };
}

/** @param {LexState} st @returns {Token} */
function lexOp(st) {
	const two = st.source.slice(st.i, st.i + 2);
	const text = TWO_CHAR_OPS.has(two) ? two : st.source.charAt(st.i);
	if (OPENERS.has(text)) st.depth++;
	else if (CLOSERS.has(text)) st.depth = Math.max(0, st.depth - 1);
	const at = st.i;
	st.i += text.length;
	return { type: "op", text, at };
}

/** @param {LexState} st @param {string} c */
function lexToken(st, c) {
	const fresh = st.lineStart && st.depth === 0;
	st.lineStart = false;
	let tok;
	if (c === '"' || c === "'") tok = lexString(st);
	else if (IDENT_CHAR.test(c)) tok = lexWord(st);
	else tok = lexOp(st);
	if (!tok) return;
	if (fresh) tok.indent = st.indent;
	if (tok.type === "op" && tok.text === ";" && st.depth === 0) endLine(st);
	else st.tokens.push(tok);
}

/** @param {LexState} st @param {string} c @returns {boolean} */
function lexBlank(st, c) {
	if (c === "\n") {
		endLine(st);
		st.lineStart = true;
		st.indent = 0;
		st.i++;
	} else if (c === " " || c === "\t" || c === "\r") {
		if (st.lineStart) st.indent++;
		st.i++;
	} else if (c === "\\" && st.source.charAt(st.i + 1) === "\n") st.i += 2;
	else if (c === "#") {
		const end = st.source.indexOf("\n", st.i);
		const stop = end === -1 ? st.source.length : end;
		st.comments.push({ at: st.i, text: st.source.slice(st.i + 1, stop) });
		st.i = stop;
	} else return false;
	return true;
}

/**
 * @param {string} source
 * @returns {{ tokens: Token[], comments: Comment[] }}
 */
function tokenize(source) {
	/** @type {LexState} */
	const st = {
		source,
		i: 0,
		depth: 0,
		lineStart: true,
		indent: 0,
		tokens: [],
		comments: [],
	};
	while (st.i < source.length) {
		const c = source.charAt(st.i);
		if (!lexBlank(st, c)) lexToken(st, c);
	}
	endLine(st);
	return { tokens: st.tokens, comments: st.comments };
}

/** @param {Token | undefined} t */
const isOpener = (t) => t?.type === "op" && OPENERS.has(t.text);

/** @param {Token | undefined} t */
const isCloser = (t) => t?.type === "op" && CLOSERS.has(t.text);

/**
 * @param {Token[]} tokens
 * @param {number} open
 * @returns {number}
 */
function closeAt(tokens, open) {
	let depth = 0;
	for (let k = open; k < tokens.length; k++) {
		if (isOpener(tokens[k])) depth++;
		else if (isCloser(tokens[k]) && --depth === 0) return k;
	}
	return tokens.length - 1;
}

/**
 * @param {Token[]} tokens
 * @param {number} close
 * @returns {number}
 */
function openAt(tokens, close) {
	let depth = 0;
	for (let k = close; k >= 0; k--) {
		if (isCloser(tokens[k])) depth++;
		else if (isOpener(tokens[k]) && --depth === 0) return k;
	}
	return 0;
}

/**
 * @param {Token[]} tokens
 * @param {number} open
 * @returns {Token[][]}
 */
function topLevelItems(tokens, open) {
	const close = closeAt(tokens, open);
	/** @type {Token[][]} */
	const items = [[]];
	let depth = 0;
	for (let k = open + 1; k < close; k++) {
		const t = /** @type {Token} */ (tokens[k]);
		if (isOpener(t)) depth++;
		else if (isCloser(t)) depth--;
		if (depth === 0 && t.type === "op" && t.text === ",") items.push([]);
		else items.at(-1)?.push(t);
	}
	return items;
}

/**
 * @param {Token[]} tokens
 * @returns {Token[][]}
 */
function logicalLines(tokens) {
	/** @type {Token[][]} */
	const lines = [];
	/** @type {Token[]} */
	let cur = [];
	for (const t of tokens) {
		if (t.type !== "nl") cur.push(t);
		else if (cur.length > 0) {
			lines.push(cur);
			cur = [];
		}
	}
	if (cur.length > 0) lines.push(cur);
	return lines;
}

module.exports = {
	isCloser,
	isOpener,
	logicalLines,
	openAt,
	tokenize,
	topLevelItems,
};
