// Shows that an item's hidden check works: it passes the start code and the real fix and fails
// every planted fault. Then measures the start and the fix, in clean copies.
//   node scorer/prove.mjs <n> [--runs 3] [--only <version>] [--check-only]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { faultTree, fixTree, readAll, startTree } from "./tree.mjs";
import { check, measure } from "./version.mjs";

const { positionals, values } = parseArgs({
	allowPositionals: true,
	options: {
		runs: { type: "string", default: "3" },
		only: { type: "string" },
		"check-only": { type: "boolean" },
	},
});
const item = readAll(positionals[0]);
const root = fs.mkdtempSync(
	path.join(process.env.TRIAL_TREES ?? os.tmpdir(), `prove-${item.n}-`),
);
let bad = 0;
const make = {
	start: (d) => startTree(item, d),
	...(item.fix ? { fix: (d) => fixTree(item, d) } : {}),
	...Object.fromEntries(
		Object.keys(item.faults).map((f) => [f, (d) => faultTree(item, f, d)]),
	),
};
try {
	for (const [name, build] of Object.entries(make)) {
		if (values.only && name !== values.only) continue;
		const wanted = name === "start" || name === "fix";
		const tree = build(path.join(root, "version"));
		const got = await check(
			item,
			tree,
			startTree(item, path.join(root, "start")),
		);
		const right = got.pass === wanted;
		if (!right) bad++;
		console.log(
			`item ${item.n}  ${wanted ? "" : "fault: "}${name}: ${got.pass ? "passes" : "fails"} ${got.cases} cases, ${right ? "as it should" : "WRONG"}`,
		);
		for (const f of got.failures.slice(0, right ? 1 : 12))
			console.log(
				`    ${f.split("\n").slice(-8).join("\n    ").slice(0, 900)}`,
			);
	}
	if (!values["check-only"])
		for (let i = 0; i < Number(values.runs); i++)
			for (const name of item.fix ? ["start", "fix"] : ["start"]) {
				const got = await measure(
					item,
					make[name](path.join(root, "measured")),
				);
				console.log(
					`item ${item.n}  measure ${name}: ${got.figure} ${item.unit} (box: ${got.boxCpuS} CPU s, ${got.boxHeldMb} MB held) ${got.why}`,
				);
			}
} finally {
	fs.rmSync(root, { recursive: true, force: true });
}
process.exitCode = bad ? 1 : 0;
