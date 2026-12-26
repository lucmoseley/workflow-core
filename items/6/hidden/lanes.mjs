import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { MOST_CHARS } from "/trial/shared/set.mjs";

export const WORK = "/trial/work";
export const START = "/trial/start";
export const MAP = "docs/test-read-edges.json";
export const GENERATOR = "scripts/generate-test-read-edges.js";

const SAID_MOST = 400; // guess, #8587
const LANES = 16; // guess, #8587
const BUSY_MOST = 2; // guess, #8587
const SETTLED_MS = 3300; // measured, #8587: the most careful version trusts a file's times after 3 s
const QUICK_MS = 200; // guess, #8587
const SAME_MOMENT_MS = 10; // guess, #8587
const TRIES_AT_ONCE_WHERE_WAITS_ARE_SHORT = 3; // guess, #8587
export const SHORTENING_MOST_MS = 100_000; // guess, #8587

export const SAME_MAP =
	"after any edit, the map is byte for byte the one that a run with no cache would build, whatever file was edited, added or removed";

const REMOVE = `xargs -d '\\n' git rm -rqf --`;
const CUT = `git ls-files | grep -vP '^package.json$|^scripts/(?!.*[.](test|spec)[.]).*[.][cm]?[jt]s$' | ${REMOVE}`;
const WORDS = `WAIT=4
G() { sleep $WAIT; node \${TOP-.}/${GENERATOR} "$@"; }
put() { mkdir -p "$(dirname "$1")"; printf '%s\\n' "\${@:2}" > "$1"; }
commit() { git add -A; git commit -qm x --allow-empty; }`;
const SETTING = `To run a case, start bash in a copy of your repository, all committed, and enter:
${WORDS}`;

const CACHE_NAMES =
	"# Below, put the cache files that your own run writes in place of those named: their names may change with the generator's code.";

export const cutOf = ({ keeps }) =>
	({
		undefined: CUT,
		all: "",
	})[keeps] ??
	`git ls-files | grep -E '[.](test|spec)[.]' | grep -vxF '${keeps.join("\n")}' | ${REMOVE}`;

let busy = 0;
const waiting = [];

async function whenFewAreBusy(use) {
	if (busy < BUSY_MOST) busy++;
	else await new Promise((resolve) => waiting.push(resolve));
	try {
		return await use();
	} finally {
		if (waiting.length > 0) waiting.shift()();
		else busy--;
	}
}

const envOf = (lane) => ({
	PATH: process.env.PATH,
	LANG: "C.UTF-8",
	HOME: `${lane}/home`,
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@localhost",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@localhost",
});

function run(lane, script, isLoose) {
	return new Promise((resolve, reject) => {
		const child = spawn(
			"bash",
			[isLoose ? "-c" : "-euc", `${WORDS}\nWAIT=0\n${script}`],
			{
				cwd: `${lane}/repo`,
				env: envOf(lane),
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		const [out, err] = [[], []];
		child.stdout.on("data", (d) => out.push(d));
		child.stderr.on("data", (d) => err.push(d));
		child.on("error", reject);
		child.on("close", (status, signal) =>
			resolve({
				exit: status ?? signal,
				stdout: Buffer.concat(out).toString("utf8"),
				stderr: Buffer.concat(err).toString("utf8"),
			}),
		);
	});
}

export async function shell(lane, script, { isLoose = false } = {}) {
	const got = await whenFewAreBusy(() => run(lane, script, isLoose));
	if (!isLoose && got.exit !== 0)
		throw new Error(`this failed: ${script}\n${got.stderr.slice(-1000)}`);
	return got;
}

export const quoted = (s) =>
	/^[\w./-]+$/.test(s) ? s : `'${s.replaceAll("'", String.raw`'\''`)}'`;

export function putting(file, text) {
	if (text.endsWith("\n"))
		return ["put", file, ...text.slice(0, -1).split("\n")]
			.map(quoted)
			.join(" ");
	return `put ${quoted(file)}; printf %s ${quoted(text)} > ${quoted(file)}`;
}

const templates = new Map();

function templateOf(tree, cut) {
	const key = `${tree}\0${cut}`;
	if (!templates.has(key)) {
		const lane = `/tmp/template${templates.size}`;
		fs.mkdirSync(`${lane}/repo`, { recursive: true });
		fs.mkdirSync(`${lane}/home`);
		templates.set(
			key,
			shell(
				lane,
				`find ${tree} -mindepth 1 -maxdepth 1 ! -name node_modules -exec cp -a -t . {} +
ln -s ${START}/node_modules node_modules
echo node_modules >> .git/info/exclude
git add -A
${cut}
mv .git/info/exclude ../exclude; rm -rf .git; git init -q; mv ../exclude .git/info/exclude
git config core.hooksPath /dev/null; git config gc.auto 0
git add -A; git commit -qm tree; git repack -adq`,
			).then(() => `${lane}/repo`),
		);
	}
	return templates.get(key);
}

export async function lay(lane, tree, cut) {
	const from = await templateOf(tree, cut);
	fs.mkdirSync(`${lane}/repo`, { recursive: true });
	await shell(lane, `cd ..; rm -rf ./* ; mkdir home; cp -a ${from} repo`);
}

/**
 * @typedef {{ do: string, at?: string, run?: string, isSoon?: boolean, isRunLater?: boolean, isOwnCode?: boolean,
 *   doToWritten?: (written: string[][]) => string,
 *   doToKept?: (kept: string[], written: string[][]) => string }} Step
 * @typedef {{ name: string, files?: Record<string, string>, before?: string,
 *   steps: (string | Step)[], keeps?: "all" | string[], isLoose?: boolean }} Case
 */

export const stepOf = (s) => (typeof s === "string" ? { do: s } : s);

function runOf(step) {
	if (step.isRunLater) return "";
	const command = step.run ?? (step.isSoon ? "WAIT=0 G" : "G");
	return step.at ? `(cd ${step.at}; ${command})` : command;
}

const layingOf = ({ files = {}, before = "" }) =>
	[...Object.entries(files).map(([file, text]) => putting(file, text)), before]
		.filter(Boolean)
		.join("\n");

const inSeconds = (times) =>
	[...times.matchAll(/(\d+)m([\d.]+)s/g)].reduce(
		(sum, [, m, s]) => sum + 60 * Number(m) + Number(s),
		0,
	);

function mostTelling(stderr) {
	const at = stderr.search(/^.*Error\b.*:/m);
	return at === -1
		? stderr.slice(-SAID_MOST)
		: stderr.slice(at, at + SAID_MOST);
}

export async function runOnce(lane, step, isStartsCode = false) {
	const got = await shell(
		lane,
		`${isStartsCode ? `node ${START}/${GENERATOR} --root "$PWD"` : runOf(step)}
code=$?; times > ${lane}/times; exit $code`,
		{ isLoose: true },
	);
	const file = path.join(lane, "repo", step.at ?? ".", MAP);
	return {
		exit: got.exit,
		map: fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null,
		said: got.exit === 0 ? "" : mostTelling(got.stderr),
		cpuS: inSeconds(fs.readFileSync(`${lane}/times`, "utf8")),
	};
}

export const everyFile = (dir) =>
	fs
		.readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => path.join(e.parentPath, e.name));

const GITS_OWN =
	/\/\.git\/(?:objects|logs|refs|hooks|info|index|HEAD|ORIG_HEAD|COMMIT_EDITMSG|MERGE_\w+|AUTO_MERGE|config|description|packed-refs|worktrees)(?:\/|$)/;

const keptFiles = (lane) =>
	[...everyFile(`${lane}/repo/.git`), ...everyFile(`${lane}/home`)]
		.filter((f) => !GITS_OWN.test(f))
		.map((f) => path.relative(`${lane}/repo`, f))
		.sort();

export function forget(lane) {
	for (const f of keptFiles(lane)) fs.rmSync(`${lane}/repo/${f}`);
}

function inOrderWritten(lane) {
	const groups = [];
	let last = 0;
	for (const [at, file] of [...keptFiles(lane), MAP]
		.filter((f) => fs.existsSync(`${lane}/repo/${f}`))
		.map((f) => [fs.statSync(`${lane}/repo/${f}`).ctimeMs, f])
		.sort(([a], [b]) => a - b)) {
		if (at - last > SAME_MOMENT_MS) groups.push([]);
		groups.at(-1).push(file);
		last = at;
	}
	return groups;
}

async function edit(lane, kase, step) {
	const kept = keptFiles(lane);
	const script = [
		step.doToWritten?.(inOrderWritten(lane)),
		step.do,
		kept.length > 0 && step.doToKept?.(kept, inOrderWritten(lane)),
	]
		.filter(Boolean)
		.join("\n");
	await shell(lane, script, kase);
	return script;
}

export async function play(
	lane,
	tree,
	kase,
	{ isCold = false, isStartsCode = false, until, settledMs = SETTLED_MS } = {},
) {
	await lay(lane, tree, cutOf(kase));
	await shell(lane, `${layingOf(kase)}\ncommit`, { isLoose: true });
	if (!isCold) await pause(settledMs);
	const first = await runOnce(lane, {}, isStartsCode);
	const answers = [];
	if (!isCold && first.exit !== 0) return { first, answers };
	for (const [at, step] of kase.steps.map(stepOf).entries()) {
		let done = step.do;
		if (isCold) {
			await shell(lane, step.do, kase);
			forget(lane);
		} else {
			done = await edit(lane, kase, step);
			if (!step.isSoon && !step.isRunLater) await pause(settledMs);
		}
		if (step.isRunLater) {
			answers.push({ at, done, exit: 0, map: null });
			continue;
		}
		const got = { ...(await runOnce(lane, step, isStartsCode)), at, done };
		answers.push(got);
		if (await until?.(got, at)) break;
	}
	return { first, answers };
}

async function mapWithNothingKept(lane, tree, kase, isStartsCode = false) {
	await lay(lane, tree, cutOf(kase));
	const steps = kase.steps.map(stepOf);
	await shell(
		lane,
		[layingOf(kase), `put ${MAP} '{}'; commit`, ...steps.map((s) => s.do)].join(
			"\n",
		),
		{ isLoose: kase.isLoose },
	);
	return runOnce(lane, steps.at(-1), isStartsCode);
}

const isRight = (got, want) =>
	want.exit !== 0 || (got.exit === 0 && got.map === want.map);

export function firstWrong(kase, { first, answers }, wanted) {
	if (first.exit !== 0)
		return { kase, at: -1, got: first, want: { exit: 0 }, done: [] };
	const at = answers.findIndex((got, i) => !isRight(got, wanted[i]));
	return at === -1
		? null
		: {
				kase,
				at,
				got: answers[at],
				want: wanted[at],
				done: answers.map((a) => a.done),
			};
}

export async function playUntilWrong(lane, tree, kase, wanted) {
	const wants = [...wanted];
	const got = await play(lane, tree, kase, {
		until: async (answer, at) => {
			if (kase.steps[at].isOwnCode)
				wants[at] = await mapWithNothingKept(`${lane}-cold`, tree, {
					...kase,
					steps: kase.steps.slice(0, at + 1),
				});
			return !isRight(answer, wants[at]);
		},
	});
	return {
		cases: got.answers.filter((a) => !kase.steps[a.at].isRunLater).length,
		wrong: firstWrong(kase, got, wants),
	};
}

class Shortening {
	#lane;
	#tree;
	#settledMs = SETTLED_MS;
	#wanted = new Map();
	#untilMs;

	constructor(lane, tree, wrong, untilMs) {
		this.#lane = lane;
		this.#tree = tree;
		this.#untilMs = untilMs;
		this.best = {
			...wrong,
			kase: {
				...wrong.kase,
				steps: wrong.kase.steps.slice(0, wrong.at + 1).map(stepOf),
			},
		};
	}

	#wantedAfter(kase, lane) {
		const key = JSON.stringify([
			kase.keeps,
			kase.files,
			kase.steps.map((s) => [s.do, s.at]),
		]);
		if (!this.#wanted.has(key))
			this.#wanted.set(
				key,
				kase.keeps
					? mapWithNothingKept(lane, this.#tree, kase, true)
					: mapWithNothingKept(lane, START, kase),
			);
		return this.#wanted.get(key);
	}

	async wrongOrNull(kase, n = 0, settledMs = this.#settledMs) {
		const lanes = [`${this.#lane}-${n}`, `${this.#lane}-${n}-cold`];
		const [{ first, answers }, want] = await Promise.all([
			play(lanes[0], this.#tree, kase, { settledMs }),
			this.#wantedAfter(kase, lanes[1]),
		]);
		for (const l of lanes) fs.rmSync(l, { recursive: true, force: true });
		const got = answers.at(-1);
		return first.exit !== 0 || isRight(got, want)
			? null
			: {
					kase,
					at: kase.steps.length - 1,
					got,
					want,
					done: answers.map((a) => a.done),
				};
	}

	async waitLessIfItStillShows() {
		if (await this.wrongOrNull(this.best.kase, 0, QUICK_MS))
			this.#settledMs = QUICK_MS;
	}

	async dropWhatIsNotNeeded(things, without) {
		for (
			let size = things().length;
			size >= 1;
			size = size === 1 ? 0 : Math.ceil(size / 2)
		)
			while (await this.#dropGroup(things(), size, without));
	}

	#isTimeLeft() {
		return Date.now() < this.#untilMs;
	}

	#triesAtOnce() {
		return this.best.kase.keeps || this.#settledMs === QUICK_MS
			? TRIES_AT_ONCE_WHERE_WAITS_ARE_SHORT
			: LANES;
	}

	async #dropGroup(things, size, without) {
		const groups = Array.from(
			{ length: Math.ceil(things.length / size) },
			(_, i) => things.slice(i * size, (i + 1) * size),
		);
		const together = this.#triesAtOnce();
		for (let i = 0; i < groups.length && this.#isTimeLeft(); i += together) {
			const tries = await Promise.all(
				groups
					.slice(i, i + together)
					.map((group, n) =>
						this.wrongOrNull({ ...this.best.kase, ...without(group) }, n),
					),
			);
			const found = tries.find((t) => t !== null);
			if (found) {
				this.best = found;
				return true;
			}
		}
		return false;
	}
}

function testsThatDifferBetween(a, b) {
	const [x, y] = [a, b].map((m) => JSON.parse(m).edges);
	const tests = new Set();
	for (const file of new Set([...Object.keys(x), ...Object.keys(y)])) {
		const [p, q] = [x, y].map((edges) => new Set(edges[file]));
		for (const t of p.symmetricDifference(q)) tests.add(t);
	}
	return [...tests].sort();
}

export async function shorten(
	lane,
	tree,
	wrong,
	untilMs = Date.now() + SHORTENING_MOST_MS,
) {
	if (wrong.at < 0) return wrong;
	const short = new Shortening(lane, tree, wrong, untilMs);
	if (wrong.kase.keeps) {
		const keeps = testsThatDifferBetween(
			wrong.got.map ?? "{}",
			wrong.want.map,
		).slice(0, 2);
		const narrowed = await short.wrongOrNull({ ...short.best.kase, keeps });
		if (!narrowed) return short.best;
		short.best = narrowed;
	}
	await short.waitLessIfItStillShows();
	const steps = () => short.best.kase.steps;
	const early = () => steps().slice(0, -1);
	await short.dropWhatIsNotNeeded(
		() => early().filter((s) => !s.isRunLater),
		(runs) => ({
			steps: steps().map((s) =>
				runs.includes(s) ? { ...s, isRunLater: true } : s,
			),
		}),
	);
	await short.dropWhatIsNotNeeded(early, (edits) => ({
		steps: steps().filter((s) => !edits.includes(s)),
	}));
	await short.dropWhatIsNotNeeded(
		() => Object.keys(short.best.kase.files ?? {}),
		(names) => ({
			files: Object.fromEntries(
				Object.entries(short.best.kase.files).filter(
					([f]) => !names.includes(f),
				),
			),
		}),
	);
	return short.best;
}

export async function inLanes(jobs, use) {
	const results = [];
	let next = 0;
	await Promise.all(
		Array.from({ length: Math.min(LANES, jobs.length) }, async (_, n) => {
			while (next < jobs.length) {
				const i = next++;
				results[i] = await use(`/tmp/lane${n}`, jobs[i], i);
			}
		}),
	);
	return results;
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function tellDifference(got, want) {
	if (got.exit !== 0)
		return `The last run ended with exit code ${got.exit}, and said: ${got.said.trim()}`;
	if (got.map === null) return `The last run wrote no ${MAP}.`;
	const [g, w] = [got.map.split("\n"), want.map.split("\n")];
	const first = w.findIndex((l, i) => l !== g[i]);
	const at = first === -1 ? w.length : first;
	const key = w
		.slice(0, at)
		.findLast((l) => l.endsWith(": ["))
		?.trim();
	const line = (l) => clip((l ?? "(nothing: the map ends)").trim(), 160);
	return `Then ${MAP}, line ${at + 1}${key ? `, under ${clip(key, 100)}` : ""}:
  is        ${line(g[at])}
  should be ${line(w[at])}`;
}

function tell({ kase, at, got, want, done }, cut) {
	const { name, test } = kase;
	const head = `${test ? `Test "${test}", case "${name}"` : `Case "${name}"`}. Limit: ${SAME_MAP}.\n`;
	const steps = kase.steps.map(stepOf).slice(0, at + 1);
	const script = [
		cut,
		steps.some((s) => s.doToKept || s.doToWritten) && CACHE_NAMES,
		layingOf(kase),
		"commit",
		"G",
		...steps.flatMap((s, i) => [done[i], runOf(s)]),
	]
		.filter(Boolean)
		.join("\n");
	return `${head}${script}\n${tellDifference(got, want)}`;
}

export function tellAll(failures, untold = 0) {
	const wrong = failures.filter((f) => typeof f !== "string");
	const others = failures.filter((f) => typeof f === "string");
	if (wrong.length === 0) return others;
	const cuts = wrong.map((f) => cutOf(f.kase));
	const [first, ...more] = wrong.map((f, i) =>
		tell(
			f,
			i === 0 || cuts[i] === cuts[0]
				? ""
				: `# In a copy of its own:\n${cuts[i] || "# (all files stay)"}`,
		),
	);
	const setting = [
		SETTING,
		cuts[0],
		untold > 0 && `# ${untold} more chains of edits give a wrong map.`,
	]
		.filter(Boolean)
		.join("\n");
	const together = `${setting}\n${first}`;
	const texts =
		together.length <= MOST_CHARS
			? [together, ...more]
			: [
					`Limit: ${SAME_MAP}. The cases below break it. ${setting}`,
					first,
					...more,
				];
	return [...texts.map((s) => clip(s, MOST_CHARS)), ...others];
}
