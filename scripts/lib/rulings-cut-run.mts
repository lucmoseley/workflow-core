import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { caught } from "./caught.js";
import { gitOutcome } from "./git.js";
import { relativeUnder } from "./is-under.mts";
import { headingsAt } from "./rulings.mts";
import {
	citedIds,
	citesAny,
	isCitationFile,
	isTestCode,
	type PathPorts,
	renderRows,
	repairGoverns,
	rewriteCitations,
	scriptStage,
} from "./rulings-cut.mts";
import { REGISTER_REL, RETIRED_REL } from "./rulings-paths.mts";
import { retireVanished } from "./rulings-retired.mts";

const SYMLINK_MODE = "120000";

function readOr(file: string): string | null {
	try {
		return fs.readFileSync(file, "utf8");
	} catch (e) {
		if (caught(e).code === "ENOENT") return null;
		throw e;
	}
}

function renameMap(at: string): Map<string, string> {
	const r = gitOutcome(
		["log", "--diff-filter=R", "-M", "--name-status", "--format=", "--reverse"],
		[],
		at,
	);
	const map = new Map<string, string>();
	if (!r.ok) return map;
	for (const line of r.out.split("\n")) {
		const [status, from, to] = line.split("\t");
		if (status?.startsWith("R") && from && to) map.set(from, to);
	}
	return map;
}

function trackedFiles(at: string): string[] {
	const r = gitOutcome(["ls-files", "-s", "-z"], [], at);
	if (!r.ok) throw new Error(`git ls-files failed: ${r.why}`);
	return r.out
		.split("\0")
		.filter((row) => row !== "" && !row.startsWith(`${SYMLINK_MODE} `))
		.map((row) => row.slice(row.indexOf("\t") + 1));
}

function presentIn(files: readonly string[]): (rel: string) => boolean {
	const held = new Set(files);
	for (const f of files)
		for (let i = f.indexOf("/"); i > 0; i = f.indexOf("/", i + 1))
			held.add(f.slice(0, i));
	return (rel) => held.has(rel.endsWith("/") ? rel.slice(0, -1) : rel);
}

function linkTarget(at: string, rel: string): string | null {
	try {
		return relativeUnder(
			fs.realpathSync(at),
			fs.realpathSync(path.join(at, rel)),
		);
	} catch (e) {
		if (caught(e).code === "ENOENT") return null;
		throw e;
	}
}

function pathPorts(at: string): PathPorts {
	let renames: Map<string, string> | null = null;
	const exists = presentIn(trackedFiles(at));
	return {
		exists,
		headings: (rel) => {
			const text = readOr(path.join(at, rel));
			if (text === null) return null;
			const lines = text.split("\n").map((_, i) => i + 1);
			return headingsAt(text, lines);
		},
		renamed: (rel) => {
			renames ??= renameMap(at);
			const seen = new Set<string>();
			let next = renames.get(rel);
			while (next && !exists(next) && !seen.has(next)) {
				seen.add(next);
				next = renames.get(next);
			}
			if (next && exists(next)) return next;
			const target = linkTarget(at, rel);
			return target !== null && exists(target) ? target : null;
		},
	};
}

function rewriteTree(
	at: string,
	files: readonly string[],
	removed: ReadonlyMap<string, string | null>,
): string[] {
	const out: string[] = [];
	for (const rel of files.filter(isCitationFile)) {
		const file = path.join(at, rel);
		const text = readOr(file);
		if (text === null || !citesAny(text, removed)) continue;
		if (isTestCode(rel)) {
			for (const c of citedIds(text, removed))
				out.push(
					`${rel}:${c.line}: ${c.id} is removed and cited in a test: delete or re-point it by hand`,
				);
			continue;
		}
		const r = rewriteCitations(text, removed, rel.endsWith(".json"));
		if (r.text !== text) writeFileAtomic(file, r.text);
		if (r.rewritten > 0)
			out.push(`${rel}: ${r.rewritten} citation(s) rewritten`);
		for (const l of r.left)
			out.push(
				`${rel}:${l.line}: ${l.id} is removed and cited in prose: delete or re-point it by hand`,
			);
	}
	return out;
}

const registerFile = (at: string) => path.join(at, REGISTER_REL);
const retiredFile = (at: string) => path.join(at, RETIRED_REL);

function writeRegister(at: string, before: string, after: string): void {
	const was = readOr(retiredFile(at)) ?? "";
	const retired = retireVanished(was, before, after);
	writeFileAtomic(registerFile(at), after);
	if (retired !== was)
		writeFileAtomic(retiredFile(at), retired, { mkdir: true });
}

export function runScriptStage(at: string): string[] {
	const text = readOr(registerFile(at));
	if (text === null) return ["No rulings register here: nothing to cut."];
	const cut = scriptStage(text);
	const { rows, repairs } = repairGoverns(cut.rows, pathPorts(at));
	writeRegister(at, text, renderRows(rows));
	const kept = rows.filter((r) => typeof r.id === "string").length;
	return [
		`Kept ${kept} entr(ies); removed ${cut.removed.size}.`,
		...repairs.flatMap((r) => [
			...(r.from.join("\n") === r.to.join("\n")
				? []
				: [
						`${r.id}: governs repaired from ${JSON.stringify(r.from)} to ${JSON.stringify(r.to)}`,
					]),
			...r.unresolved.map(
				(g) => `${r.id}: governs ${g} names no file or heading in this tree`,
			),
		]),
		...rewriteTree(at, trackedFiles(at), cut.removed),
	];
}
