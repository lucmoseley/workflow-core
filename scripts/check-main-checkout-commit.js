#!/usr/bin/env node

const { runCheck } = require("./lib/check.js");
const { readCommitHome } = require("./lib/commit-home.mts");
const {
	buildMainCheckoutLine,
	buildWorktreeRoute,
	MAIN_FOLLOWS,
} = require("./lib/main-checkout-text.mts");

/** @typedef {import("./lib/check").Ctx} Ctx */

/** @param {Ctx} ctx */
function run(ctx) {
	const home = readCommitHome(process.cwd());
	if (!home.refused) return { okLine: home.okLine };
	const { top } = home;
	ctx.fail("MAIN-CHECKOUT-COMMIT", `a commit in the main checkout ${top}`);
	ctx.say(`This commit is in ${buildMainCheckoutLine(top, "commits")}.`);
	ctx.say(
		`  ${MAIN_FOLLOWS}, and a local commit is one that fast-forward cannot keep.`,
	);
	ctx.say(`  Commit in ${buildWorktreeRoute()}.`);
	ctx.say(
		"  Deliberate? The escape is the founder's to set, never an agent's (workflow-core#916): an agent stops and asks.",
	);
	return { noun: "commit(s) in the main checkout", count: 1 };
}

const SPEC = {
	name: "main-checkout-commit",
	usage: "node check-main-checkout-commit.js [--json] [--warn]",
	run,
};

module.exports = { SPEC };
if (require.main === module) runCheck(SPEC);
