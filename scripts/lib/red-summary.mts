import fs from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { writeFileAtomic } from "./atomic-write.js";
import { ignoreFailure, orFallback } from "./caught.js";

export const RED_SUMMARY_ENV = "WFC_RED_SUMMARY_FILE";

// #7975
const PREFIX = "RED FAIL";

// guess, #7975
const ENTRIES_KEPT = 6;
const DIFF_LINES_KEPT = 10;
const MESSAGE_CHARS = 160;

interface RedEntry {
	where: string;
	message: string;
	diff?: string;
}

interface RedRun {
	failed: number;
	tests: number;
	entries: RedEntry[];
}

interface ErrorLike {
	name?: unknown;
	message?: unknown;
	diff?: unknown;
}

export interface RedModule {
	moduleId?: string;
	errors?: () => readonly unknown[];
	children: {
		allTests: () => Iterable<{
			fullName?: string;
			name?: string;
			result?: () => { state?: string; errors?: readonly unknown[] };
		}>;
	};
}

const plain = (text: unknown) => stripVTControlCharacters(String(text ?? ""));

function headline(error: unknown): string {
	const e = (error ?? {}) as ErrorLike;
	const said = plain(typeof e === "object" ? e.message : error)
		.split("\n")
		.map((l) => l.trim())
		.find(Boolean);
	const name = typeof e.name === "string" ? e.name : "";
	let line = said || name || "no message";
	if (said && name && !said.startsWith(name)) line = `${name}: ${said}`;
	return line.length > MESSAGE_CHARS
		? `${line.slice(0, MESSAGE_CHARS - 1)}…`
		: line;
}

function entryOf(where: string, error: unknown): RedEntry {
	const diff = (error as ErrorLike | undefined)?.diff;
	return {
		where,
		message: headline(error),
		...(typeof diff === "string" && diff.trim() ? { diff: plain(diff) } : {}),
	};
}

export function collectRed(
	modules: readonly RedModule[],
	unhandled: readonly unknown[],
	rel: (moduleId: string) => string,
): RedRun | null {
	let tests = 0;
	let failed = 0;
	const entries: RedEntry[] = [];
	for (const module of modules) {
		const file = module.moduleId ? rel(module.moduleId) : "(unknown file)";
		for (const error of module.errors?.() ?? [])
			entries.push(entryOf(`${file} (the file itself)`, error));
		for (const test of module.children.allTests()) {
			tests++;
			const result = test.result?.();
			if (result?.state !== "failed") continue;
			failed++;
			entries.push(
				entryOf(
					`${file} > ${test.fullName || test.name || "(unnamed test)"}`,
					result.errors?.[0],
				),
			);
		}
	}
	for (const error of unhandled)
		entries.push(entryOf("unhandled error", error));
	return entries.length > 0 ? { failed, tests, entries } : null;
}

function formatRedSummary(run: RedRun, log: string | null): string[] {
	const outside = run.entries.length - run.failed;
	const lines = [
		`${PREFIX} SUMMARY (#7975): ${run.failed} of ${run.tests} tests failed${outside > 0 ? `, ${outside} error(s) outside a test` : ""}; full output: ${log ?? "the lines above"}`,
	];
	const kept = run.entries.slice(0, ENTRIES_KEPT);
	const diffed = kept.find((e) => e.diff);
	for (const entry of kept) {
		lines.push(`${PREFIX} ${entry.where} — ${entry.message}`);
		if (entry !== diffed || !entry.diff) continue;
		const diff = entry.diff.split("\n").filter((l) => l.trim());
		for (const line of diff.slice(0, DIFF_LINES_KEPT))
			lines.push(`${PREFIX} | ${line}`);
		if (diff.length > DIFF_LINES_KEPT)
			lines.push(
				`${PREFIX} | … ${diff.length - DIFF_LINES_KEPT} more diff line(s)`,
			);
	}
	const left = run.entries.length - kept.length;
	if (left > 0) lines.push(`${PREFIX} … and ${left} more`);
	return lines;
}

export function saveRedSummary(file: string | undefined, run: RedRun | null) {
	if (!file || !run) return;
	writeFileAtomic(file, `${JSON.stringify(run)}\n`);
}

function takeRedSummary(file: string): RedRun | null {
	const run = orFallback(
		() => JSON.parse(fs.readFileSync(file, "utf8")) as RedRun,
		null,
	);
	clearRedSummary(file);
	return run && Array.isArray(run.entries) && run.entries.length > 0
		? run
		: null;
}

export function printRedSummary(file: string, log: string | null) {
	const run = takeRedSummary(file);
	if (run) process.stdout.write(`${formatRedSummary(run, log).join("\n")}\n`);
}

export function clearRedSummary(file: string) {
	ignoreFailure(() => fs.rmSync(file, { force: true }));
}
