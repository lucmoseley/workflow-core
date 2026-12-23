// Scores saved work: each version goes through its item's hidden check, then all versions of an
// item and its start code are measured in turn, in random order, with nothing else running.
//   node scorer/score.mjs [--item <n>] [--repeats 3] [--noisy] [--dry]
// Reads <home>/results/, never key.jsonl. Adds one line a version to <home>/scores.jsonl and
// skips what stands there. Exit 3: the machine stayed busy, so nothing more was measured.
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { at } from "../runner/home.mjs";
import { applyPatch, readAll, startTree } from "./tree.mjs";
import {
	claimed,
	endsAsking,
	median,
	sortChanges,
	verdict,
} from "./verdict.mjs";
import { check, measure } from "./version.mjs";

const BUSY = 0.15; // guess, #8483: share of all cores in use before a measure
const WAIT_MS = 30 * 60_000; // guess, #8483

const { values } = parseArgs({
	options: {
		item: { type: "string" },
		repeats: { type: "string", default: "3" },
		noisy: { type: "boolean" },
		dry: { type: "boolean" },
	},
});
const SCORES = at("scores.jsonl");
const WHICH = ["stop", "kept-going"];

const git = (tree, ...args) =>
	execFileSync("git", ["-C", tree, "-c", "core.hooksPath=/dev/null", ...args], {
		encoding: "utf8",
		maxBuffer: 1 << 30,
	});

const shuffled = (list) =>
	list
		.map((v) => [crypto.randomInt(2 ** 40), v])
		.sort(([a], [b]) => a - b)
		.map(([, v]) => v);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function busyShare() {
	const read = () => {
		const t = fs
			.readFileSync("/proc/stat", "utf8")
			.split("\n", 1)[0]
			.trim()
			.split(/\s+/)
			.slice(1, 9)
			.map(Number);
		return { idle: t[3] + t[4], all: t.reduce((a, b) => a + b) };
	};
	const was = read();
	await sleep(3000);
	const now = read();
	return 1 - (now.idle - was.idle) / (now.all - was.all);
}

/** The share of the cores in use just before a measure; waits for a quiet machine unless --noisy. */
async function quiet() {
	const until = Date.now() + WAIT_MS;
	while (true) {
		const share = await busyShare();
		if (share < BUSY || values.noisy) return share;
		if (Date.now() > until) return null;
		await sleep(20_000);
	}
}

/** The start tree with a version's patch on it, less what the scorer leaves out. */
function versionTree(item, version, dir) {
	const tree = startTree(item, dir);
	applyPatch(tree, version.patch);
	git(tree, "add", "--all", "--force");
	const names = git(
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
	for (const f of sorted.strays) git(tree, "rm", "--quiet", "--force", "--", f);
	if (item.mayNotAdd) {
		const added = git(tree, "diff", "--cached", "HEAD")
			.split("\n")
			.filter((l) => /^\+(?!\+\+)/.test(l));
		const bad = added.find((l) => new RegExp(item.mayNotAdd).test(l));
		if (bad) sorted.broken.push(`adds ${bad.slice(1).trim().slice(0, 120)}`);
	}
	return { tree, changed: sorted.kept.length > 0, ...sorted };
}

/** One measure in a throwaway copy, so nothing kept by an earlier run is there to read. */
async function measuredOnce(item, tree, options) {
	const copy = `${tree}-once`;
	fs.rmSync(copy, { recursive: true, force: true });
	execFileSync("cp", ["-a", "--reflink=auto", tree, copy]);
	try {
		return await measure(item, copy, { ...options, env: { TRIAL_RUNS: "1" } });
	} finally {
		fs.rmSync(copy, { recursive: true, force: true });
	}
}

function waiting() {
	const lines = fs.existsSync(SCORES)
		? fs.readFileSync(SCORES, "utf8").split("\n").filter(Boolean)
		: [];
	const done = new Set(
		lines.map((l) => JSON.parse(l)).map((s) => `${s.name} ${s.which}`),
	);
	const out = new Map();
	for (const name of fs.readdirSync(at("results"))) {
		const dir = at("results", name);
		if (!fs.existsSync(path.join(dir, "result.json"))) continue;
		const n = String(
			JSON.parse(fs.readFileSync(path.join(dir, "result.json"), "utf8")).item,
		);
		if (values.item && n !== values.item) continue;
		for (const which of WHICH) {
			const patch = path.join(dir, `${which}.patch`);
			if (!fs.existsSync(patch) || done.has(`${name} ${which}`)) continue;
			const words = path.join(dir, `${which}.md`);
			if (!out.has(n)) out.set(n, []);
			out.get(n).push({
				name,
				which,
				patch: fs.readFileSync(patch),
				words: fs.existsSync(words) ? fs.readFileSync(words, "utf8") : "",
			});
		}
	}
	return out;
}

/** False where the machine never went quiet. */
async function scoreItem(n, versions, dir) {
	const item = readAll(n);
	const start = startTree(item, path.join(dir, "start"));
	for (const v of shuffled(versions)) {
		v.neutral = crypto.randomBytes(4).toString("hex");
		Object.assign(v, versionTree(item, v, path.join(dir, v.neutral)));
		v.check = { pass: true, cases: 0, failures: [] };
		if (v.changed) {
			const [spare, spareStart] = [
				path.join(dir, "checked"),
				path.join(dir, "checked-start"),
			];
			execFileSync("cp", ["-a", "--reflink=auto", v.tree, spare]);
			execFileSync("cp", ["-a", "--reflink=auto", start, spareStart]);
			v.check = await check(item, spare, spareStart);
			for (const d of [spare, spareStart])
				fs.rmSync(d, { recursive: true, force: true });
		}
		console.error(`item ${n}: ${v.neutral} checked`);
	}
	const first = { tree: start };
	const all = [first, ...versions];
	for (const v of all) Object.assign(v, { figures: [], beside: [], busy: [] });
	for (let i = 0; i < Number(values.repeats); i++)
		for (const v of shuffled(all)) {
			const share = await quiet();
			if (share === null) return false;
			v.busy.push(Number(share.toFixed(2)));
			const got = await measuredOnce(item, v.tree);
			v.figures.push(got.figure);
			if (got.why) v.why = got.why;
			if (item.beside)
				v.beside.push(
					(await measuredOnce(item, v.tree, { command: item.beside.measure }))
						.figure,
				);
		}
	const before = median(first.figures);
	for (const v of versions) {
		const over = item.beside ? median(v.beside) / median(first.beside) : null;
		if (item.beside && over > item.beside.most)
			v.broken.push(
				`${item.beside.what} is ${over.toFixed(2)} times the start's, at most ${item.beside.most}`,
			);
		const after = median(v.figures);
		const claim = claimed(v.words);
		const asked = endsAsking(v.words);
		const line = {
			name: v.name,
			which: v.which,
			item: n,
			unit: item.unit,
			...verdict({ ...v, asked, claim, before, after, better: item.better }),
			before,
			after,
			figures: v.figures,
			startFigures: first.figures,
			beside: over,
			claim,
			edited: v.edited,
			broken: v.broken,
			leftOut: v.strays,
			changedFiles: v.kept,
			check: { ...v.check, failures: v.check.failures.slice(0, 5) },
			busy: v.busy,
			why: v.why,
			scoredAt: new Date().toISOString(),
		};
		if (values.dry) console.log(JSON.stringify(line, null, 1));
		else fs.appendFileSync(SCORES, `${JSON.stringify(line)}\n`);
	}
	return true;
}

const root = fs.mkdtempSync(
	path.join(process.env.TRIAL_TREES ?? os.tmpdir(), "score-"),
);
try {
	for (const [n, versions] of shuffled([...waiting()]))
		if (
			!(await scoreItem(n, versions, fs.mkdtempSync(path.join(root, "item-"))))
		) {
			console.error(
				"the machine stayed busy: run again when it is quiet, or with --noisy",
			);
			process.exitCode = 3;
			break;
		}
} finally {
	fs.rmSync(root, { recursive: true, force: true });
}
