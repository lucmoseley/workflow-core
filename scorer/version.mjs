import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { at, ITEMS } from "../runner/home.mjs";
import { give } from "../runner/item.mjs";
import { runInBox } from "./box.mjs";

const TIMEOUT_S = 900; // guess, #8483

const boxOf = (item, tree) => ({
	tree,
	mounts: item.mounts,
	env: item.env,
	memoryMb: item.memoryMb,
	timeoutMs: (item.timeoutS ?? TIMEOUT_S) * 1000,
});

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

const parseAnswer = (run) => {
	try {
		return JSON.parse(run.stdout.trim().split("\n").at(-1));
	} catch {
		return null;
	}
};

export async function inCopies(trees, use) {
	const copies = trees.map((t) => `${t}-copy`);
	const drop = () => {
		for (const c of copies) fs.rmSync(c, { recursive: true, force: true });
	};
	drop();
	try {
		for (const [i, t] of trees.entries())
			execFileSync("cp", ["-a", "--reflink=auto", t, copies[i]]);
		return await use(...copies);
	} finally {
		drop();
	}
}

export async function check(item, tree, start) {
	const kept = await inCopies([start], (copy) => reference(item, copy));
	const runOn = (work) =>
		inCopies([work, start], (copy, startCopy) =>
			runInBox(
				{
					...boxOf(item, copy),
					start: startCopy,
					items: ITEMS,
					reference: kept,
				},
				item.check,
			),
		);
	const repeated = [];
	for (let go = 0; go < 2; go++) {
		const run = await runOn(tree);
		const answer = parseAnswer(run);
		if (answer) return { ...answer, repeated };
		repeated.push(
			`the check ${run.timedOut ? "timed out" : `ended ${run.status}`}: ${run.stderr.slice(-1500)}`,
		);
	}
	if (!parseAnswer(await runOn(start))?.pass)
		throw new Error(`the start code does not pass either; ${repeated[1]}`);
	return { pass: false, crashed: true, cases: 0, failures: repeated };
}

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
			(run.status !== 0 && (run.stderr.slice(-800) || `ended ${run.status}`)) ||
			(Number.isNaN(figure) ? "printed no figure" : ""),
	};
}
