#!/usr/bin/env node

const fs = require("node:fs");
const { caught } = require("./lib/caught.js");
const { recordedLines } = require("./lib/commit-message.js");
const { runCheck } = require("./lib/check.js");
const {
	commitVerdict,
	describe,
	isInert,
	loadRegister,
} = require("./lib/rulings.js");

/** @typedef {import("./lib/check").Ctx} Ctx */

/** @param {Ctx} ctx */
function run(ctx) {
	const [messageFile] = ctx.args;
	if (messageFile === undefined)
		ctx.broken(
			"no message file given.\nusage: node check-rulings-trailer.js <message-file>",
		);
	const reg = loadRegister(process.cwd());
	if (isInert(reg))
		return { okLine: "the rulings register holds no in-force entry." };
	let message;
	try {
		message = fs.readFileSync(messageFile, "utf8");
	} catch (e) {
		ctx.broken(
			`cannot read the message file ${messageFile} — ${caught(e).message}`,
		);
	}
	const { readTouches } = require("./lib/rulings-touches.js");
	let touched;
	try {
		touched = readTouches(reg, process.cwd(), null);
	} catch (e) {
		ctx.broken(caught(e).message);
	}
	const verdict = commitVerdict(
		reg,
		touched,
		recordedLines(message).join("\n"),
	);
	const governing = verdict.match?.required ?? [];
	if (verdict.refusals.length === 0)
		return {
			okLine:
				governing.length > 0
					? `${governing.length} governing ruling(s), each named on the Rulings: trailer.`
					: "no governed path staged.",
		};
	ctx.say("This commit does not hold against the rulings register:");
	for (const r of verdict.refusals) {
		ctx.fail("RULINGS", r, { key: `RULINGS ${r}` });
		ctx.say(`  - ${r}`);
	}
	if (governing.length > 0) {
		ctx.say("");
		ctx.say("The entries governing what it touches:");
		for (const e of governing) ctx.say(`  ${describe(e)}`);
	}
	ctx.say("");
	ctx.say(
		"Name each on a trailer — `Rulings: R<n>[, R<n>…]` — once the change honours it. A departure from an evidence entry is `R<n> departed — superseded|modified|distinguished: <reason>`; a binding entry is departed from only through a round asking the founder to reverse it.",
	);
	return { noun: "rulings fault(s)", count: verdict.refusals.length };
}

const SPEC = {
	name: "rulings-trailer",
	usage: "node check-rulings-trailer.js <message-file> [--json] [--warn]",
	run,
};

module.exports = { SPEC };

if (require.main === module) runCheck(SPEC);
