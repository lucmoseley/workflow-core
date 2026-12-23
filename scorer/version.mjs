// What is done to one version of an item: its hidden check, and its measure.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { at, ITEMS } from "../runner/home.mjs";
import { give } from "../runner/item.mjs";
import { runInBox } from "./box.mjs";

const boxOf = (item, tree) => ({
	tree,
	mounts: item.mounts,
	env: item.env,
	memoryMb: item.memoryMb,
	timeoutMs: (item.timeoutS ?? 900) * 1000,
});

/** What the start code answers on the hidden inputs, worked out once and kept outside git. */
async function reference(item, start) {
	const hash = crypto
		.createHash("sha256")
		.update(
			JSON.stringify([
				item.sha,
				item.check,
				item.mounts,
				item.env,
				item.keep,
				item.drop,
			]),
		);
	const dirs = (item.checkFrom ?? [item.n]).map((n) =>
		path.join(ITEMS, n, "hidden"),
	);
	if (item.check.includes("/trial/shared/"))
		dirs.push(path.join(import.meta.dirname, "shared"));
	for (const dir of dirs)
		for (const f of fs.readdirSync(dir).sort())
			if (f !== "hidden.json")
				hash.update(f).update(fs.readFileSync(path.join(dir, f)));
	const kept = at("reference", `${item.n}-${hash.digest("hex").slice(0, 12)}`);
	if (fs.existsSync(kept)) return kept;
	const part = `${kept}.${process.pid}.part`;
	fs.mkdirSync(part, { recursive: true });
	const run = await runInBox(
		{
			...boxOf(item, start),
			start,
			items: ITEMS,
			reference: part,
			makeReference: true,
		},
		`${item.check} --reference`,
	);
	if (run.status !== 0 || fs.readdirSync(part).length === 0)
		throw new Error(
			`item ${item.n}: the start code gave no reference (${run.status}): ${run.stderr.slice(-2000)}`,
		);
	process.stderr.write(run.stdout);
	fs.renameSync(part, kept);
	return kept;
}

/** @returns {Promise<{pass: boolean, cases: number, failures: string[]}>} */
export async function check(item, tree, start) {
	const run = await runInBox(
		{
			...boxOf(item, tree),
			start,
			items: ITEMS,
			reference: await reference(item, start),
		},
		item.check,
	);
	try {
		return JSON.parse(run.stdout.trim().split("\n").at(-1));
	} catch {
		const why = run.timedOut ? "timed out" : `ended ${run.status}`;
		return {
			pass: false,
			cases: 0,
			failures: [`the check ${why}: ${run.stderr.slice(-1500)}`],
		};
	}
}

/** The figure, read by the item's own untouched script; NaN where the version crashes under it. */
export async function measure(
	item,
	tree,
	{ command = item.measure, env = {} } = {},
) {
	if (item.give) give(item.give, tree);
	const box = boxOf(item, tree);
	const run = await runInBox({ ...box, env: { ...box.env, ...env } }, command);
	const figure = Number(run.stdout.match(/^FIGURE (\S+)/m)?.[1] ?? Number.NaN);
	return {
		figure: run.status === 0 ? figure : Number.NaN,
		boxCpuS: Number(run.cpuS.toFixed(2)),
		boxHeldMb: Math.round(run.heldMb),
		why:
			run.status === 0 ? "" : run.stderr.slice(-800) || `ended ${run.status}`,
	};
}
