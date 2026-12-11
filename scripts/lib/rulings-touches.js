const { spawnGitSync, GIT_TIMEOUT_MS } = require("./git.js");
const { headingsAt } = require("./rulings.js");

/**
 * @typedef {import("./rulings.js").Register} Register
 * @typedef {import("./rulings.js").Touch} Touch
 * @typedef {{ from: string, to: string } | null} Span
 * @typedef {{ path: string, from: string | null, deleted: boolean }} Change
 */

/**
 * @param {string} cwd
 * @param {string[]} args
 * @returns {string}
 */
function git(cwd, args) {
	const r = spawnGitSync(["-c", "core.quotePath=false", ...args], {
		cwd,
		encoding: "utf8",
		timeout: GIT_TIMEOUT_MS,
	});
	if (r.status !== 0)
		throw new Error(
			`git ${args.join(" ")} would not answer — ${(r.stderr ?? r.error?.message ?? "").trim()}`,
		);
	return r.stdout;
}

/** @param {Span} span */
const diffSide = (span) => (span ? [span.from, span.to] : ["--cached"]);

/**
 * @param {string} cwd
 * @param {Span} span
 * @returns {Change[]}
 */
function readChanges(cwd, span) {
	const fields = git(cwd, [
		"diff",
		...diffSide(span),
		"--name-status",
		"-M",
		"-z",
	]).split("\0");
	/** @type {Change[]} */
	const out = [];
	for (let i = 0; i + 1 < fields.length; ) {
		const status = fields[i] ?? "";
		if (status.startsWith("R") || status.startsWith("C")) {
			out.push({
				path: fields[i + 2] ?? "",
				from: status.startsWith("R") ? (fields[i + 1] ?? null) : null,
				deleted: false,
			});
			i += 3;
			continue;
		}
		const p = fields[i + 1] ?? "";
		out.push({
			path: p,
			from: status === "A" ? null : p,
			deleted: status === "D",
		});
		i += 2;
	}
	return out;
}

/**
 * @param {string} diff
 * @returns {{ old: number[], new: number[] }}
 */
function hunkLines(diff) {
	/** @type {{ old: number[], new: number[] }} */
	const lines = { old: [], new: [] };
	for (const m of diff.matchAll(
		/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm,
	)) {
		const span = (
			/** @type {string} */ at,
			/** @type {string | undefined} */ n,
		) => {
			const start = Number(at);
			const count = n === undefined ? 1 : Number(n);
			return count === 0
				? [start]
				: Array.from({ length: count }, (_, k) => start + k);
		};
		lines.old.push(...span(m[1] ?? "0", m[2]));
		lines.new.push(...span(m[3] ?? "0", m[4]));
	}
	return lines;
}

/**
 * @param {string} cwd
 * @param {Span} span
 * @param {Change} change
 * @returns {string[] | null}
 */
function readHeadings(cwd, span, change) {
	if (change.from === null || change.deleted) return null;
	const diff = git(cwd, [
		"diff",
		...diffSide(span),
		"-U0",
		"-M",
		"--",
		...(change.from === change.path ? [] : [change.from]),
		change.path,
	]);
	const lines = hunkLines(diff);
	const before = git(cwd, [
		"show",
		`${span ? span.from : "HEAD"}:${change.from}`,
	]);
	const after = git(cwd, ["show", `${span ? span.to : ""}:${change.path}`]);
	return [
		...new Set([
			...headingsAt(before, lines.old),
			...headingsAt(after, lines.new),
		]),
	];
}

/**
 * @param {Register} reg
 * @param {string} file
 */
const headingGoverned = (reg, file) =>
	/\.md$/i.test(file) &&
	reg.entries.some((e) => e.governs.some((g) => g.startsWith(`${file}#`)));

/**
 * @param {Register} reg
 * @param {string} cwd
 * @param {Span} span
 * @returns {Touch[]}
 */
function readTouches(reg, cwd, span) {
	return readChanges(cwd, span).flatMap((c) => {
		const touches = [
			{
				path: c.path,
				headings: headingGoverned(reg, c.path)
					? readHeadings(cwd, span, c)
					: null,
			},
		];
		if (c.from && c.from !== c.path)
			touches.push({ path: c.from, headings: null });
		return touches;
	});
}

module.exports = { readTouches };
