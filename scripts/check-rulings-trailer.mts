#!/usr/bin/env node

import fs from "node:fs";
import { caught } from "./lib/caught.js";
import type { CheckSpec, Ctx } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { recordedLines } from "./lib/commit-message.js";
import { readDelegatedIds } from "./lib/delegated-ledger.mts";
import { escapeRe } from "./lib/regex-group.mts";
import { logNonPasses } from "./lib/ruling-check-log.mts";
import {
	commitVerdict,
	describeEntry,
	isInert,
	loadRegister,
	type Verdict,
} from "./lib/rulings.mts";
import { ID_FORM } from "./lib/rulings-paths.mts";
import { readTouches } from "./lib/rulings-touches.mts";

function sayRefusals(ctx: Ctx, verdict: Verdict, mark: string | null): void {
	const governing = verdict.match?.required ?? [];
	ctx.say("This commit does not hold against the rulings register:");
	for (const r of verdict.refusals) {
		ctx.fail("RULINGS", r, { key: `RULINGS ${r}` });
		ctx.say(`  - ${r}`);
	}
	if (governing.length > 0) {
		ctx.say("");
		ctx.say("The entries governing what it touches:");
		for (const e of governing) ctx.say(`  ${describeEntry(e)}`);
	}
	if (mark) ctx.say(mark);
	ctx.say("");
	ctx.say(
		"Name each on a trailer — `Rulings: <id>[, <id>…]` — once the change honours it, an <id> being " +
			ID_FORM +
			". A departure from the means of an entry binding on its goal is `<id> departed from its means — <effect>: <reason>`, the reason naming the goal it keeps. Any other entry, and the goal of one binding on its goal, is departed from only through a round asking the founder to reverse it.",
	);
}

const namedIn = (id: string, text: string) =>
	new RegExp(`(?<![\\w-])${escapeRe(id)}(?![\\w-])`).test(text);

function refusedIds(
	governing: readonly { id: string }[],
	refusals: readonly string[],
): string[] {
	const named = governing.filter((e) => refusals.some((r) => namedIn(e.id, r)));
	return (named.length > 0 ? named : governing).map((e) => e.id);
}

export const SPEC: CheckSpec = {
	name: "rulings-trailer",
	usage: "node check-rulings-trailer.mts <message-file> [--json] [--warn]",
	run(ctx) {
		const [messageFile] = ctx.args;
		if (messageFile === undefined)
			return ctx.broken(
				"no message file given.\nusage: node check-rulings-trailer.mts <message-file>",
			);
		const reg = loadRegister(process.cwd());
		if (isInert(reg))
			return { okLine: "the rulings register holds no in-force entry." };
		let message: string;
		try {
			message = fs.readFileSync(messageFile, "utf8");
		} catch (e) {
			return ctx.broken(
				`cannot read the message file ${messageFile} — ${caught(e).message}`,
			);
		}
		let touched: ReturnType<typeof readTouches>;
		try {
			touched = readTouches(reg, process.cwd(), null);
		} catch (e) {
			return ctx.broken(caught(e).message);
		}
		const verdict = commitVerdict(
			reg,
			touched,
			recordedLines(message).join("\n"),
			readDelegatedIds(process.cwd()),
		);
		const governing = verdict.match?.required ?? [];
		const mark = verdict.match?.watermark ?? null;
		if (verdict.refusals.length === 0)
			return {
				okLine:
					governing.length > 0
						? `${governing.length} governing ruling(s), each named on the Rulings: trailer.${mark ? ` ${mark}` : ""}`
						: "no governed path staged.",
			};
		const unlogged = logNonPasses(process.cwd(), "trailer", [
			{ ids: refusedIds(governing, verdict.refusals), outcome: "refused" },
		]);
		if (unlogged) ctx.say(unlogged);
		sayRefusals(ctx, verdict, mark);
		return { noun: "rulings fault(s)", count: verdict.refusals.length };
	},
};

if (import.meta.main) runCheck(SPEC);
