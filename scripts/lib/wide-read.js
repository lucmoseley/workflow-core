const path = require("node:path");
const { parseArgs } = require("node:util");
const { fallbackDeny } = require("./guard-verdict.js");
const { perCommand } = require("./per-command.mts");
const { parseCommand, walkCommands } = require("./shell-parse.js");
const { literal, literalGlob } = require("./shell-words.js");
const { shellQuoteAlways } = require("./sh-quote.mts");
const { envNumber } = require("./env-number.mts");
const { noop } = require("./noop.js");
const { BASH_OUTPUT_MAX_CHARS } = require("./bash-output-cap.mts");

/**
 * @typedef {object} WideReadPorts
 * @property {(p: string) => boolean} isReadableFile
 * @property {(files: string[], first: number, last: number) => number | null} windowChars
 * @property {(pattern: string, cwd: string) => string[] | null} glob
 * @typedef {import("./kit-context.js").KitContext
 *   & Pick<import("./guard-host-ports.js").CorePorts, "env">
 *   & WideReadPorts} WideReadContext
 * @typedef {{ cutChars: number, sedChars: number, matches: number,
 *   readChars: number }} Thresholds
 * @typedef {{ ctx: WideReadContext, cwd: string }} DumperRun
 * @typedef {{ operands: string[], ranges: [number, number][] }} ReadPlan
 * @typedef {{ dumper: string, files: string[], chars: number }} Printed
 * @typedef {{ printed: Printed[], globs: string[] }} Reads
 */

const DUMPERS = ["cat", "sed", "awk"];

/** @type {[number, number][]} */
const WHOLE_FILE = [[1, Number.POSITIVE_INFINITY]];

/** @type {Record<string, (args: (string | null)[]) => ReadPlan | null>} */
const PLANS = { cat: planCat, sed: planSed };

const READ_LINE_CAP = 2000;

const RENDERED = /\.(?:png|jpg|jpeg|gif|webp|bmp|svg|pdf|ipynb)$/;

const PAID_AGAIN =
	"and what reaches the window is paid for again at each response until a compaction.";

const FOOTER = "Convention: docs/agents/tool-output.md. It only warns.";

/**
 * @param {Record<string, string | undefined>} env
 * @returns {Thresholds}
 */
function thresholds(env) {
	const read = (/** @type {string} */ name, /** @type {number} */ dflt) =>
		envNumber(name, dflt, { allowZero: true, integer: true, env });
	return {
		cutChars: read("WFC_WIDE_READ_CUT_CHARS", BASH_OUTPUT_MAX_CHARS),
		// measured, 63 of 137 graded sed reads reach it (workflow-core#8506, workflow-core#8545)
		sedChars: read("WFC_WIDE_READ_SED_CHARS", 9000), // ruling:R8545-2
		matches: read("WFC_WIDE_READ_MATCHES", 5), // guess, lucmoseley/mantahostels#2571
		readChars: read("WFC_WIDE_READ_TOOL_CHARS", 10_000), // guess, lucmoseley/mantahostels#2595
	};
}

/**
 * @param {string} subject
 * @param {WideReadContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(subject, ctx) {
	const t = thresholds(ctx.env);
	if (ctx.tool === "Read") return judgeRead(subject, ctx, t);
	if (subject.includes("|") || subject.includes(">")) return null;
	const parsed = parseCommand(subject, ctx.vars);
	/** @type {Reads[]} */
	const reads = [];
	const readsOf = perCommand(
		(/** @type {import("./shell-parse.js").Command} */ cmd) =>
			readsIn(cmd, parsed.spans, ctx, t),
	);
	const refused = walkCommands(parsed, noop, {
		...ctx,
		judged: (cmd) => findingsOf([readsOf(cmd)], t).length > 0,
		observe: (cmd) => {
			if (cmd.fallback === null && !cmd.isSubstituted())
				reads.push(readsOf(cmd));
		},
	});
	if (refused !== null) return fallbackDeny(ctx, refused);
	const findings = findingsOf(reads, t);
	return findings.length > 0
		? { context: ctx.corePaths(`${findings.join("\n\n")}\n\n${FOOTER}`) }
		: null;
}

/**
 * @param {Reads[]} reads
 * @param {Thresholds} t
 * @returns {string[]}
 */
function findingsOf(reads, t) {
	const wide = judgePrinted(
		reads.flatMap((r) => r.printed),
		t,
	);
	return [...(wide ? [wide] : []), ...reads.flatMap((r) => r.globs)];
}

/**
 * @param {import("./shell-parse.js").Command} cmd
 * @param {string[]} spans
 * @param {WideReadContext} ctx
 * @param {Thresholds} t
 * @returns {Reads}
 */
function readsIn(cmd, spans, ctx, t) {
	/** @type {Reads} */
	const reads = { printed: [], globs: [] };
	for (const { words, dirs } of cmd.runs()) {
		const [head, ...args] = words;
		if (head === undefined) continue;
		const base = literal(head, spans);
		if (!base.known) continue;
		const name = base.text.slice(base.text.lastIndexOf("/") + 1);
		if (!DUMPERS.includes(name)) continue;
		const run = { ctx, cwd: dirs()[0] };
		const plan =
			PLANS[name]?.(
				args.map((w) => {
					const l = literal(w, spans);
					return l.known ? l.text : cmd.settleWord(w);
				}),
			) ?? null;
		const printed = plan && printedBy(name, plan, run);
		if (printed) reads.printed.push(printed);
		const globbed = judgeGlob(
			args.flatMap((w) => literalGlob(w, spans) ?? []),
			plan?.ranges ?? WHOLE_FILE,
			run,
			t,
		);
		if (globbed) reads.globs.push(globbed);
	}
	return reads;
}

/**
 * @param {string} dumper
 * @param {ReadPlan} plan
 * @param {DumperRun} run
 * @returns {Printed | null}
 */
function printedBy(dumper, { operands, ranges }, { ctx, cwd }) {
	const files = operands.filter(
		(f) =>
			f !== "" &&
			!f.includes(UNREADABLE_WORD) &&
			(cwd || path.isAbsolute(f)) &&
			ctx.isReadableFile(path.resolve(cwd, f)),
	);
	if (files.length === 0) return null;
	const paths = files.map((f) => path.resolve(cwd, f));
	return { dumper, files, chars: charsIn(paths, ranges, ctx) ?? 0 };
}

/**
 * @param {string[]} paths
 * @param {[number, number][]} ranges
 * @param {WideReadContext} ctx
 * @returns {number | null}
 */
function charsIn(paths, ranges, ctx) {
	let total = 0;
	for (const [first, last] of ranges) {
		const chars = ctx.windowChars(paths, first, last);
		if (chars === null) {
			ctx.log(
				`could not measure ${paths.join(", ")} — this read judged unchecked`,
			);
			return null;
		}
		total += chars;
	}
	return total;
}

/** @param {(string | null)[]} args */
function planCat(args) {
	const operands = args.flatMap((a) => (a?.startsWith("-") ? [] : (a ?? [])));
	return { operands, ranges: WHOLE_FILE };
}

const SED_PRINT = /^\s*([0-9]+)(?:,([0-9]+|\$))?p/;

const SED_OPTIONS = /** @type {const} */ ({
	quiet: { type: "boolean", short: "n" },
	silent: { type: "boolean" },
	expression: { type: "string", short: "e", multiple: true },
	file: { type: "string", short: "f" },
	"in-place": { type: "boolean", short: "i" },
});

const UNREADABLE_WORD = "\0";

/**
 * @param {(string | null)[]} args
 * @returns {ReadPlan | null}
 */
function planSed(args) {
	const { values, positionals } = parseArgs({
		args: args.map((a) => a ?? UNREADABLE_WORD),
		options: SED_OPTIONS,
		allowPositionals: true,
		strict: false,
	});
	const quiet = values.quiet || values.silent;
	if (values["in-place"]) return { operands: [], ranges: [] };
	if (!quiet || values.file !== undefined) return null;
	const script = (values.expression ?? positionals.splice(0, 1)).join("\n");
	if (script.includes(UNREADABLE_WORD)) return null;
	return { operands: positionals, ranges: parsePrintRanges(script) };
}

/**
 * @param {string} script
 * @returns {[number, number][]}
 */
const parsePrintRanges = (script) =>
	script.split(/[;\n]/).flatMap((part) => {
		const m = SED_PRINT.exec(part);
		if (!m) return [];
		const first = Number(m[1]);
		const last =
			m[2] === "$" ? Number.POSITIVE_INFINITY : Number(m[2] ?? first);
		return [[first, Math.max(first, last)]];
	});

/** @param {Printed[]} printed */
const charsOf = (printed) => printed.reduce((sum, p) => sum + p.chars, 0);

/** @param {Thresholds} t */
const cutNote = (t) =>
	`Past ~${t.cutChars} characters Bash saves a successful command's output to a file behind a 2 KB preview, so the rest is never seen unless read back (workflow-core#8196)`;

/**
 * @param {Printed[]} printed
 * @param {Thresholds} t
 * @returns {string | null}
 */
function judgePrinted(printed, t) {
	const total = charsOf(printed);
	const cut = total >= t.cutChars;
	const wide = cut ? printed : printed.filter((p) => p.dumper === "sed");
	const chars = charsOf(wide);
	const files = [...new Set(wide.flatMap((p) => p.files))];
	const [first] = files;
	if (first === undefined || (!cut && chars < t.sedChars)) return null;
	const name =
		files.length > 1 ? `${first} and ${files.length} files in all` : first;
	const find = `\`grep -n '<pattern>' ${first}\``;
	return cut
		? `This command prints ${chars} characters of ${name}. ${cutNote(t)}. Read the part you need instead — ${find} to find it, then \`sed -n '<start>,<end>p' ${first}\` — or redirect the whole thing (\`… > .claude/tmp/out.txt\`) and \`Read\` that with \`offset\` and \`limit\`.`
		: `This \`sed -n\` range is wide: it prints ${chars} characters of ${name}, ${PAID_AGAIN} Narrow it — ${find} first to find the lines worth printing — or send the output to a file and read the slice that matters.`;
}

/**
 * @param {import("./shell-words.js").LiteralGlob[]} globs
 * @param {[number, number][]} ranges
 * @param {DumperRun} run
 * @param {Thresholds} t
 * @returns {string | null}
 */
function judgeGlob(globs, ranges, run, t) {
	for (const { pattern, runs } of globs) {
		if (
			runs
				.map((r) => r.text)
				.join("")
				.startsWith("-")
		)
			continue;
		const { n, total } = countGlob(pattern, ranges, run, t);
		if (n < t.matches && total < t.cutChars) continue;
		const word = runs
			.map((r) => (r.quoted ? shellQuoteAlways(r.text) : r.text))
			.join("");
		return `This glob's match count is unknown to you but not to the shell: \`${word}\` matches at least ${n} files${total > 0 ? `, ${total} characters or more` : ""} — the count stops at the threshold rather than walking the whole expansion.${total >= t.cutChars ? ` ${cutNote(t)}.` : ""} Count first (\`ls ${word} | wc -l\`), narrow the pattern, or send the output to a file and read the slice that matters.`;
	}
	return null;
}

/**
 * @param {string} pattern
 * @param {[number, number][]} ranges
 * @param {DumperRun} run
 * @param {Thresholds} t
 */
function countGlob(pattern, ranges, { ctx, cwd }, t) {
	/** @type {string[]} */
	const matches = [];
	if (cwd || path.isAbsolute(pattern))
		for (const match of ctx.glob(pattern, cwd) ?? []) {
			if (ctx.isReadableFile(match)) matches.push(match);
			if (matches.length >= t.matches) break;
		}
	return { n: matches.length, total: charsIn(matches, ranges, ctx) ?? 0 };
}

/** @param {unknown} v */
function fieldText(v) {
	if (v === undefined || v === null || v === false) return "";
	if (typeof v === "string") return v;
	return typeof v === "object" ? JSON.stringify(v) : String(v);
}

/**
 * @param {string} file
 * @param {WideReadContext} ctx
 * @returns {number | null}
 */
function returnedChars(file, ctx) {
	const abs = path.resolve(ctx.fallbackCwd, file);
	if (!ctx.isReadableFile(abs)) return null;
	if (RENDERED.test(file.toLowerCase())) return null;
	const offset = fieldText(ctx.input.offset);
	const first = /^[1-9][0-9]{0,8}$/.test(offset) ? Number(offset) : 1;
	return charsIn([abs], [[first, first + READ_LINE_CAP - 1]], ctx);
}

/**
 * @param {string} file
 * @param {WideReadContext} ctx
 * @param {Thresholds} t
 * @returns {import("./guard-entry.js").Decision | null}
 */
function judgeRead(file, ctx, t) {
	if (fieldText(ctx.input.limit) !== "") return null;
	const chars = returnedChars(file, ctx);
	if (chars === null || chars < t.readChars) return null;
	// workflow-core#3227
	const crypto = require("node:crypto");
	const latch = `wide-read.${crypto.createHash("sha1").update(file).digest("hex").slice(0, 16)}`;
	if (ctx.told(latch)) return null;
	return {
		injectRules: [],
		prelude: ctx.corePaths(
			`This \`Read\` pours a whole file into context: ${file}, ${chars} characters, ${PAID_AGAIN} Run \`grep -n '<pattern>' ${file}\`, then \`Read\` with \`offset\` and \`limit\`. ${FOOTER}`,
		),
		latchAfter: latch,
	};
}

module.exports = {
	field: ["command", "file_path"],
	noun: "read",
	decide,
};
