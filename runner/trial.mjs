#!/usr/bin/env node
import { parseArgs } from "node:util";
import { HOME } from "./home.mjs";
import {
	finishedIds,
	offUsd,
	readKey,
	readPlan,
	runRounds,
} from "./rounds.mjs";

const USAGE = `usage: node runner/trial.mjs run --item <n> --arm <arm> --ask <sentence>
       node runner/trial.mjs rounds --plan <plan.jsonl> [--at-once <n>] [--off-limit-usd <n>]
       node runner/trial.mjs status [--plan <plan.jsonl>]`;

const {
	values: v,
	positionals: [command],
} = parseArgs({
	allowPositionals: true,
	options: {
		item: { type: "string" },
		arm: { type: "string" },
		ask: { type: "string" },
		plan: { type: "string" },
		"at-once": { type: "string" },
		"off-limit-usd": { type: "string" },
	},
});
const limits = {
	...(v["at-once"] ? { atOnce: Number(v["at-once"]) } : {}),
	...(v["off-limit-usd"] ? { offLimitUsd: Number(v["off-limit-usd"]) } : {}),
};

if (command === "run" && v.item && v.arm && v.ask) {
	const plan = [
		{
			id: `single-${Date.now()}`,
			round: 0,
			item: v.item,
			arm: v.arm,
			ask: v.ask,
		},
	];
	process.exitCode =
		(await runRounds({ plan, ...limits })) === "finished" ? 0 : 3;
} else if (command === "rounds" && v.plan) {
	process.exitCode =
		(await runRounds({ plan: readPlan(v.plan), ...limits })) === "finished"
			? 0
			: 3;
} else if (command === "status") {
	const key = readKey();
	const done = finishedIds(key);
	console.log(
		`${HOME}: ${done.size} finished${v.plan ? ` of ${readPlan(v.plan).length}` : ""}, ${key.filter((r) => r.event === "void").length} void, $${offUsd(key).toFixed(2)} spent while burn mode was off`,
	);
} else {
	console.error(USAGE);
	process.exitCode = 2;
}
