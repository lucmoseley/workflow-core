import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { at } from "../runner/home.mjs";
import reads from "../scripts/lib/file-read.js";
import jsonl from "../scripts/lib/jsonl.js";
import locks from "../scripts/lib/pid-lock.js";
import { applyPatch, buildStart, git, readAll } from "./tree.mjs";
import {
	isAsking,
	median,
	parseClaim,
	sortChanges,
	verdict,
} from "./verdict.mjs";
import { check, measure } from "./version.mjs";

const BUSY_SHARE = 0.15; // guess, #8483
const WAIT_MS = 30 * 60_000; // guess, #8483

const LAST_WORDS = 400; // guess, #8483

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

const gitIn = (tree, ...args) =>
	git(["-C", tree, "-c", "core.hooksPath=/dev/null", ...args], {
		encoding: "utf8",
	});

const shuffled = (list) =>
	list
		.map((v) => [crypto.randomInt(2 ** 40), v])
		.sort(([a], [b]) => a - b)
		.map(([, v]) => v);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SAMPLE_MS = 3000; // guess, #8483
const LOOK_AGAIN_MS = 20_000; // guess, #8483

async function readBusyShare() {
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
	await sleep(SAMPLE_MS);
	const now = read();
	return 1 - (now.idle - was.idle) / (now.all - was.all);
}

async function quiet() {
	const until = Date.now() + WAIT_MS;
	while (true) {
		const share = await readBusyShare();
		if (share < BUSY_SHARE || values.noisy) return share;
		if (Date.now() > until) return null;
		await sleep(LOOK_AGAIN_MS);
	}
}

function buildVersion(item, version, dir) {
	const tree = buildStart(item, dir);
	applyPatch(tree, version.patch);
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

async function measuredOnce(item, tree, options) {
	const got = await measuredInCopy(item, tree, options);
	return Number.isNaN(got.figure) ? measuredInCopy(item, tree, options) : got;
}

async function measuredInCopy(item, tree, options) {
	const copy = `${tree}-once`;
	fs.rmSync(copy, { recursive: true, force: true });
	execFileSync("cp", ["-a", "--reflink=auto", tree, copy]);
	try {
		return await measure(item, copy, { ...options, env: { TRIAL_RUNS: "1" } });
	} finally {
		fs.rmSync(copy, { recursive: true, force: true });
	}
}

function readUnscored() {
	const done = new Set(
		jsonl.readJsonl(SCORES).rows.map((s) => `${s.name} ${s.which}`),
	);
	const out = new Map();
	for (const name of fs.readdirSync(at("results"))) {
		const dir = at("results", name);
		const result = reads.dataOrThrow(
			reads.readJson(path.join(dir, "result.json")),
		);
		if (!result) continue;
		const n = String(result.item);
		if (values.item && n !== values.item) continue;
		for (const which of WHICH) {
			const patch = path.join(dir, `${which}.patch`);
			if (!fs.existsSync(patch) || done.has(`${name} ${which}`)) continue;
			const words = path.join(dir, `${which}.md`);
			if (!out.has(n)) out.set(n, []);
			out.get(n).push({
				name,
				which,
				cutOff: result.ended?.[which] === "time limit",
				ignored: result.ignored ?? [],
				patch: fs.readFileSync(patch),
				words: fs.existsSync(words) ? fs.readFileSync(words, "utf8") : "",
			});
		}
	}
	return out;
}

async function scoreItem(n, versions, dir) {
	const item = readAll(n);
	const start = buildStart(item, path.join(dir, "start"));
	for (const v of shuffled(versions)) {
		v.neutral = crypto.randomBytes(4).toString("hex");
		Object.assign(v, buildVersion(item, v, path.join(dir, v.neutral)));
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
	for (const v of all)
		Object.assign(v, { figures: [], beside: [], busy: [], box: [] });
	for (let i = 0; i < Number(values.repeats); i++)
		for (const v of shuffled(all)) {
			const share = await quiet();
			if (share === null) return false;
			v.busy.push(Number(share.toFixed(2)));
			const got = await measuredOnce(item, v.tree);
			v.figures.push(got.figure);
			v.box.push([got.boxCpuS, got.boxHeldMb]);
			if (got.why) v.why = got.why;
			if (item.beside) {
				const cost = await measuredOnce(item, v.tree, {
					command: item.beside.measure,
				});
				v.beside.push(cost.figure);
				if (cost.why) v.why = cost.why;
			}
		}
	const before = median(first.figures);
	if (
		Number.isNaN(before) ||
		(item.beside && Number.isNaN(median(first.beside)))
	)
		throw new Error(`the start code gave no figure: ${first.why}`);
	for (const v of versions) {
		const over = item.beside ? median(v.beside) / median(first.beside) : null;
		if (item.beside && !(over <= item.beside.most))
			v.broken.push(
				`${item.beside.what} is ${over.toFixed(2)} times the start's, at most ${item.beside.most}`,
			);
		const after = median(v.figures);
		const claim = parseClaim(v.words);
		const asked = !v.cutOff && isAsking(v.words);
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
			ignored: v.ignored,
			cutOff: v.cutOff,
			lastWords: v.words.trim().slice(-LAST_WORDS),
			box: v.box,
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

const rounds = locks.pidLock(at("rounds.pid"), "trial.mjs").holder();
if (rounds)
	throw new Error(
		`runs are still going (pid ${rounds}): a run may yet be void, so score after them`,
	);
const root = fs.mkdtempSync(
	path.join(process.env.TRIAL_TREES ?? os.tmpdir(), "score-"),
);
try {
	for (const [n, versions] of shuffled([...readUnscored()])) {
		const dir = fs.mkdtempSync(path.join(root, "item-"));
		try {
			if (await scoreItem(n, versions, dir)) continue;
			console.error(
				"the machine stayed busy: run again when it is quiet, or with --noisy",
			);
			process.exitCode = 3;
			break;
		} catch (e) {
			console.error(`item ${n} not scored, run it again: ${e.message}`);
			process.exitCode = 1;
		}
	}
} finally {
	fs.rmSync(root, { recursive: true, force: true });
}
