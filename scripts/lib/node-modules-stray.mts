import path from "node:path";
import type { CoreContext } from "./core-contract.js";
import { existingDir } from "./existing-dir.mts";
import { isInsideAnyRepo } from "./git-tree.js";
import type { Decision } from "./guard-entry.js";
import { fallbackDeny } from "./guard-verdict.js";
import { perCommand } from "./per-command.mts";
import { SCRATCH_DIR } from "./scratch-dir.js";
import {
	type Command,
	parseCommand,
	type WriteTarget,
	walkCommands,
} from "./shell-parse.js";
import { literal } from "./shell-words.js";
import { treeOr } from "./tree-or.js";

const NODE_MODULES = "node_modules";

const MAY_CREATE = /node_modules|--prefix|-C\b/;

const CREATORS = new Set(["ln", "mkdir", "cp", "mv"]);

function createdModules(p: string, ctx: CoreContext): string | null {
	const parts = p.split("/");
	const at = parts.indexOf(NODE_MODULES);
	if (at < 0) return null;
	const nm = parts.slice(0, at + 1).join("/");
	if (nm !== p && ctx.statKind(nm) === "dir") return null;
	return nm;
}

function rowSpelling(t: WriteTarget, cmd: Command, ctx: CoreContext) {
	const typed = literal(t.target, cmd.spans).text;
	if (!t.path) {
		ctx.log(`${typed} did not resolve to a path — allowed unchecked`);
		return null;
	}
	const nm = createdModules(t.path, ctx);
	if (nm === null) return null;
	if (isInsideAnyRepo(existingDir(path.dirname(nm), ctx.statKind))) return null;
	return typed === nm ? nm : `${typed} (creates ${nm})`;
}

function straySpelling(cmd: Command, ctx: CoreContext): string | null {
	const rows = cmd
		.writeTargets(undefined, undefined, { creates: true })
		.filter((t) => t.mode === "write");
	const head = path.basename(literal(cmd.words[0] ?? "", cmd.spans).text);
	if (
		CREATORS.has(head) &&
		cmd.segment.includes(NODE_MODULES) &&
		rows.length === 0
	)
		ctx.log(`${head}'s destination did not resolve — allowed unchecked`);
	for (const t of rows) {
		const shown = rowSpelling(t, cmd, ctx);
		if (shown !== null) return shown;
	}
	return null;
}

export function decide(command: string, ctx: CoreContext): Decision | null {
	if (!MAY_CREATE.test(command)) return null;
	const parsed = parseCommand(command, ctx.vars);
	const strayIn = perCommand((cmd: Command) => straySpelling(cmd, ctx));
	let stray: string | null = null;
	const fell = walkCommands(
		parsed,
		(cmd) => {
			stray ??= strayIn(cmd);
		},
		{ ...ctx, bareRedirects: true, judged: (cmd) => strayIn(cmd) !== null },
	);
	if (fell !== null) return fallbackDeny(ctx, fell);
	return stray === null ? null : { deny: ctx.corePaths(refusal(stray, ctx)) };
}

function refusal(stray: string, ctx: CoreContext) {
	const root = treeOr(ctx, null)?.root ?? ctx.root;
	return `Refused: this creates a \`node_modules\` outside every git work tree — ${stray}

Node resolves a package by walking up through every ancestor directory, so a \`node_modules\` in a shared directory such as \`/tmp\` reroutes module resolution for every process and test sandbox below it, in every session (workflow-core#6628). Put the probe under your tree's scratch directory, which resolves the tree's own dependencies with no link:

    ${root}/${SCRATCH_DIR}<name>/

or set \`NODE_PATH=${root}/node_modules\` on that one command.`;
}

export const field = "command";
export const noun = "write";
