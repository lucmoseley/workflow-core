const { escapeRe, requiredGroup } = require("./regex-group.js");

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

const PARAMETER_RE = /\$\{[^}]*\}|\$(?:[A-Za-z_]\w*|[0-9@*#?$!-])/g;

/** @param {string} text */
function readings(text) {
	return [
		text,
		text.replace(PARAMETER_RE, ""),
		text.replace(PARAMETER_RE, " "),
	].flatMap((t) => [t, asRead(t)]);
}

/**
 * @typedef {object} Split
 * @property {string} text
 * @property {number} i
 * @property {string} quote
 * @property {Array<{ quote: string, close: string }>} stack
 * @property {number} start
 * @property {string[]} out
 */

/** @param {string} subject */
function quotedSegments(subject) {
	/** @type {Split} */
	const split = {
		text: subject,
		i: 0,
		quote: "",
		stack: [],
		start: 0,
		out: [],
	};
	for (; split.i < subject.length; split.i++) stepSplit(split);
	split.out.push(subject.slice(split.start));
	return split.out;
}

/** @param {Split} split */
function stepSplit(split) {
	const { text, i, quote } = split;
	const c = text.charAt(i);
	if (quote === "'" || quote === "$'") {
		if (c === "\\" && quote === "$'") split.i++;
		else if (c === "'") split.quote = "";
	} else if (c === "\\") split.i++;
	else if (text.startsWith("$(", i)) openContext(split, 2, ")");
	else if (c === "`") stepBacktick(split);
	else if (quote === '"') split.quote = c === '"' ? "" : quote;
	else stepBare(split, c);
}

/** @param {Split} split @param {number} width @param {string} close */
function openContext(split, width, close) {
	cut(split, width);
	split.stack.push({ quote: split.quote, close });
	split.quote = "";
}

/** @param {Split} split */
function stepBacktick(split) {
	const top = split.stack.at(-1);
	if (top?.close !== "`" || split.quote !== "")
		return openContext(split, 1, "`");
	split.stack.pop();
	cut(split, 1);
	split.quote = top.quote;
}

/** @param {Split} split @param {string} c */
function stepBare(split, c) {
	const { text, i } = split;
	const top = split.stack.at(-1);
	if (c === ")" && top?.close === ")") {
		split.stack.pop();
		split.quote = top.quote;
	} else if (c === "(") openContext(split, 1, ")");
	else if (text.startsWith("&&", i) || text.startsWith("||", i)) cut(split, 2);
	else if (/[;|&\n]/.test(c)) cut(split, 1);
	else if (c === "'") split.quote = text.charAt(i - 1) === "$" ? "$'" : "'";
	else if (c === '"') split.quote = c;
}

/** @param {Split} split @param {number} width */
function cut(split, width) {
	split.out.push(split.text.slice(split.start, split.i));
	split.start = split.i + width;
	split.i = split.start - 1;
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

module.exports = { PARAMETER_RE, clausesAdmit, globToRegExp, parseIfClause };
