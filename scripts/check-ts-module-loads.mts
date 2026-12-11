#!/usr/bin/env node
// workflow-core#6160
import path from "node:path";
import type * as Ts from "typescript";
import { readChangedPaths } from "./lib/changed-paths.mts";
import type { CheckSpec, Ctx, FaultItem, Sides } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { dataOrThrow, readText } from "./lib/file-read.js";
import { hostPackage } from "./lib/host-package.js";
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

function skipUntouched(ctx: Ctx) {
	if (sidePaths(ctx).length === 0)
		ctx.skip("this commit changes no .ts file, so it adds no .ts module load.");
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
	const loaded = hostPackage("typescript", import.meta.dirname);
	if (!loaded.ok) {
		const message = `did not run: ${loaded.message} No .ts module load was judged.`;
		ctx.say(`WARN ${message}`);
		ctx.warn("NOT-RUN", message);
		return { noun: "run(s) skipped" };
	}
	const ts: typeof Ts = loaded.module;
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
		okLine: `${scanned} .ts file(s) read — every module load is a named import or a require typed as typeof import of its own path, and spells its extension.`,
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
		refuse: skipUntouched,
		settle,
	},
	run,
};

if (import.meta.main) runCheck(SPEC);
