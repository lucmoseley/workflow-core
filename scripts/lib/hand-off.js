const { fenceFor } = require("./md-fence.mts");
const { fenceOpen, isFenceClose } = require("./markdown-fence.mts");
const { entryAt, lastEntry } = require("./list-entry.mts");
const { trimEndRun } = require("./trim-run.mts");
const { buildLineRe } = require("./marker-line.js");
const { SHA_RE, SHA_SHAPE } = require("./git.js");

const HEADER = "**Hand-off:**";
const NO_HAND_OFF = `the comment carries no \`${HEADER}\` block`;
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
const HEADER_TEST_RE = buildLineRe("Hand-off", "");
const PART_LINE_RE = buildLineRe(
	String.raw`Hand-off diff, part (\d+)/(\d+)`,
	"",
);
const DIFF_CONTEXT_LINE = /^ /;
/** @param {number} k @param {number} total */
const partLabel = (k, total) =>
	`**Hand-off diff, part ${String(k)}/${String(total)}:**`;

const HAND_OFF_SHAPE = [
	HEADER,
	"- Base: <the HEAD sha you park at>",
	"- Done: <commits landed (shas) and steps finished, or none>",
	"- Left: <the remaining steps, in order>",
	"- Blocked on: <the round's Q numbers, or what the park waits on>",
	"- Uncommitted: none — or the files, their `git diff HEAD` following in a ```diff fence inside <details> (`git add -N` a new file first)",
	`A diff that takes the comment past ${String(COMMENT_LIMIT)} characters goes on in comments posted next on the issue: label the hand-off's fence \`**Hand-off diff, part 1/M:**\` and open each later comment \`**Hand-off diff, part k/M:**\` over its own \`\`\`diff fence, of whole file sections or, in a file past the limit, whole hunks.`,
].join("\n");

/**
 * @typedef {{ fields: Record<Field, string>, uncommitted: string[],
 *   diff: string|null, block: string, partFaults: string[] }} HandOff
 */

/**
 * @param {string[]} lines
 * @param {number} at
 * @param {string} fence
 */
function diffAt(lines, at, fence) {
	const close = lines.findIndex(
		(l, j) => j > at && !DIFF_CONTEXT_LINE.test(l) && isFenceClose(fence, l),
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
		const open = diff === null ? fenceOpen(line) : null;
		if (open?.info === "diff") {
			const found = diffAt(lines, i, open.run);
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

/** @param {string} body */
function beforeDiff(body) {
	const lines = body.split("\n");
	const at = lines.findIndex((l) => fenceOpen(l)?.info === "diff");
	return at < 0 ? body : lines.slice(0, at).join("\n");
}

/**
 * @param {string} body
 * @returns {{k: number, total: number}|null}
 */
function partOf(body) {
	const m = PART_LINE_RE.exec(beforeDiff(body));
	return m ? { k: Number(m[1]), total: Number(m[2]) } : null;
}

/**
 * @param {number} total
 * @param {string[]} later
 */
function collectParts(total, later) {
	/** @type {Map<number, string|null>} */
	const found = new Map();
	/** @type {string[]} */
	const faults = [];
	for (const body of later) {
		if (HEADER_TEST_RE.test(beforeDiff(body))) break;
		const part = partOf(body);
		if (!part) continue;
		const name = `${String(part.k)}/${String(part.total)}`;
		if (part.total !== total || part.k < 2 || part.k > total)
			faults.push(
				`a comment after it carries diff part ${name}, outside its ${String(total)} parts`,
			);
		else if (found.has(part.k))
			faults.push(`its diff part ${name} is posted more than once`);
		else
			found.set(
				part.k,
				scan(body.slice(body.search(PART_LINE_RE)).split(/\r?\n/)).diff,
			);
	}
	return { found, faults };
}

/**
 * @param {string|null} first
 * @param {number} total
 * @param {string[]} later
 * @returns {{diff: string|null, faults: string[]}}
 */
function joinParts(first, total, later) {
	const { found, faults } = collectParts(total, later);
	found.set(1, first);
	/** @type {string[]} */
	const parts = [];
	for (let k = 1; k <= total; k++) {
		const name = `${String(k)}/${String(total)}`;
		const part = found.get(k);
		if (part === undefined)
			faults.push(
				`its diff part ${name} is missing: no comment after it opens \`${partLabel(k, total)}\``,
			);
		else if (part === null)
			faults.push(`its diff part ${name} carries no fenced \`diff\` block`);
		else parts.push(part);
	}
	return faults.length > 0
		? { diff: null, faults }
		: { diff: parts.join(""), faults };
}

/**
 * @param {string} body
 * @param {string[]} later
 * @returns {HandOff|null}
 */
function parse(body, later) {
	const at = [...beforeDiff(body).matchAll(HEADER_LINE_RE)].at(-1)?.index;
	if (at === undefined) return null;
	const block = body.slice(at);
	const scanned = scan(block.split(/\r?\n/));
	const { fields } = scanned;
	fields.Base = fields.Base.replace(/`/g, "");
	const part = partOf(block);
	/** @type {string[]} */
	let partFaults = [];
	let { diff } = scanned;
	if (part && part.k !== 1)
		partFaults = [
			`its diff is labelled part ${String(part.k)}/${String(part.total)}, not part 1`,
		];
	else if (part && part.total > 1)
		({ diff, faults: partFaults } = joinParts(diff, part.total, later));
	return {
		fields,
		uncommitted: /^none\.?$/i.test(fields.Uncommitted)
			? []
			: fields.Uncommitted.split(/[\s,;]+/)
					.map((p) => p.replace(/^`|`$/g, ""))
					.filter(Boolean),
		diff,
		block,
		partFaults,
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
	if (h.partFaults.length > 0) return h.partFaults;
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
 * @param {HandOff|null} h
 * @param {string|undefined} question
 * @returns {string[]}
 */
function faultsOf(h, question) {
	if (!h) return [NO_HAND_OFF];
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

/** @param {string} body */
const parseHandOff = (body) => parse(body, []);

/**
 * @param {string} body
 * @param {string} [question]
 */
const handOffFaults = (body, question) => faultsOf(parse(body, []), question);

/** @typedef {{body: string, createdAt: string}} ThreadComment */
/**
 * @template {ThreadComment} C
 * @typedef {{comment: C, handOff: HandOff|null, faults: string[]}} Reading
 */

/**
 * @template {ThreadComment} C
 * @param {C[]} thread
 */
const ordered = (thread) =>
	[...thread].sort((a, b) => a.createdAt.localeCompare(b.createdAt));

/**
 * @template {ThreadComment} C
 * @param {C[]} sorted
 * @param {number} i
 * @param {string|undefined} question
 * @returns {Reading<C>}
 */
function readAt(sorted, i, question) {
	const comment = /** @type {C} */ (sorted[i]);
	const handOff = parse(
		comment.body,
		sorted.slice(i + 1).map((c) => c.body),
	);
	return { comment, handOff, faults: faultsOf(handOff, question) };
}

/**
 * The hand-off a given comment of the thread carries, read with the parts posted after it.
 * @template {ThreadComment} C
 * @param {C[]} thread
 * @param {C} comment
 * @param {string} [question]
 * @returns {Reading<C>}
 */
function handOffIn(thread, comment, question) {
	const sorted = ordered(thread);
	return readAt(sorted, sorted.indexOf(comment), question);
}

/**
 * The thread's newest hand-off, well-formed or not, and its newest well-formed one.
 * @template {ThreadComment} C
 * @param {C[]} thread
 * @param {string} [question]
 * @returns {{newest: Reading<C>|null, wellFormed: Reading<C>|null}}
 */
function readThread(thread, question) {
	const sorted = ordered(thread);
	/** @type {Reading<C>|null} */
	let newest = null;
	for (let i = sorted.length - 1; i >= 0; i--) {
		const reading = readAt(sorted, i, question);
		if (!reading.handOff) continue;
		newest ??= reading;
		if (reading.faults.length === 0) return { newest, wellFormed: reading };
	}
	return { newest, wellFormed: null };
}

/**
 * @param {string} text
 * @param {RegExp} pieceStart
 * @returns {string[]}
 */
const splitBefore = (text, pieceStart) =>
	text.split(/(?<=\n)/).reduce((/** @type {string[]} */ pieces, line) => {
		if (pieces.length === 0 || pieceStart.test(line)) pieces.push(line);
		else pieces[pieces.length - 1] += line;
		return pieces;
	}, []);

// guess, #8336: four digits outrun any diff a hand-off carries (650 MB)
const LABEL_MAX_PARTS = 9999;
const FILE_START = /^diff --git /;
const SPLITS = [FILE_START, /^@@ /, /^/];

/**
 * @param {string} diff
 * @param {(k: number) => number} room
 * @returns {string[]}
 */
function packDiff(diff, room) {
	const parts = [""];
	/**
	 * @param {string} piece
	 * @param {number} depth
	 */
	const place = (piece, depth) => {
		const k = parts.length - 1;
		const current = lastEntry(parts, "diff part");
		if (current.length + piece.length <= room(k)) {
			parts[k] = current + piece;
			return;
		}
		if (current !== "" && piece.length <= room(k + 1)) {
			parts.push(piece);
			return;
		}
		const finer = SPLITS[depth + 1];
		if (!finer)
			throw new RangeError(
				`a diff line of ${String(piece.length)} characters runs past a comment's limit, so no hand-off can carry it`,
			);
		for (const p of splitBefore(piece, finer)) place(p, depth + 1);
	};
	for (const section of splitBefore(diff, FILE_START)) place(section, 0);
	return parts;
}

/** @param {string} diff */
const fenced = (diff) => ["```diff", trimEndRun(diff, "\n"), "```"];

/**
 * @param {string} label
 * @param {string} diff
 */
const continuation = (label, diff) =>
	[
		label,
		"",
		"<details><summary>Uncommitted diff, continued</summary>",
		"",
		...fenced(diff),
		"",
		"</details>",
	].join("\n");

/**
 * @param {Record<Field, string>} values
 * @param {string|null} label
 * @param {string|null} diff
 */
const renderBlock = (values, label, diff) =>
	[
		HEADER,
		...FIELDS.map((f) => `- ${f}: ${values[f]}`),
		...(diff === null
			? []
			: [
					"",
					"<details><summary>Uncommitted diff</summary>",
					"",
					...(label ? [label, ""] : []),
					...fenced(diff),
					"",
					"</details>",
				]),
	].join("\n");

/**
 * @param {{head: string, narration: string, base: string, done: string,
 *   left: string, blockedOn: string, files: string[], diff: string}} parts
 * @returns {string[]}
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
	const diff =
		parts.files.length > 0 ? `${trimEndRun(parts.diff, "\n")}\n` : null;
	const headRoom = COMMENT_LIMIT - parts.head.length - 2;
	const whole = renderBlock(values, null, diff);
	/** @type {string[]} */
	let pieces = [];
	let block = whole;
	if (diff !== null && whole.length > headRoom) {
		const widest = partLabel(LABEL_MAX_PARTS, LABEL_MAX_PARTS);
		const firstRoom = headRoom - renderBlock(values, widest, "").length;
		const laterRoom = COMMENT_LIMIT - continuation(widest, "").length;
		pieces = packDiff(diff, (k) => (k === 0 ? firstRoom : laterRoom));
		const total = pieces.length;
		block = renderBlock(
			values,
			partLabel(1, total),
			entryAt(pieces, 0, "diff part"),
		);
		pieces = pieces
			.slice(1)
			.map((p, i) => continuation(partLabel(i + 2, total), p));
	}
	const fence = fenceFor(parts.narration);
	const open = [
		"<details><summary>Narration, newest lines</summary>",
		"",
		`${fence}text`,
	];
	const close = [fence, "", "</details>", "", ""];
	let room = headRoom - block.length - [...open, ...close].join("\n").length;
	/** @type {string[]} */
	const kept = [];
	for (const line of parts.narration.split("\n").filter(Boolean).reverse()) {
		room -= line.length + 1;
		if (room < 0) break;
		kept.push(line);
	}
	const narration =
		kept.length > 0 ? [...open, ...kept.reverse(), ...close].join("\n") : "";
	return [`${parts.head}\n\n${narration}${block}`, ...pieces];
}

module.exports = {
	HAND_OFF_SHAPE,
	HEADER,
	NO_HAND_OFF,
	doneShas,
	buildHandOffComment,
	handOffFaults,
	handOffIn,
	parseHandOff,
	readThread,
};
