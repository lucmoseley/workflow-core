const { PROGRAM_EXT_SUFFIXES } = require("./test-kind.mts");

const RUN_DOLLAR_RE = /(?:node|bash|sh)\s+"?\$/g;

const atLineStart = (/** @type {string} */ text, /** @type {number} */ i) =>
	i === 0 || "\n\r  ".includes(text[i - 1] ?? "");

/**
 * @param {string} text
 * @param {RegExp} cls
 * @param {string} mark
 */
function lastMarkInRun(text, cls, mark) {
	const out = new Int32Array(text.length + 1).fill(-1);
	for (let i = text.length - 1; i >= 0; i--) {
		if (!cls.test(text[i] ?? "")) continue;
		const later = out[i + 1] ?? -1;
		if (later >= 0) out[i] = later;
		else if (text.startsWith(mark, i)) out[i] = i;
	}
	return out;
}

/**
 * @param {string} text
 * @param {(i: number) => number} endAt
 */
function nextOnLine(text, endAt) {
	const out = new Int32Array(text.length + 1).fill(-1);
	for (let i = text.length - 1; i >= 0; i--)
		if (text[i] !== "\n") out[i] = endAt(i) >= 0 ? i : (out[i + 1] ?? -1);
	return out;
}

/**
 * @param {string} text
 * @param {number} open
 * @param {number} from
 * @param {number} to
 */
function openLineStart(text, open, from, to) {
	let start = open;
	const line = from + text.slice(from, to - 1).lastIndexOf("\n") + 1;
	for (let i = line; i < to; i++) {
		const before = text[i - 1];
		if (before === "#" || before === "\n") start = -1;
		if (start < 0 && atLineStart(text, i)) start = i;
	}
	return start;
}

/**
 * @param {string} text
 * @template {{end: number}} T
 * @param {(pathFrom: number) => T | null} tailAt
 * @returns {({prefix: string} & Omit<T, "end">)[]}
 */
function runMatches(text, tailAt) {
	const out = [];
	let read = 0;
	let lineStart = -1;
	for (const head of text.matchAll(RUN_DOLLAR_RE)) {
		const at = head.index;
		if (at < read) continue;
		lineStart = openLineStart(text, lineStart, read, at);
		read = at;
		const inLine = lineStart >= 0;
		const opens = inLine
			? /[\s(|;&]/.test(text[at - 1] ?? "")
			: atLineStart(text, at);
		const found = opens ? tailAt(at + head[0].length) : null;
		if (!found) continue;
		const { end, ...fields } = found;
		out.push({
			prefix: inLine ? text.slice(lineStart, at - 1) : "",
			...fields,
		});
		read = end;
		lineStart = -1;
	}
	return out;
}

/** @param {string} line */
function programTailsOn(line) {
	const marks = PROGRAM_EXT_SUFFIXES.map((suffix) => ({
		suffix,
		at: lastMarkInRun(line, /[\w./-]/, suffix),
	}));
	/** @param {number} slash */
	const tailEnd = (slash) => {
		const nameStart = slash + "/".length;
		if (line[slash] !== "/" || !/[\w-]/.test(line[nameStart] ?? "")) return -1;
		const ends = marks
			.map(({ suffix, at }) => {
				const last = at[nameStart + 1] ?? -1;
				return last < 0 ? -1 : last + suffix.length;
			})
			.filter((end) => end >= 0);
		return ends.length > 0 ? Math.max(...ends) : -1;
	};
	return { tailEnd, nextTail: nextOnLine(line, tailEnd) };
}

/**
 * @param {string} text
 * @returns {(at: number) => { slash: number, end: number } | null}
 */
function programTailReader(text) {
	let from = 0;
	let to = -1;
	/** @type {ReturnType<typeof programTailsOn>} */
	let tails;
	return (at) => {
		if (at < from || at > to) {
			from = text.lastIndexOf("\n", at - 1) + 1;
			const newline = text.indexOf("\n", at);
			to = newline < 0 ? text.length : newline;
			tails = programTailsOn(text.slice(from, to));
		}
		const slash = tails.nextTail[at - from] ?? -1;
		if (slash < 0) return null;
		return { slash: from + slash, end: from + tails.tailEnd(slash) };
	};
}

/**
 * @param {string} text
 * @returns {{prefix: string, lead: string, value: string}[]}
 */
function parseProgramRuns(text) {
	const tailFrom = programTailReader(text);
	return runMatches(text, (pathFrom) => {
		const tail = tailFrom(pathFrom);
		if (!tail) return null;
		return {
			end: tail.end,
			lead: text.slice(pathFrom, tail.slash),
			value: text.slice(tail.slash + "/".length, tail.end),
		};
	});
}

/**
 * @param {string} text
 * @returns {{prefix: string, value: string}[]}
 */
function parseProgramVars(text) {
	return runMatches(text, (pathFrom) => {
		const nameStart = text[pathFrom] === "{" ? pathFrom + 1 : pathFrom;
		let nameEnd = nameStart;
		while (nameEnd < text.length && /\w/.test(text[nameEnd] ?? "")) nameEnd++;
		const end = text[nameEnd] === "}" ? nameEnd + 1 : nameEnd;
		const closed = end === text.length || /["\s;|)]/.test(text[end] ?? "");
		return nameEnd > nameStart && closed
			? { end, value: text.slice(nameStart, nameEnd) }
			: null;
	});
}

/**
 * @param {string} text
 * @param {RegExp} head
 * @param {RegExp} tail
 * @param {string} stops
 * @returns {{index: number, head: RegExpExecArray, tail: RegExpExecArray}[]}
 */
function segmentTailMatches(text, head, tail, stops) {
	const out = [];
	let dead = { from: -1, to: -1 };
	head.lastIndex = 0;
	for (let h = head.exec(text); h; h = head.exec(text)) {
		const tailStart = h.index + h[0].length;
		const known = tailStart >= dead.from && tailStart <= dead.to;
		tail.lastIndex = tailStart;
		const t = known ? null : tail.exec(text);
		if (t) {
			out.push({ index: h.index, head: h, tail: t });
			head.lastIndex = t.index + t[0].length;
			continue;
		}
		if (!known)
			dead = { from: tailStart, to: nextStop(text, tailStart, stops) };
		head.lastIndex = h.index + 1;
	}
	return out;
}

function nextStop(
	/** @type {string} */ text,
	/** @type {number} */ from,
	/** @type {string} */ stops,
) {
	let at = from;
	while (at < text.length && !stops.includes(text.charAt(at))) at++;
	return at;
}

module.exports = {
	parseProgramRuns,
	parseProgramVars,
	segmentTailMatches,
};
