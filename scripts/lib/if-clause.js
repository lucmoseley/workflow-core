const { escapeRe, requiredGroup } = require("./regex-group.js");
const { expansionReadings } = require("./shell-expansion.js");

/**
 * @param {string} glob
 * @returns {RegExp}
 */
function globToRegExp(glob) {
	const body = String(glob).split("*").map(escapeRe).join("[\\s\\S]*");
	return new RegExp(`^${body}$`);
}

const IF_CLAUSE_RE = /^([A-Za-z]\w*)\(([\s\S]*)\)$/;

/**
 * @param {unknown} clause
 * @returns {{tool: string, glob: string} | null}
 */
function parseIfClause(clause) {
	if (typeof clause !== "string") return null;
	const m = IF_CLAUSE_RE.exec(clause.trim());
	if (!m) return null;
	return {
		tool: requiredGroup(m, 1, IF_CLAUSE_RE),
		glob: requiredGroup(m, 2, IF_CLAUSE_RE),
	};
}

const SEGMENT_RE = /&&|\|\||[;|&\n(`]|\$\(/;

const PREFIX_RE =
	/^(?:\s*(?:(?:if|then|elif|else|do|while|until|time|!|\{)(?=\s)|[A-Za-z_]\w*=(?:"(?:[^"\\]|\\.)*"|\$'(?:[^'\\]|\\.)*'|'[^']*'|\\.|[^\s"'\\])*(?=\s)))*\s*/;

const QUOTING_RE =
	/'([^']*)'?|\$'((?:\\[\s\S]|[^'\\])*)'?|\$?"((?:\\[\s\S]|[^"\\])*)"?|\\([\s\S]?)/g;

const DOUBLE_ESCAPE_RE = /\\([$`"\\\n])/g;

/** @param {string} c */
const unescaped = (c) => (c === "\n" ? "" : c);

/** @param {string} _ @param {string} c */
const unescapedGroup = (_, c) => unescaped(c);

/** @param {string} text */
const unquote = (text) =>
	text.replace(QUOTING_RE, (_, ...groups) => unquotedPiece(groups));

const WORD_END_RE = /\t|(?<![<>])(?=[<>])/g;

/** @param {string} text */
const asRead = (text) => unquote(text).replace(WORD_END_RE, " ");

/** @param {string} text */
function readings(text) {
	const { empty, broken, fallback } = expansionReadings(text);
	return [text, empty, broken, fallback].flatMap((t) => [t, asRead(t)]);
}

/**
 * @typedef {{ close: string, quote: string, buf: string }} Frame
 * @typedef {{ text: string, i: number, frames: Frame[], out: string[] }} Split
 */

const SUBSTITUTION = "$@";

/** @param {string} close @returns {Frame} */
const frame = (close, buf = "") => ({ close, quote: "", buf });

/** @param {string} subject */
function quotedSegments(subject) {
	/** @type {Split} */
	const split = { text: subject, i: 0, frames: [frame("")], out: [] };
	for (; split.i < subject.length; split.i++) stepSplit(split);
	while (split.frames.length > 0) closeFrame(split);
	return split.out;
}

/** @param {Split} split */
const top = (split) => /** @type {Frame} */ (split.frames.at(-1));

/** @param {Split} split */
function stepSplit(split) {
	const { text, i } = split;
	const f = top(split);
	const c = text.charAt(i);
	if (f.quote === "'" || f.quote === "$'") return stepSingle(split, f, c);
	if (c === "\\") {
		f.buf += text.slice(i, i + 2);
		split.i++;
	} else if (text.startsWith("$(", i)) {
		f.buf += SUBSTITUTION;
		split.frames.push(frame(")"));
		split.i++;
	} else if (c === "`") stepBacktick(split, f);
	else if (text.startsWith("${", i)) {
		split.frames.push(frame("}", "${"));
		split.i++;
	} else if (f.quote === '"') {
		f.buf += c;
		if (c === '"') f.quote = "";
	} else if (f.close === "}") stepBrace(split, f, c);
	else stepBare(split, f, c);
}

/** @param {Split} split @param {Frame} f @param {string} c */
function stepSingle(split, f, c) {
	f.buf += c;
	if (c === "\\" && f.quote === "$'") {
		f.buf += split.text.charAt(split.i + 1);
		split.i++;
	} else if (c === "'") f.quote = "";
}

/** @param {Split} split @param {Frame} f */
function stepBacktick(split, f) {
	if (f.close === "`" && f.quote === "") return closeFrame(split);
	f.buf += SUBSTITUTION;
	split.frames.push(frame("`"));
}

/** @param {Split} split @param {Frame} f @param {string} c */
function stepBrace(split, f, c) {
	f.buf += c;
	if (c === "}") closeFrame(split);
	else openQuote(split, f, c);
}

/** @param {Split} split @param {Frame} f @param {string} c */
function stepBare(split, f, c) {
	const { text, i } = split;
	if (c === ")" && f.close === ")") closeFrame(split);
	else if (c === "(") {
		cut(split, f);
		split.frames.push(frame(")"));
	} else if (text.startsWith("&&", i) || text.startsWith("||", i)) {
		cut(split, f);
		split.i++;
	} else if (/[;|&\n]/.test(c)) cut(split, f);
	else if (c === "#" && (i === 0 || /[\s;&|()]/.test(text.charAt(i - 1)))) {
		const end = text.indexOf("\n", i);
		split.i = (end < 0 ? text.length : end) - 1;
	} else {
		f.buf += c;
		openQuote(split, f, c);
	}
}

/** @param {Split} split @param {Frame} f @param {string} c */
function openQuote(split, f, c) {
	if (c === "'") f.quote = split.text.charAt(split.i - 1) === "$" ? "$'" : "'";
	else if (c === '"') f.quote = c;
}

/** @param {Split} split */
function closeFrame(split) {
	const f = /** @type {Frame} */ (split.frames.pop());
	const parent = split.frames.at(-1);
	if (f.close === "}" && parent) parent.buf += f.buf;
	else split.out.push(f.buf);
}

/** @param {Split} split @param {Frame} f */
function cut(split, f) {
	split.out.push(f.buf);
	f.buf = "";
}

/** @param {Array<string | undefined>} groups */
function unquotedPiece([single, ansi, double, escaped = ""]) {
	if (single !== undefined) return single;
	if (ansi !== undefined) return require("./ansi-c.js").decodeAnsiC(ansi);
	if (double !== undefined)
		return double.replace(DOUBLE_ESCAPE_RE, unescapedGroup);
	return unescaped(escaped);
}

/**
 * @param {string[]} clauses
 * @param {string | undefined} tool
 * @param {string} subject
 */
function clausesAdmit(clauses, tool, subject) {
	const own = clauses.flatMap((c) => {
		const parsed = parseIfClause(c);
		if (!parsed) return [/^/];
		return parsed.tool === tool ? [globToRegExp(parsed.glob)] : [];
	});
	if (own.length === 0) return true;
	const texts = [
		subject,
		...[...subject.split(SEGMENT_RE), ...quotedSegments(subject)].map((s) =>
			s.replace(PREFIX_RE, ""),
		),
	].flatMap(readings);
	return own.some((re) => texts.some((t) => re.test(t)));
}

module.exports = { clausesAdmit, globToRegExp, parseIfClause };
