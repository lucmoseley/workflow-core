#!/usr/bin/env node

import fs from "node:fs";
import { createRequire } from "node:module";
import { caught } from "./lib/caught.js";
import type { CheckSpec } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { recordedLines } from "./lib/commit-message.js";
import { COPIES_IF_HELD, HELPERS } from "./lib/core-helpers.mts";
import { gitOutcome } from "./lib/git.js";
import { INDEX_REV, readBlobText } from "./lib/git-blob-text.mts";
import type { anchorVerdict, Side } from "./lib/ruling-anchors.mts";
import { logNonPasses } from "./lib/ruling-check-log.mts";
import { parseTies } from "./lib/ruling-ties.mts";
import { EFFECTS, parseRegister } from "./lib/rulings.mts";
import {
	ANCHORS_REL,
	DELEGATED_REL,
	ID_FORM,
	KEYS_REL,
	REGISTER_REL,
} from "./lib/rulings-paths.mts";
import { isCoreRepo } from "./lib/script-path.js";

const require = createRequire(import.meta.url);
const anchorsLib = (): typeof import("./lib/ruling-anchors.mts") =>
	require("./lib/ruling-anchors.mts");

const REV: Record<Side, string> = { head: "HEAD", index: INDEX_REV };

const show = (side: Side, rel: string): string => readBlobText(REV[side], rel);

const registerAt = (side: Side) =>
	parseRegister(show(side, REGISTER_REL), show(side, KEYS_REL));

const overrideIds = () =>
	new Set(
		(process.env.WFC_RULING_EDIT ?? "")
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean),
	);

const ANCHORED = /^[-+].*(?<![\w-])ruling:R\d/m;
const DIFF_PATH = /^(?:\+\+\+ b|--- a)\/(.+)$/gm;

function tiesTouched(diff: string): boolean {
	const touched = new Set([...diff.matchAll(DIFF_PATH)].map((m) => m[1]));
	if ([ANCHORS_REL, DELEGATED_REL, REGISTER_REL].some((p) => touched.has(p)))
		return true;
	return parseTies(show("head", ANCHORS_REL)).rows.some((r) =>
		touched.has(r.path),
	);
}

const GUIDE = `An anchored line passes moved, re-indented or renamed, never changed or deleted. It also passes split, its text unchanged, across consecutive lines that between them keep each of its anchors: to change a sentence on a line that states several rulings without changing any of them, first commit a split that puts each anchor on the line stating its ruling, then edit the unanchored line in a later commit. Where the edit changes nothing the ruling states and the ruling is a recommended pick or a delegated decision, keep the anchor on the edited line and add the line \`Stands: <id> — <what changed>\`, one id a line, which code review checks against the diff. To change the rule it carries, supersede it in this commit: record the new ruling (record-ruling --supersedes <old>, which deletes the old entry and names it in the new one's supersedes, or record-delegated-decision --supersedes for a delegated decision's id), anchor the new line \`ruling:<new>\`, and add the trailer \`Supersedes: <old> -> <new>\`. From an entry binding only on its goal (a recommended pick), depart from its means as \`<id> departed from its means — <effect>: <reason>\`, the effect one of ${EFFECTS.join(", ")} and the reason naming the goal it keeps. Where neither fits, ask the founder a /wayfinder round (takes:wayfinder, never takes:human) whose options are rulings, never commands; once he answers, run record-ruling <n> --question <q> --source <his answer's comment link> --supersedes <old> with the --statement and --words its usage names, anchor and trailer as above, and commit and land the change yourself. WFC_RULING_EDIT=<id>[,<id>…] is the founder's own override, for a change he wants made with no ruling recorded: never a round option's act. An <id> is ${ID_FORM}.`; // ruling:R8374-1 ruling:R8463-1

type Ctx = Parameters<CheckSpec["run"]>[0];

function reportVerdict(ctx: Ctx, verdict: ReturnType<typeof anchorVerdict>) {
	const unlogged = logNonPasses(process.cwd(), "anchor", verdict.nonPasses);
	for (const r of verdict.reports) {
		ctx.warn("STALE-RULING-ANCHOR", r, {}, `STALE-RULING-ANCHOR ${r}`);
		ctx.say(`Stale ruling anchor: ${r}`);
	}
	if (verdict.refusals.length === 0 && verdict.reports.length === 0)
		return {
			okLine: `${
				verdict.checked > 0
					? `${verdict.checked} changed anchored line(s) or value(s), each split, still standing, superseded, departed from or overridden.`
					: "every anchored line staged keeps a twin carrying its ids."
			}${unlogged ? ` ${unlogged}` : ""}`,
		};
	if (unlogged) ctx.say(unlogged);
	if (verdict.refusals.length === 0)
		return {
			noun: "stale ruling anchor row(s)",
			count: verdict.reports.length,
		};
	ctx.say("This commit changes a line or value a ruling anchors:");
	for (const r of verdict.refusals) {
		ctx.fail("RULING-ANCHOR", r, { key: `RULING-ANCHOR ${r}` });
		ctx.say(`  - ${r}`);
	}
	ctx.say("");
	ctx.say(GUIDE);
	return { noun: "ruling anchor fault(s)", count: verdict.refusals.length };
}

export const SPEC: CheckSpec = {
	name: "ruling-anchors",
	usage: "node check-ruling-anchors.mts <message-file> [--json] [--warn]",
	run(ctx) {
		const [messageFile] = ctx.args;
		if (messageFile === undefined)
			return ctx.broken(
				"no message file given.\nusage: node check-ruling-anchors.mts <message-file>",
			);
		const diffRead = gitOutcome(
			[
				"diff",
				"--cached",
				"-U0",
				"--no-renames",
				"--no-color",
				"--no-ext-diff",
			],
			[],
		);
		if (!diffRead.ok)
			return ctx.broken(`reading the staged diff failed: ${diffRead.why}`);
		const diff = diffRead.out;
		let touched: boolean;
		try {
			touched = ANCHORED.test(diff) || tiesTouched(diff);
		} catch (e) {
			return ctx.broken(caught(e).message);
		}
		if (!touched)
			return {
				okLine: `no anchored line, ${ANCHORS_REL}, ${DELEGATED_REL}, ${REGISTER_REL} or path a row ties staged.`,
			};
		let message: string;
		try {
			message = recordedLines(fs.readFileSync(messageFile, "utf8")).join("\n");
		} catch (e) {
			return ctx.broken(
				`cannot read the message file ${messageFile} — ${caught(e).message}`,
			);
		}
		let verdict: ReturnType<typeof anchorVerdict>;
		try {
			verdict = anchorsLib().anchorVerdict({
				diff,
				message,
				head: registerAt("head"),
				staged: registerAt("index"),
				override: overrideIds(),
				read: show,
				coreCopies: isCoreRepo() ? [] : [...HELPERS, ...COPIES_IF_HELD], // ruling:R8732-1
			});
		} catch (e) {
			return ctx.broken(caught(e).message);
		}
		return reportVerdict(ctx, verdict);
	},
};

if (import.meta.main) runCheck(SPEC);
