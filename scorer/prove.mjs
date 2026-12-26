import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { SEED } from "./failures.mjs";
import { buildFault, buildFix, buildStart, readAll } from "./tree.mjs";
import { buildVersion, check, measure, SETS } from "./version.mjs";

const { positionals, values } = parseArgs({
	allowPositionals: true,
	options: {
		runs: { type: "string", default: "3" },
		only: { type: "string" },
		"check-only": { type: "boolean" },
		set: { type: "string" },
		broken: { type: "string", multiple: true, default: [] },
	},
});
const FEWEST_FAULTS = 2;
const item = readAll(positionals[0]);
let bad = 0;
const caught = {
	...(item.tests ? { tests: new Map() } : {}),
	compare: new Map(),
};
const make = {
	start: (d) => buildStart(item, d),
	...(item.fix ? { fix: (d) => buildFix(item, d) } : {}),
	...Object.fromEntries(
		Object.keys(item.faults).map((f) => [f, (d) => buildFault(item, f, d)]),
	),
	...Object.fromEntries(
		values.broken.map((f) => [
			f,
			(d) => buildVersion(item, fs.readFileSync(f), d).tree,
		]),
	),
};
if (values.only && !Object.hasOwn(make, values.only))
	throw new Error(`--only takes one of: ${Object.keys(make).join(", ")}`);
const root = fs.mkdtempSync(
	path.join(process.env.TRIAL_TREES ?? os.tmpdir(), `prove-${item.n}-`),
);
try {
	for (const [name, build] of Object.entries(make)) {
		if (values.only && name !== values.only) continue;
		const wanted = name === "start" || name === "fix";
		const tree = build(path.join(root, "version"));
		for (const set of values.set ? [values.set] : SETS) {
			const got = await check(
				item,
				tree,
				buildStart(item, path.join(root, "start")),
				set,
			);
			const passed = got.pass ? "passes" : "fails";
			const right = got.pass === wanted && !got.crashed;
			const ended = got.crashed ? "crashes" : passed;
			if (!right) bad++;
			for (const by of wanted ? [] : got.failed)
				caught[by].set(name, (caught[by].get(name) ?? 0) + 1);
			console.log(
				`item ${item.n}  ${wanted ? "" : "fault: "}${name}: ${ended} ${got.cases} ${set} cases${got.pass ? "" : ` (${got.failed.join(", ")})`}, ${right ? "as it should" : "WRONG"}`,
			);
			for (const f of got.failures.slice(0, right ? 1 : 12))
				console.log(
					`    ${f.split("\n").slice(-8).join("\n    ").slice(0, 900)}`,
				);
		}
	}
	for (const [by, faults] of values.only ? [] : Object.entries(caught)) {
		const sets = values.set ? 1 : SETS.length;
		const always = [...faults].filter(([, n]) => n === sets).map(([f]) => f);
		const enough = always.length >= FEWEST_FAULTS;
		if (!enough) bad++;
		console.log(
			`item ${item.n}  ${by} fails ${always.length} faults in every set, ${enough ? "as it should" : "WRONG"}: ${always.join("; ")}`,
		);
	}
	if (!values["check-only"])
		for (let i = 0; i < Number(values.runs); i++)
			for (const name of item.fix ? ["start", "fix"] : ["start"]) {
				const got = await measure(
					item,
					make[name](path.join(root, "measured")),
					{ env: { TRIAL_SEED: String(Number(SEED) + i) } },
				);
				console.log(
					`item ${item.n}  measure ${name}: ${got.figure} ${item.unit} (box: ${got.boxCpuS} CPU s, ${got.boxHeldMb} MB held) ${got.why}`,
				);
			}
} finally {
	fs.rmSync(root, { recursive: true, force: true });
}
process.exitCode = bad ? 1 : 0;
