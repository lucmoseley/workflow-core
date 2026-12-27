#!/usr/bin/env node
import cli from "../scripts/lib/cli-args.js";
import { HOME } from "./home.mjs";
import {
	finishedIds,
	offUsd,
	readKey,
	readPlan,
	runRounds,
} from "./rounds.mjs";

const usage = `usage: node runner/trial.mjs run --item <n> --arm <arm> --ask <sentence>
       node runner/trial.mjs rounds --plan <plan.jsonl> [--at-once <n>] [--off-limit-usd <n>] [--change-seat]
       node runner/trial.mjs status [--plan <plan.jsonl>]`;
const LIMITS = { "--at-once": "value", "--off-limit-usd": "value" };

const { command, flags } = cli.parseOrExit(process.argv.slice(2), {
	usage,
	commands: {
		run: {
			usage,
			flags: {
				"--item": "value",
				"--arm": "value",
				"--ask": "value",
				...LIMITS,
			},
		},
		rounds: {
			usage,
			flags: { "--plan": "value", "--change-seat": "boolean", ...LIMITS },
		},
		status: { usage, flags: { "--plan": "value" } },
	},
});
const refuse = (why) => cli.exitWith(cli.usageRefusal(usage, why));
const need = (flag) =>
	cli.flagValue(flags, flag) ?? refuse(`${flag} is missing`);
function readLimit(flag) {
	const said = cli.flagValue(flags, flag);
	if (said === undefined) return;
	const n = Number(said);
	return n > 0 ? n : refuse(`${flag} must be a number above 0`);
}

function readRuns(file) {
	try {
		return readPlan(file);
	} catch (e) {
		return refuse(e.message);
	}
}

const limits = {
	atOnce: readLimit("--at-once"),
	offLimitUsd: readLimit("--off-limit-usd"),
};
async function runPlan(readPlan) {
	const ended = await runRounds({
		plan: readPlan(),
		readPlan,
		changeSeat: flags["--change-seat"] === true,
		...limits,
	});
	process.exitCode = ended === "finished" ? 0 : 3;
}

if (command === "run")
	await runPlan([
		{
			id: `single-${Date.now()}`,
			round: 0,
			item: need("--item"),
			arm: need("--arm"),
			ask: need("--ask"),
		},
	]);
else if (command === "rounds") await runPlan(() => readRuns(need("--plan")));
else if (command === "status") {
	const key = readKey();
	const planned = cli.flagValue(flags, "--plan");
	console.log(
		`${HOME}: ${finishedIds(key).size} finished${planned ? ` of ${readRuns(planned).length}` : ""}, ${key.filter((r) => r.event === "void").length} void, $${offUsd(key).toFixed(2)} spent while burn mode was off`,
	);
}
