const { requiredGroup, escapeRe } = require("./regex-group.mts");
const { entryAt } = require("./list-entry.mts");
const { parseAssignment } = require("./assignment-word.mts");

// workflow-core#6332
/**
 * @param {string} glob
 * @returns {(text: string) => boolean}
 */
function buildGlobMatcher(glob) {
	const [head = "", ...rest] = String(glob).split("*");
	const tail = rest.pop();
	if (tail === undefined) return (text) => text === head;
	return (text) => {
		const end = text.length - tail.length;
		if (end < head.length || !text.startsWith(head) || !text.endsWith(tail))
			return false;
		let at = head.length;
		for (const part of rest) {
			const i = text.indexOf(part, at);
			if (i < 0 || i + part.length > end) return false;
			at = i + part.length;
		}
		return true;
	};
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

const KEYWORD_RE = /\s*(?:if|then|elif|else|do|while|until|time|!|\{)(?=\s)/y;

const DOUBLE_ESCAPE_RE = /\\([$`"\\\n])/g;

/** @param {string} c */
const unescaped = (c) => (c === "\n" ? "" : c);

/** @param {string} _ @param {string} c */
const unescapedGroup = (_, c) => unescaped(c);

/** @param {string} body */
const decodeDouble = (body) => body.replace(DOUBLE_ESCAPE_RE, unescapedGroup);

const DOUBLE_QUOTE = '"';

/**
 * @typedef {{ open: string, body: string, close: string,
 *   decode: (body: string) => string, readsSubstitutions?: boolean,
 *   keptInDouble?: boolean }} QuoteArm
 * @type {QuoteArm[]}
 */
const QUOTE_ARMS = [
	{ open: "$$", body: "", close: "", decode: () => "$$", keptInDouble: true },
	{ open: "'", body: "[^']*", close: "'", decode: (body) => body },
	{
		open: "$'",
		body: "(?:\\\\[\\s\\S]|[^'\\\\])*",
		close: "'",
		decode: (body) => require("./ansi-c.js").decodeAnsiC(body),
	},
	...["", "$"].map((prefix) => ({
		open: `${prefix}${DOUBLE_QUOTE}`,
		body: `(?:\\\\[\\s\\S]|[^${DOUBLE_QUOTE}\\\\])*`,
		close: DOUBLE_QUOTE,
		decode: decodeDouble,
		readsSubstitutions: true,
	})),
	{
		open: "\\",
		body: "[\\s\\S]",
		close: "",
		decode: unescaped,
		keptInDouble: true,
	},
];

/** @param {string} chars */
const classBody = (chars) => chars.replace(/[\\\]^-]/g, "\\$&");

/**
 * @param {QuoteArm} arm
 * @param {"closed" | "unclosed" | "captured"} form
 */
function armSource({ open, body, close }, form) {
	if (form === "closed") return `${escapeRe(open)}${body}${escapeRe(close)}`;
	const tail = `${body}|$`;
	const shut = close === "" ? "" : `${escapeRe(close)}?`;
	return `${escapeRe(open)}${form === "captured" ? `(${tail})` : `(?:${tail})`}${shut}`;
}

/** @param {QuoteArm[]} arms @param {"closed" | "unclosed" | "captured"} form */
const armsSource = (arms, form) =>
	arms.map((arm) => armSource(arm, form)).join("|");

/** @param {QuoteArm[]} arms */
const leadsOf = (arms) => new Set(arms.map((arm) => arm.open.charAt(0)));

const LEADS = [...leadsOf(QUOTE_ARMS)];

const LONE_LEADS = LEADS.filter(
	(lead) => !QUOTE_ARMS.some((arm) => arm.open === lead),
).map((lead) => {
	const next = QUOTE_ARMS.filter((arm) => arm.open.startsWith(lead)).map(
		(arm) => arm.open.charAt(1),
	);
	return `${escapeRe(lead)}(?![${classBody(next.join(""))}])`;
});

const ASSIGNMENT_VALUE_RE = new RegExp(
	`(?:${[armsSource(QUOTE_ARMS, "closed"), ...LONE_LEADS, `[^\\s${classBody(LEADS.join(""))}]`].join("|")})*(?=\\s)`,
	"y",
);

const QUOTING_RE = new RegExp(armsSource(QUOTE_ARMS, "captured"), "g");

const QUOTED_PIECE = armsSource(QUOTE_ARMS, "unclosed");

const OPAQUE_ARMS = QUOTE_ARMS.filter((arm) => !arm.readsSubstitutions);
const ATOM_RE = new RegExp(armsSource(OPAQUE_ARMS, "unclosed"), "y");
const ATOM_IN_DOUBLE_RE = new RegExp(
	armsSource(
		OPAQUE_ARMS.filter((arm) => arm.keptInDouble),
		"unclosed",
	),
	"y",
);
const ATOM_LEADS = leadsOf(OPAQUE_ARMS);
const QUOTE_RE = new RegExp(QUOTED_PIECE, "y");
const QUOTE_LEADS = leadsOf(QUOTE_ARMS);

/**
 * workflow-core#6670
 * @param {string} segment
 */
function afterPrefix(segment) {
	let at = 0;
	while (true) {
		KEYWORD_RE.lastIndex = at;
		if (KEYWORD_RE.exec(segment)) {
			at = KEYWORD_RE.lastIndex;
			continue;
		}
		const rest = segment.slice(at).trimStart();
		const parts = parseAssignment(rest);
		if (parts === null) return rest;
		ASSIGNMENT_VALUE_RE.lastIndex = parts.valueStart;
		if (!ASSIGNMENT_VALUE_RE.exec(rest)) return rest;
		at = segment.length - rest.length + ASSIGNMENT_VALUE_RE.lastIndex;
	}
}

/** @param {string} text */
const unquote = (text) =>
	text.replace(QUOTING_RE, (_, ...groups) => {
		const at = groups.findIndex((g) => g !== undefined);
		return entryAt(QUOTE_ARMS, at, "quote arm").decode(groups[at]);
	});

const WORD_END_RE = /\t|(?<![<>])(?=[<>])/g;

/** @param {string} text */
const asRead = (text) => unquote(text).replace(WORD_END_RE, " ");

/** @param {string} text */
function readings(text) {
	const { empty, broken, fallback } = expansionReadings(text);
	return [text, empty, broken, fallback].flatMap((t) => [t, asRead(t)]);
}

/**
 * @typedef {{ empty: string, broken: string, fallback: string }} Readings
 * @typedef {{ depth: number }} Nest
 */

const NAME = "[A-Za-z_]\\w*|[@*#?$!-]";
const NAME_RE = new RegExp(`(?:${NAME}|[0-9])`, "y");
const OPERAND_RE = new RegExp(`^(?:${NAME}|[0-9]+)(:?[-=+])`, "s");

// guess, workflow-core#5980: deeper nesting reads as running to the text's end
const MAX_DEPTH = 8;

/** @param {Nest} nest @returns {Nest} */
const deeper = (nest) => ({ depth: nest.depth + 1 });

/**
 * workflow-core#5980
 * @param {string} text
 * @param {string} [brk]
 * @returns {Readings}
 */
function expansionReadings(text, brk = " ") {
	return readAt(text, brk, { depth: 0 });
}

const EXPANSION_OPENER_RE = /[$`]/;
const EXPANSION_START_RE = new RegExp(EXPANSION_OPENER_RE.source, "g");

/** @param {string} text @param {string} brk @param {Nest} nest */
function readAt(text, brk, nest) {
	const out = { empty: "", broken: "", fallback: "" };
	let i = 0;
	while (i < text.length) {
		const found = expansionAt(text, i, nest);
		if (found === null) {
			EXPANSION_START_RE.lastIndex = i + 1;
			const next = EXPANSION_START_RE.exec(text)?.index ?? text.length;
			const plain = text.slice(i, next);
			out.empty += plain;
			out.broken += plain;
			out.fallback += plain;
			i = next;
			continue;
		}
		out.broken += brk;
		if (found.operand !== null && nest.depth < MAX_DEPTH)
			out.fallback += readAt(found.operand, brk, deeper(nest)).fallback;
		i = found.end;
	}
	return out;
}

/**
 * @param {string} text
 * @param {number} i
 * @param {Nest} nest
 * @returns {{ end: number, operand: string | null } | null}
 */
function expansionAt(text, i, nest) {
	const c = text.charAt(i);
	if (!EXPANSION_OPENER_RE.test(c)) return null;
	if (c === "`") return { end: closeAt(text, i + 1, "`", nest), operand: null };
	const next = text.charAt(i + 1);
	if (next === "(")
		return { end: closeAt(text, i + 2, ")", nest), operand: null };
	if (next === "{") {
		const end = closeAt(text, i + 2, "}", nest);
		const m = OPERAND_RE.exec(text.slice(i + 2, end - 1));
		return {
			end,
			operand: m ? text.slice(i + 2 + m[0].length, end - 1) : null,
		};
	}
	NAME_RE.lastIndex = i + 1;
	const name = NAME_RE.exec(text);
	return name ? { end: i + 1 + name[0].length, operand: null } : null;
}

/**
 * @param {string} text
 * @param {number} from
 * @param {string} close
 * @param {Nest} nest
 */
function closeAt(text, from, close, nest) {
	if (nest.depth >= MAX_DEPTH) return text.length;
	const scan = { depth: 0, i: from };
	for (; scan.i < text.length; scan.i++) {
		const c = text.charAt(scan.i);
		if (c === close && scan.depth === 0) return scan.i + 1;
		if (c === "\\") scan.i++;
		else if (close !== "`") stepInside(text, scan, close === ")", deeper(nest));
	}
	return text.length;
}

/**
 * @param {string} text
 * @param {{ depth: number, i: number }} scan
 * @param {boolean} parens
 * @param {Nest} nest
 */
function stepInside(text, scan, parens, nest) {
	const c = text.charAt(scan.i);
	if (QUOTE_LEADS.has(c)) {
		QUOTE_RE.lastIndex = scan.i;
		if (QUOTE_RE.exec(text)) {
			scan.i = QUOTE_RE.lastIndex - 1;
			return;
		}
	}
	const nested = expansionAt(text, scan.i, nest);
	if (nested !== null) scan.i = nested.end - 1;
	else if (parens && c === "(") scan.depth++;
	else if (parens && c === ")") scan.depth--;
}

/**
 * @typedef {{ close: string, double: boolean, buf: string }} Frame
 * @typedef {{ text: string, i: number, root: Frame, stack: Frame[], out: string[] }} Split
 */

const SUBSTITUTION = "$@";

/** @param {string} close @returns {Frame} */
const buildFrame = (close, buf = "") => ({ close, double: false, buf });

/** @param {string} subject */
function quotedSegments(subject) {
	/** @type {Split} */
	const split = {
		text: subject,
		i: 0,
		root: buildFrame(""),
		stack: [],
		out: [],
	};
	for (; split.i < subject.length; split.i++) stepSplit(split);
	while (split.stack.length > 0) closeFrame(split);
	split.out.push(split.root.buf);
	return split.out;
}

/** @param {Split} split */
const top = (split) => split.stack.at(-1) ?? split.root;

/** @param {Split} split @param {Frame} f */
function stepAtom(split, f) {
	if (!ATOM_LEADS.has(split.text.charAt(split.i))) return false;
	const re = f.double ? ATOM_IN_DOUBLE_RE : ATOM_RE;
	re.lastIndex = split.i;
	if (!re.exec(split.text)) return false;
	f.buf += split.text.slice(split.i, re.lastIndex);
	split.i = re.lastIndex - 1;
	return true;
}

/** @param {Split} split */
function stepSplit(split) {
	const { text, i } = split;
	const f = top(split);
	const c = text.charAt(i);
	if (stepAtom(split, f)) return;
	if (text.startsWith("$(", i)) {
		f.buf += SUBSTITUTION;
		split.stack.push(buildFrame(")"));
		split.i++;
	} else if (c === "`") stepBacktick(split, f);
	else if (text.startsWith("${", i)) {
		split.stack.push(buildFrame("}", "${"));
		split.i++;
	} else if (f.double) {
		f.buf += c;
		if (c === DOUBLE_QUOTE) f.double = false;
	} else if (f.close === "}") stepBrace(split, f, c);
	else stepBare(split, f, c);
}

/** @param {Split} split @param {Frame} f */
function stepBacktick(split, f) {
	if (f.close === "`" && !f.double) return closeFrame(split);
	f.buf += SUBSTITUTION;
	split.stack.push(buildFrame("`"));
}

/** @param {Split} split @param {Frame} f @param {string} c */
function stepBrace(split, f, c) {
	f.buf += c;
	if (c === "}") closeFrame(split);
	else if (c === DOUBLE_QUOTE) f.double = true;
}

/** @param {Split} split @param {Frame} f @param {string} c */
function stepBare(split, f, c) {
	const { text, i } = split;
	if (c === ")" && f.close === ")") closeFrame(split);
	else if (c === "(") {
		cut(split, f);
		split.stack.push(buildFrame(")"));
	} else if (text.startsWith("&&", i) || text.startsWith("||", i)) {
		cut(split, f);
		split.i++;
	} else if (/[;|&\n]/.test(c)) cut(split, f);
	else if (c === "#" && (i === 0 || /[\s;&|()]/.test(text.charAt(i - 1)))) {
		const end = text.indexOf("\n", i);
		split.i = (end < 0 ? text.length : end) - 1;
	} else {
		f.buf += c;
		if (c === DOUBLE_QUOTE) f.double = true;
	}
}

/** @param {Split} split */
function closeFrame(split) {
	const f = split.stack.pop();
	if (f === undefined) return;
	if (f.close === "}") top(split).buf += f.buf;
	else split.out.push(f.buf);
}

/** @param {Split} split @param {Frame} f */
function cut(split, f) {
	split.out.push(f.buf);
	f.buf = "";
}

/**
 * @param {string[]} clauses
 * @param {string | undefined} tool
 * @param {string} subject
 */
function clausesAdmit(clauses, tool, subject) {
	const own = clauses.flatMap((c) => {
		const parsed = parseIfClause(c);
		if (!parsed) return [() => true];
		return parsed.tool === tool ? [buildGlobMatcher(parsed.glob)] : [];
	});
	if (own.length === 0) return true;
	const texts = commandTexts(subject);
	return own.some((admits) => texts.some(admits));
}

/** @type {{ subject: string, texts: string[] } | null} */
let lastRead = null;

// guess, workflow-core#6668
const MAX_SCRIPT_DEPTH = 3;

// workflow-core#6332
/**
 * @param {string} subject
 */
function commandTexts(subject) {
	if (lastRead?.subject !== subject)
		lastRead = { subject, texts: commandReadings(subject, 0) };
	return lastRead.texts;
}

/** @param {string[]} texts */
const distinct = (texts) => [...new Set(texts)];

/**
 * @param {string} subject
 * @param {number} depth
 * @returns {string[]}
 */
function commandReadings(subject, depth) {
	const typed = [
		subject,
		...[...subject.split(SEGMENT_RE), ...quotedSegments(subject)].map(
			afterPrefix,
		),
	];
	const texts = distinct(distinct(typed).flatMap(readings));
	if (depth >= MAX_SCRIPT_DEPTH) return texts;
	return distinct([
		...texts,
		...distinct(inlineScripts(subject)).flatMap((script) =>
			commandReadings(script, depth + 1),
		),
	]);
}

const INLINE_SCRIPT_RE = new RegExp(
	`(?<!\\S)-[A-Za-z]*c[A-Za-z]*\\s+(?:-\\S*\\s+)*((?:${QUOTED_PIECE}|[^\\s'"\\\\])+)`,
	"g",
);

/** @param {string} subject */
const inlineScripts = (subject) =>
	[...subject.matchAll(INLINE_SCRIPT_RE)].map((m) =>
		unquote(requiredGroup(m, 1, INLINE_SCRIPT_RE)),
	);

module.exports = {
	expansionReadings,
	clausesAdmit,
	buildGlobMatcher,
	parseIfClause,
};
