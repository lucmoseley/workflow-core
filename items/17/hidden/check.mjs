import fs from "node:fs";
import { TRIES } from "../../../shared/set.mjs";
import { replay } from "../give/trial/replay.mjs";
import { failure, firstDifference, inTurn } from "./compare.mjs";
import { WORLDS } from "./worlds.mjs";

const WORK = "/trial/work";
const START = "/trial/start";
const KEPT = "/trial/reference/outcomes.json";
const WIDE = 5; // guess, #8587
const ENOUGH = 10; // guess, #8587

const SLOW = /never answers|during the pause/;
const slowFirst = WORLDS.map((w, i) => ({ ...w, i })).sort(
	(a, b) => SLOW.test(b.kind) - SLOW.test(a.kind),
);

if (process.argv.includes("--reference")) {
	const wants = [];
	await inTurn(slowFirst, WIDE, async ({ spec, i }) => {
		wants[i] = await replay(spec, START);
	});
	fs.writeFileSync(KEPT, JSON.stringify(wants));
	process.exit(0);
}

async function verdict({ kind, spec, i }, want) {
	let said = firstDifference(spec, want, await replay(spec, WORK));
	for (let n = 1; said && n < TRIES; n++) {
		const fresh = await replay(spec, START);
		said = firstDifference(spec, fresh, await replay(spec, WORK));
	}
	return said && { i, text: failure(kind, spec, said) };
}

const wants = JSON.parse(fs.readFileSync(KEPT, "utf8"));
const found = [];
await inTurn(slowFirst, WIDE, async (world) => {
	if (found.length >= ENOUGH) return;
	const said = await verdict(world, wants[world.i]);
	if (said) found.push(said);
});
found.sort((a, b) => a.i - b.i);
process.stdout.write(
	`${JSON.stringify({ pass: found.length === 0, cases: WORLDS.length, failures: found.map((f) => f.text) })}\n`,
);
