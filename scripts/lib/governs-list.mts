import { entryAt } from "./list-entry.mts";
import { escapeRe } from "./regex-group.mts";

export interface WorkTree {
	readonly has: (file: string) => boolean;
	readonly headings: (file: string) => readonly string[];
}

interface Piece {
	readonly text: string;
	readonly isWhole: boolean;
}

type StartsElement = (piece: string, prev: string) => boolean;

const headingSlug = (s: string) =>
	s
		.toLowerCase()
		.replace(/[`*_]/g, "")
		.split(/[^a-z0-9]+/)
		.filter(Boolean)
		.join("-");

export const hasHeading = (
	headings: readonly string[],
	heading: string,
): boolean => headings.some((h) => headingSlug(h) === headingSlug(heading));

export function splitPath(spec: string): {
	file: string;
	heading: string | null;
} {
	const hash = spec.indexOf("#");
	return hash < 0
		? { file: spec, heading: null }
		: { file: spec.slice(0, hash), heading: spec.slice(hash + 1) };
}

const fileOf = (spec: string) => spec.trim().split("#")[0] ?? "";

export const isPathForm = (spec: string) => /^\S+$/.test(fileOf(spec)); // ruling:R8375-2

const hasPathMark = (text: string) => /[./]/.test(text);

export const opensPath = (spec: string): boolean =>
	isPathForm(spec) && hasPathMark(fileOf(spec));

export const isMarkdown = (file: string): boolean => /\.md$/i.test(file);

export const isHeadingIn = (
	tree: WorkTree,
	file: string,
	heading: string | null,
): boolean =>
	heading !== null &&
	isMarkdown(file) &&
	hasHeading(tree.headings(file), heading);

const hasOpenSpan = (text: string) => text.split("`").length % 2 === 0;

function unwrap(text: string): string {
	const opened = text.replace(/^`/, "");
	return hasOpenSpan(opened) ? opened.replace(/`$/, "") : opened;
}

function parseSpan(text: string): { element: string; rest: string } | null {
	const fence = /^``+/.exec(text)?.[0];
	if (!fence) return null;
	const inside = text.slice(fence.length);
	const close = new RegExp(`(?<!\`)${escapeRe(fence)}\\s*(?:,|$)`).exec(inside);
	if (!close) return null;
	return {
		element: inside.slice(0, close.index).trim(),
		rest: inside.slice(close.index + close[0].length),
	};
}

function splitPieces(text: string): Piece[] {
	const pieces: Piece[] = [];
	let rest = text.trim();
	while (rest) {
		const span = parseSpan(rest);
		const bare = entryAt(rest.split(",", 1), 0, "a list's first piece");
		pieces.push({ text: span?.element ?? bare.trim(), isWhole: span !== null });
		rest = (span?.rest ?? rest.slice(bare.length + 1)).trim();
	}
	return pieces.filter((p) => p.text);
}

const canContinue = (prev: Piece | undefined, next: Piece): prev is Piece =>
	prev?.text.includes("#") === true && !prev.isWhole && !next.isWhole;

function joinPieces(
	pieces: readonly Piece[],
	startsElement: StartsElement,
): Piece[] {
	const out: Piece[] = [];
	for (const piece of pieces) {
		const prev = out.at(-1);
		if (!canContinue(prev, piece) || startsElement(piece.text, prev.text))
			out.push(piece);
		else
			out[out.length - 1] = {
				text: `${prev.text}, ${piece.text.trim()}`,
				isWhole: false,
			};
	}
	return out;
}

const elementOf = (p: Piece) => (p.isWhole ? p.text : unwrap(p.text));

const isFileIn = (tree: WorkTree, piece: string) =>
	tree.has(splitPath(unwrap(piece)).file);

function headingEndedBy(tree: WorkTree, piece: string, prev: string) {
	const { file, heading } = splitPath(unwrap(`${prev}, ${piece}`));
	return heading !== null && isHeadingIn(tree, file, heading)
		? { file, heading }
		: null;
}

const opensElement = (tree: WorkTree | null): StartsElement =>
	tree === null
		? (piece, prev) =>
				(isPathForm(piece) && !hasOpenSpan(prev)) ||
				hasPathMark(entryAt(piece.split(/\s/, 1), 0, "a piece's first word"))
		: (piece, prev) =>
				isFileIn(tree, piece) ||
				(opensPath(piece) && headingEndedBy(tree, piece, prev) === null);

export const parseGoverns = (text: string, tree: WorkTree | null): string[] =>
	joinPieces(splitPieces(text), opensElement(tree))
		.map(elementOf)
		.filter(Boolean);

export function parseTypedGoverns(
	text: string,
	tree: WorkTree,
): { governs: string[]; faults: string[] } {
	const joined = joinPieces(splitPieces(text), (piece) =>
		isFileIn(tree, piece),
	);
	const faults = joined.flatMap((element, i) => {
		const prev = joined[i - 1];
		if (!canContinue(prev, element)) return [];
		const piece = entryAt(
			element.text.split(",", 1),
			0,
			"an element's first piece",
		);
		const ended = headingEndedBy(tree, piece, prev.text);
		return ended
			? [
					`--governs reads ${piece} two ways: as a file of its own, or as the end of ${ended.file}'s heading "${ended.heading}". List the path element first.`,
				]
			: [];
	});
	return { governs: joined.map(elementOf).filter(Boolean), faults };
}

export const rejoinGoverns = (
	split: readonly string[],
	tree: WorkTree,
): string[] =>
	joinPieces(
		split.map((text) => ({ text, isWhole: false })),
		opensElement(tree),
	).map((p) => p.text);

function writeElement(element: string): string {
	if (
		opensPath(element) &&
		!element.includes(",") &&
		unwrap(element) === element
	)
		return element;
	const longest = Math.max(
		1,
		...(element.match(/`+/g) ?? []).map((r) => r.length),
	);
	const fence = "`".repeat(longest + 1);
	const pad = /^`|`$/.test(element) ? " " : "";
	return `${fence}${pad}${element}${pad}${fence}`;
}

export const writeGoverns = (governs: Iterable<string>): string =>
	[...governs].map(writeElement).join(", ");
