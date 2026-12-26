import fs from "node:fs";
import { commandsOf, comparedWithStart, inLanes, report } from "./compare.mjs";
import { stateOf } from "./edits.mjs";
import { layRepositoryAt, runTests, START } from "./trees.mjs";

const REFERENCE = "/trial/reference/runs.json";
const STATES = 40; // guess, #8587
const EDITS_OF_THE_WHOLE = [
	"gates whose words run on from the lines before a plant",
	"wording copied",
	"a question that shares words with another",
];

const only = process.env.ONLY;
const states = [
	{ name: "the repository as it is", edits: [] },
	stateOf(STATES, { kinds: EDITS_OF_THE_WHOLE, isWhole: true }),
	...Array.from({ length: STATES }, (_, i) => stateOf(i)),
].filter(({ name }) => !only || name === only);

if (process.argv.includes("--reference")) {
	const runs = {};
	await inLanes(states, async (dir, state) => {
		await layRepositoryAt(dir, commandsOf(state));
		runs[state.name] = await runTests(dir, START);
	});
	fs.writeFileSync(REFERENCE, JSON.stringify(runs));
	for (const { name, edits } of states) {
		const { ends, made } = runs[name];
		console.log(
			`${name}: ${ends.length} tests, ${ends.filter(([, isOk]) => !isOk).length} fail, ${Object.values(made).flat().length} assertions; ${edits.map((e) => e.kind).join(", ")}`,
		);
	}
} else {
	const runs = JSON.parse(fs.readFileSync(REFERENCE, "utf8"));
	report(
		await inLanes(states, (dir, state) =>
			comparedWithStart(dir, state, runs[state.name]),
		),
	);
}
