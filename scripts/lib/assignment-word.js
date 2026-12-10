const NAME_CHAR_CLASS = "[A-Za-z0-9_]";

const NAME = `[A-Za-z_]${NAME_CHAR_CLASS}*`;

const NAME_CHAR = new RegExp(NAME_CHAR_CLASS);

const NAME_PREFIX = new RegExp(`^${NAME}`);

const WHOLE_NAME = new RegExp(`^${NAME}$`);

/** @param {string} text */
const isName = (text) => WHOLE_NAME.test(text);

const DOUBLE_QUOTE_OPENER = /\\|`|\$[({]/y;

/** @typedef {{ open: string | null, close: string, depth: number }} Span */

/**
 * #6583 #6670
 * @param {string} word @param {number} from
 * @param {string} open @param {string} close
 */
function spanClose(word, from, open, close) {
	/** @type {(Span | '"')[]} */
	const stack = [{ open, close, depth: 0 }];
	let i = from;
	for (let top = stack.at(-1); top; top = stack.at(-1)) {
		if (i >= word.length) return -1;
		i =
			top === '"'
				? doubleQuoteStep(word, i, stack)
				: spanStep(word, i, top, stack);
		if (i === -1) return -1;
	}
	return i;
}

/**
 * @param {string} word @param {number} i @param {Span} top
 * @param {(Span | '"')[]} stack
 */
function spanStep(word, i, top, stack) {
	const c = word[i];
	if (c === top.close && top.depth-- === 0) {
		stack.pop();
		return i + 1;
	}
	if (c === top.open) top.depth++;
	return enterQuoteOrExpansion(word, i, stack);
}

/** @param {string} word @param {number} i @param {(Span | '"')[]} stack */
function doubleQuoteStep(word, i, stack) {
	if (word[i] === '"') {
		stack.pop();
		return i + 1;
	}
	DOUBLE_QUOTE_OPENER.lastIndex = i;
	return DOUBLE_QUOTE_OPENER.test(word)
		? enterQuoteOrExpansion(word, i, stack)
		: i + 1;
}

/** @param {string} word @param {number} at @param {(Span | '"')[]} stack */
function enterQuoteOrExpansion(word, at, stack) {
	const c = word[at];
	if (c === "\\") return at + 2;
	if (c === "'") return quoteClose(word, at, false);
	if (c === "`") return quoteClose(word, at, true);
	if (word.startsWith("$'", at)) return quoteClose(word, at + 1, true);
	if (c === '"') stack.push('"');
	else if (word.startsWith("$(", at))
		stack.push({ open: "(", close: ")", depth: 0 });
	else if (word.startsWith("${", at))
		stack.push({ open: null, close: "}", depth: 0 });
	else return at + 1;
	return c === '"' ? at + 1 : at + 2;
}

/** @param {string} word @param {number} at @param {boolean} escapes */
function quoteClose(word, at, escapes) {
	for (let i = at + 1; i < word.length; i++) {
		if (escapes && word[i] === "\\") i++;
		else if (word[i] === word[at]) return i + 1;
	}
	return -1;
}

/**
 * #6583
 * @param {string} word
 * @returns {{ nameEnd: number, subscriptEnd: number, valueStart: number } | null}
 */
function parseAssignment(word) {
	const nameEnd = NAME_PREFIX.exec(word)?.[0].length ?? 0;
	const subscriptEnd =
		word[nameEnd] === "[" ? spanClose(word, nameEnd + 1, "[", "]") : nameEnd;
	if (nameEnd === 0 || subscriptEnd === -1) return null;
	const op = ["=", "+="].find((o) => word.startsWith(o, subscriptEnd));
	return op
		? { nameEnd, subscriptEnd, valueStart: subscriptEnd + op.length }
		: null;
}

module.exports = { parseAssignment, NAME, NAME_CHAR, NAME_PREFIX, isName };
