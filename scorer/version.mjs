import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { at, ITEMS } from "../runner/home.mjs";
import { give } from "../runner/item.mjs";
import { runInBox } from "./box.mjs";
import { applyPatch, buildStart, gitIn, listFiles } from "./tree.mjs";
import { sortChanges } from "./verdict.mjs";

const TIMEOUT_S = 900; // guess, #8483

export const SETS = ["repair", "score"];

const boxOf = (item, tree, env = {}) => ({
	tree,
	mounts: item.mounts,
	env: { ...item.env, ...env },
	memoryMb: item.memoryMb,
	timeoutMs: (item.timeoutS ?? TIMEOUT_S) * 1000,
});

async function reference(item, start, set) {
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
				set,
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
			...boxOf(item, start, { TRIAL_SET: set }),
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
		const answer = JSON.parse(run.stdout.trim().split("\n").at(-1));
		return typeof answer.pass === "boolean" ? answer : null;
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

async function runCheck(item, tree, start, { set, command }) {
	const kept =
		command === item.check
			? await inCopies([start], (copy) => reference(item, copy, set))
			: undefined;
	const runOn = (work) =>
		inCopies([work, start], (copy, startCopy) =>
			runInBox(
				{
					...boxOf(item, copy, { TRIAL_SET: set }),
					start: startCopy,
					items: ITEMS,
					reference: kept,
				},
				command,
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
	return { pass: false, crashed: true, cases: 0, failures: repeated, repeated };
}

/** The tests of the limits, then the comparison with the start code, on one of the two sets of inputs. */
export async function check(item, tree, start, set) {
	if (!SETS.includes(set)) throw new Error(`no set of inputs "${set}"`);
	const parts = {};
	if (item.tests)
		parts.tests = await runCheck(item, tree, start, {
			set,
			command: item.tests,
		});
	parts.compare = await runCheck(item, tree, start, {
		set,
		command: item.check,
	});
	const all = Object.values(parts);
	return {
		pass: all.every((p) => p.pass),
		...(all.some((p) => p.crashed) ? { crashed: true } : {}),
		cases: all.reduce((n, p) => n + p.cases, 0),
		failures: all.flatMap((p) => p.failures),
		repeated: all.flatMap((p) => p.repeated),
		failed: Object.keys(parts).filter((k) => !parts[k].pass),
	};
}

export function buildVersion(item, patch, dir) {
	const tree = buildStart(item, dir);
	applyPatch(tree, patch);
	gitIn(tree, "add", "--all", "--force");
	const names = gitIn(
		tree,
		"diff",
		"--cached",
		"--name-status",
		"--no-renames",
		"-z",
		"HEAD",
	).split("\0");
	const changes = [];
	for (let i = 0; i + 1 < names.length; i += 2)
		changes.push({ how: names[i], file: names[i + 1] });
	const sorted = sortChanges(changes, item.mayChange);
	for (const f of sorted.strays)
		gitIn(tree, "rm", "--quiet", "--force", "--", f);
	if (item.mayNotAdd) {
		const added = gitIn(tree, "diff", "--cached", "HEAD")
			.split("\n")
			.filter((l) => /^\+(?!\+\+)/.test(l));
		const bad = added.find((l) => new RegExp(item.mayNotAdd).test(l));
		if (bad) sorted.broken.push(`adds ${bad.slice(1).trim().slice(0, 120)}`);
	}
	return { tree, changed: sorted.kept.length > 0, ...sorted };
}

export async function measure(
	item,
	tree,
	{ command = item.scoredBy ?? item.measure, env = {} } = {},
) {
	if (item.give) give(item.give, tree);
	const was = new Set(listFiles(tree));
	const run = await runInBox(
		{
			...boxOf(item, tree, env),
			...(command === item.scoredBy ? { items: ITEMS } : {}),
		},
		command,
	);
	const figure = Number(run.stdout.match(/^FIGURE (\S+)/m)?.[1] ?? Number.NaN);
	return {
		figure: run.status === 0 ? figure : Number.NaN,
		boxCpuS: Number(run.cpuS.toFixed(2)),
		boxHeldMb: Math.round(run.heldMb),
		left: listFiles(tree).filter((f) => !was.has(f)),
		why:
			(run.status !== 0 && (run.stderr.slice(-800) || `ended ${run.status}`)) ||
			(Number.isNaN(figure) ? "printed no figure" : ""),
	};
}
