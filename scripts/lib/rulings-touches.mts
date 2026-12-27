import { execGit } from "./git.js";
import { INDEX_REV, readBlobText } from "./git-blob-text.mts";
import { splitPath } from "./governs-list.mts";
import { type LineRange, pointerLines } from "./json-pointer-lines.mts";
import { entryAt } from "./list-entry.mts";
import { requiredGroup } from "./regex-group.mts";
import { anchorIdsIn } from "./ruling-anchor-token.mts";
import { normalise, parseTies, type TieRow } from "./ruling-ties.mts";
import { headingsAt, type Register, type Touch } from "./rulings.mts";
import { ANCHORS_REL } from "./rulings-paths.mts";

// guess, workflow-core#8553
const BESIDE_LINES = 3; // ruling:R8553-1

interface Span {
	from: string;
	to: string;
}
interface Change {
	path: string;
	from: string | null;
	deleted: boolean;
}

const git = (cwd: string, args: readonly string[]) =>
	String(
		execGit(["-c", "core.quotePath=false", ...args], {
			cwd,
			encoding: "utf8",
		}),
	);

const diffSide = (span: Span | null) =>
	span ? [span.from, span.to] : ["--cached"];

function readChanges(cwd: string, span: Span | null): Change[] {
	const fields = git(cwd, [
		"diff",
		...diffSide(span),
		"--name-status",
		"-M",
		"-z",
	]).split("\0");
	const out: Change[] = [];
	for (let i = 0; i + 1 < fields.length; ) {
		const status = entryAt(fields, i, "diff status");
		if (status.startsWith("R") || status.startsWith("C")) {
			out.push({
				path: entryAt(fields, i + 2, "renamed path"),
				from: status.startsWith("R")
					? entryAt(fields, i + 1, "rename source")
					: null,
				deleted: false,
			});
			i += 3;
			continue;
		}
		const p = entryAt(fields, i + 1, "changed path");
		out.push({
			path: p,
			from: status === "A" ? null : p,
			deleted: status === "D",
		});
		i += 2;
	}
	return out;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;

const parseRange = (at: string, n: string | undefined): LineRange => {
	const start = Number(at);
	const count = n === undefined ? 1 : Number(n);
	return count === 0
		? { from: start + 1, to: start }
		: { from: start, to: start + count - 1 };
};

interface Hunks {
	old: LineRange[];
	new: LineRange[];
}

function readHunks(cwd: string, span: Span | null, change: Change): Hunks {
	const diff = git(cwd, [
		"diff",
		...diffSide(span),
		"-U0",
		"-M",
		"--",
		...(change.from === null || change.from === change.path
			? []
			: [change.from]),
		change.path,
	]);
	const hunks: Hunks = { old: [], new: [] };
	for (const m of diff.matchAll(HUNK)) {
		hunks.old.push(parseRange(requiredGroup(m, 1, HUNK), m[2]));
		hunks.new.push(parseRange(requiredGroup(m, 3, HUNK), m[4]));
	}
	return hunks;
}

const linesIn = (ranges: readonly LineRange[]) =>
	ranges.flatMap(({ from, to }) =>
		to < from
			? [to]
			: Array.from({ length: to - from + 1 }, (_, k) => from + k),
	);

function readHeadings(
	cwd: string,
	span: Span | null,
	change: Change,
): string[] | null {
	if (change.from === null || change.deleted) return null;
	const hunks = readHunks(cwd, span, change);
	const before = git(cwd, [
		"show",
		`${span ? span.from : "HEAD"}:${change.from}`,
	]);
	const after = git(cwd, ["show", `${span ? span.to : ""}:${change.path}`]);
	return [
		...new Set([
			...headingsAt(before, linesIn(hunks.old)),
			...headingsAt(after, linesIn(hunks.new)),
		]),
	];
}

const isHeadingGoverned = (reg: Register, file: string) =>
	/\.md$/i.test(file) &&
	reg.entries.some((e) => e.governs.some((g) => g.startsWith(`${file}#`)));

interface Reach {
	cwd: string;
	span: Span | null;
	changes: readonly Change[];
}

const readTouchesOf = (reg: Register, { cwd, span, changes }: Reach): Touch[] =>
	changes.flatMap((c) => {
		const touches: Touch[] = [
			{
				path: c.path,
				headings: isHeadingGoverned(reg, c.path)
					? readHeadings(cwd, span, c)
					: null,
			},
		];
		if (c.from && c.from !== c.path)
			touches.push({ path: c.from, headings: null });
		return touches;
	});

export const readTouches = (reg: Register, cwd: string, span: Span): Touch[] =>
	readTouchesOf(reg, { cwd, span, changes: readChanges(cwd, span) });

interface Anchor {
	ids: readonly string[];
	at: LineRange;
}

function anchorsIn(text: string, ties: readonly TieRow[]): Anchor[] {
	const tied = new Map<string, string[]>();
	const out: Anchor[] = [];
	for (const t of ties) {
		if ("text" in t) tied.set(t.text, [...(tied.get(t.text) ?? []), ...t.ids]);
		else {
			const at = pointerLines(text, t.pointer);
			if (at) out.push({ ids: t.ids, at });
		}
	}
	for (const [i, line] of text.split("\n").entries()) {
		const ids = [...anchorIdsIn(line), ...(tied.get(normalise(line)) ?? [])];
		if (ids.length > 0) out.push({ ids, at: { from: i + 1, to: i + 1 } });
	}
	return out;
}

const isBeside = (a: LineRange, b: LineRange) =>
	a.from <= b.to + BESIDE_LINES && a.to >= b.from - BESIDE_LINES;

const idsBeside = (anchors: readonly Anchor[], hunks: readonly LineRange[]) =>
	anchors
		.filter((a) => hunks.some((h) => isBeside(a.at, h)))
		.flatMap((a) => a.ids);

function readNearIds(
	reg: Register,
	cwd: string,
	staged: readonly Change[],
): Set<string> {
	const governed = new Set(
		reg.entries.flatMap((e) => e.governs.map((g) => splitPath(g).file)),
	);
	const changes = staged.filter(
		(c) => governed.has(c.path) || (c.from !== null && governed.has(c.from)),
	);
	const near = new Set<string>();
	if (changes.length === 0) return near;
	const readTies = (rev: string) =>
		parseTies(readBlobText(rev, ANCHORS_REL, cwd)).rows;
	const ties = { old: readTies("HEAD"), new: readTies(INDEX_REV) };
	const readAnchors = (side: keyof typeof ties, rev: string, file: string) =>
		anchorsIn(
			readBlobText(rev, file, cwd),
			ties[side].filter((t) => t.path === file),
		);
	for (const c of changes) {
		const hunks = readHunks(cwd, null, c);
		const ids = [
			...(c.from === null
				? []
				: idsBeside(readAnchors("old", "HEAD", c.from), hunks.old)),
			...(c.deleted
				? []
				: idsBeside(readAnchors("new", INDEX_REV, c.path), hunks.new)),
		];
		for (const id of ids) near.add(id);
	}
	return near;
}

export function readStaged(reg: Register, cwd: string) {
	const changes = readChanges(cwd, null);
	return {
		touched: readTouchesOf(reg, { cwd, span: null, changes }),
		nearIds: readNearIds(reg, cwd, changes),
	};
}
