import fs from "node:fs";
import path from "node:path";
import { NO_TIMEOUT, spawnRaw } from "./child-spawn.js";
import { flagValue } from "./cli-args.js";
import { gitOutcome } from "./git.js";
import {
	governingEntries,
	headingSlug,
	headingsAt,
	loadRegister,
	opensPath,
} from "./rulings.mts";
import { ID, ID_FORM } from "./rulings-paths.mts";
import { coreRoot } from "./script-path.js";

export type Flags = Record<string, string | true>;

export const flagText = (flags: Flags, name: string) =>
	(flagValue(flags, name) ?? "").trim();

const commaList = (text: string) =>
	text
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);

export const flagList = (flags: Flags, name: string) =>
	commaList(flagText(flags, name));

export const parseGoverns = (text: string) =>
	commaList(text).reduce<string[]>((out, part) => {
		if (out.length > 0 && out.at(-1)?.includes("#") && !opensPath(part))
			out[out.length - 1] += `, ${part}`;
		else out.push(part);
		return out;
	}, []);

interface WorkTree {
	has: (file: string) => boolean;
	headings: (file: string) => string[];
}

function readHeadings(file: string): string[] {
	if (!fs.existsSync(file)) return [];
	const text = fs.readFileSync(file, "utf8");
	return headingsAt(
		text,
		text.split("\n").map((_, i) => i + 1),
	);
}

function workTree(root: string): WorkTree | string {
	const r = gitOutcome(
		["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
		[],
		root,
	);
	if (!r.ok)
		return `the work tree's files could not be listed (git ls-files: ${r.why})`;
	const files = new Set(r.out.split("\0").filter(Boolean));
	const headings = new Map<string, string[]>();
	return {
		has: (file) => files.has(file),
		headings: (file) => {
			const h = headings.get(file) ?? readHeadings(path.join(root, file));
			headings.set(file, h);
			return h;
		},
	};
}

const split = (element: string) => {
	const hash = element.indexOf("#");
	return hash < 0
		? { file: element, heading: null }
		: { file: element.slice(0, hash).trim(), heading: element.slice(hash + 1) };
};

const isMarkdown = (file: string) => /\.md$/i.test(file);

function holdsHeading(tree: WorkTree, file: string, heading: string) {
	const slug = headingSlug(heading);
	return tree.headings(file).some((h) => headingSlug(h) === slug);
}

function elementFault(tree: WorkTree, element: string, who: string) {
	const { file, heading } = split(element);
	const isInTree = tree.has(file); // ruling:R8375-1
	if (!isInTree)
		return `${who} ${element}, but ${file} is not a file in the work tree (tracked, or untracked and not ignored)`;
	if (
		heading !== null &&
		isMarkdown(file) &&
		!holdsHeading(tree, file, heading)
	)
		return `${who} ${element}, but ${file} holds no heading "${heading}"`;
	return null;
}

export function governsFaults(
	root: string,
	elements: readonly string[],
	who: string,
): string[] {
	const tree = workTree(root);
	if (typeof tree === "string") return elements.length > 0 ? [tree] : [];
	return elements.flatMap((e) => elementFault(tree, e, who) ?? []);
}

function splitOnTree(tree: WorkTree, text: string, faults: string[]) {
	const out: string[] = [];
	for (const piece of commaList(text)) {
		const prev = out.at(-1);
		const joined = `${prev}, ${piece}`;
		if (prev?.includes("#") && !tree.has(split(piece).file)) {
			out[out.length - 1] = joined;
			continue;
		}
		const { file, heading } = split(joined);
		if (
			prev?.includes("#") &&
			heading !== null &&
			isMarkdown(file) &&
			holdsHeading(tree, file, heading)
		)
			faults.push(
				`--governs reads ${piece} two ways: as a file of its own, or as the end of ${file}'s heading "${heading}". List the path element first.`,
			);
		out.push(piece);
	}
	return out;
}

export function governsList(
	flags: Flags,
	root: string,
	faults: string[],
): string[] {
	const text = flagText(flags, "--governs");
	const tree = workTree(root);
	if (typeof tree === "string") {
		if (text) faults.push(tree);
		return [];
	}
	const governs = splitOnTree(tree, text, faults);
	faults.push(
		...governs.flatMap((e) => elementFault(tree, e, "--governs names") ?? []),
	);
	return governs;
}

export function entryIds(flags: Flags, name: string, faults: string[]) {
	const ids = [...new Set(flagList(flags, name))];
	if (flagText(flags, name) && ids.length === 0)
		faults.push(`${name} names no rulings-register entry id, ${ID_FORM}`);
	for (const id of ids)
		if (!ID.test(id))
			faults.push(
				`${name} names rulings-register entry ids, ${ID_FORM}; ${id} is not one`,
			);
	return ids;
}

export const bulleted = (lines: readonly string[]) =>
	lines.map((l) => `  - ${l}`).join("\n");

interface Failed {
	ok: false;
	why: string;
	paths: readonly string[];
}
export type Committed = { ok: true } | Failed;

function governingIds(root: string, paths: readonly string[]): string[] {
	const touched = paths.map((p) => ({ path: p, headings: null }));
	return governingEntries(loadRegister(root), touched).map((e) => e.id);
}

export function commitRulings(
	root: string,
	subject: string,
	paths: readonly string[],
): Committed {
	const ids = governingIds(root, paths);
	const message =
		ids.length > 0 ? `${subject}\n\nRulings: ${ids.join(", ")}` : subject;
	const r = spawnRaw(
		process.execPath,
		[`${coreRoot()}/scripts/commit-paths.js`, "-m", message, "--", ...paths],
		{
			cwd: root,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: NO_TIMEOUT,
		},
	);
	if (r.status === 0) return { ok: true };
	return {
		ok: false,
		why: `${r.error ? `${r.error.message}\n` : ""}${r.stdout}${r.stderr}`,
		paths,
	};
}

export const halfDone = (written: string, f: Failed, cite: string) =>
	`HALF DONE: ${written} is written but not committed — commit-paths.js said:\n${f.why}\nCommit ${f.paths.join(" and ")} by hand, citing ${cite}.`;
