import fs from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { writeFileAtomic } from "./atomic-write.js";
import { readJson } from "./file-read.js";

export const RED_SUMMARY_ENV = "WFC_RED_SUMMARY_FILE";

// workflow-core#7975
const PREFIX = "RED FAIL";

// guess, workflow-core#7975: header, entries, diff and two overflow lines fill a tail -20 with TEST LOG
const ENTRIES_KEPT = 6;
const DIFF_LINES_KEPT = 10;
// guess, workflow-core#7975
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

interface RedTest {
	fullName?: string;
	name?: string;
	result?: () => { state?: string; errors?: readonly unknown[] };
}

export interface RedModule {
	moduleId?: string;
	errors?: () => readonly unknown[];
	children: { allTests: () => Iterable<RedTest> };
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
		`${PREFIX} SUMMARY (workflow-core#7975): ${run.failed} of ${run.tests} tests failed${outside > 0 ? `, ${outside} error(s) outside a test` : ""}; full output: ${log ?? "the lines above"}`,
	];
	const diffed = run.entries.find((e) => e.diff);
	const kept = run.entries.slice(0, ENTRIES_KEPT);
	if (diffed && !kept.includes(diffed)) kept[ENTRIES_KEPT - 1] = diffed;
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

interface Writer {
	write: (text: string) => unknown;
}

const isEntry = (e: unknown): e is RedEntry => {
	const x = e as Partial<Record<keyof RedEntry, unknown>> | null;
	return (
		typeof x?.where === "string" &&
		typeof x.message === "string" &&
		(x.diff === undefined || typeof x.diff === "string")
	);
};

function asRedRun(data: unknown): RedRun | null {
	const x = data as Partial<Record<keyof RedRun, unknown>> | null;
	if (
		typeof x?.failed !== "number" ||
		typeof x.tests !== "number" ||
		!Array.isArray(x.entries) ||
		x.entries.length === 0 ||
		!x.entries.every(isEntry)
	)
		return null;
	return { failed: x.failed, tests: x.tests, entries: x.entries };
}

export function handRedSummary(
	file: string | undefined,
	collect: () => RedRun | null,
	out: Writer = process.stdout,
) {
	if (!file) return;
	try {
		const run = collect();
		if (run) writeFileAtomic(file, `${JSON.stringify(run)}\n`);
	} catch (error) {
		out.write(
			`${PREFIX} SUMMARY UNWRITTEN (workflow-core#7975) — this red run ends without its short summary; read the failures above: ${error}\n`,
		);
	}
}

function takeRedSummary(file: string, err: Writer): RedRun | null {
	const read = readJson(file);
	clearRedSummary(file, err);
	if (read.state === "absent") return null;
	const run = read.state === "read" ? asRedRun(read.data) : null;
	if (!run)
		err.write(
			`the red run's summary at ${file} would not read (${read.state === "unreadable" ? read.message : "malformed"}), so this run ends without it — read the failures above\n`,
		);
	return run;
}

export function printRedSummary(
	file: string,
	log: string | null,
	{
		out = process.stdout,
		err = process.stderr,
	}: { out?: Writer; err?: Writer } = {},
) {
	const run = takeRedSummary(file, err);
	if (run) out.write(`${formatRedSummary(run, log).join("\n")}\n`);
}

export function clearRedSummary(file: string, err: Writer = process.stderr) {
	try {
		fs.rmSync(file, { force: true });
	} catch (error) {
		err.write(
			`the red-run summary at ${file} not removed (${String(error)}) — a later run may print this run's failures\n`,
		);
	}
}
