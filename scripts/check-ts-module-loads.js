#!/usr/bin/env node
// workflow-core#6160
const fs = require("node:fs");
const path = require("node:path");
const { runCheck, errMessage } = require("./lib/check.js");
const { readChangedPaths } = require("./lib/changed-paths.js");
const { hostPackage } = require("./lib/host-package.js");
const { readRuleTextOr } = require("./lib/rule-text.js");
const { readTrackedScripts } = require("./lib/tracked-scripts.js");
const { scriptPath } = require("./lib/script-path.js");
const {
	kindSays,
	moduleLoadFindings,
	remedyFor,
} = require("./lib/ts-module-loads.js");

/** @typedef {import("./lib/check.js").Ctx} Ctx */
/** @typedef {import("./lib/ts-module-loads.js").LoadFinding} LoadFinding */

const TAG = "TS-MODULE-LOAD";

const LIST = "--list";

const COUNT = "--count";

const inScope = (/** @type {string} */ rel) =>
	rel.endsWith(".ts") && !rel.endsWith(".d.ts");

/** @type {WeakMap<Ctx, ReturnType<typeof readChangedPaths>>} */
const changed = new WeakMap();

/** @param {Ctx} ctx */
const changedOnce = (ctx) => {
	const known = changed.get(ctx);
	if (known) return known;
	const read = readChangedPaths(ctx);
	changed.set(ctx, read);
	return read;
};

/** @param {Ctx} ctx */
function sidePaths(ctx) {
	const { paths, renames } = changedOnce(ctx);
	return [...paths, ...renames.values()].filter(inScope);
}

/** @param {Ctx} ctx */
function skipUntouched(ctx) {
	if (sidePaths(ctx).length === 0)
		ctx.skip("this commit changes no .ts file, so it adds no .ts module load.");
}

/**
 * @param {Record<string, unknown> | undefined} envelope
 * @param {string} file
 * @returns {number}
 */
function countIn(envelope, file) {
	const findings = envelope?.findings;
	if (!Array.isArray(findings)) return 0;
	return findings.filter(
		(f) => typeof f === "object" && f !== null && f.file === file,
	).length;
}

/**
 * @param {Ctx} ctx
 * @param {import("./lib/check.js").FaultItem[]} added
 * @param {import("./lib/check.js").Sides} sides
 */
function settle(ctx, added, { baseline, staged }) {
	const { renames } = changedOnce(ctx);
	const refuse = added.filter((f) => {
		const item = /** @type {Record<string, unknown>} */ (f.item);
		const file = String(item.file);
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

/**
 * @param {Ctx} ctx
 * @param {Map<string, { file: string, line: number }[]>} byModule
 * @param {number} total
 */
function printList(ctx, byModule, total) {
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

/** @param {Ctx} ctx */
function run(ctx) {
	const loaded = hostPackage("typescript", __dirname);
	if (!loaded.ok) {
		const message = `did not run: ${loaded.message} No .ts module load was judged.`;
		ctx.say(`WARN ${message}`);
		ctx.warn("NOT-RUN", message);
		return { noun: "run(s) skipped" };
	}
	/** @type {typeof import("typescript")} */
	const ts = loaded.module;
	const { root, files } = readTrackedScripts(ctx, inScope, "");
	/** @type {Map<string, { file: string, line: number }[]>} */
	const byModule = new Map();
	let total = 0;
	for (const rel of files) {
		let source = "";
		try {
			source = fs.readFileSync(path.join(root, rel), "utf8");
		} catch (e) {
			return ctx.broken(
				`could not read the tracked file ${rel}: ${errMessage(e)}.`,
			);
		}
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
		okLine: `${files.length} .ts file(s) read — every module load is a named import or a require typed as typeof import of its own path.`,
		noun: "untyped or hand-shaped module load(s)",
		data: { scanned: files.length, total },
	};
}

/** @type {import("./lib/check.js").CheckSpec} */
const SPEC = {
	name: "ts-module-loads",
	usage: `node ${scriptPath("check-ts-module-loads.js")} [${LIST} | ${COUNT}] [--json] [--warn] [--root <dir>] [--against <rev>]`,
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

module.exports = { SPEC };
if (require.main === module) runCheck(SPEC);
