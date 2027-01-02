const { entryAt } = require("./list-entry.mts");
const {
	fenceBlocks,
	fenceOpen,
	isFenceClose,
} = require("./markdown-fence.mts");

const INLINE_SPAN = /`[^`\n]+`/g;

/** @typedef {{ kind: "inline" | "fence" | "open-fence", index: number, text: string }} CodeSpan */

/**
 * @param {string} text
 * @returns {CodeSpan[]}
 */
function codeSpans(text) {
	const lines = text.split("\n");
	const blocks = new Map(fenceBlocks(lines).map((b) => [b.start, b]));
	/** @type {CodeSpan[]} */
	const spans = [];
	/** @type {{ kind: CodeSpan["kind"], index: number, end: number, lines: string[] } | null} */
	let open = null;
	let at = 0;
	for (const [i, line] of lines.entries()) {
		const block = blocks.get(i);
		if (block)
			open = {
				kind: block.closed ? "fence" : "open-fence",
				index: at,
				end: block.end,
				lines: [],
			};
		if (open) {
			open.lines.push(line);
			if (i === open.end) {
				const { kind, index, lines: fenced } = open;
				spans.push({ kind, index, text: fenced.join("\n") });
				open = null;
			}
		} else
			for (const m of line.matchAll(INLINE_SPAN))
				spans.push({ kind: "inline", index: at + m.index, text: m[0] });
		at += line.length + 1;
	}
	return spans;
}

/**
 * @param {string} text
 * @param {(span: CodeSpan) => string} replacer
 */
function replaceCodeSpans(text, replacer) {
	let out = "";
	let kept = 0;
	for (const span of codeSpans(text)) {
		out += text.slice(kept, span.index) + replacer(span);
		kept = span.index + span.text.length;
	}
	return out + text.slice(kept);
}

const NODE_ROUTE = /\bnode\s+\S*?write-secret\.js\b/;

/** @param {string} code */
function parseCommandLines(code) {
	const spanLines = code.split("\n");
	const open = fenceOpen(entryAt(spanLines, 0, "a span's first line"));
	const body = open ? spanLines.slice(1) : [code.slice(1, -1)];
	if (open && isFenceClose(open.run, body.at(-1) ?? "")) body.pop();
	/** @type {string[]} */
	const lines = [];
	for (const line of body.map((l) => l.trim())) {
		if (line === "" || line.startsWith("#")) continue;
		const prev = lines.at(-1);
		if (prev !== undefined && /(?:&&|\\)$/.test(prev))
			lines[lines.length - 1] = `${prev.replace(/\\$/, "")} ${line}`;
		else lines.push(line);
	}
	return lines;
}

/** @param {string} code @returns {"none" | "bang" | "terminal"} */
function parseRoute(code) {
	const lines = parseCommandLines(code);
	const command = lines.map((l) => l.replace(/^!\s*/, "")).join(" && ");
	if (!NODE_ROUTE.test(command)) return "none";
	return lines.some((l) => l.startsWith("!")) ? "bang" : "terminal";
}

const PIPED_ROUTE = /\|\s*(?:node\s+)?[^\s|`]*write-secret\.js\b/;
const INDENTED_CODE = /^(?: {4}|\t)/;
const REDIRECT = /<(?![A-Za-z][^<>\n]*>)/;

/**
 * @param {string} line
 * @returns {boolean}
 */
function feedsRoute(line) {
	if (PIPED_ROUTE.test(line)) return true;
	const first = NODE_ROUTE.exec(line);
	if (!first) return false;
	if (REDIRECT.test(line.slice(first.index + first[0].length))) return true;
	const redirect = line.search(REDIRECT);
	return redirect >= 0 && NODE_ROUTE.test(line.slice(redirect));
}

/** @param {string} text */
function hasBangSecretRoute(text) {
	const routes = codeSpans(text).map((span) => parseRoute(span.text));
	return routes.includes("bang") && !routes.includes("terminal");
}

/** @param {string} text */
const hasFedSecretRoute = (text) =>
	codeSpans(text).some((span) =>
		parseCommandLines(span.text).some(feedsRoute),
	) ||
	text.split("\n").some((line) => INDENTED_CODE.test(line) && feedsRoute(line));

module.exports = {
	codeSpans,
	replaceCodeSpans,
	hasBangSecretRoute,
	hasFedSecretRoute,
};
