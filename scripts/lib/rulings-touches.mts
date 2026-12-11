import { execGit } from "./git.js";
import { entryAt } from "./list-entry.mts";
import { requiredGroup } from "./regex-group.mts";
import { headingsAt, type Register, type Touch } from "./rulings.mts";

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

const spanLines = (at: string, n: string | undefined) => {
	const start = Number(at);
	const count = n === undefined ? 1 : Number(n);
	return count === 0
		? [start]
		: Array.from({ length: count }, (_, k) => start + k);
};

function parseHunkLines(diff: string): { old: number[]; new: number[] } {
	const lines: { old: number[]; new: number[] } = { old: [], new: [] };
	for (const m of diff.matchAll(HUNK)) {
		lines.old.push(...spanLines(requiredGroup(m, 1, HUNK), m[2]));
		lines.new.push(...spanLines(requiredGroup(m, 3, HUNK), m[4]));
	}
	return lines;
}

function readHeadings(
	cwd: string,
	span: Span | null,
	change: Change,
): string[] | null {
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
	const lines = parseHunkLines(diff);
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

const isHeadingGoverned = (reg: Register, file: string) =>
	/\.md$/i.test(file) &&
	reg.entries.some((e) => e.governs.some((g) => g.startsWith(`${file}#`)));

export function readTouches(
	reg: Register,
	cwd: string,
	span: Span | null,
): Touch[] {
	return readChanges(cwd, span).flatMap((c) => {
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
}
