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
	const read = asRead(text);
	return [
		text,
		read,
		read.replace(PARAMETER_RE, ""),
		read.replace(PARAMETER_RE, " "),
	];
}

/** @param {string} text @param {number} i @param {string} quote */
function separatorWidth(text, i, quote) {
	const two = text.slice(i, i + 2);
	if (two === "$(") return 2;
	if (text.charAt(i) === "`") return 1;
	if (quote !== "") return 0;
	if (two === "&&" || two === "||") return 2;
	return /[;|&\n(]/.test(text.charAt(i)) ? 1 : 0;
}

/** @param {string} text @param {number} i @param {string} quote */
function quoteAfter(text, i, quote) {
	const c = text.charAt(i);
	if (quote === '"') return c === '"' ? "" : quote;
	if (c === "'") return text.charAt(i - 1) === "$" ? "$'" : "'";
	return c === '"' ? c : "";
}

/** @param {string} subject */
function quotedSegments(subject) {
	/** @type {string[]} */
	const out = [];
	let quote = "";
	let start = 0;
	for (let i = 0; i < subject.length; i++) {
		const c = subject.charAt(i);
		const width = separatorWidth(subject, i, quote);
		if (c === "\\" && quote !== "'") i++;
		else if (quote === "'" || quote === "$'") quote = c === "'" ? "" : quote;
		else if (width === 0) quote = quoteAfter(subject, i, quote);
		else {
			out.push(subject.slice(start, i));
			start = i + width;
			i = start - 1;
		}
	}
	out.push(subject.slice(start));
	return out;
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
