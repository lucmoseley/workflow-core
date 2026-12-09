const { perCommand } = require("./per-command.mts");
const { ghWords, parseCommand, walkCommands } = require("./shell-parse.js");
const { literal, scanFlags } = require("./shell-words.js");
const { fallbackDeny, ruleOrFallback, shown } = require("./guard-verdict.js");
const { trimEndRun } = require("./trim-run.mts");

/**
 * @typedef {import("./core-contract.js").CoreContext} CoreContext
 * @typedef {import("./guard-entry.js").Decision} Decision
 * @typedef {import("./sweep-fire-host.js").Spend} Spend
 */

const SWEEP_WORKFLOWS = [
	"scheduled-checks.yml",
	"scheduled-checks",
	"ci.yml",
	"CI",
];

// `gh workflow run` flags that take a value: https://cli.github.com/manual/gh_workflow_run
const GH_VALUE_FLAGS = "--ref -r --field -F --raw-field -f --input --repo -R";

/** @param {import("./shell-parse.js").Command} cmd */
const sweepFires = (cmd) =>
	ghWords(cmd).filter((gh) => isSweepRun(gh.args, cmd.spans)).length;

/**
 * @param {string[]} args
 * @param {string[]} spans
 */
function isSweepRun(args, spans) {
	const read = (/** @type {string | undefined} */ w) =>
		literal(w ?? "", spans).text;
	if (read(args[0]) !== "workflow" || read(args[1]) !== "run") return false;
	let named = false;
	let seen = false;
	scanFlags(GH_VALUE_FLAGS, args.slice(2), (kind, { value }) => {
		if (kind !== "arg" || seen) return;
		seen = true;
		const lit = literal(value, spans);
		if (!lit.known) return;
		named = SWEEP_WORKFLOWS.some(
			(wf) => lit.text === wf || lit.text.endsWith(`/${wf}`),
		);
	});
	return named;
}

/**
 * @param {{ spent: number, cap: number, day: string }} spend
 * @param {import("./guard-verdict.js").Echoed} echoed
 * @param {CoreContext & { spendSweep: (env: CoreContext["env"]) => Spend }} ctx
 */
function refusal({ spent, cap, day }, echoed, ctx) {
	const rule = ruleOrFallback(
		ctx,
		"sweep-fire-budget",
		"A hand-fired sweep spends the same three-a-day budget the autofire spends",
	);
	return ctx.corePaths(
		`Today's sweep budget is gone: ${spent} of ${cap} already fired on ${day} (UTC), so the next unit is available on the day after ${day}.\n\n${rule}\n\nThe command: ${trimEndRun(shown(echoed), "\n")}`,
	);
}

/**
 * @param {string} command
 * @param {CoreContext & { spendSweep: (env: CoreContext["env"]) => Spend }} ctx
 * @returns {Decision | null}
 */
function decide(command, ctx) {
	const parsed = parseCommand(command, [], ctx.vars);
	/** @type {Decision | null} */
	let verdict = null;
	const firesOf = perCommand(sweepFires);
	const fell = walkCommands(
		parsed,
		(cmd) => {
			for (let n = firesOf(cmd); n > 0 && !verdict; n--) {
				const spend = ctx.spendSweep(ctx.env);
				if ("fault" in spend) {
					// lucmoseley/mantahostels#103
					ctx.log(
						`the sweep budget could not be counted (${spend.fault}) — a hand-fired sweep allowed uncounted`,
					);
					return;
				}
				if (spend.out) verdict = { deny: refusal(spend, cmd, ctx) };
			}
		},
		{ ...ctx, judged: (cmd) => firesOf(cmd) > 0 },
	);
	return fell === null ? verdict : fallbackDeny(ctx, fell);
}

module.exports = { field: "command", noun: "command", decide };
