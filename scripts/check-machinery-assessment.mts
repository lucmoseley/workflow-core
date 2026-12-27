#!/usr/bin/env node

import fs from "node:fs";
import { caught } from "./lib/caught.js";
import type { CheckSpec } from "./lib/check.js";
import { runCheck } from "./lib/check.js";
import { readCommit } from "./lib/commit-sha.js";
import { gitReader } from "./lib/git.js";
import {
	findAddedUnits,
	gitSurfaceReader,
	judgeTickets,
	readIssueGh,
	type TicketVerdict,
	type Unit,
} from "./lib/machinery-assessment.mts";
import { readRuleTextOr } from "./lib/rule-text.js";
import { readStagedChanges } from "./lib/staged-sides.mts";

const STAND_DOWN = "WFC_MACHINERY_ASSESSMENT_OFF";

export const SPEC: CheckSpec = {
	name: "machinery-assessment",
	usage: "node check-machinery-assessment.mts <message-file> [--json] [--warn]",
	run(ctx) {
		const [messageFile] = ctx.args;
		if (messageFile === undefined)
			return ctx.broken(
				"no message file given.\nusage: node check-machinery-assessment.mts <message-file>",
			);
		if (process.env[STAND_DOWN])
			return ctx.skip(
				`${STAND_DOWN} is set, standing the assessment check down.`,
			);
		const head = readCommit(gitReader(process.cwd()), "HEAD");
		if (!head.ok)
			return ctx.broken(`git rev-parse HEAD would not answer — ${head.why}`);
		if (head.sha === null)
			return ctx.skip("no HEAD, so no unit existed before.");

		let units: Unit[];
		try {
			units = findAddedUnits(readStagedChanges(ctx), gitSurfaceReader(ctx));
		} catch (e) {
			if (e instanceof SyntaxError)
				return ctx.broken(`a staged registration is not JSON — ${e.message}`);
			throw e;
		}
		if (units.length === 0) return { okLine: "no new machinery unit staged." };

		let message: string;
		try {
			message = fs.readFileSync(messageFile, "utf8");
		} catch (e) {
			return ctx.broken(
				`cannot read the message file ${messageFile} — ${caught(e).message}`,
			);
		}
		let verdict: TicketVerdict;
		try {
			verdict = judgeTickets(message, readIssueGh);
		} catch (e) {
			return ctx.broken(
				`${caught(e).message}. Retry once GitHub answers, or set ${STAND_DOWN}=1 and name it on a Weakens: line.`,
			);
		}
		if (verdict.faults.length === 0)
			return {
				okLine: `${units.length} new unit(s), assessed on ${verdict.ticket}.`,
			};
		ctx.say("This commit adds machinery its ticket has not assessed:");
		for (const u of units) ctx.say(`  ${u.kind} ${u.key} — ${u.where}`);
		ctx.say("");
		for (const f of verdict.faults) {
			ctx.fail("ASSESSMENT", f, { ticket: verdict.ticket }, `ASSESSMENT ${f}`);
			ctx.say(`  ${verdict.ticket ? `${verdict.ticket}: ` : ""}${f}`);
		}
		ctx.say("");
		ctx.say(
			readRuleTextOr(
				"machinery-assessment",
				"A commit adding a machinery unit cites a ticket carrying a `## Machinery assessment` section",
				"check-machinery-assessment",
			),
		);
		return { noun: "assessment fault(s)", count: verdict.faults.length };
	},
};

if (import.meta.main) runCheck(SPEC);
