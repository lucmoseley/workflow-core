const { fenceFor } = require("./md-fence.mts");
const { isFenceClose } = require("./markdown-fence.mts");
const { buildLineRe } = require("./marker-line.js");
const { SHA_RE, SHA_SHAPE } = require("./git.js");

const HEADER = "**Hand-off:**";
// GitHub refuses a comment body past 65,536 characters: https://github.com/dead-claudia/github-limits
const COMMENT_LIMIT = 65_536;
const FIELDS = /** @type {const} */ ([
	"Base",
	"Done",
	"Left",
	"Blocked on",
	"Uncommitted",
]);
/** @typedef {typeof FIELDS[number]} Field */
const FIELD_RE = new RegExp(
	String.raw`^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?(${FIELDS.join("|")}):(?:\*\*)?(.*)$`,
);
const HEADER_LINE_RE = buildLineRe("Hand-off", "", "gm");
const DIFF_LINE_PREFIX = /^[ +-]/;
const DIFF_OPEN_RE = /^[ \t]*(`{3,}|~{3,})[ \t]*diff[ \t]*$/;

const HAND_OFF_SHAPE = [
	HEADER,
	"- Base: <the HEAD sha you park at>",
	"- Done: <commits landed (shas) and steps finished, or none>",
	"- Left: <the remaining steps, in order>",
	"- Blocked on: <the round's Q numbers, or what the park waits on>",
	"- Uncommitted: none — or the files, their `git diff HEAD` following in a ```diff fence inside <details> (`git add -N` a new file first)",
	`A comment past ${String(COMMENT_LIMIT)} characters cannot post: commit a standalone part first, then diff the rest.`,
].join("\n");

/**
 * @typedef {{ fields: Record<Field, string>, uncommitted: string[],
 *   diff: string|null, block: string }} HandOff
 */

/**
 * @param {string[]} lines
 * @param {number} at
 * @param {string} fence
 */
function diffAt(lines, at, fence) {
	const close = lines.findIndex(
		(l, j) => j > at && !DIFF_LINE_PREFIX.test(l) && isFenceClose(fence, l),
	);
	const end = close < 0 ? lines.length : close;
	return { diff: `${lines.slice(at + 1, end).join("\n")}\n`, end };
}

/**
 * @param {string[]} lines
 */
function scan(lines) {
	const fields = /** @type {Record<Field, string>} */ (
		Object.fromEntries(FIELDS.map((f) => [f, ""]))
	);
	/** @type {string|null} */
	let diff = null;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? "";
		const open = diff === null ? DIFF_OPEN_RE.exec(line) : null;
		if (open) {
			const found = diffAt(lines, i, open[1] ?? "```");
			diff = found.diff;
			i = found.end;
			continue;
		}
		const m = FIELD_RE.exec(line);
		const name = /** @type {Field|undefined} */ (m?.[1]);
		if (name && !fields[name]) fields[name] = (m?.[2] ?? "").trim();
	}
	return { fields, diff };
}

/**
 * @param {string} body
 * @returns {HandOff|null}
 */
function parseHandOff(body) {
	const at = [...body.matchAll(HEADER_LINE_RE)].at(-1)?.index;
	if (at === undefined) return null;
	const block = body.slice(at);
	const { fields, diff } = scan(block.split(/\r?\n/));
	fields.Base = fields.Base.replace(/`/g, "");
	return {
		fields,
		uncommitted: /^none\.?$/i.test(fields.Uncommitted)
			? []
			: fields.Uncommitted.split(/[\s,;]+/)
					.map((p) => p.replace(/^`|`$/g, ""))
					.filter(Boolean),
		diff,
		block,
	};
}

/**
 * @param {HandOff} h
 * @returns {string[]}
 */
const doneShas = (h) =>
	h.fields.Done.match(new RegExp(String.raw`\b${SHA_SHAPE}\b`, "gi")) ?? [];

/**
 * @param {HandOff} h
 * @returns {string[]}
 */
function diffFaults(h) {
	if (h.uncommitted.length === 0) return [];
	const { diff } = h;
	if (diff === null)
		return [
			"its `Uncommitted:` names files but no fenced `diff` block follows",
		];
	return h.uncommitted
		.filter((p) => !diff.includes(`diff --git a/${p} `))
		.map((p) => `its diff carries no \`diff --git a/${p}\` section`);
}

/**
 * @param {string} body
 * @param {string} [question]
 * @returns {string[]}
 */
function handOffFaults(body, question) {
	const h = parseHandOff(body);
	if (!h) return [`the comment carries no \`${HEADER}\` block`];
	const { Base, "Blocked on": blockedOn } = h.fields;
	const faults = FIELDS.filter((f) => !h.fields[f]).map(
		(f) => `its \`${f}:\` line is missing or empty`,
	);
	if (Base && !SHA_RE.test(Base))
		faults.push(`its \`Base:\` is \`${Base}\`, not a commit sha`);
	if (
		question &&
		blockedOn &&
		!new RegExp(`\\bQ${question}\\b`).test(blockedOn)
	)
		faults.push(`its \`Blocked on:\` does not name the round's Q${question}`);
	faults.push(...diffFaults(h));
	return faults;
}

/**
 * @param {{head: string, narration: string, base: string, done: string,
 *   left: string, blockedOn: string, files: string[], diff: string}} parts
 * @returns {string|null}
 */
function buildHandOffComment(parts) {
	/** @type {Record<Field, string>} */
	const values = {
		Base: parts.base,
		Done: parts.done,
		Left: parts.left,
		"Blocked on": parts.blockedOn,
		Uncommitted: parts.files.map((f) => `\`${f}\``).join(", ") || "none",
	};
	const block = [
		HEADER,
		...FIELDS.map((f) => `- ${f}: ${values[f]}`),
		...(parts.files.length > 0
			? [
					"",
					"<details><summary>Uncommitted diff</summary>",
					"",
					"```diff",
					parts.diff.trimEnd(),
					"```",
					"",
					"</details>",
				]
			: []),
	].join("\n");
	if (block.length > COMMENT_LIMIT) return null;
	const fence = fenceFor(parts.narration);
	const open = [
		"<details><summary>Narration, newest lines</summary>",
		"",
		`${fence}text`,
	];
	const close = [fence, "", "</details>", "", ""];
	let room =
		COMMENT_LIMIT -
		block.length -
		parts.head.length -
		2 -
		[...open, ...close].join("\n").length;
	/** @type {string[]} */
	const kept = [];
	for (const line of parts.narration.split("\n").filter(Boolean).reverse()) {
		room -= line.length + 1;
		if (room < 0) break;
		kept.push(line);
	}
	const narration =
		kept.length > 0 ? [...open, ...kept.reverse(), ...close].join("\n") : "";
	return `${parts.head}\n\n${narration}${block}`;
}

module.exports = {
	HAND_OFF_SHAPE,
	HEADER,
	doneShas,
	buildHandOffComment,
	handOffFaults,
	parseHandOff,
};
