#!/usr/bin/env node

const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const { writeFileAtomic } = require("./lib/atomic-write.js");
const { readJobRow } = require("./lib/burn-mode.js");
const { asObject, isNumberOrNull } = require("./lib/json-shape.mts");
const path = require("node:path");
const { caught } = require("./lib/caught.js");
const { CHILD_TIMEOUT_MS, spawnRaw } = require("./lib/child-spawn.js");
const { claudeBin } = require("./lib/claude-bin.js");
const { parseOrCode } = require("./lib/cli-args.js");
const { readText } = require("./lib/file-read.js");
const { buildPrompt, judgedBasisFaults } = require("./lib/gate-judge.js");
const {
	compareReadings,
	judgeGateRow,
	judgeRow,
	quantile,
	scoreCase,
	wilson,
} = require("./lib/gate-judge-score.js");
const { ghJson } = require("./lib/gh.js");
const { gateOf } = require("./lib/issue-gate.js");
const { readJsonl } = require("./lib/jsonl.js");
const { scriptPath } = require("./lib/script-path.js");
const { writeFd } = require("./lib/write-fd.js");

const SELF = scriptPath("measure-gate-judge.js");
const USAGE = [
	`usage: node ${SELF} validate [--part held-out|development] [--runs <n>] [--jobs <n>] [--bound-ms <n>] [--dir <dir>]`,
	`       node ${SELF} gates [--runs <n>] [--jobs <n>] [--bound-ms <n>] [--dir <dir>]`,
	`       node ${SELF} corpus --dir <dir> [--jobs <n>] [--bound-ms <n>]`,
	`       node ${SELF} tally --dir <dir>`,
].join("\n");

const CASES = path.join(__dirname, "fixtures", "gate-judge-cases.json");
const DATED_GATES = path.join(__dirname, "fixtures", "dated-gates.json");
// guess: under the create guard's 60 s hook limit, #4968
const MEASURING_BOUND_MS = 55_000;
// guess, #4968
const DEFAULT_JOBS = 2;
const DEFAULT_RUNS = 3;
// guess: far over the tracker's ~5,000 issues, #4968
const CORPUS_LIMIT = 20_000;
// guess, #4968
const PROGRESS_MS = 60_000;

/**
 * @typedef {{key: string, body: string, own: number|null}} Item
 * @typedef {import("./lib/gate-judge-score.js").Row} Row
 */

/** @param {string} text */
const out = (text) => writeFd(1, `${text}\n`);

/**
 * @param {string} file
 * @returns {Record<string, unknown>[]}
 */
const readRows = (file) => readJsonl(file)?.rows ?? [];

/**
 * @param {string} dir
 * @returns {Row[]}
 */
function readResults(dir) {
	const rows = /** @type {Row[]} */ (
		/** @type {unknown} */ (
			fs
				.readdirSync(dir)
				.filter((f) => /^results-\d+\.jsonl$/.test(f))
				.flatMap((f) => readRows(path.join(dir, f)))
		)
	);
	return [...new Map(rows.map((r) => [r.key, r])).values()];
}

const harnessVersion = () =>
	spawnRaw(claudeBin(), ["--version"], {
		timeout: CHILD_TIMEOUT_MS,
	}).stdout.trim() || "an unknown harness";

function judgeSettings() {
	const { model, effort } = readJobRow(process.env);
	return `${model} at ${effort}`;
}

/** @param {string} dir */
function holdJudge(dir) {
	const file = path.join(dir, "judge.txt");
	const judge = judgeSettings();
	const held = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : judge;
	if (held !== judge)
		throw new Error(
			`${dir} holds rows judged by ${held}, and this run would use ${judge}: name a new --dir`,
		);
	writeFileAtomic(file, judge);
}

/**
 * @param {string} inFile
 * @param {string} outFile
 * @param {number} boundMs
 */
function runWorker(inFile, outFile, boundMs) {
	const done = new Set(readRows(outFile).map((r) => r.key));
	for (const item of /** @type {Item[]} */ (
		/** @type {unknown} */ (readRows(inFile))
	)) {
		if (done.has(item.key)) continue;
		const { ms, fallback, reading } = judgedBasisFaults(item.body, {
			own: item.own ?? undefined,
			boundMs,
		});
		/** @type {Row} */
		const row = { key: item.key, ms, fallback, reading };
		fs.appendFileSync(outFile, `${JSON.stringify(row)}\n`);
	}
	return 0;
}

/**
 * @param {Item[]} items
 * @param {{dir: string, jobs: number, boundMs: number}} opts
 * @returns {Promise<Row[]>}
 */
async function judgeAll(items, { dir, jobs, boundMs }) {
	fs.mkdirSync(dir, { recursive: true });
	holdJudge(dir);
	const done = new Set(readResults(dir).map((r) => r.key));
	const left = items.filter((item) => !done.has(item.key));
	const ticker = setInterval(
		() => out(`  ${readResults(dir).length} of ${items.length} judged`),
		PROGRESS_MS,
	);
	try {
		await Promise.all(
			Array.from({ length: left.length > 0 ? jobs : 0 }, (_, i) => {
				const inFile = path.join(dir, `items-${i}.jsonl`);
				writeFileAtomic(
					inFile,
					left
						.filter((_item, at) => at % jobs === i)
						.map((item) => `${JSON.stringify(item)}\n`)
						.join(""),
				);
				const child = spawn(
					process.execPath,
					[
						__filename,
						"worker",
						"--in",
						inFile,
						"--out",
						path.join(dir, `results-${i}.jsonl`),
						"--bound-ms",
						String(boundMs),
					],
					{ stdio: ["ignore", "inherit", "inherit"] },
				);
				return new Promise((resolve, reject) => {
					child.on("error", reject);
					child.on("exit", (code) =>
						code === 0
							? resolve(code)
							: reject(new Error(`worker ${i} exited ${code}`)),
					);
				});
			}),
		);
	} finally {
		clearInterval(ticker);
	}
	const keys = new Set(items.map((item) => item.key));
	return readResults(dir).filter((r) => keys.has(r.key));
}

/**
 * @param {string} what
 * @param {Item[]} items
 * @param {{runs: number, jobs: number, boundMs: number, dir?: string}} opts
 */
async function judgeRuns(
	what,
	items,
	{ runs, jobs, boundMs, dir = freshDir() },
) {
	const prompt = promptKey();
	const harness = harnessVersion();
	const judge = judgeSettings();
	out(
		`${items.length} ${what} x ${runs} runs, ${jobs} at once, prompt ${prompt}, ${judge}, ${harness}; rows in ${dir}`,
	);
	const rows = await judgeAll(
		Array.from({ length: runs }, (_, r) =>
			items.map((item) => ({ ...item, key: `${item.key}#${r}` })),
		).flat(),
		{ dir, jobs, boundMs },
	);
	return { rows, dir, prompt, judge, harness };
}

/** @param {number} share */
const pct = (share) => `${Math.round(share * 100)}%`;

/**
 * @param {number} k
 * @param {number} n
 */
function rate(k, n) {
	if (n === 0) return "no cases";
	const [lo, hi] = wilson(k, n);
	return `${k} of ${n} = ${pct(k / n)} (${pct(lo)} - ${pct(hi)})`;
}

/** @param {number[]} ms */
function latency(ms) {
	const s = [...ms].sort((a, b) => a - b);
	if (s.length === 0) return "none";
	const sec = (/** @type {number} */ q) => (quantile(s, q) / 1000).toFixed(1);
	return `min ${sec(0)} s, median ${sec(0.5)} s, p90 ${sec(0.9)} s, p95 ${sec(0.95)} s, p99 ${sec(0.99)} s, p99.9 ${sec(0.999)} s, max ${sec(1)} s`;
}

/**
 * @param {unknown} v
 * @returns {v is import("./lib/gate-judge-score.js").Case & {part: string}}
 */
function isPartCase(v) {
	const c = asObject(v);
	return (
		c !== null &&
		typeof c.id === "string" &&
		typeof c.label === "string" &&
		typeof c.kind === "string" &&
		typeof c.text === "string" &&
		typeof c.part === "string" &&
		isNumberOrNull(c.own)
	);
}

/**
 * @param {unknown} v
 * @returns {v is {number: number, state: string, body: string}}
 */
function isCorpusIssue(v) {
	const issue = asObject(v);
	return (
		issue !== null &&
		typeof issue.number === "number" &&
		typeof issue.state === "string" &&
		typeof issue.body === "string"
	);
}

const promptKey = () =>
	crypto
		.createHash("sha256")
		.update(buildPrompt("- [x] "))
		.digest("hex")
		.slice(0, 12);

const freshDir = () =>
	path.join(
		".claude",
		"tmp",
		`gate-judge-validation-${new Date().toISOString().replace(/[:.]/g, "-")}`,
	);

/**
 * @param {{part: string, runs: number, jobs: number, boundMs: number, dir?: string}} opts
 */
async function validate({ part, ...opts }) {
	/** @type {unknown} */
	const fixture = JSON.parse(fs.readFileSync(CASES, "utf8"));
	const listed = asObject(fixture)?.cases;
	const cases = (Array.isArray(listed) ? listed : []).filter(
		(c) => isPartCase(c) && c.part === part,
	);
	const { rows, dir, prompt, judge, harness } = await judgeRuns(
		`${part} cases`,
		cases.map((c) => ({ key: c.id, body: c.text, own: c.own })),
		opts,
	);
	const scored = cases.map((c) =>
		scoreCase(
			c,
			rows.filter((r) => r.key.startsWith(`${c.id}#`)),
		),
	);
	/**
	 * @param {string} title
	 * @param {string[]} groups
	 * @param {boolean} wantFlagged
	 */
	const line = (title, groups, wantFlagged) => {
		const of = scored.filter((c) => groups.includes(c.group) && c.ran > 0);
		const wrong = of.filter((c) => c.flagged !== wantFlagged);
		out(`${title}: ${rate(of.filter((c) => c.flagged).length, of.length)}`);
		out(
			`    by run ${of.reduce((n, c) => n + c.flags, 0)} of ${of.reduce((n, c) => n + c.ran, 0)}; the patterns alone ${of.filter((c) => c.patterns).length} of ${of.length}`,
		);
		if (wrong.length > 0)
			out(
				`    on the wrong side: ${wrong.map((c) => `${c.id} (${c.flags}/${c.ran})`).join(", ")}`,
			);
	};
	out("");
	line("Hit rate on waits", ["wait"], true);
	line("False-flag rate on non-waits", ["non-wait"], false);
	line("Restated and asserted bases flagged", ["restated", "asserted"], true);
	line("  restated alone", ["restated"], true);
	line("  asserted alone", ["asserted"], true);
	line(
		"False-refusal rate on derived and inherited bases",
		["derived", "inherited"],
		false,
	);
	line("  derived alone", ["derived"], false);
	line("  inherited alone", ["inherited"], false);
	line(
		"Inherited bases naming no other issue, refused by rule",
		["inherited-unsourced"],
		true,
	);
	out(
		`Cases whose runs agree: ${rate(scored.filter((c) => c.agree).length, scored.length)}`,
	);
	const replies = cases.flatMap((c) =>
		rows
			.filter((r) => r.key.startsWith(`${c.id}#`))
			.flatMap((r) => judgeRow(c.text, c.own, r) ?? []),
	);
	out(
		`Replies with a dropped quote: ${rate(replies.filter((j) => j.dropped > 0).length, replies.length)}`,
	);
	out(
		`Calls that fell back: ${rows.length - replies.length} of ${rows.length}`,
	);
	out(`Latency: ${latency(rows.map((r) => r.ms))}`);
	const escapes = scored.filter((c) =>
		["probe-4963", "uncaught-4949"].includes(c.kind),
	);
	if (escapes.length > 0)
		out(
			`The #4963 and #4949 escapes: ${escapes.map((c) => `${c.id} ${c.flags}/${c.ran}`).join(", ")}`,
		);
	writeFileAtomic(
		path.join(dir, "scored.json"),
		`${JSON.stringify({ part, runs: opts.runs, prompt, judge, harness, cases: scored }, null, "\t")}\n`,
	);
	return 0;
}

/**
 * @param {string} dir
 * @returns {{number: number, state: string, body: string}[]}
 */
function fetchCorpusOnce(dir) {
	const file = path.join(dir, "all.json");
	const read = readText(file);
	if (read.state === "unreadable") throw read.error;
	if (read.state === "read") {
		/** @type {unknown} */
		const cached = JSON.parse(read.data);
		return Array.isArray(cached) ? cached.filter(isCorpusIssue) : [];
	}
	const issues = ghJson([
		"issue",
		"list",
		"--state",
		"all",
		"--limit",
		String(CORPUS_LIMIT),
		"--json",
		"number,state,body",
	]);
	writeFileAtomic(file, JSON.stringify(issues), { mkdir: true });
	return Array.isArray(issues) ? issues.filter(isCorpusIssue) : [];
}

/** @param {{body: string|null}} issue */
const bodyOf = (issue) => (issue.body ?? "").replace(/\r\n/g, "\n");

/** @typedef {{issue: string, label: "early"|"sound", until: string}} DatedGate */

/**
 * @param {unknown} v
 * @returns {v is DatedGate}
 */
function isDatedGate(v) {
	const g = asObject(v);
	return (
		g !== null &&
		typeof g.issue === "string" &&
		(g.label === "early" || g.label === "sound") &&
		typeof g.until === "string"
	);
}

/** @param {DatedGate} gate */
function fetchDatedGate({ issue, label, until }) {
	const [repo = "", number = ""] = issue.split("#");
	const fetched = asObject(ghJson(["api", `repos/${repo}/issues/${number}`]));
	const body = bodyOf({
		body: typeof fetched?.body === "string" ? fetched.body : null,
	});
	const now = gateOf(body)?.iso;
	if (now !== until) {
		out(
			`not scored: ${issue}, labelled on a gate dated ${until} and now carrying ${now ?? "none"}; label it again in ${DATED_GATES}`,
		);
		return [];
	}
	return { key: issue, label, body, own: Number(number) };
}

/**
 * @param {{runs: number, jobs: number, boundMs: number, dir?: string}} opts
 */
async function scoreGates(opts) {
	/** @type {unknown} */
	const listed = JSON.parse(fs.readFileSync(DATED_GATES, "utf8"));
	if (!Array.isArray(listed) || !listed.every(isDatedGate))
		throw new Error(`${DATED_GATES} holds a row that is no labelled gate.`);
	const gates = listed.flatMap(fetchDatedGate);
	const { rows } = await judgeRuns(
		"dated gates",
		gates.map(({ key, body, own }) => ({ key, body, own })),
		opts,
	);
	const byKey = new Map(rows.map((r) => [r.key, r]));
	for (let run = 0; run < opts.runs; run++) {
		const read = gates.map((g) => {
			const row = byKey.get(`${g.key}#${run}`);
			return { ...g, judged: row ? judgeGateRow(g.body, row) : null };
		});
		const tallyOf = (/** @type {DatedGate["label"]} */ label) => {
			const of = read.filter((g) => g.label === label);
			return rate(of.filter((g) => g.judged?.flagged).length, of.length);
		};
		out(
			`\nRun ${run + 1}: early gates flagged ${tallyOf("early")}; sound gates flagged ${tallyOf("sound")}; calls that fell back ${read.filter((g) => !g.judged).length}`,
		);
		for (const g of read)
			if ((g.judged?.flagged ?? false) !== (g.label === "early"))
				out(
					`    wrong side: ${g.key} (${g.label}), read ${g.judged?.at ?? "no moment"}`,
				);
	}
	return 0;
}

/** @param {{dir: string, jobs: number, boundMs: number}} opts */
async function corpus(opts) {
	const issues = fetchCorpusOnce(opts.dir);
	out(
		`${issues.length} bodies, ${opts.jobs} at once, ${judgeSettings()}; rows in ${opts.dir}`,
	);
	const rows = await judgeAll(
		issues.map((i) => ({
			key: String(i.number),
			body: bodyOf(i),
			own: i.number,
		})),
		opts,
	);
	out(`${rows.length} of ${issues.length} judged`);
	return 0;
}

/** @param {string} dir */
function tally(dir) {
	const issues = fetchCorpusOnce(dir);
	const rows = readResults(dir);
	const byKey = new Map(rows.map((r) => [r.key, r]));
	const read = issues.flatMap((issue) => {
		const row = byKey.get(String(issue.number));
		const judged = row && judgeRow(bodyOf(issue), issue.number, row);
		return judged
			? [{ judged, lists: compareReadings(issue, bodyOf(issue), judged) }]
			: [];
	});
	/** @param {"modelOnly"|"patternOnly"|"basesFlagged"|"bodyFlagged"} list */
	const all = (list) => read.flatMap((r) => r.lists[list]);
	const lists = /** @type {[string, string, string[]][]} */ ([
		[
			"model-only-waits.md",
			"| Issue | State | Sentence the judge read as a wait, the patterns did not | Wait? |\n|---|---|---|---|",
			all("modelOnly"),
		],
		[
			"pattern-only-waits.md",
			"| Issue | State | Wait the patterns read, the judge did not | Wait? |\n|---|---|---|---|",
			all("patternOnly"),
		],
		[
			"bases-flagged.md",
			"| Issue | State | Class | Patterns too | Basis the judge would refuse | Rightly? |\n|---|---|---|---|---|---|",
			all("basesFlagged"),
		],
		[
			"bodies-flagged.md",
			"| Issue | State | Faults only the judge raises | Rightly? |\n|---|---|---|---|",
			all("bodyFlagged"),
		],
	]);
	for (const [name, head, lines] of lists)
		fs.writeFileSync(path.join(dir, name), `${head}\n${lines.join("\n")}\n`);
	out(`Bodies in the corpus: ${issues.length}`);
	out(`Bodies read by the judge: ${read.length}`);
	out(`Calls that fell back: ${rows.length - read.length}`);
	for (const why of new Set(
		rows.flatMap((r) => (r.fallback ? [r.fallback] : [])),
	))
		out(`    ${rows.filter((r) => r.fallback === why).length} x ${why}`);
	out(
		`Waits both readings found: ${read.reduce((n, r) => n + r.lists.both, 0)}`,
	);
	out(
		`Waits the judge found that the patterns missed: ${all("modelOnly").length} (model-only-waits.md)`,
	);
	out(
		`Pattern waits the judge missed: ${all("patternOnly").length} (pattern-only-waits.md)`,
	);
	out(
		`Bases the judge classed: ${read.reduce((n, r) => n + r.judged.bases.length, 0)}; would refuse: ${all("basesFlagged").length} (bases-flagged.md)`,
	);
	out(
		`Bodies carrying a fault only the judge raises: ${all("bodyFlagged").length} (bodies-flagged.md)`,
	);
	out(
		`Replies with a dropped quote: ${rate(read.filter((r) => r.judged.dropped > 0).length, read.length)}`,
	);
	out(`Latency over ${rows.length} calls: ${latency(rows.map((r) => r.ms))}`);
	return 0;
}

/**
 * @param {string | true | undefined} given
 * @param {number} fallback
 * @param {string} flag
 */
function wholeNumber(given, fallback, flag) {
	if (given === undefined) return fallback;
	if (typeof given !== "string" || !/^[1-9]\d*$/.test(given))
		throw new Error(`${flag} is a whole number, 1 or more.\n${USAGE}`);
	return Number(given);
}

async function main() {
	/** @type {Record<string, import("./lib/cli-args.js").FlagType>} */
	const bounds = { "--jobs": "value", "--bound-ms": "value" };
	const parsed = parseOrCode(process.argv.slice(2), {
		usage: USAGE,
		commands: {
			validate: {
				usage: USAGE,
				flags: {
					"--part": "value",
					"--runs": "value",
					"--dir": "value",
					...bounds,
				},
			},
			gates: {
				usage: USAGE,
				flags: { "--runs": "value", "--dir": "value", ...bounds },
			},
			corpus: { usage: USAGE, flags: { "--dir": "value", ...bounds } },
			tally: { usage: USAGE, flags: { "--dir": "value" } },
			worker: {
				usage: USAGE,
				flags: { "--in": "value", "--out": "value", "--bound-ms": "value" },
			},
		},
	});
	if (typeof parsed === "number") return parsed;
	const { command, flags } = parsed;
	try {
		const boundMs = wholeNumber(
			flags["--bound-ms"],
			MEASURING_BOUND_MS,
			"--bound-ms",
		);
		const jobs = wholeNumber(flags["--jobs"], DEFAULT_JOBS, "--jobs");
		const text = (/** @type {string} */ flag) => {
			const v = flags[flag];
			if (typeof v !== "string")
				throw new Error(`${flag} is required.\n${USAGE}`);
			return v;
		};
		if (command === "worker")
			return runWorker(text("--in"), text("--out"), boundMs);
		if (command === "tally") return tally(text("--dir"));
		if (command === "corpus")
			return await corpus({ dir: text("--dir"), jobs, boundMs });
		const dir = flags["--dir"] === undefined ? undefined : text("--dir");
		const runs = wholeNumber(flags["--runs"], DEFAULT_RUNS, "--runs");
		if (command === "gates")
			return await scoreGates({ runs, jobs, boundMs, dir });
		const part = flags["--part"] ?? "held-out";
		if (part !== "held-out" && part !== "development")
			throw new Error(`--part is held-out or development.\n${USAGE}`);
		return await validate({ part, runs, jobs, boundMs, dir });
	} catch (e) {
		writeFd(2, `${caught(e).message}\n`);
		return 2;
	}
}

main().then(
	(code) => {
		process.exitCode = code;
	},
	(e) => {
		writeFd(2, `${caught(e).message}\n`);
		process.exitCode = 1;
	},
);
