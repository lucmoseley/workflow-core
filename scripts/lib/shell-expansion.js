/**
 * @typedef {{ empty: string, broken: string, fallback: string }} Readings
 */

const NAME_RE = /^(?:[A-Za-z_]\w*|[0-9]|[@*#?$!-])/;
const OPERAND_RE = /^(?:[A-Za-z_]\w*|[0-9]+|[@*#?$!-])(:?[-=+])/s;

/**
 * #5980
 * @param {string} text
 * @param {string} [brk]
 * @returns {Readings}
 */
function expansionReadings(text, brk = " ") {
	/** @type {Readings} */
	const out = { empty: "", broken: "", fallback: "" };
	let i = 0;
	while (i < text.length) {
		const found = expansionAt(text, i);
		if (found === null) {
			const c = text.charAt(i);
			out.empty += c;
			out.broken += c;
			out.fallback += c;
			i++;
			continue;
		}
		out.broken += brk;
		out.fallback +=
			found.operand === null ? "" : expansionReadings(found.operand).fallback;
		i = found.end;
	}
	return out;
}

/**
 * @param {string} text
 * @param {number} i
 * @returns {{ end: number, operand: string | null } | null}
 */
function expansionAt(text, i) {
	const c = text.charAt(i);
	if (c === "`") return { end: closeAt(text, i + 1, "`"), operand: null };
	if (c !== "$") return null;
	const next = text.charAt(i + 1);
	if (next === "(") return { end: closeAt(text, i + 2, ")"), operand: null };
	if (next === "{") {
		const end = closeAt(text, i + 2, "}");
		const m = OPERAND_RE.exec(text.slice(i + 2, end - 1));
		return {
			end,
			operand: m ? text.slice(i + 2 + m[0].length, end - 1) : null,
		};
	}
	const name = NAME_RE.exec(text.slice(i + 1));
	return name ? { end: i + 1 + name[0].length, operand: null } : null;
}

/**
 * @param {string} text
 * @param {number} from
 * @param {string} close
 */
function closeAt(text, from, close) {
	const scan = { depth: 0, i: from };
	for (; scan.i < text.length; scan.i++) {
		const c = text.charAt(scan.i);
		if (c === close && scan.depth === 0) return scan.i + 1;
		if (c === "\\") scan.i++;
		else if (close !== "`") stepInside(text, scan, close === ")");
	}
	return text.length;
}

/**
 * @param {string} text
 * @param {{ depth: number, i: number }} scan
 * @param {boolean} parens
 */
function stepInside(text, scan, parens) {
	const c = text.charAt(scan.i);
	if (c === "'" || c === '"') {
		scan.i = quoteEnd(text, scan.i, c);
		return;
	}
	const nested = expansionAt(text, scan.i);
	if (nested !== null) scan.i = nested.end - 1;
	else if (parens && c === "(") scan.depth++;
	else if (parens && c === ")") scan.depth--;
}

/** @param {string} text @param {number} open @param {string} quote */
function quoteEnd(text, open, quote) {
	for (let i = open + 1; i < text.length; i++) {
		const c = text.charAt(i);
		if (c === "\\" && quote === '"') i++;
		else if (c === quote) return i;
	}
	return text.length;
}

module.exports = { expansionReadings };
