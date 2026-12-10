const NAME_CHAR_CLASS = "[A-Za-z0-9_]";

const NAME = `[A-Za-z_]${NAME_CHAR_CLASS}*`;

const NAME_CHAR = new RegExp(NAME_CHAR_CLASS);

const NAME_PREFIX = new RegExp(`^${NAME}`);

const WHOLE_NAME = new RegExp(`^${NAME}$`);

/** @param {string} text */
const isName = (text) => WHOLE_NAME.test(text);

/**
 * #6583
 * @param {string} word @param {number} from
 * @param {string | null} open @param {string} close
 */
function spanClose(word, from, open, close) {
	let depth = 0;
	for (let i = from; i < word.length; i++) {
		const c = word[i];
		if (c === close && depth-- === 0) return i + 1;
		if (c === open) depth++;
		const next = quotedOrExpandedEnd(word, i);
		if (next === -1) return -1;
		i = next - 1;
	}
	return -1;
}

/** @param {string} word @param {number} at */
function quotedOrExpandedEnd(word, at) {
	const c = word[at];
	if (c === "\\") return at + 2;
	if (c === "'") return quoteClose(word, at, false);
	if (c === '"') return doubleQuoteClose(word, at + 1);
	if (c === "`") return quoteClose(word, at, true);
	if (word.startsWith("$'", at)) return quoteClose(word, at + 1, true);
	if (word.startsWith("$(", at)) return spanClose(word, at + 2, "(", ")");
	if (word.startsWith("${", at)) return spanClose(word, at + 2, null, "}");
	return at + 1;
}

/** @param {string} word @param {number} at @param {boolean} escapes */
function quoteClose(word, at, escapes) {
	for (let i = at + 1; i < word.length; i++) {
		if (escapes && word[i] === "\\") i++;
		else if (word[i] === word[at]) return i + 1;
	}
	return -1;
}

/** @param {string} word @param {number} from */
function doubleQuoteClose(word, from) {
	for (let i = from; i < word.length; i++) {
		if (word[i] === '"') return i + 1;
		const next =
			word[i] === "\\" ||
			word[i] === "`" ||
			word.startsWith("$(", i) ||
			word.startsWith("${", i)
				? quotedOrExpandedEnd(word, i)
				: i + 1;
		if (next === -1) return -1;
		i = next - 1;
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
