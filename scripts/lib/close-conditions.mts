import { parseCitations } from "./cited-issues.js";
import { gitOutcome, SHA_SHAPE } from "./git.js";
import { lastEntry } from "./list-entry.mts";
import {
	fenceRun,
	isFenceClose,
	linesOutsideFences,
} from "./markdown-fence.mts";
import { buildLineRe } from "./marker-line.js";
import { judge, readCanonicalRef } from "./outstanding-line.js";
import { escapeRe, requiredGroup } from "./regex-group.mts";
import { CITED_ID_SOURCE } from "./rulings-paths.mts";

const WORDS_HEADING = /^##[ \t]+\S.*?['’]s words\b.*$/i;
const ANY_HEADING = /^#{1,6}[ \t]+\S/;
const MARKER = buildLineRe("Conditions", "(.*)$", "");
const ITEM = /^[ \t]{0,3}[-*+][ \t](.*)$/;
const CONTINUATION = /^[ \t]{2,}\S/;
const QUOTED = /^(?:"(.+?)"|“(.+?)”)(?=[ \t]+[—–]|[ \t]*$)/;
const NO_CONDITION_TAIL = String.raw`[ \t]*[—–][ \t]*no condition(?:[ \t]*[—–(,:].*|\.)?$`;
const NO_CONDITION = new RegExp(`^${NO_CONDITION_TAIL}`, "i");
const GREEDY_QUOTED_NO_CONDITION = new RegExp(
	`^(?:"(.+)"|“(.+)”)(?=${NO_CONDITION_TAIL})`,
	"i",
);
const UNMET = /^[ \t]*[—–][ \t]*unmet[ \t]*[—–][ \t]+\S/i;
const COMMIT = new RegExp(
	`(?<![\\w-])(${SHA_SHAPE})(?![\\w-])[\\s\`,]+(?:at[ \\t]+\`?)?([^\\s\`:,]+):(\\d+)\\b`,
	"gi",
);
const SHA = new RegExp(
	`(?<![\\w-])(?=[0-9a-f]*\\d)(?=[0-9a-f]*[a-f])${SHA_SHAPE}(?![\\w-])`,
	"i",
);
const PATH_LINE = /(?<![^\s`,])[^\s`:,]+\.[\w-]+:\d+\b/;
const CODE_SPAN = /`([^`\n]+)`/g;
const BARE_PATH = /^[^\s`:,]+\.[\w-]+$/;
const ELLIPSIS = /…|\.{3}/;
const RULING_ID = new RegExp(CITED_ID_SOURCE, "g");
const SPOKEN = /[\p{L}\p{N}]/u;
const SENTENCE_END = /[.!?…]["')\]]*$/;
const ABBREVIATION =
	/(?:(?:^|[.(])\p{L}|(?:^|\()(?:etc|vs|mr|mrs|ms|dr|approx|cf))\.$/u;
const SENTENCE_START = /^["'“‘([*_]*\p{Lu}/u;
const BARE_WORDS = /[\p{L}\p{N}]+/gu;
const HUNK = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm;
// measured: 606 stretches in 219 of 255 past closes at 3, workflow-core#8523
const MIN_QUOTE_WORDS = 3;
// guess, workflow-core#8660: the floor for a quote or stretch that is a whole sentence
const MIN_SENTENCE_WORDS = 2;

type TouchRead = { ok: true; touched: boolean } | { ok: false; why: string };
type ReadTouch = (sha: string, file: string, line: number) => TouchRead;
type Span = [start: number, end: number];

interface Readers {
	readTouch: ReadTouch;
	tracker: string;
	readRulingIds: () => string[];
}

interface Close extends Readers {
	n: number;
	quote: string[];
	comment: string;
}

interface Item {
	raw: string;
	words: string | null;
	pieces: string[];
	rest: string;
	fenced: boolean;
}

const normalise = (text: string): string =>
	text
		.replace(/[’‘]/g, "'")
		.replace(/[“”]/g, '"')
		.replace(/[*_]/g, "")
		.replace(/\s+/g, " ")
		.trim()
		.toLowerCase();

const countWords = (text: string): number =>
	text.split(" ").filter(Boolean).length;

function parseParagraphs(
	lines: string[],
	keep: (line: string) => boolean,
	strip: (line: string) => string,
): string[] {
	const found: string[] = [];
	let open: string[] = [];
	const flush = () => {
		const text = open.join(" ").trim();
		if (text) found.push(text);
		open = [];
	};
	for (const line of lines) {
		const text = keep(line) ? strip(line) : "";
		if (text.trim()) open.push(text);
		else flush();
	}
	flush();
	return found;
}

function parseQuote(body: string): string[] | null {
	const lines = body.split("\n");
	const outside = [...linesOutsideFences(lines)];
	const start = outside.find(([, l]) => WORDS_HEADING.test(l))?.[0];
	if (start === undefined) return null;
	const end = outside.find(([i, l]) => i > start && ANY_HEADING.test(l))?.[0];
	const section = lines.slice(start + 1, end);
	const quoted = parseParagraphs(
		section,
		(l) => /^[ \t]{0,3}>/.test(l),
		(l) => l.replace(/^[ \t]{0,3}>[ \t]?/, ""),
	);
	return quoted.length > 0
		? quoted
		: parseParagraphs(
				section,
				() => true,
				(l) => l,
			);
}

function findMarker(lines: string[]): number {
	for (const [i, line] of linesOutsideFences(lines))
		if (MARKER.test(line)) return i;
	return -1;
}

interface Draft {
	text: string;
	fenced: boolean;
}

function buildItem({ text, fenced }: Draft): Item {
	const q = GREEDY_QUOTED_NO_CONDITION.exec(text) ?? QUOTED.exec(text);
	const words = q ? (q[1] ?? q[2] ?? null) : null;
	return {
		raw: text,
		words,
		pieces:
			words === null
				? []
				: words.split(ELLIPSIS).map(normalise).filter(Boolean),
		rest: q ? text.slice(q[0].length) : text,
		fenced,
	};
}

function appendContinuation(last: Draft | undefined, line: string): boolean {
	if (CONTINUATION.test(line) && last) {
		last.text = `${last.text} ${line.trim()}`;
		return true;
	}
	return line.trim() === "";
}

function readFenceLine(fence: string, line: string, last?: Draft): string {
	if (isFenceClose(fence, line)) return "";
	if (line.trim() && last) last.fenced = true;
	return fence;
}

function collectDrafts(lines: string[]): Draft[] {
	const drafts: Draft[] = [];
	let fence = "";
	for (const line of lines) {
		const last = drafts.at(-1);
		if (fence) {
			fence = readFenceLine(fence, line, last);
			continue;
		}
		const item = ITEM.exec(line)?.[1];
		const open = fenceRun(line);
		if (item !== undefined) {
			drafts.push({ text: item.trim(), fenced: false });
			fence = open ?? "";
		} else if (open && last) fence = open;
		else if (!appendContinuation(last, line)) break;
	}
	return drafts;
}

function parseItems(comment: string): Item[] | null {
	const lines = comment.split("\n");
	const at = findMarker(lines);
	return at < 0 ? null : collectDrafts(lines.slice(at + 1)).map(buildItem);
}

function findPieces(pieces: string[], hay: string, from: number): Span[] {
	const spans: Span[] = [];
	let at = from;
	for (const piece of pieces) {
		const re = new RegExp(
			`(?<![\\p{L}\\p{N}])${escapeRe(piece)}(?![\\p{L}\\p{N}])`,
			"gu",
		);
		re.lastIndex = at;
		const m = re.exec(hay);
		if (!m) return [];
		at = m.index + piece.length;
		spans.push([m.index, at]);
	}
	return spans;
}

const splitWords = (paragraph: string): string[] =>
	paragraph.split(/\s+/).filter((w) => normalise(w) !== "");

const countSpoken = (words: string[]): number =>
	words.filter((w) => SPOKEN.test(w)).length;

function findSentences(words: string[]): Span[] {
	const sentences: Span[] = [];
	let from = 0;
	for (const [i, word] of words.entries()) {
		const end = normalise(word);
		const next = words[i + 1];
		if (
			next !== undefined &&
			(!SENTENCE_END.test(end) ||
				ABBREVIATION.test(end) ||
				!SENTENCE_START.test(next))
		)
			continue;
		sentences.push([from, i + 1]);
		from = i + 1;
	}
	return sentences.filter(
		([a, b]) => countSpoken(words.slice(a, b)) >= MIN_SENTENCE_WORDS,
	);
}

const bareWords = (text: string): string =>
	normalise(text).match(BARE_WORDS)?.join(" ") ?? "";

function isWholeSentence(pieces: string[], paragraph: string): boolean {
	const [only, ...more] = pieces;
	if (only === undefined || more.length > 0) return false;
	const words = splitWords(paragraph);
	return findSentences(words).some(
		([a, b]) => bareWords(words.slice(a, b).join(" ")) === bareWords(only),
	);
}

function quotedSpans(item: Item, paragraph: string): Span[] {
	const hay = normalise(paragraph);
	const words = item.pieces.reduce((sum, p) => sum + countWords(p), 0);
	if (
		words === 0 ||
		(words < Math.min(MIN_QUOTE_WORDS, countWords(hay)) &&
			!isWholeSentence(item.pieces, paragraph))
	)
		return [];
	const spans: Span[] = [];
	let found = findPieces(item.pieces, hay, 0);
	while (found.length > 0) {
		spans.push(...found);
		found = findPieces(item.pieces, hay, lastEntry(found, "span")[1]);
	}
	return spans;
}

const isQuotedIn = (item: Item, paragraph: string): boolean =>
	quotedSpans(item, paragraph).length > 0;

function findUncovered(paragraph: string, items: Item[]): string[] {
	const words = splitWords(paragraph);
	const spans = items.flatMap((i) => quotedSpans(i, paragraph));
	const runs: Span[] = [];
	let open: Span | null = null;
	let start = 0;
	for (const [i, word] of words.entries()) {
		const end = start + normalise(word).length;
		const at = start;
		if (spans.some(([from, to]) => from < end && to > at)) open = null;
		else if (open) open[1] = i + 1;
		else {
			open = [i, i + 1];
			runs.push(open);
		}
		start = end + 1;
	}
	const least = Math.max(1, Math.min(MIN_QUOTE_WORDS, countSpoken(words)));
	const sentences = findSentences(words);
	const join = ([from, to]: Span) => words.slice(from, to).join(" ");
	return runs.flatMap(([from, to]) =>
		countSpoken(words.slice(from, to)) >= least
			? [join([from, to])]
			: sentences.filter(([a, b]) => a >= from && b <= to).map(join),
	);
}

const outsideSpans = (text: string): string => text.replace(CODE_SPAN, " ");

const spanTexts = (text: string): string[] =>
	[...text.matchAll(CODE_SPAN)].map((m) =>
		requiredGroup(m, 1, CODE_SPAN).trim(),
	);

const hasOutputSpan = (text: string): boolean =>
	spanTexts(text).some((span) => span !== "" && !BARE_PATH.test(span));

const hasSpanMatching = (text: string, re: RegExp): boolean =>
	spanTexts(text).some((span) => re.exec(span)?.[0] === span);

const hasShape = (text: string, re: RegExp): boolean =>
	re.test(outsideSpans(text)) || hasSpanMatching(text, re);

function commitFault(commit: RegExpExecArray, readTouch: ReadTouch): string {
	const sha = requiredGroup(commit, 1, COMMIT);
	const file = requiredGroup(commit, 2, COMMIT);
	const line = requiredGroup(commit, 3, COMMIT);
	const t = readTouch(sha, file, Number(line));
	if (!t.ok) return `commit ${sha} could not be read here (${t.why})`;
	return t.touched
		? ""
		: `commit ${sha}'s diff does not add or change ${file}:${line}`;
}

function evidenceFault(item: Item, close: Close): string {
	const { rest } = item;
	const { readTouch } = close;
	if (NO_CONDITION.test(rest)) return "";
	if (UNMET.test(rest))
		return isCarried(rest, close)
			? ""
			: "is unmet, and names neither an issue on the **Outstanding:** line that carries it nor the R<ticket>-<k> of a ruling in the register that dropped it; an ask a closed ticket met takes that ticket's commit or a check's output instead";
	const commits = [...rest.matchAll(COMMIT)];
	if (commits.length > 0)
		return commits
			.map((c) => commitFault(c, readTouch))
			.filter(Boolean)
			.join("; ");
	if (hasShape(rest, SHA))
		return "it names a commit with no `<path>:<line>` after it";
	if (hasShape(rest, PATH_LINE))
		return "it names a path:line with no commit sha before it";
	if (item.fenced || hasOutputSpan(rest)) return "";
	return "it gives no evidence (a file name alone is not output)";
}

export function buildGitTouchReader(root: string): ReadTouch {
	return (sha, file, line) => {
		const r = gitOutcome(
			[
				"show",
				"--format=",
				"--no-color",
				"--unified=0",
				"--diff-merges=first-parent",
				sha,
				"--",
				file,
			],
			[],
			root,
		);
		if (!r.ok) return { ok: false, why: r.why };
		for (const m of r.out.matchAll(HUNK)) {
			const first = Number(requiredGroup(m, 1, HUNK));
			const count = m[2] === undefined ? 1 : Number(m[2]);
			const touched =
				count === 0
					? line === first + 1
					: line >= first && line < first + count;
			if (touched) return { ok: true, touched: true };
		}
		return { ok: true, touched: false };
	};
}

function isCarried(
	why: string,
	{ comment, tracker, readRulingIds }: Close,
): boolean {
	const { items } = judge(comment, {
		grammar: "outstanding",
		tracker,
		shapeOnly: true,
	});
	const refs = parseCitations(why).map((c) =>
		readCanonicalRef(`${c.qualifier ?? ""}#${c.n}`, tracker),
	);
	if (items.some((item) => refs.includes(item.ref))) return true;
	const cited: string[] = why.match(RULING_ID) ?? [];
	return cited.length > 0 && readRulingIds().some((id) => cited.includes(id));
}

const FORMS = `Write it under the comment as:\n**Conditions:**\n- "<the founder's words this line answers>" — <sha> <path>:<line>\n- "<words>" — \`<a check's printed output>\`\n- "<words>" — unmet — <why, naming the open #N on the **Outstanding:** line that carries it, or the R<ticket>-<k> of the founder's ruling that dropped it>\n- "<words>" — no condition\nOne line per condition, quoting at least ${MIN_QUOTE_WORDS} of his words or a whole sentence; quote a part of a paragraph, "…" marking a gap, where one paragraph holds several. Every run of ${MIN_QUOTE_WORDS} or more of his words, and every whole sentence of ${MIN_SENTENCE_WORDS}, needs a line, a gap's included. "no condition" is for a reason, a complaint or an aside that asks for nothing; an ask put off, or left to an open ticket, is unmet; one a closed ticket met takes that ticket's commit or a check's output.`;

function itemFault(item: Item, close: Close): string {
	const { n, quote } = close;
	if (item.words === null)
		return `  - ${item.raw}\n    opens with none of the founder's words in double quotes followed by —`;
	if (!quote.some((p) => isQuotedIn(item, p)))
		return `  - "${item.words}"\n    is not in #${n}'s founder's-words section, or quotes too few of its words`;
	const fault = evidenceFault(item, close);
	return fault ? `  - "${item.words}"\n    ${fault}` : "";
}

export function conditionsRefusal(
	n: number,
	body: string,
	comment: string,
	readers: Readers,
): string {
	const quote = parseQuote(body);
	if (quote === null || quote.length === 0) return "";
	const items = parseItems(comment);
	if (items === null || items.length === 0)
		return `#${n} quotes the founder's words, and the comment has no **Conditions:** block giving each condition in them its evidence.\n${FORMS}`;
	const close = { n, quote, comment, ...readers };
	const faults = items.map((item) => itemFault(item, close)).filter(Boolean);
	for (const p of quote)
		for (const words of findUncovered(p, items))
			faults.push(`  - "${words}"\n    has no line`);
	if (faults.length === 0) return "";
	return `#${n}'s **Conditions:** block does not pass:\n${faults.join("\n")}\n${FORMS}`;
}
