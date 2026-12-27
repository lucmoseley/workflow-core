const { bracketClose, scanJs } = require("./strip-comments.js");
const { entryAt } = require("./list-entry.mts");

// measured 79 scans for one file at peak, workflow-core#3667
const SCANS_KEPT = 256;

/** @typedef {{ spans: [number, number][], lasts: Map<number, number> }} Inert */

/** @type {Map<string, Inert>} */
const inertByText = new Map();
let lastText = "";
/** @type {Inert | null} */
let lastInert = null;

/**
 * @param {string} text
 * @returns {Inert}
 */
function inertOf(text) {
	if (lastInert !== null && text === lastText) return lastInert;
	let inert = inertByText.get(text);
	if (inert) inertByText.delete(text);
	else {
		if (inertByText.size >= SCANS_KEPT) {
			const oldest = inertByText.keys().next();
			if (!oldest.done) inertByText.delete(oldest.value);
		}
		/** @type {[number, number][]} */
		const spans = scanJs(text).inert.map(([start, end]) => [start, end - 1]);
		inert = { spans, lasts: new Map(spans) };
	}
	inertByText.set(text, inert);
	lastText = text;
	lastInert = inert;
	return inert;
}

/**
 * @param {string} text
 * @param {number} i
 */
function isInsideInert(text, i) {
	const { spans } = inertOf(text);
	let lo = 0;
	let hi = spans.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		const span = entryAt(spans, mid, "inert span");
		if (span[0] < i) lo = mid + 1;
		else hi = mid;
	}
	const before = spans[lo - 1];
	return before !== undefined && before[1] >= i;
}

/**
 * @param {string} text
 * @param {number} i
 * @returns {number}
 */
function tokenEnd(text, i) {
	return inertOf(text).lasts.get(i) ?? i;
}

/**
 * @param {string} text
 * @param {number} open
 * @returns {number}
 */
function closeOf(text, open) {
	if (isInsideInert(text, open)) {
		const end = bracketClose(text.slice(open));
		return end === -1 ? -1 : open + end;
	}
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		const c = text.charAt(i);
		if (tokenEnd(text, i) !== i) i = tokenEnd(text, i);
		else if ("([{".includes(c)) depth++;
		else if (")]}".includes(c) && --depth === 0) return i + 1;
	}
	return -1;
}

/**
 * @param {string} text
 * @returns {Map<number, number>}
 */
function bracketCloses(text) {
	/** @type {Map<number, number>} */
	const closes = new Map();
	/** @type {number[]} */
	const open = [];
	/** @param {number} from @param {number} to */
	const scan = (from, to) => {
		for (let i = from; i < to; i++) {
			const c = text.charAt(i);
			if ("([{".includes(c)) open.push(i);
			else if (")]}".includes(c)) {
				const at = open.pop();
				if (at !== undefined) closes.set(at, i + 1);
			}
		}
	};
	let at = 0;
	for (const [first, last] of inertOf(text).spans) {
		if (first < at || first === last) continue;
		scan(at, first);
		at = last + 1;
	}
	scan(at, text.length);
	return closes;
}

/**
 * @param {string} inner
 * @returns {string[]}
 */
function topLevelArgs(inner) {
	const out = [];
	let at = 0;
	for (let i = 0; i < inner.length; i++) {
		const c = inner.charAt(i);
		if ("([{".includes(c)) {
			const end = closeOf(inner, i);
			if (end === -1) break;
			i = end - 1;
		} else if (tokenEnd(inner, i) !== i) i = tokenEnd(inner, i);
		else if (c === ",") {
			out.push(inner.slice(at, i).trim());
			at = i + 1;
		}
	}
	const last = inner.slice(at).trim();
	if (last) out.push(last);
	return out;
}

/**
 * @param {string} text
 * @param {number} from
 * @param {number} to
 * @param {Map<number, number>} closes
 * @returns {string[]}
 */
function topLevelArgsIn(text, from, to, closes) {
	const out = [];
	let at = from;
	for (let i = from; i < to; i++) {
		const c = text.charAt(i);
		if ("([{".includes(c)) {
			const end = closes.get(i);
			if (end === undefined || end > to) break;
			i = end - 1;
		} else if (tokenEnd(text, i) !== i) i = tokenEnd(text, i);
		else if (c === ",") {
			out.push(text.slice(at, i).trim());
			at = i + 1;
		}
	}
	const last = text.slice(at, to).trim();
	if (last) out.push(last);
	return out;
}

/**
 * @param {string} text
 * @param {number} from
 * @returns {number}
 */
function statementEnd(text, from) {
	if (isInsideInert(text, from))
		return from + statementEnd(text.slice(from), 0);
	for (let i = from; i < text.length; i++) {
		const c = text.charAt(i);
		if ("([{".includes(c)) {
			const end = closeOf(text, i);
			if (end === -1) return text.length;
			i = end - 1;
		} else if (tokenEnd(text, i) !== i) i = tokenEnd(text, i);
		else if (c === ";") return i + 1;
	}
	return text.length;
}

/**
 * @param {string} text
 * @returns {[number, number][]}
 */
function inertSpans(text) {
	return inertOf(text).spans;
}

/**
 * @param {string} code
 * @param {[number, number][]} spans
 * @param {number} i
 */
function isTemplateText(code, spans, i) {
	const span = spanAt(spans, i);
	return span !== undefined && code[span[0]] === "`" && isTextOf(code, span, i);
}

/**
 * @param {[number, number][]} spans
 * @param {number} i
 */
const spanAt = (spans, i) =>
	spans.find(([first, last]) => i >= first && i <= last);

/**
 * @param {string} code
 * @param {[number, number]} span
 * @param {number} i
 */
function isTextOf(code, span, i) {
	let depth = 0;
	for (let k = span[0] + 1; k < i; k++) {
		const c = code[k];
		if (depth === 0 && c === "\\") k++;
		else if (depth === 0 && code.startsWith("${", k)) {
			depth = 1;
			k++;
		} else if (depth > 0 && c === "{") depth++;
		else if (depth > 0 && c === "}") depth--;
	}
	return depth === 0;
}

/**
 * @param {string} code
 * @param {[number, number][]} spans
 * @param {number} i
 */
function isProse(code, spans, i) {
	const span = spanAt(spans, i);
	if (span === undefined) return false;
	return code[span[0]] !== "`" || isTextOf(code, span, i);
}

module.exports = {
	closeOf,
	isInsideInert,
	tokenEnd,
	bracketCloses,
	inertSpans,
	isTemplateText,
	isProse,
	statementEnd,
	topLevelArgs,
	topLevelArgsIn,
};
