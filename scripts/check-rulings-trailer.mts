#!/usr/bin/env node

import fs from "node:fs";
import { createRequire } from "node:module";
import { caught } from "./lib/caught.js";
import type { CheckResult, CheckSpec, Ctx } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { recordedLines } from "./lib/commit-message.js";
import { readDelegatedIds } from "./lib/delegated-ledger.mts";
import { once } from "./lib/once.mts";
import { escapeRe } from "./lib/regex-group.mts";
import { logNonPasses, type NonPass } from "./lib/ruling-check-log.mts";
import {
	commitVerdict,
	describeRule,
	type Entry,
	isInert,
	loadRegister,
	type Verdict,
} from "./lib/rulings.mts";
import { ID_FORM, REGISTER_REL } from "./lib/rulings-paths.mts";
import type { RulingList, Shown, UsableShown } from "./lib/rulings-shown.mts";

const require = createRequire(import.meta.url);
const shownLib = (): typeof import("./lib/rulings-shown.mts") =>
	require("./lib/rulings-shown.mts");
const touchesLib = (): typeof import("./lib/rulings-touches.mts") =>
	require("./lib/rulings-touches.mts");

// guess, workflow-core#8553
const READABLE_CHARS = 6000; // ruling:R8553-3

function fitting(entries: readonly Entry[], taken: number): Entry[] {
	const out: Entry[] = [];
	let used = taken;
	for (const e of entries) {
		used += describeRule(e).length;
		if (used > READABLE_CHARS && (out.length > 0 || taken > 0)) break;
		out.push(e);
	}
	return out;
}

const lengthOf = (entries: readonly Entry[]) =>
	entries.reduce((n, e) => n + describeRule(e).length, 0);

const idsOf = (entries: readonly Entry[]) => entries.map((e) => e.id);

function sayRules(ctx: Ctx, heading: string, entries: readonly Entry[]): void {
	ctx.say("");
	ctx.say(heading);
	for (const e of entries) ctx.say(`  ${describeRule(e)}`);
}

function sayMustName(ctx: Ctx, refusals: readonly string[], toName: Entry[]) {
	ctx.say("This commit does not hold against the rulings register:");
	for (const r of refusals) {
		ctx.fail("RULINGS", r, { key: `RULINGS ${r}` });
		ctx.say(`  - ${r}`);
	}
	const printed = fitting(toName, 0);
	if (printed.length > 0) sayRules(ctx, "To be named:", printed);
	if (printed.length < toName.length)
		ctx.say(
			`  Read the rest in ${REGISTER_REL}: ${idsOf(toName.slice(printed.length)).join(", ")}`,
		);
	ctx.say("");
	ctx.say(
		"Name each on a trailer — `Rulings: <id>[, <id>…]` — once the change honours it, an <id> being " +
			ID_FORM +
			". A departure from the means of an entry binding on its goal is `<id> departed from its means — <effect>: <reason>`, the reason naming the goal it keeps. Any other entry, and the goal of one binding on its goal, is departed from only through a round asking the founder to reverse it.",
	);
}

function sayToRead(ctx: Ctx, shown: Entry[], rest: Entry[]): void {
	if (shown.length > 0) {
		const r = `rulings to read once: ${idsOf(shown).join(", ")}`;
		ctx.fail("RULINGS-READ", r, { key: `RULINGS-READ ${r}` });
		sayRules(
			ctx,
			"To be read once, as each governs what this commit touches; none need be named:",
			shown,
		);
	}
	ctx.say("");
	if (rest.length > 0)
		ctx.say(
			`Still to be read once, printed when the same commit is next run: ${idsOf(rest).join(", ")}`,
		);
	ctx.say(
		"Where the change honours them, run the same commit again. A departure from one is recorded on the `Rulings:` trailer as `<id> departed from its means — <effect>: <reason>`.",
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

function recordOrThrow(shown: UsableShown, entries: readonly Entry[]): void {
	try {
		shown.add(entries);
	} catch (e) {
		throw new Error(
			`these rulings could not be recorded as shown (${caught(e).message}), so name them on the \`Rulings:\` trailer: ${idsOf(entries).join(", ")}`,
			{ cause: e },
		);
	}
}

function recordNamed(ctx: Ctx, shown: Shown, named: readonly Entry[]): void {
	if (shown.unusable !== null || named.length === 0) return;
	try {
		shown.add(named);
	} catch (e) {
		ctx.say(
			`the rulings named here could not be recorded as shown (${caught(e).message}), so a later commit may print them.`,
		);
	}
}

interface Owed {
	refusals: string[];
	toName: Entry[];
	toRead: Entry[];
}

function owedBy(verdict: Verdict, shown: Shown): Owed {
	const { refusals, toName, toRead } = verdict; // ruling:R8553-1
	if (toRead.length === 0 || shown.unusable === null)
		return { refusals, toName, toRead };
	return {
		refusals: [
			...refusals,
			`what this session has already been shown cannot be told — ${shown.unusable} — so name on the \`Rulings:\` trailer ${idsOf(toRead).join(", ")}`,
		],
		toName: [...toName, ...toRead],
		toRead: [],
	};
}

const okLineOf = ({ governing, watermark }: Verdict) =>
	governing.length > 0
		? `${governing.length} governing ruling(s), each named on the Rulings: trailer or already shown.${watermark ? ` ${watermark}` : ""}`
		: "no governed path staged.";

function recordPassed(
	ctx: Ctx,
	passed: RulingList,
	governing: readonly Entry[],
): void {
	try {
		passed.add(governing);
	} catch (e) {
		ctx.say(
			`the rulings this message passed on could not be recorded (${caught(e).message}), so the commit's hook may print them.`,
		);
	}
}

interface Lists {
	shown: () => Shown;
	passed: () => RulingList;
}

function judge(ctx: Ctx, verdict: Verdict, lists: Lists): CheckResult {
	const { governing, named, watermark } = verdict;
	if (verdict.refusals.length === 0 && governing.length === 0)
		return { okLine: okLineOf(verdict) };
	const shown = lists.shown();
	const { refusals, toName, toRead } = owedBy(verdict, shown);
	recordNamed(ctx, shown, named);
	const printed = fitting(toName, 0);
	const read = fitting(toRead, lengthOf(printed));
	const rows: NonPass[] = [];
	if (refusals.length > 0)
		rows.push({ ids: refusedIds(governing, refusals), outcome: "refused" });
	if (read.length > 0) rows.push({ ids: idsOf(read), outcome: "shown" });
	if (rows.length === 0) {
		recordPassed(ctx, lists.passed(), governing);
		return { okLine: okLineOf(verdict) };
	}
	const unlogged = logNonPasses(process.cwd(), "trailer", rows);
	if (unlogged) ctx.say(unlogged);
	if (refusals.length > 0) sayMustName(ctx, refusals, toName);
	if (toRead.length > 0) sayToRead(ctx, read, toRead.slice(read.length));
	if (watermark) ctx.say(watermark);
	return {
		noun: "rulings fault(s)",
		count: refusals.length + read.length,
		...(shown.unusable === null
			? { afterReport: () => recordOrThrow(shown, [...printed, ...read]) }
			: {}),
	};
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
		const shown = once(() => shownLib().openShown());
		const passed = once(() => shownLib().openPassed());
		let verdict: Verdict;
		try {
			verdict = commitVerdict(reg, {
				...touchesLib().readStaged(reg, process.cwd()),
				message: recordedLines(message).join("\n"),
				isShown: (e) => {
					if (passed().has(e)) return true;
					const record = shown();
					return record.unusable === null && record.has(e);
				},
				ledgerIds: readDelegatedIds(process.cwd()),
			});
		} catch (e) {
			return ctx.broken(caught(e).message);
		}
		return judge(ctx, verdict, { shown, passed });
	},
};

if (import.meta.main) runCheck(SPEC);
