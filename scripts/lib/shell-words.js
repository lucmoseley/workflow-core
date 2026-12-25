const { expansionReadings } = require("./if-clause.js");
const { entryAt } = require("./list-entry.mts");
const { GIT_VALUED } = require("./git-options.js");
const { decodeAnsiC } = require("./ansi-c.js");
const { endRun, trimEndRun } = require("./trim-run.mts");
const { requiredGroup, escapeRe } = require("./regex-group.mts");
const { parseAssignment, NAME } = require("./assignment-word.mts");
const { REDIRECT_OPERATORS } = require("./redirect-operators.mts");

const QUOTED = "\x01QSTR\x01";

const SENTINEL_BYTE = "\x01";

const SCOPE_MARK = "\x02";

const AMP_HOLD = "\x03";

const BAR_HOLD = "\x04";

const OP_MARK = "\x05";

const CHILD_SHELL_MARK = "\x06";

const MARK_BYTES = [
	SENTINEL_BYTE,
	SCOPE_MARK,
	AMP_HOLD,
	BAR_HOLD,
	OP_MARK,
	CHILD_SHELL_MARK,
].join("");

/** @param {string} text */
const holdRedirectOps = (text) =>
	text
		.replace(/([<>])&/g, `$1${AMP_HOLD}`)
		.replace(/&>/g, `${AMP_HOLD}>`)
		.replace(/>\|/g, `>${BAR_HOLD}`);

/** @param {string} text */
const releaseRedirectOps = (text) =>
	text.replaceAll(AMP_HOLD, "&").replaceAll(BAR_HOLD, "|");

/** workflow-core#6762 */
const BARE_BODY = "\x07";

/** @param {string} recorded */
const isBareSpan = (recorded) => !["'", '"'].includes(recorded.charAt(0));

/** @param {string} recorded */
const isProcessSubstitution = (recorded) => /^[<>]\(/.test(recorded);

const EXTGLOB_SIGILS = "@!?*+";

/** @param {string} recorded */
const isExtglobGroup = (recorded) =>
	EXTGLOB_SIGILS.includes(recorded.charAt(0)) && recorded.charAt(1) === "(";

/** @param {string} recorded */
const isEscapeSpan = (recorded) => recorded.startsWith("\\");

const ARITHMETIC_OPEN = /^\$?\(\(/;

/** @typedef {{ open: string, close: string, nests: string }} MatchedPair */

/** @type {Record<"P" | "B", MatchedPair>} */
const EXPANSION_PAIRS = {
	P: { open: "${", close: "}", nests: "" },
	B: { open: "$[", close: "]", nests: "[" },
};

const EXPANSION_OPEN = new RegExp(
	[
		ARITHMETIC_OPEN.source,
		...Object.values(EXPANSION_PAIRS).map(({ open }) => `^${escapeRe(open)}`),
	].join("|"),
);

/** @param {string} recorded */
const arithmeticOpenLength = (recorded) =>
	ARITHMETIC_OPEN.exec(recorded)?.[0].length ?? 0;

/** @param {string} recorded */
const expansionOpenLength = (recorded) =>
	EXPANSION_OPEN.exec(recorded)?.[0].length ?? 0;

const SPAN_WORD = new RegExp(`^${QUOTED}([0-9]+)${SENTINEL_BYTE}$`);

const RECORDED_SPAN = new RegExp(`${QUOTED}([0-9]+)${SENTINEL_BYTE}`, "g");

/** @param {number} idx */
const buildSpanWord = (idx) => `${QUOTED}${idx}${SENTINEL_BYTE}`;

/** @param {string} text @param {string[]} spans */
const restoreSpans = (text, spans) =>
	text.replace(RECORDED_SPAN, (sentinel, at) =>
		entryAt(spans, Number(at), `recorded span for ${JSON.stringify(sentinel)}`),
	);

/** @param {string} word @param {string[]} spans */
function heldSpan(word, spans) {
	const held = SPAN_WORD.exec(word);
	return held ? spans[Number(requiredGroup(held, 1, SPAN_WORD))] : undefined;
}

/** @param {string} word @param {string[]} spans */
function parseArithmeticCommand(word, spans) {
	const span = heldSpan(word, spans) ?? "";
	return arithmeticOpenLength(span) === 2 ? span.slice(2, -2) : null;
}

/** @param {string} s */
const hasExpansion = (s) => s.includes("$") || s.includes("`");

/** @param {string} p @param {string} pwd */
const absolute = (p, pwd) =>
	p.startsWith("/") ? p : `${pwd}/${p.replace(/^\.\//, "")}`;

/** @param {string} s */
const isGlobPattern = (s) => /[*?[]/.test(s);

/**
 * @param {string} text
 * @param {(lit: string, idx: number | null) => { text: string, stepPast: boolean }} onSpan
 * @returns {{ out: string, rest: string }}
 */
function scanSentinels(text, onSpan) {
	let s = text;
	let out = "";
	while (s.includes(QUOTED)) {
		const at = s.indexOf(QUOTED);
		const lit = s.slice(0, at);
		s = s.slice(at + QUOTED.length);
		const digits = beforeFirst(s, "\x01");
		const r = onSpan(lit, /^[0-9]+$/.test(digits) ? Number(digits) : null);
		if (r.stepPast && s.includes("\x01")) s = s.slice(s.indexOf("\x01") + 1);
		out += r.text;
	}
	return { out, rest: s };
}

/** @param {string} s @param {string} sep */
const beforeFirst = (s, sep) => {
	const at = s.indexOf(sep);
	return at < 0 ? s : s.slice(0, at);
};

const DOUBLE_ESCAPES = '$`"\\\n';

const BACKTICK_ESCAPES = "$`\\";

const DOUBLE_BACKTICK_ESCAPES = `${BACKTICK_ESCAPES}"`;

/** @param {boolean} quoted */
const backtickEscapes = (quoted) =>
	quoted ? DOUBLE_BACKTICK_ESCAPES : BACKTICK_ESCAPES;

/** @typedef {{ text: string, escaped: boolean }} EscapeRun */

const BACKSLASH_PAIR = /\\([\s\S])/g;

/** @param {string} text @param {string} escapable @returns {EscapeRun[]} */
function parseEscapeRuns(text, escapable) {
	/** @type {EscapeRun[]} */
	const runs = [];
	let from = 0;
	for (const m of text.matchAll(BACKSLASH_PAIR)) {
		const c = requiredGroup(m, 1, BACKSLASH_PAIR);
		if (!escapable.includes(c)) continue;
		runs.push(
			{ text: text.slice(from, m.index), escaped: false },
			{ text: c === "\n" ? "" : c, escaped: true },
		);
		from = m.index + m[0].length;
	}
	runs.push({ text: text.slice(from), escaped: false });
	return runs;
}

/** @param {string} text @param {string} escapable */
const unescapeAmong = (text, escapable) =>
	parseEscapeRuns(text, escapable)
		.map((run) => run.text)
		.join("");

/** @typedef {[from: number, to: number]} CharPlace */
/** @typedef {{ text: string, quoted: boolean }} GlobRun */
/** @typedef {{ pattern: string, runs: GlobRun[] }} LiteralGlob */

/**
 * @param {string} s
 * @param {boolean} double
 * @param {boolean} withPlaces
 */
function parseEscapes(s, double, withPlaces) {
	let text = "";
	let bare = "";
	let at = -1;
	/** @type {(CharPlace | null)[]} */
	const places = [];
	let runStart = 0;
	/** @param {number} end */
	const flush = (end) => {
		const chunk = s.slice(runStart, end);
		const expansionAt = at < 0 ? chunk.search(/[$`]/) : -1;
		if (expansionAt >= 0) at = text.length + expansionAt;
		text += chunk;
		bare += double ? "\0".repeat(chunk.length) : chunk;
		if (withPlaces)
			for (let k = runStart; k < end; k++) places.push([k, k + 1]);
	};
	for (let i = s.indexOf("\\"); i >= 0; i = s.indexOf("\\", i + 1)) {
		const next = s.charAt(i + 1);
		if (next === "" || (double && !DOUBLE_ESCAPES.includes(next))) continue;
		flush(i);
		if (next !== "\n") {
			text += next;
			bare += "\0";
			if (withPlaces) places.push([i, i + 2]);
		}
		i += 1;
		runStart = i + 1;
	}
	flush(s.length);
	return { text, at, bare, places };
}

/** @param {string} bare */
function braceAt(bare) {
	for (let i = 0; i < bare.length; i++)
		if (
			bare.charAt(i) === "{" &&
			bare.charAt(i - 1) !== "$" &&
			hasBraceSplit(bare, i)
		)
			return i;
	return -1;
}

/** @param {string} bare @param {number} open */
function hasBraceSplit(bare, open) {
	let depth = 0;
	let sep = false;
	for (let j = open; j < bare.length; j++) {
		const c = bare.charAt(j);
		if (c === "{") depth++;
		else if (c === "}" && depth === 1 && sep) return true;
		else if (c === "}" && depth > 1) depth--;
		else if (depth === 1 && (c === "," || bare.startsWith("..", j))) sep = true;
	}
	return false;
}

/**
 * Bash's tilde rule, assignment-shaped arguments included: https://www.gnu.org/software/bash/manual/html_node/Tilde-Expansion.html
 * @param {string} bare
 * @param {number[]} empties
 */
function tildeAt(bare, empties) {
	/** @param {number} i */
	const isExpandingTilde = (i) => {
		if (bare.charAt(i) !== "~") return false;
		const end = bare.slice(i).search(/[/:]/);
		const stop = end < 0 ? bare.length : i + end;
		return (
			!bare.slice(i, stop).includes("\0") &&
			!empties.some((k) => k >= i && k <= stop)
		);
	};
	if (isExpandingTilde(0)) return 0;
	const assign = parseAssignment(bare);
	if (assign === null) return -1;
	const { nameEnd, subscriptEnd, valueStart } = assign;
	const isQuotedOutsideSubscript = (/** @type {number} */ k) =>
		k < valueStart && (k <= nameEnd || k >= subscriptEnd);
	if (empties.some(isQuotedOutsideSubscript)) return -1;
	for (let i = valueStart; i < bare.length; i++)
		if ((i === valueStart || bare.charAt(i - 1) === ":") && isExpandingTilde(i))
			return i;
	return -1;
}

/** @param {string} lit @param {string} recorded */
function decodeDollarQuote(lit, recorded) {
	const dollar =
		!isBareSpan(recorded) &&
		endRun(parseEscapes(lit, false, false).bare, "$").length % 2 === 1;
	if (!dollar) return { lit, recorded };
	const span = recorded.slice(1);
	return {
		lit: lit.slice(0, -1),
		recorded: recorded.charAt(0) === "'" ? `'${decodeAnsiC(span)}` : recorded,
	};
}

const PLAIN_WORD = /^[\w./,:=@%+-]*$/;

/**
 * @typedef {{ text: string, known: boolean }} WordRead
 * @typedef {(word: string) => WordRead} WordReader
 */

/** @param {string} word @param {string[]} spans */
function literal(word, spans) {
	if (PLAIN_WORD.test(word)) return { text: word, known: true, head: word };
	const { text, known, head } = parseLiteral(word, spans);
	return { text, known, head };
}

/** @param {string} text @param {string[]} spans */
const bareOrSpanWord = (text, spans) =>
	PLAIN_WORD.test(text) ? text : buildSpanWord(spans.push(`'${text}`) - 1);

/** @param {string[]} words @param {string[]} spans @returns {string[]} */
const decodedWords = (words, spans) => words.map((w) => literal(w, spans).text);

/** @param {string} word @param {string[]} spans */
const hasBraceExpansion = (word, spans) =>
	word.includes("{") && parseLiteral(word, spans).braced;

/** @param {string} word @param {string[]} spans */
const fansOut = (word, spans) =>
	isGlobPattern(word) || hasBraceExpansion(word, spans);

/** workflow-core#6866, workflow-core#7361 */
const UNKNOWN_IN_SCRIPT = "$\u007b}";

const INNERMOST_BRACE = /\$\{[^{}]*\}/g;

const DEFAULTED = /^\$\{[^:=-]+:?[-=][^$`]+\}$/;

const BARE_PARAM = new RegExp(`\\$(?:${NAME}|[0-9@*])`, "g");

const SUBSTITUTION_SPAN = /^(\$\((?!\()|`)/;

/**
 * workflow-core#7209
 * @param {string} lit
 */
function isOnlyExpansions(lit) {
	let text = lit.split(UNKNOWN_IN_SCRIPT).join("");
	for (let last = ""; last !== text; ) {
		last = text;
		text = text.replace(INNERMOST_BRACE, (m) => (DEFAULTED.test(m) ? "x" : ""));
	}
	return text.replace(BARE_PARAM, "") === "";
}

/**
 * workflow-core#7209
 * @param {string} word @param {string[]} spans
 */
function isVanishable(word, spans) {
	let only = true;
	const { rest } = scanSentinels(word, (lit, idx) => {
		const span = idx === null ? undefined : spans[idx];
		if (
			!isOnlyExpansions(lit) ||
			span === undefined ||
			!SUBSTITUTION_SPAN.test(span)
		)
			only = false;
		return { text: "", stepPast: true };
	});
	return word !== "" && only && isOnlyExpansions(rest);
}

/**
 * @param {string} word @param {string[]} spans
 * @returns {string | null}
 */
function unexpandedText(word, spans) {
	const { text, known } = literal(word, spans);
	return known && !fansOut(word, spans) ? text : null;
}

/**
 * @param {string} word
 * @param {string[]} spans
 * @param {boolean} joined
 * @returns {{ text: string, tilde: boolean } | null}
 */
function tildeLiteral(word, spans, joined) {
	const { text, known, tildeLead } = parseLiteral(word, spans, {
		expandTilde: !joined,
	});
	return known || tildeLead ? { text, tilde: tildeLead } : null;
}

/**
 * @param {string} word
 * @param {string[]} spans
 * @returns {LiteralGlob | null}
 */
const literalGlob = (word, spans) => {
	const { known, glob } = parseLiteral(word, spans);
	return known ? glob : null;
};

/**
 * @param {string} word
 * @param {string[]} spans
 */
function literalPlaces(word, spans) {
	const { text, places } = parseLiteral(word, spans, { withPlaces: true });
	return { text, places };
}

/**
 * @param {string} word
 * @param {string[]} spans
 * @param {{ expandTilde?: boolean, withPlaces?: boolean }} [opts]
 */
function parseLiteral(
	word,
	spans,
	{ expandTilde = true, withPlaces = false } = {},
) {
	/** @type {string | null} */
	let head = null;
	let seen = "";
	let bare = "";
	let typed = 0;
	/** @type {(CharPlace | null)[]} */
	const places = [];
	/** @param {string} text @param {string} bareText @param {(CharPlace | null)[]} at */
	const append = (text, bareText, at) => {
		seen += text;
		bare += bareText;
		for (const place of at) places.push(place);
	};
	/** @param {string} s @param {boolean} double */
	const appendDecoded = (s, double) => {
		const r = parseEscapes(s, double, withPlaces);
		if (head === null && r.at >= 0) head = seen + r.text.slice(0, r.at);
		const base = typed;
		append(
			r.text,
			r.bare,
			r.places.map((p) => p && [p[0] + base, p[1] + base]),
		);
	};
	/** @param {string} span @param {(k: number) => CharPlace | null} at */
	const spanPlaces = (span, at) =>
		withPlaces ? [...span].map((_, k) => at(k)) : [];
	/** @param {string} recorded @param {string} found */
	const appendSpan = (recorded, found) => {
		const span = recorded.slice(1);
		if (isBareSpan(recorded)) {
			if (isProcessSubstitution(recorded) || isExtglobGroup(recorded))
				head ??= seen;
			appendDecoded(recorded, false);
		} else if (recorded !== found)
			append(
				span,
				"\0".repeat(span.length),
				spanPlaces(span, () => null),
			);
		else if (recorded.charAt(0) === "'")
			append(
				span,
				"\0".repeat(span.length),
				spanPlaces(span, (k) => [typed + 1 + k, typed + 2 + k]),
			);
		else {
			typed += 1;
			appendDecoded(span, true);
			typed -= 1;
		}
	};
	/** @type {number[]} */
	const empties = [];
	const { rest } = scanSentinels(word, (lit, idx) => {
		const found = idx === null ? undefined : spans[idx];
		if (found === undefined) {
			appendDecoded(lit, false);
			typed += lit.length;
			head ??= seen;
			return { text: "", stepPast: false };
		}
		const quote = decodeDollarQuote(lit, found);
		appendDecoded(quote.lit, false);
		const spanFrom = seen.length;
		typed += lit.length;
		appendSpan(quote.recorded, found);
		typed += found.length + (isBareSpan(found) ? 0 : 1);
		if (seen.length === spanFrom && !isBareSpan(found)) empties.push(spanFrom);
		return { text: "", stepPast: true };
	});
	appendDecoded(rest, false);
	// tsc narrows a closure-written variable to its assigned type, blind to the closures' writes: https://github.com/microsoft/TypeScript/issues/9998
	const exprHead = /** @type {string | null} */ (head);
	const tilde = expandTilde ? tildeAt(bare, empties) : -1;
	const brace = braceAt(bare);
	const firstUnknown = [brace, tilde]
		.filter((at) => at >= 0 && (exprHead === null || at < exprHead.length))
		.sort((a, b) => a - b)[0];
	const unknownHead =
		firstUnknown === undefined ? exprHead : seen.slice(0, firstUnknown);
	return {
		text: seen,
		known: unknownHead === null,
		tildeLead: tilde === 0 && brace < 0 && exprHead === null,
		braced: brace >= 0,
		head: unknownHead ?? seen,
		glob: isGlobPattern(bare)
			? buildLiteralGlob(buildGlobRuns(seen, bare, empties))
			: null,
		places,
	};
}

/** @param {GlobRun[]} runs @returns {LiteralGlob} */
const buildLiteralGlob = (runs) => ({ pattern: buildGlobPattern(runs), runs });

/** @param {GlobRun[]} runs */
function buildGlobPattern(runs) {
	let out = "";
	for (const { text, quoted } of runs)
		for (const c of text)
			out +=
				c === "\\" || (quoted && /[^\w./\u0080-\uffff]/.test(c)) ? `\\${c}` : c;
	return out;
}

/**
 * @param {string} text
 * @param {string} bare
 * @param {number[]} empties
 * @returns {GlobRun[]}
 */
function buildGlobRuns(text, bare, empties) {
	/** @type {GlobRun[]} */
	const runs = [];
	/** @param {string} c @param {boolean} quoted */
	const push = (c, quoted) => {
		const last = runs.at(-1);
		if (last && last.quoted === quoted) last.text += c;
		else runs.push({ text: c, quoted });
	};
	for (let i = 0; i <= text.length; i++) {
		if (empties.includes(i)) push("", true);
		if (i < text.length) push(text.charAt(i), bare.charAt(i) === "\0");
	}
	return runs;
}

/** @typedef {{ char: string, escaped: boolean }} GlobChar */

/**
 * @param {string} pattern
 * @returns {GlobChar[]}
 */
function parseGlobChars(pattern) {
	/** @type {GlobChar[]} */
	const out = [];
	const points = [...pattern];
	let escaping = false;
	for (const [i, char] of points.entries()) {
		if (!escaping && char === "\\" && i + 1 < points.length) {
			escaping = true;
			continue;
		}
		out.push({ char, escaped: escaping });
		escaping = false;
	}
	return out;
}

/** @param {string} pattern */
const unescapeGlob = (pattern) =>
	parseGlobChars(pattern)
		.map(({ char }) => char)
		.join("");

/** @param {string} pattern */
const hasGlob = (pattern) =>
	parseGlobChars(pattern).some(
		({ char, escaped }) => !escaped && isGlobPattern(char),
	);

/**
 * @param {string} word
 * @param {string[]} spans
 * @returns {string}
 */
function typedWord(word, spans) {
	if (!word.includes(QUOTED)) return word;
	const lit = literal(word, spans);
	return lit.known ? lit.text : word;
}

/** @param {string} word */
const isAssignment = (word) => parseAssignment(word) !== null;

/** @param {string} w */
const afterSlash = (w) => w.slice(w.lastIndexOf("/") + 1);

/** @param {string} w */
function commandName(w) {
	const trimmed = trimEndRun(w, "/");
	return trimmed === "" && w !== "" ? "/" : afterSlash(trimmed);
}

/** @param {string} w */
const isGhCommand = (w) => commandName(w) === "gh";

/**
 * @typedef {"inline" | "script" | "stdin" | "none"} ProgramSource
 * @typedef {{ source: ProgramSource, name: string, attached: string }} ProgramFlag
 * @typedef {{ program: Record<string, ProgramSource>, valued: Set<string>,
 *   bundles: boolean, plus: boolean }} InterpreterFlags
 */

/** @type {InterpreterFlags} */
const SHELL_FLAGS = {
	program: {
		"-c": "inline",
		"-s": "stdin",
		"--version": "none",
		"--help": "none",
	},
	valued: new Set(["-o", "-O", "--rcfile", "--init-file"]),
	bundles: true,
	plus: true,
};

/** @type {Record<string, InterpreterFlags>} */
const INTERPRETER_FLAGS = {
	node: {
		program: {
			"-e": "inline",
			"--eval": "inline",
			"-p": "inline",
			"--print": "inline",
			"-pe": "inline",
			"--run": "script",
		},
		valued: new Set([
			"-C",
			"-r",
			"--allow-fs-read",
			"--allow-fs-write",
			"--build-snapshot-config",
			"--conditions",
			"--cpu-prof-dir",
			"--cpu-prof-interval",
			"--cpu-prof-name",
			"--debug-port",
			"--diagnostic-dir",
			"--disable-proto",
			"--disable-warning",
			"--dns-result-order",
			"--env-file",
			"--env-file-if-exists",
			"--experimental-config-file",
			"--experimental-loader",
			"--experimental-package-map",
			"--experimental-sea-config",
			"--experimental-test-isolation",
			"--experimental-test-tag-filter",
			"--heap-prof-dir",
			"--heap-prof-interval",
			"--heap-prof-name",
			"--heapsnapshot-near-heap-limit",
			"--heapsnapshot-signal",
			"--icu-data-dir",
			"--import",
			"--input-type",
			"--inspect-port",
			"--inspect-publish-uid",
			"--loader",
			"--localstorage-file",
			"--max-http-header-size",
			"--max-old-space-size-percentage",
			"--network-family-autoselection-attempt-timeout",
			"--openssl-config",
			"--redirect-warnings",
			"--report-dir",
			"--report-directory",
			"--report-filename",
			"--report-signal",
			"--require",
			"--secure-heap",
			"--secure-heap-min",
			"--snapshot-blob",
			"--test-concurrency",
			"--test-coverage-branches",
			"--test-coverage-exclude",
			"--test-coverage-functions",
			"--test-coverage-include",
			"--test-coverage-lines",
			"--test-global-setup",
			"--test-isolation",
			"--test-name-pattern",
			"--test-random-seed",
			"--test-reporter",
			"--test-reporter-destination",
			"--test-rerun-failures",
			"--test-shard",
			"--test-skip-pattern",
			"--test-timeout",
			"--title",
			"--tls-cipher-list",
			"--tls-keylog",
			"--trace-event-categories",
			"--trace-event-file-pattern",
			"--trace-require-module",
			"--unhandled-rejections",
			"--use-largepages",
			"--v8-pool-size",
			"--watch-kill-signal",
			"--watch-path",
		]),
		bundles: false,
		plus: false,
	},
	python: {
		program: { "-c": "inline", "-m": "script" },
		valued: new Set(["-W", "-X", "--check-hash-based-pycs"]),
		bundles: true,
		plus: false,
	},
	perl: {
		program: { "-e": "inline", "-E": "inline" },
		valued: new Set(),
		bundles: false,
		plus: false,
	},
	ruby: {
		program: { "-e": "inline" },
		valued: new Set(["-r", "-I", "-C"]),
		bundles: false,
		plus: false,
	},
	bash: SHELL_FLAGS,
	sh: SHELL_FLAGS,
	dash: SHELL_FLAGS,
	zsh: SHELL_FLAGS,
	ksh: SHELL_FLAGS,
};

const SHELLS = Object.keys(INTERPRETER_FLAGS).filter(
	(name) => INTERPRETER_FLAGS[name] === SHELL_FLAGS,
);

/** @param {string} name */
function interpreterFlags(name) {
	if (/^python([0-9].*)?$/.test(name)) return INTERPRETER_FLAGS.python;
	return INTERPRETER_FLAGS[name === "nodejs" ? "node" : name];
}

/**
 * @param {InterpreterFlags} flags
 * @param {string} word
 * @returns {ProgramFlag | { takesNext: boolean }}
 */
function parseOption(flags, word) {
	if (word === "-") return { source: "stdin", name: word, attached: "" };
	const bundled = flags.bundles && !word.startsWith("--");
	const names = bundled
		? [...word.slice(1)].map((c) => `-${c}`)
		: [word.split("=")[0] ?? word];
	for (const [at, name] of names.entries()) {
		const source = flags.program[name];
		if (source) {
			const attached = word.slice(bundled ? at + 2 : name.length + 1);
			return { source, name, attached };
		}
		if (flags.valued.has(name))
			return { takesNext: at === names.length - 1 && !word.includes("=") };
	}
	return { takesNext: false };
}

/**
 * @typedef {{ name: string | undefined, argsAt: number }} NamedProgram
 * @typedef {object} InterpreterProgram
 * @property {ProgramSource} source
 * @property {string[]} options
 * @property {number | null} operandAt
 * @property {NamedProgram | null} module
 * @property {NamedProgram | null} packageScript
 */

/**
 * @param {string} interpreter
 * @param {string[]} words
 * @returns {InterpreterProgram | null}
 */
function interpreterProgram(interpreter, words) {
	const flags = interpreterFlags(interpreter);
	if (!flags || flags === SHELL_FLAGS) return null;
	/** @type {string[]} */
	const options = [];
	let i = 0;
	for (; i < words.length; i++) {
		const word = words[i];
		if (word === "--") return operandProgram(words, i + 1, options);
		if (word === undefined || !isOption(flags, word)) break;
		const option = parseOption(flags, word);
		if ("source" in option) return flagProgram(words, i + 1, option, options);
		options.push(word);
		if (option.takesNext) i++;
	}
	return operandProgram(words, i, options);
}

/**
 * @param {string[]} words
 * @param {number} next
 * @param {ProgramFlag} flag
 * @param {string[]} options
 * @returns {InterpreterProgram}
 */
const flagProgram = (words, next, { source, name, attached }, options) => ({
	source,
	options,
	operandAt: null,
	module: name === "-m" ? moduleAt(words, next, attached) : null,
	packageScript: name === "--run" ? namedAt(words, next, attached) : null,
});

/**
 * @param {string[]} words
 * @param {number} at
 * @param {string[]} options
 * @returns {InterpreterProgram}
 */
function operandProgram(words, at, options) {
	const { source } = scriptAt(words, at);
	const operandAt = source === "script" ? at : null;
	return { source, options, operandAt, module: null, packageScript: null };
}

const MODULE_RUNNERS = new Set(["pdb", "cProfile", "coverage"]);

/**
 * @param {string[]} words
 * @param {number} next
 * @param {string} attached
 * @returns {NamedProgram}
 */
const namedAt = (words, next, attached) =>
	attached
		? { name: attached, argsAt: next }
		: { name: words[next], argsAt: next + 1 };

/**
 * @param {string[]} words
 * @param {number} next
 * @param {string} attached
 * @returns {NamedProgram}
 */
function moduleAt(words, next, attached) {
	const { name, argsAt } = namedAt(words, next, attached);
	if (name !== undefined && MODULE_RUNNERS.has(name))
		for (const [at, word] of words.entries())
			if (at >= argsAt && word.startsWith("-m"))
				return moduleAt(words, at + 1, word.slice(2));
	return { name, argsAt };
}

/**
 * @param {string} interpreter
 * @param {string[]} words
 * @returns {{ source: ProgramSource, script?: string } | null}
 */
function programSource(interpreter, words) {
	if (SHELLS.includes(interpreter)) return shellProgramSource(words);
	const program = interpreterProgram(interpreter, words);
	if (!program) return null;
	const { source, operandAt } = program;
	const script = operandAt === null ? undefined : words[operandAt];
	return script === undefined ? { source } : { source, script };
}

/**
 * @param {string} shell
 * @param {(string | null)[]} words
 * @returns {number | null}
 */
function shellStringAt(shell, words) {
	const at = inlineOperandAt(shell, words);
	return at !== null && at < words.length ? at : null;
}

/** @param {string} shell @param {(string | null)[]} words */
const isShellStringAwaited = (shell, words) =>
	inlineOperandAt(shell, words) === words.length;

/** @param {string} shell @param {(string | null)[]} words @returns {number | null} */
function inlineOperandAt(shell, words) {
	if (!SHELLS.includes(shell)) return null;
	const { at, inline } = shellOperandAt(words);
	return inline ? at : null;
}

/**
 * @typedef {{ name: string, on: boolean, value?: string | null }} ShellOption
 */

/**
 * workflow-core#6874
 * @param {(string | null)[]} words
 * @returns {{ options: ShellOption[], at: number, unknown: boolean }}
 */
function parseShellOptions(words) {
	/** @type {ShellOption[]} */
	const options = [];
	let i = 0;
	while (i < words.length) {
		const word = words[i];
		if (word === null) return { options, at: i, unknown: true };
		if (word === "--" || word === "-")
			return { options, at: i + 1, unknown: false };
		if (word === undefined || !isOption(SHELL_FLAGS, word)) break;
		const on = word.startsWith("-");
		i++;
		for (const name of optionNamesIn(word))
			options.push(
				SHELL_FLAGS.valued.has(name)
					? { name, on, value: words[i++] }
					: { name, on },
			);
	}
	return { options, at: Math.min(i, words.length), unknown: false };
}

/** @param {ShellOption[]} options @returns {ProgramSource | undefined} */
const optionProgramSource = (options) =>
	/** @type {ProgramSource[]} */ (["none", "inline", "stdin"]).find((source) =>
		options.some((o) => SHELL_FLAGS.program[o.name] === source),
	);

/**
 * @param {string[]} words
 * @returns {{ source: ProgramSource, script?: string }}
 */
function shellProgramSource(words) {
	const { options, at } = parseShellOptions(words);
	const source = optionProgramSource(options);
	return source ? { source } : scriptAt(words, at);
}

/** @param {ShellOption[]} options */
const isSyntaxCheck = (options) =>
	options.findLast(
		({ name, value }) => name === "-n" || (name === "-o" && value === "noexec"),
	)?.on === true;

/**
 * @param {string[]} words
 * @returns {number | null}
 */
function shellScriptAt(words) {
	const { options, at } = parseShellOptions(words);
	const runsScript = !optionProgramSource(options) && !isSyntaxCheck(options);
	return runsScript && at < words.length ? at : null;
}

/**
 * workflow-core#7550
 * @param {(string | null)[]} words
 * @returns {{ at: number, inline: boolean }}
 */
function shellOperandAt(words) {
	const { options, at, unknown } = parseShellOptions(words);
	const source = optionProgramSource(options);
	if (source === "inline" || source === "none" || !unknown)
		return { at, inline: source === "inline" };
	for (const skip of [1, 2]) {
		const past = shellOperandAt(words.slice(at + skip));
		if (past.inline) return { at: at + skip + past.at, inline: true };
	}
	return { at, inline: false };
}

/** @param {(string | null)[]} flags */
function isLastpipeMaybeFlagged(flags) {
	const { options, unknown } = parseShellOptions(flags);
	return (
		unknown ||
		options.some((o) => SHELL_STARTUP_SOURCING.has(o.name)) ||
		options.reduce(
			(may, o) =>
				o.name === "-O" ? isLastpipeMaybeAfter(may, o.on, o.value) : may,
			false,
		)
	);
}

/**
 * @param {(string | null)[]} flags
 * @returns {boolean | null}
 */
function allexportFlagged(flags) {
	const { options, unknown } = parseShellOptions(flags);
	if (unknown) return false;
	/** @type {boolean | null} */
	let on = null;
	for (const o of options) {
		if (o.name === "-a" || (o.name === "-o" && o.value === "allexport"))
			on = o.on;
		else if (o.name === "-o" && o.value === null) on = false;
	}
	return on;
}

const UNREAD_EXPANSION = /[{*?[]/;

/** workflow-core#7357 @param {(string | null)[]} flags */
function keywordFlagged(flags) {
	const { options, unknown } = parseShellOptions(flags);
	return (
		unknown ||
		options.some(
			(o) =>
				o.on &&
				(o.name === "-k" ||
					(o.name === "-o" &&
						(typeof o.value !== "string" ||
							o.value === "keyword" ||
							UNREAD_EXPANSION.test(o.value)))),
		)
	);
}

/** workflow-core#6737 */
const SHELL_STARTUP_SOURCING = new Set([
	"-i",
	"-l",
	"--login",
	"--rcfile",
	"--init-file",
]);

/** @param {string} flag @returns {string[]} */
const optionNamesIn = (flag) =>
	flag.startsWith("--") ? [flag] : [...flag.slice(1)].map((c) => `-${c}`);

/** @param {boolean} may @param {boolean} on @param {string | null | undefined} name */
const isLastpipeMaybeAfter = (may, on, name) =>
	on ? may || name === null || name === "lastpipe" : may && name !== "lastpipe";

/**
 * @param {InterpreterFlags} flags
 * @param {string} word
 */
const isOption = (flags, word) =>
	word.startsWith("-") || (flags.plus && /^\+./.test(word));

/**
 * @param {string[]} words
 * @param {number} at
 */
function scriptAt(words, at) {
	const script = words[at];
	return script === undefined
		? { source: /** @type {const} */ ("stdin") }
		: operandSource(script);
}

const STDIN_PATHS = new Set(["/dev/stdin", "/dev/fd/0", "/proc/self/fd/0"]);

/**
 * @param {string} script
 * @returns {{ source: "stdin" } | { source: "script", script: string }}
 */
const operandSource = (script) =>
	STDIN_PATHS.has(script) ? { source: "stdin" } : { source: "script", script };

/**
 * @typedef {object} WrapperGrammar
 * @property {string} values
 * @property {string[]} long
 * @property {string} [chdir]
 * @property {boolean} [splits]
 * @property {number} positionals
 * @property {"sh-string" | "flock-command"} [command]
 */

/**
 * @param {string} values
 * @param {string} flags
 * @param {Partial<Pick<WrapperGrammar, "chdir" | "splits" | "positionals" | "command">>} [rest]
 * @returns {WrapperGrammar}
 */
function buildGrammar(values, flags, rest = {}) {
	const valued = values
		.split(" ")
		.filter((f) => f.startsWith("--"))
		.map((f) => f.slice(2));
	return {
		values,
		long: [...valued, ...flags.split(" ").filter(Boolean), "help", "version"],
		positionals: 0,
		...rest,
	};
}

const WRAPPERS = new Map([
	[
		"env",
		buildGrammar(
			"-u -C -S --unset --chdir --split-string",
			"ignore-environment null block-signal default-signal ignore-signal list-signal-handling debug",
			{ chdir: "-C", splits: true },
		),
	],
	[
		"sudo",
		buildGrammar(
			"-C -c -D -g -h? -p -R -r -T -t -U -u --close-from --chdir --group --host --login-class --prompt --chroot --role --type --command-timeout --other-user --user",
			"askpass background bell preserve-env edit set-home login remove-timestamp reset-timestamp list non-interactive preserve-groups stdin shell validate",
			{ chdir: "-D" },
		),
	],
	["nohup", buildGrammar("", "")],
	["builtin", buildGrammar("", "")],
	["exec", buildGrammar("-a", "")],
	["command", buildGrammar("", "")],
	["setsid", buildGrammar("", "ctty fork wait")],
	[
		"time",
		buildGrammar("-f -o --format --output", "append portability quiet verbose"),
	],
	["stdbuf", buildGrammar("-i -o -e --input --output --error", "")],
	["nice", buildGrammar("-n --adjustment", "")],
	[
		"ionice",
		buildGrammar(
			"-c -n -p -P -u --class --classdata --pid --pgid --uid",
			"ignore",
		),
	],
	[
		"xargs",
		buildGrammar(
			"-a -d -E -e? -I -i? -L -l? -n -P -s --arg-file --delimiter --max-args --max-procs --process-slot-var --max-chars",
			"null eof replace max-lines interactive open-tty no-run-if-empty verbose show-limits exit",
		),
	],
	[
		"timeout",
		buildGrammar(
			"-k -s --kill-after --signal",
			"foreground preserve-status verbose",
			{ positionals: 1 },
		),
	],
	[
		"flock",
		buildGrammar(
			"-w -E -c --timeout --wait --conflict-exit-code --command",
			"shared exclusive unlock nonblock nb close no-fork verbose",
			{ positionals: 1, command: "flock-command" },
		),
	],
	["taskset", buildGrammar("", "all-tasks pid cpu-list", { positionals: 1 })],
	[
		"systemd-run",
		buildGrammar(
			"-u -p -E -H -M --unit --property --description --slice --service-type --uid --gid --nice --working-directory --setenv --host --machine --on-active --on-boot --on-startup --on-unit-active --on-unit-inactive --on-calendar --path-property --socket-property --timer-property --expand-environment --background --json",
			"no-ask-password scope slice-inherit remain-after-exit send-sighup same-dir pty pipe shell quiet verbose on-clock-change on-timezone-change no-block wait collect user system ignore-failure",
			{ chdir: "--working-directory" },
		),
	],
	[
		"watch",
		buildGrammar(
			"-d? -n -q --interval --equexit",
			"beep color no-color differences errexit chgexit precise no-rerun no-title no-wrap exec",
			{ command: "sh-string" },
		),
	],
]);

/**
 * @typedef {object} Unwrapped
 * @property {string[]} words
 * @property {string[]} wrapperWords
 * @property {number[][]} typedWrappers
 * @property {Chdir[]} chdirs
 * @property {import("./shell-dirs.js").Dirs | null} placed workflow-core#7849
 * @property {string[]} unread
 * @property {boolean} watched
 * @property {Launched | null} launched
 * @property {EnvClear[]} envClears
 * @property {true} [unplacedReset]
 * @property {true} [lastpipeEnv]
 * @property {Map<string, string | null> | null} scriptVars
 * @property {ChdirLaunch | null} scriptEnv
 * @property {UnreadStdinScript} [stdinScriptUnread]
 * @property {import("./shell-parse.js").FallbackPath | null} fallback
 */

/**
 * @typedef {object} Launched
 * @property {number[]} wordIndices
 * @property {string} text
 * @property {ScriptEntry} entry
 * @property {InnerLaunch} innermost
 * @property {boolean} opens
 * @property {boolean} sourced
 */

/** @typedef {"sourced" | "launched"} UnreadStdinScript - workflow-core#7783 */

/**
 * @typedef {object} ScriptEntry
 * @property {ChdirLaunch} scriptEnv
 * @property {Chdir[]} chdirs
 * @property {ScriptLaunch} launch
 * @property {boolean | null} allexport
 * @property {boolean} unplacedReset
 */

/**
 * @typedef {object} ScriptLaunch
 * @property {boolean} lastpipe
 * @property {boolean} lastpipeEnv
 * @property {boolean} keyword workflow-core#7357
 */

/** @typedef {ScriptLaunch & { ownEnvFrom: number }} InnerLaunch */

/** @typedef {{ at: number, only: string | null, except: string[], inScript?: true, possible?: true }} EnvClear */

/** @typedef {Pick<Unwrapped, "wrapperWords" | "envClears">} RunEnv */

/** @param {EnvClear} clear @param {string} name */
const clearsName = (clear, name) =>
	(clear.only ?? name) === name && !clear.except.includes(name);

/** @type {RunEnv} */
const NO_RUN_ENV = { wrapperWords: [], envClears: [] };

/**
 * @param {RunEnv} outer
 * @param {string[]} leading
 * @param {RunEnv} run
 * @returns {RunEnv}
 */
function nestRun(outer, leading, run) {
	const before = outer.wrapperWords.length + leading.length;
	return {
		wrapperWords: [...outer.wrapperWords, ...leading, ...run.wrapperWords],
		envClears: [
			...outer.envClears,
			...run.envClears.map((c) => ({ ...c, at: c.at + before })),
		],
	};
}

/**
 * @typedef {ChdirWord & Pick<import("./shell-dirs.js").Move,
 *   "holds" | "afterFailed" | "chained" | "opensScope" | "depth" | "settles">} Chdir
 */

/**
 * @typedef {object} ChdirWord
 * @property {string} dir
 * @property {boolean} read
 * @property {Map<string, string | null>} [vars]
 * @property {ChdirLaunch} [launch]
 * @property {boolean} [unplacedReset]
 */

/**
 * workflow-core#6995
 * @typedef {RunEnv & { outermost: boolean, typedWords: string[] | null }} ChdirLaunch
 */

/**
 * @param {Pick<Unwrapped, "words" | "launched">} run
 * @param {string} segment
 */
const runText = (run, segment) =>
	run.launched === null ? segment : run.words.join(" ");

/**
 * @typedef {object} WrapperOption
 * @property {FlagKind} kind
 * @property {string} name
 * @property {string} value
 */

/**
 * @param {WrapperGrammar} wrapper
 * @param {[string, string | undefined]} words
 * @param {string[]} spans
 */
function scanWrapperFlag(wrapper, [flag, next], spans) {
	/** @param {string} w */
	const whole = (w) => unexpandedText(w, spans) !== null;
	/** @type {WrapperOption[]} */
	const options = [];
	const after = next === undefined ? undefined : literal(next, spans).text;
	const taken = scanWord(literal(flag, spans).text, after, {
		has: specHas(wrapper.values),
		expandLong: (long) => wholeLongName(wrapper.long, long),
		endsAtEndOfOptions: false,
		emit: (kind, name, value) => options.push({ kind, name, value }),
		ended: false,
		stopped: false,
	});
	const read =
		whole(flag) && (taken === 0 || (next !== undefined && whole(next)));
	return { options, taken, read };
}

/** @param {string[]} long @param {string} flag */
function wholeLongName(long, flag) {
	const spelt = flag.slice(2);
	if (long.includes(spelt)) return flag;
	const [only, ...more] = long.filter((n) => n.startsWith(spelt));
	return only !== undefined && more.length === 0 ? `--${only}` : flag;
}

const ENV_S_ESCAPES = new Map([
	["f", "\f"],
	["n", "\n"],
	["r", "\r"],
	["t", "\t"],
	["v", "\v"],
]);

/** @param {string} s @returns {string[]} */
function splitEnvString(s) {
	/** @type {EnvSplit} */
	const split = { words: [], word: null, quote: "" };
	for (let i = 0; i < s.length; )
		i += stepEnvChar(split, s.charAt(i), s.charAt(i + 1));
	endEnvWord(split);
	return split.words;
}

/**
 * @typedef {object} EnvSplit
 * @property {string[]} words
 * @property {string | null} word
 * @property {string} quote
 */

/** @param {EnvSplit} split */
function endEnvWord(split) {
	if (split.word !== null) split.words.push(split.word);
	split.word = null;
}

/** @param {EnvSplit} split @param {string} text */
function addToEnvWord(split, text) {
	split.word = (split.word ?? "") + text;
}

/**
 * @param {EnvSplit} split
 * @param {string} c
 * @param {string} next
 * @returns {number}
 */
function stepEnvChar(split, c, next) {
	if (split.quote === "'") return stepEnvSingleQuoted(split, c, next);
	if (c === "\\" && next !== "") return stepEnvEscape(split, next);
	if (split.quote === '"') {
		if (c === '"') split.quote = "";
		else addToEnvWord(split, c);
	} else if (c === "'" || c === '"') {
		split.quote = c;
		addToEnvWord(split, "");
	} else if (/\s/.test(c)) endEnvWord(split);
	else if (c === "#" && split.word === null) return Number.POSITIVE_INFINITY;
	else addToEnvWord(split, c);
	return 1;
}

/** @param {EnvSplit} split @param {string} c @param {string} next */
function stepEnvSingleQuoted(split, c, next) {
	if (c === "\\" && (next === "'" || next === "\\")) {
		addToEnvWord(split, next);
		return 2;
	}
	if (c === "'") split.quote = "";
	else addToEnvWord(split, c);
	return 1;
}

/**
 * The backslash escape of `next`, outside a single-quoted span.
 * @param {EnvSplit} split accumulator: its fields are written
 * @param {string} next
 */
function stepEnvEscape(split, next) {
	const bare = split.quote === "";
	if (next === "c" && bare) return Number.POSITIVE_INFINITY;
	if (next === "_" && bare) endEnvWord(split);
	else if (next === "_") addToEnvWord(split, " ");
	else addToEnvWord(split, ENV_S_ESCAPES.get(next) ?? next);
	return 2;
}

/**
 * @param {string} name
 * @param {string[]} leading
 * @param {RunEnv} run
 * @param {string[]} spans
 */
function carriesVar(name, leading, run, spans) {
	const last = lastValue(name, leading, run);
	if (last === undefined) return false;
	const { known, text } = literal(last, spans);
	return !known || text !== "";
}

/**
 * @param {string} name
 * @param {string[]} leading
 * @param {RunEnv} run
 * @returns {string | undefined}
 */
function lastValue(name, leading, run) {
	const [afterLast] = envReadings(name, leading, run);
	return afterLast.words
		.findLast((w) => w.startsWith(`${name}=`))
		?.slice(name.length + 1);
}

/** @typedef {{ words: string[], cleared: boolean }} EnvReading */

/**
 * workflow-core#7525
 * @param {string} name
 * @param {string[]} leading
 * @param {RunEnv} run
 * @returns {[afterLast: EnvReading] | [afterLast: EnvReading, afterSure: EnvReading]}
 */
function envReadings(name, leading, run) {
	const { wrapperWords, envClears } = nestRun(NO_RUN_ENV, leading, run);
	const clears = envClears.filter((c) => clearsName(c, name));
	/** @param {EnvClear[]} cs */
	const lastAt = (cs) => Math.max(-1, ...cs.map((c) => c.at));
	/** @param {number} at @returns {EnvReading} */
	const readFrom = (at) =>
		at < 0
			? { words: wrapperWords, cleared: false }
			: { words: wrapperWords.slice(at), cleared: true };
	const last = lastAt(clears);
	const sure = lastAt(clears.filter((c) => !c.possible));
	return last === sure ? [readFrom(sure)] : [readFrom(last), readFrom(sure)];
}

/**
 * @param {string[]} ws
 * @param {string[]} spans
 * @param {(option: string, next: string | undefined) => void} [onOption]
 */
function stepGitOptions(ws, spans, onOption) {
	/** @param {string | undefined} raw @returns {string | null} */
	const optionAt = (raw) => {
		if (raw === undefined) return null;
		const { known, text } = literal(raw, spans);
		if (known) return text.startsWith("-") ? text : null;
		return raw.startsWith("-") ? raw : null;
	};
	let i = 1;
	for (let w = optionAt(ws[i]); w !== null; w = optionAt(ws[i])) {
		onOption?.(w, ws[i + 1]);
		i += GIT_VALUED.has(w) ? 2 : 1;
	}
	return i;
}

/**
 * @param {string[]} ws
 * @param {string[]} spans
 * @returns {{ sub: string, args: string[] } | null}
 */
function gitRunWords(ws, spans) {
	const [cmd] = ws;
	if (cmd === undefined || afterSlash(literal(cmd, spans).text) !== "git")
		return null;
	const i = stepGitOptions(ws, spans);
	const sub = ws[i];
	if (sub === undefined) return null;
	return { sub: literal(sub, spans).text, args: ws.slice(i + 1) };
}

/** @param {string[]} ws @param {string[]} spans @returns {GhCall | null} */
function dispatchingGhCall(ws, spans) {
	const gh = ghCall(ws, spans);
	return gh && !ws.slice(1).some((w) => isHelpWord(w, spans)) ? gh : null;
}

const WORD_BREAK = "\0";

const SPACE = " \t\n\v\f\r";

const WORD_START_AFTER = `${SPACE};&|()`;

/**
 * @template {string} T
 * @param {readonly T[]} table @param {string} text @param {number} at
 */
const operatorAt = (table, text, at) =>
	table.find((op) => text.startsWith(op, at));

/** @param {string} text @param {number} [at] */
const redirectOperatorAt = (text, at = 0) =>
	operatorAt(REDIRECT_OPERATORS, text, at);

/** @param {string} text @returns {number} */
function redirectStartIn(text) {
	for (let at = 0; at < text.length; at++) {
		if (text[at] === "\\") at++;
		else if (redirectOperatorAt(text, at)) return at;
	}
	return -1;
}

const PARALLEL_NAMES = new Set(["parallel", "sem"]);

const GH_COMMANDS = new Set(
	"alias api attestation auth browse cache co codespace completion config extension gist gpg-key issue label org pr project release repo ruleset run search secret ssh-key status variable workflow".split(
		" ",
	),
);

const PRESUMED_GROUPS = ["issue", "pr", "api"];

/**
 * workflow-core#5981, workflow-core#6006
 * @param {string[]} ws
 * @param {string[]} spans
 * @param {(word: string) => string | null} settle
 * @returns {GhCall[]}
 */
function possibleGhCalls(ws, spans, settle) {
	const at = unreadWordAt(ws, spans);
	if (at === null) return [];
	if ("call" in at) return [at.call];
	const { before, word, rest, presumed } = at;
	const head = before.length > 0 ? before : ["gh"];
	const settled = settle(word);
	const fields = settled === null ? null : expandFields(settled);
	if (fields) return callsAfter([[...before, ...fields]], rest, spans);
	const guessed = guessedHeads(word, literal(word, spans).text);
	const read = callsAfter(
		[head, ...guessed.map((h) => [...before, ...h])],
		rest,
		spans,
	);
	const plain = dispatchingGhCall([...head, ...rest], spans);
	const group = plain?.args[0];
	if (!plain || (group && GH_COMMANDS.has(literal(group, spans).text)))
		return read;
	return [...read, ...presumedCalls(head, rest, spans, presumed)];
}

/**
 * @param {string[]} ws
 * @param {string[]} spans
 * @returns {{ call: GhCall } | UnreadWord | null}
 */
function unreadWordAt(ws, spans) {
	const gh = dispatchingGhCall(ws, spans);
	if (gh) {
		const [word, ...rest] = gh.args;
		if (word === undefined || literal(word, spans).known) return { call: gh };
		const before = ws.slice(0, ws.length - gh.args.length);
		return { before, word, rest, presumed: "after-gh" };
	}
	const [word, ...rest] = ws;
	if (word === undefined || literal(word, spans).known) return null;
	return { before: [], word, rest, presumed: "write" };
}

/**
 * @typedef {object} UnreadWord
 * @property {string[]} before
 * @property {string} word
 * @property {string[]} rest
 * @property {"write" | "after-gh"} presumed
 */

/**
 * @param {string[][]} heads
 * @param {string[]} rest
 * @param {string[]} spans
 * @returns {GhCall[]}
 */
function callsAfter(heads, rest, spans) {
	const kept = new Map();
	for (const head of heads) {
		const words = head.filter((p) => p !== "");
		kept.set(words.join(WORD_BREAK), words);
	}
	return [...kept.values()].flatMap(
		(head) => dispatchingGhCall([...head, ...rest], spans) ?? [],
	);
}

/**
 * @param {string[]} head
 * @param {string[]} rest
 * @param {string[]} spans
 * @param {UnreadWord["presumed"]} presumed
 * @returns {GhCall[]}
 */
function presumedCalls(head, rest, spans, presumed) {
	return PRESUMED_GROUPS.flatMap((group) => {
		const call = dispatchingGhCall([...head, group, ...rest], spans);
		if (call === null) return [];
		/** @type {GhCall[]} */
		const calls = [
			{ ...call, presumed: "group" },
			{ ...call, presumed },
		];
		return calls;
	});
}

/** @param {string | null} settled */
const oneField = (settled) =>
	settled === null || settled.includes(WORD_BREAK) ? null : settled;

/** @param {string | null} settled */
const settledText = (settled) => settled?.replaceAll(WORD_BREAK, " ") ?? null;

/** @param {string} settled @returns {string[] | null} */
function expandFields(settled) {
	/** @type {string[]} */
	const out = [];
	for (const field of settled.split(WORD_BREAK)) {
		const words = braceWords(field);
		if (words === null) return null;
		out.push(...words);
	}
	return out;
}

/** @param {string} raw @param {string} text @returns {string[][]} */
function guessedHeads(raw, text) {
	return [raw, text].flatMap((t) => {
		const read = expansionReadings(t, WORD_BREAK);
		return [[read.empty], read.broken.split(WORD_BREAK), [read.fallback]];
	});
}

// guess, workflow-core#6006: a gh call spells a few words; 64 bounds a runaway product
const BRACE_WORDS_CAP = 64;

/**
 * workflow-core#5981, workflow-core#6006
 * @param {string} text
 * @returns {string[] | null}
 */
function braceWords(text) {
	for (let open = text.indexOf("{"); open >= 0; ) {
		const brace = braceList(text, open);
		if (brace === "sequence") return null;
		if (brace === null) {
			open = text.indexOf("{", open + 1);
			continue;
		}
		const tails = braceWords(text.slice(brace.close + 1));
		const alts = brace.alts.map(braceWords);
		if (tails === null || alts.some((a) => a === null)) return null;
		const words = /** @type {string[][]} */ (alts)
			.flat()
			.flatMap((alt) => tails.map((t) => text.slice(0, open) + alt + t));
		return words.length > BRACE_WORDS_CAP ? null : words;
	}
	return [text];
}

/**
 * @param {string} text
 * @param {number} open
 * @returns {{ close: number, alts: string[] } | "sequence" | null}
 */
function braceList(text, open) {
	/** @type {string[]} */
	const alts = [];
	let depth = 0;
	let from = open + 1;
	for (let i = from; i < text.length; i++) {
		const c = text.charAt(i);
		if (c === "{") depth++;
		else if (c === "," && depth === 0) {
			alts.push(text.slice(from, i));
			from = i + 1;
		} else if (c === "}" && depth-- === 0)
			return classifyBrace(i, [...alts, text.slice(from, i)]);
	}
	return null;
}

/** @param {number} close @param {string[]} alts */
const classifyBrace = (close, alts) => {
	if (alts.length > 1) return { close, alts };
	const body = alts[0] ?? "";
	return body.includes("..") && !/[{}]/.test(body) ? "sequence" : null;
};

/** @param {string} w @param {string[]} spans */
const isHelpWord = (w, spans) => {
	const text = literal(w, spans).text;
	return text === "--help" || text === "-h";
};

/** @param {string[]} ws @param {string[]} spans @returns {GhCall | null} */
function ghCall(ws, spans) {
	const [cmd, ...args] = ws;
	if (cmd === undefined || !isGhCommand(literal(cmd, spans).text)) return null;
	const gh = stepGhFlags(args, spans);
	const own = args.slice(0, gh ? args.length - gh.args.length : 0);
	const help = own.some(
		(w, i) => isHelpWord(w, spans) && !isRepoFlag(own[i - 1], spans),
	);
	return help ? null : gh;
}

/** @param {string | undefined} w @param {string[]} spans */
const isRepoFlag = (w, spans) => {
	const text = w === undefined ? "" : literal(w, spans).text;
	return text === "-R" || text === "--repo";
};

/** @typedef {WordRead} GhRepo */

/**
 * @typedef {{ args: string[], repo: GhRepo | null, presumed?: "group" | "write" | "after-gh" }} GhCall
 */

/**
 * @param {string[]} words
 * @param {string[]} spans
 * @param {GhRepo | null} [repo]
 * @returns {GhCall | null}
 */
function stepGhFlags(words, spans, repo = null) {
	let args = words;
	let r = repo;
	for (let raw = args[0]; raw !== undefined; raw = args[0]) {
		const f = literal(raw, spans);
		if (!f.text.startsWith("-")) break;
		let step = 1;
		if (f.text === "-R" || f.text === "--repo") {
			const value = args[1];
			if (value === undefined) return null;
			r = valueAfter(literal(value, spans), "");
			step = 2;
		} else if (f.text.startsWith("--repo=")) r = valueAfter(f, "--repo=");
		else if (f.text.startsWith("-R")) r = valueAfter(f, "-R");
		args = args.slice(step);
	}
	return { args, repo: r };
}

/** @param {GhRepo} read @param {string} prefix @returns {GhRepo | null} */
function valueAfter({ text, known }, prefix) {
	const value = text.slice(prefix.length);
	return known && value === "" ? null : { text: value, known };
}

const NODE_VALUE_FLAGS = [
	"-r",
	"--require",
	"--import",
	"--loader",
	"--experimental-loader",
];

/**
 * @param {string[]} ws
 * @param {string[]} spans
 * @param {string} script
 * @returns {string[] | null}
 */
function nodeScriptArgs(ws, spans, script) {
	const [cmd] = ws;
	if (cmd === undefined) return null;
	const head = afterSlash(literal(cmd, spans).text);
	if (head !== "node" && head !== "nodejs") return null;
	let i = 1;
	for (let w = ws[i]; w?.startsWith("-"); w = ws[i]) {
		const step = NODE_VALUE_FLAGS.includes(w) ? 2 : 1;
		if (i + step > ws.length) return null;
		i += step;
	}
	const word = ws[i];
	if (word === undefined) return null;
	return afterSlash(literal(word, spans).text) === script
		? ws.slice(i + 1)
		: null;
}

/**
 * @param {string[]} args
 * @param {string[]} spans
 * @returns {CommitPathsCall | null}
 */
function commitPathsParse(args, spans) {
	/** @type {CommitPathsCall} */
	const out = {
		paths: [],
		patch: "",
		messageFlag: "",
		message: "",
		tree: false,
	};
	for (let i = 0, arg = args[0]; arg !== undefined; arg = args[++i]) {
		const opt = literal(arg, spans).text;
		if (opt === "--") return { ...out, paths: args.slice(i + 1) };
		if (opt === "--tree") out.tree = true;
		else if (takeCommitValue(out, opt, args[i + 1])) i++;
		else return null;
	}
	return out;
}

/**
 * @typedef {object} CommitPathsCall
 * @property {string[]} paths
 * @property {string} patch
 * @property {string} messageFlag
 * @property {string} message
 * @property {boolean} tree
 */

/**
 * @param {CommitPathsCall} out
 * @param {string} opt
 * @param {string | undefined} value
 */
function takeCommitValue(out, opt, value) {
	if (value === undefined || !["-m", "-F", "--patch"].includes(opt))
		return false;
	if (opt === "--patch") {
		if (out.patch) return false;
		out.patch = value;
		return true;
	}
	if (out.messageFlag) return false;
	out.messageFlag = opt;
	out.message = value;
	return true;
}

const FIND_EXPRESSION_OPENERS = ["(", "\\(", "!", "\\!", ","];

/** @param {string[]} words @param {string[]} spans @returns {string[]} */
const findStarts = (words, spans) =>
	words.slice(...findStartRange(words, spans));

/**
 * @param {string[]} words
 * @param {string[]} spans
 * @returns {[number, number]}
 */
function findStartRange(words, spans) {
	const texts = decodedWords(words, spans);
	const from = skipFindOptions(texts);
	const end = texts.findIndex(
		(w, i) =>
			i >= from && (w.startsWith("-") || FIND_EXPRESSION_OPENERS.includes(w)),
	);
	return [from, end === -1 ? words.length : end];
}

/** @param {string[]} texts */
function skipFindOptions(texts) {
	let i = 0;
	for (let w = texts[0]; w !== undefined; w = texts[++i]) {
		if (w === "-D") {
			if (i + 1 >= texts.length) return texts.length;
			i++;
		} else if (w === "--") return i + 1;
		else if (!["-H", "-L", "-P"].includes(w) && !w.startsWith("-O")) break;
	}
	return i;
}

/** @typedef {"opt" | "flag" | "dangling" | "arg"} FlagKind */
/** @typedef {{ name: string, value: string, joined: boolean }} FlagWord */

// workflow-core#4008
/**
 * @param {string} spec
 * @param {string[]} words
 * @param {(kind: FlagKind, word: FlagWord) => boolean | undefined | void} fn
 * @param {(flag: string) => string} [gitLong]
 */
function scanFlags(spec, words, fn, gitLong) {
	/** @type {ScanCtx} */
	const ctx = {
		has: specHas(spec),
		expandLong: gitLong ?? ((flag) => flag),
		endsAtEndOfOptions: gitLong !== undefined,
		emit: (kind, name, value, joined = false) => {
			if (fn(kind, { name, value, joined }) === false) ctx.stopped = true;
		},
		ended: false,
		stopped: false,
	};
	for (let i = 0, w = words[0]; w !== undefined && !ctx.stopped; w = words[++i])
		i += scanWord(w, words[i + 1], ctx);
	return !ctx.stopped;
}

/**
 * @param {string} spec
 * @returns {(flag: string) => boolean}
 */
const specHas = (spec) => (flag) => ` ${spec} `.includes(` ${flag} `);

/**
 * @typedef {object} ScanCtx
 * @property {(flag: string) => boolean} has
 * @property {(flag: string) => string} expandLong
 * @property {boolean} endsAtEndOfOptions
 * @property {(kind: FlagKind, name: string, value: string, joined?: boolean) => void} emit
 * @property {boolean} ended
 * @property {boolean} stopped
 */

/**
 * @param {string} tok
 * @param {string | undefined} next
 * @param {ScanCtx} ctx
 * @returns {number}
 */
function scanWord(tok, next, ctx) {
	const { emit } = ctx;
	if (ctx.ended || !tok.startsWith("-")) emit("arg", "", tok);
	else if (tok === "-") emit("flag", "-", "");
	else if (
		tok === "--" ||
		(tok === "--end-of-options" && ctx.endsAtEndOfOptions)
	) {
		ctx.ended = true;
		emit("flag", tok, "");
	} else if (tok.startsWith("--")) return scanLong(tok, next, ctx);
	else return scanShortRun(tok.slice(1), next, ctx);
	return 0;
}

/**
 * @param {string} tok
 * @param {string | undefined} next
 * @param {ScanCtx} ctx
 * @returns {number}
 */
function scanLong(tok, next, { has, expandLong, emit }) {
	const eq = tok.indexOf("=");
	const name = expandLong(eq >= 0 ? tok.slice(0, eq) : tok);
	if (eq >= 0) emit("opt", name, tok.slice(eq + 1), true);
	else if (!has(name)) emit("flag", name, "");
	else if (next === undefined) emit("dangling", name, "");
	else {
		emit("opt", name, next);
		return 1;
	}
	return 0;
}

/**
 * @param {string} run
 * @param {string | undefined} next
 * @param {ScanCtx} ctx
 * @returns {number}
 */
function scanShortRun(run, next, ctx) {
	for (let j = 0; j < run.length && !ctx.stopped; j++) {
		const name = `-${run.charAt(j)}`;
		if (ctx.has(`${name}?`) || ctx.has(name))
			return scanValueLetter(name, run.slice(j + 1), next, ctx);
		ctx.emit("flag", name, "");
	}
	return 0;
}

/**
 * @param {string} name
 * @param {string} val
 * @param {string | undefined} next
 * @param {ScanCtx} ctx
 * @returns {number}
 */
function scanValueLetter(name, val, next, { has, emit }) {
	if (has(`${name}?`)) {
		if (val) emit("opt", name, val, true);
		else emit("flag", name, "");
	} else if (val) emit("opt", name, val.replace(/^=/, ""), true);
	else if (next === undefined) emit("dangling", name, "");
	else {
		emit("opt", name, next);
		return 1;
	}
	return 0;
}

// workflow-core#302
/** @param {string} sub */
function gitValueFlags(sub) {
	switch (sub) {
		case "merge":
			return "-s -X -m -F -S? --strategy --strategy-option --message --file --cleanup --into-name";
		case "rebase":
			return "-s -X -x -C -S? -r? --strategy --strategy-option --onto --exec --whitespace --empty";
		case "commit":
			return "-m -c -C -F -t --message --author --date --file --template --reedit-message --reuse-message --fixup --squash --cleanup --trailer --pathspec-from-file";
		default:
			return "";
	}
}

module.exports = {
	EXPANSION_PAIRS,
	SPACE,
	WORD_START_AFTER,
	redirectOperatorAt,
	redirectStartIn,
	operatorAt,
	gitRunWords,
	PARALLEL_NAMES,
	WRAPPERS,
	afterSlash,
	scanWrapperFlag,
	splitEnvString,
	isAssignment,
	QUOTED,
	SENTINEL_BYTE,
	buildSpanWord,
	SCOPE_MARK,
	OP_MARK,
	MARK_BYTES,
	CHILD_SHELL_MARK,
	holdRedirectOps,
	releaseRedirectOps,
	absolute,
	hasExpansion,
	isBareSpan,
	BARE_BODY,
	backtickEscapes,
	DOUBLE_ESCAPES,
	parseEscapeRuns,
	unescapeAmong,
	isProcessSubstitution,
	isExtglobGroup,
	EXTGLOB_SIGILS,
	isEscapeSpan,
	heldSpan,
	restoreSpans,
	expansionOpenLength,
	parseArithmeticCommand,
	isGlobPattern,
	literalGlob,
	tildeLiteral,
	parseGlobChars,
	hasGlob,
	unescapeGlob,
	scanSentinels,
	beforeFirst,
	decodeDollarQuote,
	literal,
	decodedWords,
	hasBraceExpansion,
	fansOut,
	isVanishable,
	UNKNOWN_IN_SCRIPT,
	literalPlaces,
	runText,
	carriesVar,
	bareOrSpanWord,
	clearsName,
	nestRun,
	NO_RUN_ENV,
	commandName,
	typedWord,
	programSource,
	interpreterProgram,
	STDIN_PATHS,
	shellScriptAt,
	shellStringAt,
	isShellStringAwaited,
	isLastpipeMaybeFlagged,
	allexportFlagged,
	keywordFlagged,
	UNREAD_EXPANSION,
	SHELLS,
	stepGitOptions,
	ghCall,
	dispatchingGhCall,
	possibleGhCalls,
	oneField,
	settledText,
	WORD_BREAK,
	stepGhFlags,
	valueAfter,
	commitPathsParse,
	nodeScriptArgs,
	findStartRange,
	findStarts,
	scanFlags,
	gitValueFlags,
	envReadings,
	lastValue,
};
