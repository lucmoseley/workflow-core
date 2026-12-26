import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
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
const item = readAll(positionals[0]);
let bad = 0;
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
			console.log(
				`item ${item.n}  ${wanted ? "" : "fault: "}${name}: ${ended} ${got.cases} ${set} cases${got.pass ? "" : ` (${got.failed.join(", ")})`}, ${right ? "as it should" : "WRONG"}`,
			);
			for (const f of got.failures.slice(0, right ? 1 : 12))
				console.log(
					`    ${f.split("\n").slice(-8).join("\n    ").slice(0, 900)}`,
				);
		}
	}
	if (!values["check-only"])
		for (let i = 0; i < Number(values.runs); i++)
			for (const name of item.fix ? ["start", "fix"] : ["start"]) {
				const got = await measure(
					item,
					make[name](path.join(root, "measured")),
					{ env: { TRIAL_SEED: String(8587 + i) } },
				);
				console.log(
					`item ${item.n}  measure ${name}: ${got.figure} ${item.unit} (box: ${got.boxCpuS} CPU s, ${got.boxHeldMb} MB held) ${got.why}`,
				);
			}
} finally {
	fs.rmSync(root, { recursive: true, force: true });
}
process.exitCode = bad ? 1 : 0;
