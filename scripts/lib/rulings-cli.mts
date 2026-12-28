import path from "node:path";
import { NO_TIMEOUT, spawnRaw } from "./child-spawn.js";
import { flagValue } from "./cli-args.js";
import { readText } from "./file-read.js";
import { gitOutcome } from "./git.js";
import {
	isHeadingIn,
	isMarkdown,
	opensPath,
	parseTypedGoverns,
	splitPath,
	type WorkTree,
} from "./governs-list.mts";
import { lastEntry } from "./list-entry.mts";
import { governingEntries, headingsAt, loadRegister } from "./rulings.mts";
import { ID, ID_FORM } from "./rulings-paths.mts";
import { coreRoot } from "./script-path.js";

export type Flags = Record<string, string | true>;

export const flagText = (flags: Flags, name: string) =>
	(flagValue(flags, name) ?? "").trim();

export const flagList = (flags: Flags, name: string) =>
	flagText(flags, name)
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);

function readHeadings(file: string): string[] {
	const read = readText(file);
	if (read.state !== "read") return [];
	return headingsAt(
		read.data,
		read.data.split("\n").map((_, i) => i + 1),
	);
}

export function readWorkTree(root: string): WorkTree | string {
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

function unwrittenPiece(heading: string): string {
	const last = lastEntry(heading.split(","), "a split's last piece").trim();
	return heading.includes(",") && opensPath(last)
		? `; if ${last} is a path, it is not a file in the work tree`
		: "";
}

function elementFault(tree: WorkTree, element: string, who: string) {
	const { file, heading } = splitPath(element);
	const isInTree = tree.has(file); // ruling:R8375-1
	if (!isInTree)
		return `${who} ${element}, but ${file} is not a file in the work tree (tracked, or untracked and not ignored)`;
	if (heading !== null && isMarkdown(file) && !isHeadingIn(tree, file, heading))
		return `${who} ${element}, but ${file} holds no heading "${heading}"${unwrittenPiece(heading)}`;
	return null;
}

export const governsFaults = (
	tree: WorkTree,
	elements: readonly string[],
	who: string,
) => elements.flatMap((e) => elementFault(tree, e, who) ?? []);

export function governsList(
	flags: Flags,
	root: string,
	faults: string[],
): string[] {
	const text = flagText(flags, "--governs");
	const tree = readWorkTree(root);
	if (typeof tree === "string") {
		if (text) faults.push(tree);
		return [];
	}
	const { governs, faults: twoWays } = parseTypedGoverns(text, tree);
	faults.push(...twoWays, ...governsFaults(tree, governs, "--governs names"));
	return governs;
}

export function parseNewKeys(raw: readonly string[], faults: string[]) {
	const keys: Record<string, string[]> = {};
	for (const spec of raw) {
		const at = spec.indexOf("=");
		const key = (at < 0 ? spec : spec.slice(0, at)).trim();
		const syns = at < 0 ? [] : spec.slice(at + 1).split("|");
		const words = syns.map((s) => s.trim()).filter(Boolean);
		if (!key || words.length === 0)
			faults.push(
				`--new-key "${spec}" must be <key>=<synonym>|<synonym>…, with at least one synonym`,
			);
		else keys[key] = words;
	}
	return keys;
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
	body = "",
): Committed {
	const ids = governingIds(root, paths);
	const trailer = ids.length > 0 ? `Rulings: ${ids.join(", ")}` : "";
	const message = [subject, body, trailer].filter(Boolean).join("\n\n");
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
	};
}

export const halfDone = (written: string, f: Failed, next: string) =>
	`HALF DONE: ${written} is written but not committed — commit-paths.js said:\n${f.why}\n${next}`;
