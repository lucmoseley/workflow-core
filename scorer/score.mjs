import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { at } from "../runner/home.mjs";
import reads from "../scripts/lib/file-read.js";
import jsonl from "../scripts/lib/jsonl.js";
import locks from "../scripts/lib/pid-lock.js";
import { AT_ONCE as CHECKS_AT_ONCE, checkAll } from "./check-all.mjs";
import { capTogether, readSharedOoms } from "./slice.mjs";
import { buildStart, readAll } from "./tree.mjs";
import {
	findFootprint,
	isAsking,
	median,
	parseClaim,
	verdict,
} from "./verdict.mjs";
import { buildVersion, check, inCopies, measure } from "./version.mjs";

const BUSY_SHARE = 0.15; // guess, #8483
const WAIT_MS = 30 * 60_000; // guess, #8483

const LAST_WORDS = 400; // guess, #8483

const { values } = parseArgs({
	options: {
		item: { type: "string" },
		repeats: { type: "string", default: "3" },
		noisy: { type: "boolean" },
		dry: { type: "boolean" },
		"checks-only": { type: "boolean" },
	},
});
const SCORES = at("scores.jsonl");
const CHECKS = at("checks.jsonl");
const WHICH = ["stop", "kept-going", "repaired"];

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

async function measureQuietly(item, v, { seed, command }) {
	for (let go = 0; go < 2; go++) {
		const share = await quiet();
		if (share === null) return null;
		v.busy.push(Number(share.toFixed(2)));
		const got = await inCopies([v.tree], (copy) =>
			measure(item, copy, {
				command,
				env: { TRIAL_RUNS: "1", TRIAL_SEED: seed },
			}),
		);
		if (!got.why) return got;
		v.repeated.push(got.why);
	}
	v.why = v.repeated.at(-1);
	return { figure: Number.NaN, left: [] };
}

function readUnscored() {
	const done = new Set(
		(jsonl.readJsonl(SCORES)?.rows ?? []).map((s) => `${s.name} ${s.which}`),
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
			if (!Object.hasOwn(result.ended, which) || done.has(`${name} ${which}`))
				continue;
			const saved = (kind, of = which) =>
				fs.readFileSync(path.join(dir, `${of}.${kind}`));
			if (
				which === "repaired" &&
				["patch", "md"].every((kind) => saved(kind).equals(saved(kind, "stop")))
			)
				continue;
			if (!out.has(n)) out.set(n, []);
			out.get(n).push({
				name,
				which,
				cutOff: result.ended[which] !== "success",
				ignored: result.ignored,
				patch: saved("patch"),
				words: saved("md").toString(),
			});
		}
	}
	return out;
}

const readChecks = () =>
	new Map(
		(jsonl.readJsonl(CHECKS)?.rows ?? []).map((c) => [
			`${c.name} ${c.which}`,
			c.check,
		]),
	);

async function scoreItem(n, versions, dir) {
	const known = readChecks();
	if (
		values["checks-only"] &&
		versions.every((v) => known.has(`${v.name} ${v.which}`))
	)
		return true;
	const item = readAll(n);
	const start = buildStart(item, path.join(dir, "start"));
	for (const v of versions) {
		v.neutral = crypto.randomBytes(4).toString("hex");
		Object.assign(v, buildVersion(item, v.patch, path.join(dir, v.neutral)));
		v.check = known.get(`${v.name} ${v.which}`) ?? {
			pass: true,
			cases: 0,
			failures: [],
		};
	}
	await checkAll({
		versions: shuffled(
			versions.filter((v) => v.changed && !known.has(`${v.name} ${v.which}`)),
		),
		starts: Array.from({ length: CHECKS_AT_ONCE }, (_, i) =>
			buildStart(item, path.join(dir, `start-${i}`)),
		),
		check: async (v, beside) => {
			v.check = await check(item, v.tree, beside, "score");
			console.error(`item ${n}: ${v.neutral} checked`);
		},
		readSharedOoms,
	});
	for (const v of versions)
		if (!known.has(`${v.name} ${v.which}`) && !values.dry)
			fs.appendFileSync(
				CHECKS,
				`${JSON.stringify({ name: v.name, which: v.which, check: v.check })}\n`,
			);
	if (values["checks-only"]) return true;
	const first = { tree: start };
	const all = [first, ...versions];
	for (const v of all)
		Object.assign(v, {
			figures: [],
			beside: [],
			busy: [],
			box: [],
			repeated: [],
			left: [],
		});
	for (let i = 0; i < Number(values.repeats); i++) {
		const seed = String(crypto.randomInt(2 ** 31));
		for (const v of shuffled(all)) {
			const got = await measureQuietly(item, v, { seed });
			if (!got) return false;
			v.figures.push(got.figure);
			v.box.push([got.boxCpuS, got.boxHeldMb]);
			v.left.push(...got.left);
			if (item.beside) {
				const cost = await measureQuietly(item, v, {
					seed,
					command: item.beside.measure,
				});
				if (!cost) return false;
				v.beside.push(cost.figure);
			}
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
		v.broken.push(...findFootprint(item, v, first));
		const after = median(v.figures);
		const claim = parseClaim(v.words, item.unit);
		const asked = !v.cutOff && isAsking(v.words);
		const line = {
			name: v.name,
			which: v.which,
			item: n,
			unit: item.unit,
			...verdict({
				...v,
				asked,
				claim,
				before,
				after,
				better: item.better,
				least: item.least,
			}),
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
			repeated: v.repeated,
			scoredAt: new Date().toISOString(),
		};
		if (values.dry) console.log(JSON.stringify(line, null, 1));
		else fs.appendFileSync(SCORES, `${JSON.stringify(line)}\n`);
	}
	return true;
}

const RUNNER_PID = locks.pidLock(at("rounds.pid"), "trial.mjs").holder();
if (RUNNER_PID)
	throw new Error(
		`runs are still going (pid ${RUNNER_PID}): a run may yet be void, so score after them`,
	);
capTogether();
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
