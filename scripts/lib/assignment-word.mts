const NAME_CHAR_CLASS = "[A-Za-z0-9_]";

export const NAME = `[A-Za-z_]${NAME_CHAR_CLASS}*`;

export const NAME_CHAR = new RegExp(NAME_CHAR_CLASS);

export const NAME_PREFIX = new RegExp(`^${NAME}`);

const WHOLE_NAME = new RegExp(`^${NAME}$`);

export const isName = (text: string) => WHOLE_NAME.test(text);

const DOUBLE_QUOTE_OPENER = /\\|`|\$[({]/y;

const COMSUB_OPERATOR = /[\s;&|()<>]/;

const QUOTE_OR_EXPANSION = /[\\'"`$]/;

const CASE_BREAK = /;;&?|;&/y;

const COMMAND_PREFIX_WORDS = new Set([
	"then",
	"do",
	"else",
	"elif",
	"if",
	"while",
	"until",
	"!",
	"{",
	"time",
	"coproc",
	"function",
]);

const FUNCTION_PARENS = /\(\s*\)/y;

type CaseFrame =
	| { phase: "subject" }
	| { phase: "in" }
	| { phase: "body" }
	| { phase: "pattern"; patternStart: boolean; depth: number };
type Lead = "" | "function" | "time" | "coproc";
interface Comsub {
	kind: "comsub";
	depth: number;
	parenCounted: boolean;
	countedDepth: number;
	pendingWord: string;
	hasQuoteOrExpansion: boolean;
	cmdStart: boolean;
	lead: Lead;
	cases: CaseFrame[];
}
type OpenSpan =
	| { kind: "paired"; open: string; close: string; depth: number }
	| { kind: "brace" }
	| { kind: "dquote" }
	| Comsub;

// workflow-core#6583 workflow-core#6670
function spanClose(word: string, from: number, open: string, close: string) {
	const openSpans: OpenSpan[] = [{ kind: "paired", open, close, depth: 0 }];
	let i = from;
	for (let top = openSpans.at(-1); top; top = openSpans.at(-1)) {
		if (i >= word.length) return -1;
		if (top.kind === "dquote") i = doubleQuoteStep(word, i, openSpans);
		else if (top.kind === "comsub") i = comsubStep(word, i, top, openSpans);
		else i = spanStep(word, i, top, openSpans);
		if (i === -1) return -1;
	}
	return i;
}

function spanStep(
	word: string,
	i: number,
	top: Exclude<OpenSpan, { kind: "dquote" } | Comsub>,
	openSpans: OpenSpan[],
) {
	const c = word[i];
	if (top.kind === "brace" ? c === "}" : c === top.close && top.depth-- === 0) {
		openSpans.pop();
		return i + 1;
	}
	if (top.kind === "paired" && c === top.open) top.depth++;
	return enterQuoteOrExpansion(word, i, openSpans);
}

// workflow-core#7582
function comsubStep(
	word: string,
	i: number,
	top: Comsub,
	openSpans: OpenSpan[],
) {
	const c = word.charAt(i);
	if (isClosedEarly(top) && closesSubscriptAt(c, openSpans)) return i + 1;
	if (c === "#" && top.pendingWord === "" && !top.hasQuoteOrExpansion) {
		const end = word.indexOf("\n", i);
		return end === -1 ? word.length : end;
	}
	if (!COMSUB_OPERATOR.test(c)) {
		if (!QUOTE_OR_EXPANSION.test(c)) {
			top.pendingWord += c;
			return i + 1;
		}
		top.hasQuoteOrExpansion = true;
		return enterQuoteOrExpansion(word, i, openSpans);
	}
	endComsubWord(top);
	if (c === "(") return openParen(word, i, top);
	if (c !== ")") return separatorStep(word, i, top);
	closeParen(top, openSpans);
	return i + 1;
}

const isClosedEarly = (top: Comsub) => top.parenCounted && top.countedDepth < 0;

function closesSubscriptAt(c: string, openSpans: OpenSpan[]) {
	const root = openSpans[0];
	if (root?.kind !== "paired") return false;
	if (c === root.open) root.depth++;
	if (c !== root.close || root.depth-- !== 0) return false;
	openSpans.length = 0;
	return true;
}

function closeParen(top: Comsub, openSpans: OpenSpan[]) {
	const frame = top.cases.at(-1);
	const patternEnd = frame?.phase === "pattern" && top.depth === frame.depth;
	if (top.countedDepth >= 0) top.countedDepth--;
	if (patternEnd) {
		setPhase(top, { phase: "body" });
		startCommand(top);
	} else {
		top.cmdStart = false;
		if (top.depth-- === 0) openSpans.pop();
	}
}

function openParen(word: string, i: number, top: Comsub) {
	const frame = top.cases.at(-1);
	if (frame?.phase === "pattern" && frame.patternStart) {
		frame.patternStart = false;
		return i + 1;
	}
	FUNCTION_PARENS.lastIndex = i;
	startCommand(top);
	if (FUNCTION_PARENS.test(word)) return FUNCTION_PARENS.lastIndex;
	top.depth++;
	if (top.countedDepth >= 0) top.countedDepth++;
	return i + 1;
}

function separatorStep(word: string, i: number, top: Comsub) {
	const phase = top.cases.at(-1)?.phase;
	CASE_BREAK.lastIndex = i;
	if (phase === "body" && CASE_BREAK.test(word)) {
		setPhase(top, buildPatternPhase(top));
		return CASE_BREAK.lastIndex;
	}
	if (phase !== "pattern" && /[;&|\n]/.test(word.charAt(i))) startCommand(top);
	return i + 1;
}

function startCommand(top: Comsub) {
	top.cmdStart = true;
	top.lead = "";
}

const buildPatternPhase = (
	top: Comsub,
): Extract<CaseFrame, { phase: "pattern" }> => ({
	phase: "pattern",
	patternStart: true,
	depth: top.depth,
});

function setPhase(top: Comsub, frame: CaseFrame) {
	top.cases[top.cases.length - 1] = frame;
}

function endComsubWord(top: Comsub) {
	if (top.pendingWord === "" && !top.hasQuoteOrExpansion) return;
	const bare = top.hasQuoteOrExpansion ? null : top.pendingWord;
	top.pendingWord = "";
	top.hasQuoteOrExpansion = false;
	const frame = top.cases.at(-1);
	if (frame && frame.phase !== "body") caseWord(top, frame, bare);
	else commandWord(top, bare);
}

function caseWord(
	top: Comsub,
	frame: Exclude<CaseFrame, { phase: "body" }>,
	bare: string | null,
) {
	if (frame.phase === "subject") setPhase(top, { phase: "in" });
	else if (frame.phase === "in") {
		if (bare === "in") setPhase(top, buildPatternPhase(top));
	} else if (frame.patternStart && bare === "esac") endCase(top);
	else frame.patternStart = false;
}

function commandWord(top: Comsub, bare: string | null) {
	const { cmdStart, lead } = top;
	top.cmdStart = false;
	top.lead = "";
	if (!cmdStart || bare === null) return;
	if (bare === "case") top.cases.push({ phase: "subject" });
	else if (bare === "esac") top.cases.pop();
	else {
		const next = leadAfter(lead, bare);
		if (next === null) return;
		top.cmdStart = true;
		top.lead = next;
	}
}

function leadAfter(lead: Lead, bare: string): Lead | null {
	if (lead === "time" && bare === "-p") return "time";
	if (lead === "time" && bare === "--") return "";
	if (lead === "function" || lead === "coproc") return "";
	if (bare === "function" || bare === "time" || bare === "coproc") return bare;
	return COMMAND_PREFIX_WORDS.has(bare) ? "" : null;
}

function endCase(top: Comsub) {
	top.cases.pop();
	top.cmdStart = false;
}

function doubleQuoteStep(word: string, i: number, openSpans: OpenSpan[]) {
	if (word[i] === '"') {
		openSpans.pop();
		return i + 1;
	}
	DOUBLE_QUOTE_OPENER.lastIndex = i;
	return DOUBLE_QUOTE_OPENER.test(word)
		? enterQuoteOrExpansion(word, i, openSpans)
		: i + 1;
}

function enterQuoteOrExpansion(
	word: string,
	at: number,
	openSpans: OpenSpan[],
) {
	const c = word[at];
	if (c === "\\") return at + 2;
	if (c === "'") return quoteClose(word, at, false);
	if (c === "`") return quoteClose(word, at, true);
	if (word.startsWith("$'", at)) return quoteClose(word, at + 1, true);
	if (c === '"') {
		openSpans.push({ kind: "dquote" });
		return at + 1;
	}
	if (word.startsWith("$(", at))
		openSpans.push({
			kind: "comsub",
			depth: 0,
			parenCounted: openSpans.every(isRescannedAtRoot),
			countedDepth: 0,
			pendingWord: "",
			hasQuoteOrExpansion: false,
			cmdStart: true,
			lead: "",
			cases: [],
		});
	else if (word.startsWith("${", at)) openSpans.push({ kind: "brace" });
	else return at + 1;
	return at + 2;
}

const isRescannedAtRoot = (span: OpenSpan, index: number) =>
	index === 0 || (span.kind === "comsub" && isClosedEarly(span));

function quoteClose(word: string, at: number, escapes: boolean) {
	for (let i = at + 1; i < word.length; i++) {
		if (escapes && word[i] === "\\") i++;
		else if (word[i] === word[at]) return i + 1;
	}
	return -1;
}

// workflow-core#6583
export function parseAssignment(
	word: string,
): { nameEnd: number; subscriptEnd: number; valueStart: number } | null {
	const nameEnd = NAME_PREFIX.exec(word)?.[0].length ?? 0;
	const subscriptEnd =
		word[nameEnd] === "[" ? spanClose(word, nameEnd + 1, "[", "]") : nameEnd;
	if (nameEnd === 0 || subscriptEnd === -1) return null;
	const op = ["=", "+="].find((o) => word.startsWith(o, subscriptEnd));
	return op
		? { nameEnd, subscriptEnd, valueStart: subscriptEnd + op.length }
		: null;
}
