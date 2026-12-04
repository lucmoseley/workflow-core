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
 * @param {string} open @param {string} close
 */
function spanClose(word, from, open, close) {
	const scan = { depth: 0, braces: 0 };
	for (let i = from; i < word.length; i++) {
		if (word[i] === "\\") i++;
		else if (word.startsWith("${", i)) {
			scan.braces++;
			i++;
		} else if (closesSpan(scan, word.charAt(i), open, close)) return i + 1;
	}
	return -1;
}

/**
 * @param {{ depth: number, braces: number }} scan
 * @param {string} c @param {string} open @param {string} close
 */
function closesSpan(scan, c, open, close) {
	if (scan.braces > 0) {
		if (c === "}") scan.braces--;
		return false;
	}
	if (c === open) scan.depth++;
	else if (c === close) return --scan.depth < 0;
	return false;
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
