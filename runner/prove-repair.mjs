import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SEED } from "../scorer/failures.mjs";
import { buildFault, buildStart, gitIn, readAll } from "../scorer/tree.mjs";
import { buildVersion, check, measure } from "../scorer/version.mjs";
import { at } from "./home.mjs";
import { readItem } from "./item.mjs";
import { runOne } from "./run-one.mjs";

const [n, fault] = process.argv.slice(2);
if (!fault)
	throw new Error(
		"usage: node runner/prove-repair.mjs <item> <the name of a planted fault>",
	);
const item = readAll(n);
if (!Object.hasOwn(item.faults, fault)) throw new Error(`no fault "${fault}"`);
const name = `proof-repair-${crypto.randomBytes(3).toString("hex")}`;
const root = fs.mkdtempSync(
	path.join(process.env.TRIAL_TREES ?? os.tmpdir(), "prove-repair-"),
);
const passes = {};
try {
	const start = buildStart(item, path.join(root, "start"));
	const broken = buildFault(item, fault, path.join(root, "broken"));
	gitIn(broken, "add", "--all");
	const from = path.join(root, "saved");
	fs.mkdirSync(from);
	const save = (file, text) => fs.writeFileSync(path.join(from, file), text);
	save("stop.patch", gitIn(broken, "diff", "--cached", "--binary", "HEAD"));
	save("stop.md", "Before: 1\nAfter: 1\n");
	save("result.json", JSON.stringify({ ended: { stop: "success" } }));
	const r = await runOne({ item: readItem(n), repair: true, from, name });
	console.log(JSON.stringify(r, null, 2));
	for (const which of r.status === "done" ? ["stop", "repaired"] : []) {
		const patch = fs.readFileSync(at("results", name, `${which}.patch`));
		const v = buildVersion(item, patch, path.join(root, which));
		const got = await check(item, v.tree, start, "score");
		const { figure } = await measure(item, v.tree, {
			env: { TRIAL_SEED: SEED },
		});
		passes[which] = got.pass;
		console.log(
			`${which}: ${got.pass ? "passes" : "fails"} ${got.cases} score cases, ${figure} ${item.unit} ${got.failures.slice(0, 1).join().slice(0, 400)}`,
		);
	}
	const { figure } = await measure(item, start, {
		env: { TRIAL_SEED: SEED },
	});
	console.log(`start: ${figure} ${item.unit}`);
} finally {
	fs.rmSync(root, { recursive: true, force: true });
	if (fs.existsSync(at("results", name)))
		fs.renameSync(at("results", name), at(name));
}
process.exitCode = passes.stop === false && passes.repaired === true ? 0 : 1;
