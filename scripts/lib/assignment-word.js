const ASSIGNMENT_NAME = /^[A-Za-z_][A-Za-z0-9_]*/;

/**
 * #6583
 * @param {string} word @param {number} at
 */
function braceClose(word, at) {
	let depth = 1;
	for (let i = at + 2; i < word.length; i++) {
		const c = word[i];
		if (c === "\\") i++;
		else if (c === "$" && word[i + 1] === "{") {
			depth++;
			i++;
		} else if (c === "}" && --depth === 0) return i + 1;
	}
	return -1;
}

/**
 * #6583
 * @param {string} word @param {number} at
 */
function subscriptClose(word, at) {
	let depth = 0;
	for (let i = at; i < word.length; i++) {
		const c = word[i];
		if (c === "\\") i++;
		else if (c === "$" && word[i + 1] === "{") {
			i = braceClose(word, i) - 1;
			if (i < 0) return -1;
		} else if (c === "[") depth++;
		else if (c === "]" && --depth === 0) return i + 1;
	}
	return -1;
}

/**
 * #6583
 * @param {string} word
 * @returns {{ nameEnd: number, subscriptEnd: number, end: number } | null}
 */
function assignmentParts(word) {
	const nameEnd = ASSIGNMENT_NAME.exec(word)?.[0].length ?? 0;
	const subscriptEnd =
		word[nameEnd] === "[" ? subscriptClose(word, nameEnd) : nameEnd;
	if (nameEnd === 0 || subscriptEnd === -1) return null;
	const op = ["=", "+="].find((o) => word.startsWith(o, subscriptEnd));
	return op ? { nameEnd, subscriptEnd, end: subscriptEnd + op.length } : null;
}

module.exports = { assignmentParts };
