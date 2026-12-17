#!/usr/bin/env node
// #6160
import path from "node:path";
import { readChangedPaths } from "./lib/changed-paths.mts";
import type { CheckSpec, Ctx, FaultItem, Sides } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import {
	buildAddedCommonjsRefusal,
	COMMONJS_PROGRAM,
} from "./lib/commonjs-program.mts";
import { coreOwnedPaths } from "./lib/core-owned-files.js";
import { dataOrThrow, readText } from "./lib/file-read.js";
import { gitTopLevel } from "./lib/host-root.js";
import { hostTypescript, warnNotRun } from "./lib/host-typescript.mts";
import { tableRowCells } from "./lib/markdown-table.mts";
import { globMatches } from "./lib/pathspec-glob.js";
import { LOCAL_REL } from "./lib/review-standards.js";
import { readRuleTextOr } from "./lib/rule-text.js";
import { scriptPath } from "./lib/script-path.js";
import { readTrackedScripts } from "./lib/tracked-scripts.js";
import {
	kindSays,
	moduleLoadFindings,
	remedyFor,
} from "./lib/ts-module-loads.mts";

interface Site {
	readonly file: string;
	readonly line: number;
}

const TAG = "TS-MODULE-LOAD";

const ADDED_TAG = "ADDED-COMMONJS";

const LIST = "--list";

const COUNT = "--count";

const inScope = (rel: string) => rel.endsWith(".ts") && !rel.endsWith(".d.ts");

const changed = new WeakMap<Ctx, ReturnType<typeof readChangedPaths>>();

const changedOnce = (ctx: Ctx) => {
	const known = changed.get(ctx);
	if (known) return known;
	const read = readChangedPaths(ctx);
	changed.set(ctx, read);
	return read;
};

function sidePaths(ctx: Ctx) {
	const { paths, renames } = changedOnce(ctx);
	return [...paths, ...renames.values()].filter(inScope);
}

const isSwitchRow = (cells: string[]) =>
	cells.some((c) => /§N1(?![0-9])/.test(c)) &&
	cells.some((c) =>
		/^(?:off|switch-off|exception|excepted|except paths)$/i.test(c),
	);

function changesSection(text: string): string[] {
	const lines: string[] = [];
	let inChanges = false;
	for (const line of text.split("\n")) {
		if (/^##\s/.test(line)) inChanges = /^##\s+Changes\b/.test(line);
		else if (inChanges) lines.push(line);
	}
	return lines;
}

function readSwitchedOff(ctx: Ctx): string[] {
	const file = path.join(gitTopLevel(process.cwd()), LOCAL_REL);
	const read = readText(file);
	if (read.state === "absent") return [];
	if (read.state === "unreadable") {
		const message = `read no §N1 switch: ${LOCAL_REL} is unreadable (${read.message}), so every added program is judged.`;
		ctx.say(`WARN: ${message}`);
		ctx.warn("UNREAD-SWITCH", message);
		return [];
	}
	const globs: string[] = [];
	let pathColumn = -1;
	let inTable = false;
	for (const line of changesSection(read.data)) {
		if (!line.trim().startsWith("|")) {
			inTable = false;
			continue;
		}
		const cells = tableRowCells(line);
		if (!inTable) {
			inTable = true;
			pathColumn = cells.findIndex((c) => /^(?:paths?|scope)$/i.test(c));
			continue;
		}
		const paths = cells[pathColumn];
		if (paths === undefined || !isSwitchRow(cells)) continue;
		for (const [, glob] of paths.matchAll(/`([^`]+)`/g))
			if (glob) globs.push(glob);
	}
	return globs;
}

function judgeAdded(ctx: Ctx) {
	const { added } = changedOnce(ctx);
	const core = new Set(coreOwnedPaths());
	const programs = [...added].filter(
		(rel) => COMMONJS_PROGRAM.test(rel) && !core.has(rel),
	);
	if (programs.length === 0) return { programs: 0, refused: 0 };
	const off = readSwitchedOff(ctx);
	const refused = programs.filter(
		(rel) => !off.some((glob) => globMatches(glob, rel)),
	);
	for (const rel of refused) {
		const message = buildAddedCommonjsRefusal(rel);
		ctx.say(message);
		ctx.fail(ADDED_TAG, message, { file: rel });
	}
	return { programs: programs.length, refused: refused.length };
}

function judgeRange(ctx: Ctx) {
	const { programs, refused } = judgeAdded(ctx);
	if (sidePaths(ctx).length > 0) return;
	if (refused > 0) return { noun: "CommonJS program(s) or library(ies) added" };
	if (programs > 0)
		ctx.skip(
			"this range changes no .ts file, and a local changes-table row switches §N1 off for each program it adds.",
		);
	ctx.skip(
		"this range changes no .ts file and adds no .js, .cjs or .mjs program of its own.",
	);
}

function countIn(
	envelope: Record<string, unknown> | undefined,
	file: string,
): number {
	const findings = envelope?.findings;
	if (!Array.isArray(findings)) return 0;
	return findings.filter(
		(f) => typeof f === "object" && f !== null && f.file === file,
	).length;
}

function settle(ctx: Ctx, added: FaultItem[], { baseline, staged }: Sides) {
	const { renames } = changedOnce(ctx);
	const refuse = added.filter((f) => {
		const item = f.item;
		const file =
			typeof item === "object" && item !== null && "file" in item
				? String(item.file)
				: "";
		return countIn(staged, file) > countIn(baseline, renames.get(file) ?? file);
	});
	return {
		refuse,
		remedy: [
			"A touched .ts file may not hold more such loads than it did. The rule:",
			...readRuleTextOr(
				"ts-module-load",
				"A .ts file loads a module by a named import, or by a require typed `typeof import` of its own path",
				"check-ts-module-loads",
			).split("\n"),
		],
	};
}

function printList(ctx: Ctx, byModule: Map<string, Site[]>, total: number) {
	const groups = [...byModule].sort(
		([a, x], [b, y]) => y.length - x.length || a.localeCompare(b),
	);
	for (const [module, sites] of groups) {
		const files = new Set(sites.map((s) => s.file));
		ctx.say(`${module} — ${sites.length} load(s) in ${files.size} file(s)`);
		for (const s of sites) ctx.say(`  ${s.file}:${s.line}`);
	}
	ctx.say(`Total: ${total} load(s) across ${groups.length} module(s).`);
}

function run(ctx: Ctx) {
	const loaded = hostTypescript(import.meta.dirname);
	if (!loaded.ok) {
		warnNotRun(
			ctx,
			`did not run: ${loaded.message} No .ts module load was judged.`,
		);
		return { noun: "run(s) skipped" };
	}
	const { ts } = loaded;
	const { root, files } = readTrackedScripts(ctx, inScope, "");
	const byModule = new Map<string, Site[]>();
	let total = 0;
	let scanned = 0;
	for (const rel of files) {
		const source = dataOrThrow(readText(path.join(root, rel)));
		if (source === null) continue;
		scanned++;
		for (const f of moduleLoadFindings(ts, rel, source)) {
			total++;
			byModule.set(f.module, [
				...(byModule.get(f.module) ?? []),
				{ file: rel, line: f.line },
			]);
			const message = `${rel}:${f.line} ${f.kind}: \`${f.text}\` ${kindSays(f)}. Fix: ${remedyFor(f)}.`;
			if (!ctx.has(LIST) && !ctx.has(COUNT) && !ctx.side) ctx.say(message);
			ctx.fail(TAG, message, {
				file: rel,
				line: f.line,
				kind: f.kind,
				module: f.module,
				text: f.text,
				nth: f.nth,
			});
		}
	}
	if (ctx.has(LIST)) printList(ctx, byModule, total);
	return {
		okLine: `${scanned} .ts file(s) read.`,
		noun: "module load(s) breaching §X12",
		data: { scanned, total },
	};
}

export const SPEC: CheckSpec = {
	name: "ts-module-loads",
	usage: `node ${scriptPath("check-ts-module-loads.mts")} [${LIST} | ${COUNT}] [--json] [--warn] [--root <dir>] [--against <rev>]`,
	valueFlags: ["--root"],
	flags: [LIST, COUNT],
	against: {
		profile: "ts-module-loads",
		materialise: "blobs",
		pathspecs: sidePaths,
		refuse: judgeRange,
		settle,
	},
	run,
};

if (import.meta.main) runCheck(SPEC);
