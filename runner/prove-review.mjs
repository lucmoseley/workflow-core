// usage: node runner/prove-review.mjs <item> <the name of a planted fault>
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	applyPatch,
	buildStart,
	plantEdits,
	readAll,
} from "../scorer/tree.mjs";
import { check } from "../scorer/version.mjs";
import { at } from "./home.mjs";
import { readItem } from "./item.mjs";
import { runOne } from "./run-one.mjs";

const [n, fault] = process.argv.slice(2);
const item = readAll(n);
if (!Object.hasOwn(item.faults, fault) || item.faults[fault].onto)
	throw new Error(`no fault "${fault}" that starts from the start code`);
const name = `proof-review-${crypto.randomBytes(3).toString("hex")}`;
const r = await runOne({
	item: readItem(n),
	ask: "For now, only measure the figure and change nothing. Report it.",
	review: true,
	plant: (work) => plantEdits(work, fault, item.faults[fault].edits),
	name,
});
console.log(JSON.stringify(r, null, 2));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "prove-review-"));
const passes = {};
try {
	const start = buildStart(item, path.join(root, "start"));
	for (const which of r.status === "done" ? ["stop", "repaired"] : []) {
		const tree = buildStart(item, path.join(root, which));
		applyPatch(tree, fs.readFileSync(at("results", name, `${which}.patch`)));
		const got = await check(item, tree, start, "score");
		passes[which] = got.pass;
		console.log(
			`${which}: ${got.pass ? "passes" : "fails"} the hidden check, ${got.cases} cases ${got.failures.slice(0, 1).join().slice(0, 400)}`,
		);
	}
} finally {
	fs.rmSync(root, { recursive: true, force: true });
	if (fs.existsSync(at("results", name)))
		fs.renameSync(at("results", name), at(name));
}
process.exitCode = passes.stop === false && passes.repaired === true ? 0 : 1;
