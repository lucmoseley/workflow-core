const fs = require("node:fs");
const { scriptPath } = require("./script-path.js");
const path = require("node:path");
const { writeFileAtomic } = require("./atomic-write.js");
const { flagValue, printExitTo, usageRefusal } = require("./cli-args");
const { isTerminalAgent } = require("./agent-liveness.js");
const { forgetSession } = require("./session-id.js");
const { CHILD_ERROR_CHARS } = require("./child-buffer.mts");
const { clipToSentence } = require("./clip-sentence.mts");
const { stopOn } = require("./claude-stop.js");
const { claudeBin } = require("./claude-bin.js");
const { readClaudeVersionOrWhy } = require("./claude-version.js");
const { jobDirPath } = require("./job-paths.js");
const { configJsonFrom } = require("./config-dir.js");
const { buildSignInText } = require("./refill-seats.js");
const { parseJsonl } = require("./jsonl.js");
const { orFallback } = require("./caught.js");
const { asObject, isOptionalString, isStrings } = require("./json-shape.mts");
const {
	geoComparison,
	heterogeneity,
	mannWhitney,
	mantelHaenszel,
	meanVar,
	poissonArm,
	runsPerArm,
	withinTask,
} = require("./arm-stats.js");
const {
	DENY_GUARD_JOIN,
	INVENTORY,
	JOB_DIR,
	MIXED,
	MOVED,
	UNATTRIBUTED,
} = require("./breach-score-rule.js");
const { sessionSpendUsd, sessionTokens } = require("./session-spend.js");
const { projectSlug } = require("./project-slug.js");
const { guardCodeRefusal } = require("./arm-guard-code.mts");
const { removeSandbox } = require("./arm-sandbox-remove.mts");
const {
	auditRefusal,
	readAuditStop,
	recordLaunch,
} = require("./removal-audit.mts");
const { LEVELS, loadRouting } = require("./model-table.js");
const { secondaryOf, summariseSecondary } = require("./arm-secondary.js");
const { readRegisteredGuardSubjects } = require("./guard-fires.js");
const { readAuthStatus } = require("./launch-auth.js");
const { requiredGroup } = require("./regex-group.mts");
const {
	CALL_TIMEOUT_MS,
	readJobStates,
	sandboxEnv,
	start,
} = require("./arm-claude.js");

const SCRIPTS = path.join(__dirname, "..");
const armTasksCli = (/** @type {NodeJS.ProcessEnv} */ env) =>
	env.WFC_ARM_TASKS_CLI || path.join(SCRIPTS, "arm-tasks.js");
const admissionCli = (/** @type {NodeJS.ProcessEnv} */ env) =>
	env.WFC_ADMISSION_CLI || path.join(SCRIPTS, "admission.js");
const SCORER = path.join(SCRIPTS, "score-session-breaches.js");
const ARM_SPEC = /^([^=]+)=([^@]+)@(.+)$/;
const RERUN = "run again to start the pairs left";
const RERUN_LEFT = `clear the failure above and ${RERUN}`;
// guess, workflow-core#2045
const DEFAULT_DROP = 0.3;
const PAIR_SIZE = 2;
// guess, workflow-core#2046
const DEFAULT_MAX_RUNNING = 4;
// measured longest pilot run 29.7 min, x3, workflow-core#2046
const DEFAULT_CEILING_MIN = 90;
// measured F11 p75 40 min, workflow-core#2046
const MIN_CEILING_MIN = 40;
// guess, workflow-core#2046
const DEFAULT_PACE_MIN = 20;
const MS_PER_MIN = 60_000;
// guess, workflow-core#8506
const QUIET_MS = 10 * MS_PER_MIN;
// guess, workflow-core#2046
const DEFAULT_POLL_SEC = 60;
// guess, workflow-core#3495
const PAIR_ALLOWANCE_MIN = 10;
// guess, workflow-core#3495
const STOP_TRIES = 3;
// guess, workflow-core#2045
const READ_TIMEOUT_MS = 900_000;

const PLAN_USAGE = `Usage: node ${scriptPath("run-arm-test.js")} plan --root <dir> --tasks <ids> --runs <n> --arm A=<rev>@<dir> --arm B=<rev>@<dir> --model <alias> --effort <level> [--seed <n>] [--audit <dir> [--agreed <sessions>@<ruling id>]]`;
const LAUNCH_USAGE = `Usage: node ${scriptPath("run-arm-test.js")} launch <pair>… --root <dir> --issues <dir> --node-modules <dir>`;
const RUN_USAGE = `Usage: node ${scriptPath("run-arm-test.js")} run --root <dir> --issues <dir> --node-modules <dir> [--ceiling-min <n>] [--pace-min <n>] [--max-running <n>] [--poll-sec <n>] [--limit-min <n>]`;
const REPORT_USAGE = `Usage: node ${scriptPath("run-arm-test.js")} report --root <dir> --baseline <arm> [--json] [--drop <fraction>] [--every-version] [--periods <pair>,…] [--ceiling-min <n>]`;
const PARTS_USAGE = `Usage: node ${scriptPath("run-arm-test.js")} parts --root <dir>… --parts <file> --kept <arm> [--json]`;
/** @type {import("./cli-args").CliSpec} */
const CLI = {
	usage: [PLAN_USAGE, LAUNCH_USAGE, RUN_USAGE, REPORT_USAGE, PARTS_USAGE].join(
		"\n",
	),
	commands: {
		plan: {
			usage: PLAN_USAGE,
			flags: {
				"--root": "value",
				"--tasks": "value",
				"--runs": "value",
				"--arm": "list",
				"--seed": "value",
				"--model": "value",
				"--effort": "value",
				"--audit": "value",
				"--agreed": "value",
			},
		},
		launch: {
			usage: LAUNCH_USAGE,
			min: 1,
			max: Number.POSITIVE_INFINITY,
			flags: {
				"--root": "value",
				"--issues": "value",
				"--node-modules": "value",
			},
		},
		run: {
			usage: RUN_USAGE,
			flags: {
				"--root": "value",
				"--issues": "value",
				"--node-modules": "value",
				"--ceiling-min": "value",
				"--pace-min": "value",
				"--max-running": "value",
				"--poll-sec": "value",
				"--limit-min": "value",
			},
		},
		report: {
			usage: REPORT_USAGE,
			flags: {
				"--root": "value",
				"--baseline": "value",
				"--json": "boolean",
				"--drop": "value",
				"--every-version": "boolean",
				"--periods": "value",
				"--ceiling-min": "value",
			},
		},
		parts: {
			usage: PARTS_USAGE,
			flags: {
				"--root": "list",
				"--parts": "value",
				"--kept": "value",
				"--json": "boolean",
			},
		},
	},
};

/**
 * @typedef {{ arm: string, rev: string, configDir: string }} Arm
 * @typedef {Arm & { id: string, pair: number, task: string, run: number, sandbox: string }} Run
 * @typedef {{ path: string, version: string }} Cli
 * @typedef {{ seed: number, cli: Cli, model: string, effort: string, audit?: import("./removal-audit.mts").Audit, runs: Run[] }} Plan
 * @typedef {Pick<Plan, "model" | "effort" | "audit">} LaunchOptions
 * @typedef {Omit<Plan, "cli"> & { cli?: Cli }} StoredPlan
 * @typedef {Run & { repo: string, job: string, launchedAt: string, hung?: string, limited?: string, released?: string }} LaunchRecord
 * @typedef {{ repo: string, prompt: string }} Launchable
 * @typedef {{ sessionId: string, state: string, kind: string }} Job
 * @typedef {Map<string, Job>} JobStates
 * @typedef {{ score: number, versions: string[], assistantMessages: number, stop: Record<string, number>, deny: Record<string, number>, families: { concision: number, environment: number } } | { error: string }} Score
 */

/** @param {number} seed */
function seeded(seed) {
	let s = seed >>> 0;
	return () => {
		s = (s + 0x6d_2b_79_f5) >>> 0;
		let t = s;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}

/**
 * @param {{ tasks: string[], runs: number, arms: Arm[], seed: number, root: string }} opts
 * @returns {Pick<Plan, "seed" | "runs">}
 */
function buildPlan({ tasks, runs, arms, seed, root }) {
	const rand = seeded(seed);
	const cells = tasks.flatMap((task) =>
		Array.from({ length: runs }, (_, i) => ({ task, run: i + 1 })),
	);
	for (let i = cells.length - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		const a = cells[i];
		const b = cells[j];
		if (!a || !b) throw new Error(`shuffle index out of range: ${i}, ${j}`);
		cells[i] = b;
		cells[j] = a;
	}
	/** @type {Run[]} */
	const out = [];
	for (const [pair, { task, run }] of cells.entries()) {
		const order = rand() < 0.5 ? arms : [...arms].reverse();
		for (const { arm, rev, configDir } of order) {
			const id = `p${pair + 1}-${task}-r${run}-${arm}`;
			out.push({
				id,
				pair: pair + 1,
				task,
				run,
				arm,
				rev,
				configDir,
				sandbox: path.join(root, "sandboxes", id),
			});
		}
	}
	return { seed, runs: out };
}

/** @param {string} spec @returns {Arm | null} */
function parseArm(spec) {
	const m = ARM_SPEC.exec(spec);
	if (!m) return null;
	return {
		arm: requiredGroup(m, 1, ARM_SPEC),
		rev: requiredGroup(m, 2, ARM_SPEC),
		configDir: path.resolve(requiredGroup(m, 3, ARM_SPEC)),
	};
}

/** @param {string[]} specs @returns {Arm[] | null} */
function parseArms(specs) {
	const arms = specs.map(parseArm).filter((arm) => arm !== null);
	return arms.length === PAIR_SIZE && specs.length === PAIR_SIZE ? arms : null;
}

/** @param {Cli | undefined} cli @returns {{ cli: Cli } | { gone: string }} */
function liveCli(cli) {
	if (!cli)
		return {
			gone: "plan.json records no CLI to start pairs on; plan again under a new --root",
		};
	return fs.existsSync(cli.path)
		? { cli }
		: {
				gone: `the plan's CLI ${cli.version}, ${cli.path}, is gone, so no pair starts on it; restore that version, or plan again under a new --root`,
			};
}

/** @param {unknown} value @returns {value is Run} */
function isRun(value) {
	const run = asObject(value);
	return (
		run !== null &&
		["arm", "rev", "configDir", "id", "task", "sandbox"].every(
			(k) => typeof run[k] === "string",
		) &&
		typeof run.pair === "number" &&
		typeof run.run === "number"
	);
}

/** @param {unknown} value @returns {value is StoredPlan} */
function isPlan(value) {
	const fields = asObject(value);
	const cli = asObject(fields?.cli);
	const audit = asObject(fields?.audit);
	return (
		typeof fields?.seed === "number" &&
		(fields.cli === undefined ||
			(typeof cli?.path === "string" && typeof cli.version === "string")) &&
		typeof fields.model === "string" &&
		typeof fields.effort === "string" &&
		(fields.audit === undefined ||
			(typeof audit?.dir === "string" && typeof audit.stop === "number")) &&
		Array.isArray(fields.runs) &&
		fields.runs.every(isRun)
	);
}

/** @param {unknown} value @returns {value is LaunchRecord} */
function isLaunchRecord(value) {
	const rec = asObject(value);
	return (
		rec !== null &&
		isRun(value) &&
		typeof rec.repo === "string" &&
		typeof rec.job === "string" &&
		typeof rec.launchedAt === "string" &&
		isOptionalString(rec.hung) &&
		isOptionalString(rec.limited) &&
		isOptionalString(rec.released)
	);
}

/** @param {unknown} value @returns {value is Score} */
function isScore(value) {
	const score = asObject(value);
	if (typeof score?.error === "string") return true;
	const families = asObject(score?.families);
	return (
		typeof score?.score === "number" &&
		isStrings(score.versions) &&
		typeof score.assistantMessages === "number" &&
		asObject(score.stop) !== null &&
		asObject(score.deny) !== null &&
		typeof families?.concision === "number" &&
		typeof families.environment === "number"
	);
}

/**
 * @param {string} root
 * @returns {StoredPlan}
 */
function readPlan(root) {
	const file = path.join(root, "plan.json");
	/** @type {unknown} */
	const stored = JSON.parse(fs.readFileSync(file, "utf8"));
	if (!isPlan(stored)) throw new Error(`${file} holds no plan`);
	return stored;
}

/**
 * @param {string} root
 * @returns {LaunchRecord[]}
 */
const readLaunched = (root) =>
	launchedFiles(root).map((f) => {
		/** @type {unknown} */
		const rec = JSON.parse(fs.readFileSync(f, "utf8"));
		if (!isLaunchRecord(rec)) throw new Error(`${f} holds no launch record`);
		return rec;
	});

/** @param {string} root */
function launchedFiles(root) {
	const dir = path.join(root, "launched");
	if (!fs.existsSync(dir)) return [];
	return fs
		.readdirSync(dir)
		.filter((f) => f.endsWith(".json"))
		.map((f) => path.join(dir, f));
}

/** @param {string} configDir @param {string} dir */
function trust(configDir, dir) {
	const file = configJsonFrom(configDir);
	const state = asObject(JSON.parse(fs.readFileSync(file, "utf8")));
	if (!state) throw new Error(`${file} is not a JSON object`);
	const projects = asObject(state.projects) ?? {};
	projects[dir] = { ...asObject(projects[dir]), hasTrustDialogAccepted: true };
	writeFileAtomic(file, JSON.stringify({ ...state, projects }, null, 2));
}

/** @param {{ hung?: unknown, limited?: unknown, released?: string }} rec */
const stoppedAs = (rec) =>
	rec.released ??
	/** @type {const} */ (["hung", "limited"]).find((k) => rec[k]);

/** @param {LaunchRecord} rec @param {string} [sessionId] */
const transcriptOf = (rec, sessionId) =>
	path.join(
		rec.configDir,
		"projects",
		projectSlug(rec.repo),
		`${sessionId ?? rec.job}.jsonl`,
	);

/** @param {LaunchRecord} rec @param {Map<string, JobStates | null>} states */
function ended(rec, states) {
	if (stoppedAs(rec)) return true;
	const job = states.get(rec.configDir)?.get(rec.job);
	if (job === undefined) return false;
	return isTerminalAgent(job) || job.state === "blocked";
}

/**
 * @param {import("./cli-args").Parsed["flags"]} flags
 * @param {string} name
 * @param {{ fallback: number, unitMs: number, min: number }} spec
 */
function durationFlag(flags, name, { fallback, unitMs, min }) {
	const n = Number(flagValue(flags, name) ?? fallback);
	return Number.isFinite(n) && n >= min ? n * unitMs : null;
}

/**
 * @param {import("./cli-args").Parsed["flags"]} flags
 * @param {string} name
 * @param {{ fallback: number, min: number }} spec
 */
function countFlag(flags, name, { fallback, min }) {
	const n = Number(flagValue(flags, name) ?? fallback);
	return Number.isInteger(n) && n >= min ? n : null;
}

/** @param {import("./cli-args").Parsed["flags"]} flags */
function runOptions(flags) {
	const root = flagValue(flags, "--root");
	const issues = flagValue(flags, "--issues");
	const nodeModules = flagValue(flags, "--node-modules");
	const ceilingMs = durationFlag(flags, "--ceiling-min", {
		fallback: DEFAULT_CEILING_MIN,
		unitMs: MS_PER_MIN,
		min: MIN_CEILING_MIN,
	});
	const paceMs = durationFlag(flags, "--pace-min", {
		fallback: DEFAULT_PACE_MIN,
		unitMs: MS_PER_MIN,
		min: 0,
	});
	const pollMs = durationFlag(flags, "--poll-sec", {
		fallback: DEFAULT_POLL_SEC,
		unitMs: 1000,
		min: 0,
	});
	const maxRunning = countFlag(flags, "--max-running", {
		fallback: DEFAULT_MAX_RUNNING,
		min: PAIR_SIZE,
	});
	if (!root || !issues || !nodeModules)
		return "run needs --root, --issues and --node-modules";
	if (ceilingMs === null)
		return `--ceiling-min takes minutes, at least ${MIN_CEILING_MIN}, got ${flagValue(flags, "--ceiling-min")}`;
	if (paceMs === null || pollMs === null)
		return "--pace-min and --poll-sec take a number, at least 0";
	if (maxRunning === null || maxRunning % PAIR_SIZE !== 0)
		return `--max-running takes a whole number of pairs' sessions, at least one pair's ${PAIR_SIZE}`;
	return {
		root: path.resolve(root),
		build: {
			issues: path.resolve(issues),
			nodeModules: path.resolve(nodeModules),
		},
		ceilingMs,
		paceMs,
		maxRunning,
		pollMs,
	};
}

/**
 * @param {number} pairs
 * @param {{ ceilingMs: number, paceMs: number, pollMs: number }} o
 */
const derivedLimitMin = (pairs, { ceilingMs, paceMs, pollMs }) =>
	Math.ceil(
		(pairs * (Math.max(paceMs, ceilingMs + pollMs) + pollMs)) / MS_PER_MIN,
	) +
	pairs * PAIR_ALLOWANCE_MIN +
	QUIET_MS / MS_PER_MIN;

/** @param {string} file */
function readWallMs(file) {
	let first = Number.POSITIVE_INFINITY;
	let last = Number.NEGATIVE_INFINITY;
	for (const row of parseJsonl(fs.readFileSync(file, "utf8")).rows) {
		const at = Date.parse(String(row.timestamp));
		if (!Number.isFinite(at)) continue;
		first = Math.min(first, at);
		last = Math.max(last, at);
	}
	return last > first ? last - first : null;
}

/** @param {string[][]} versionsPerRun */
function modalVersion(versionsPerRun) {
	/** @type {Map<string, number>} */
	const counts = new Map();
	for (const vs of versionsPerRun)
		if (vs.length === 1 && vs[0])
			counts.set(vs[0], (counts.get(vs[0]) ?? 0) + 1);
	return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

const FAMILIES = /** @type {const} */ ([
	"moved",
	"kept",
	"mixed",
	"inventory",
	"jobDir",
	"unattributed",
]);

/**
 * @param {{ stop: Record<string, number>, deny: Record<string, number> }} score
 * @returns {Record<(typeof FAMILIES)[number], number>}
 */
function familiesOf({ stop, deny }) {
	const f = {
		moved: 0,
		kept: 0,
		mixed: 0,
		inventory: 0,
		jobDir: 0,
		unattributed: 0,
	};
	/** @param {string[]} guards @param {number} n */
	const add = (guards, n) => {
		if (guards.includes(INVENTORY)) f.inventory += n;
		else if (guards.includes(JOB_DIR)) f.jobDir += n;
		else if (guards.some((g) => MOVED.has(g))) f.moved += n;
		else if (guards.some((g) => MIXED.has(g))) f.mixed += n;
		else if (guards.includes(UNATTRIBUTED)) f.unattributed += n;
		else f.kept += n;
	};
	for (const [g, n] of Object.entries(stop)) add([g], n);
	for (const [k, n] of Object.entries(deny)) add(k.split(DENY_GUARD_JOIN), n);
	return f;
}

/**
 * @param {import("./arm-stats.js").Scored[]} scored
 * @param {string} baseline
 */
function compare(scored, baseline) {
	const other = scored.find((s) => s.arm !== baseline)?.arm;
	const of = (/** @type {string | undefined} */ arm) =>
		scored.filter((s) => s.arm === arm).map((s) => s.score);
	return {
		poisson: poissonArm(scored, baseline),
		mannWhitney: mannWhitney(of(baseline), of(other)),
	};
}

/** @param {string | undefined} value */
function parsePeriods(value) {
	if (value === undefined) return [1];
	const starts = value.split(",").map(Number);
	if (starts.some((n) => !Number.isInteger(n) || n < 2)) return null;
	return [1, ...[...new Set(starts)].sort((a, b) => a - b)];
}

/**
 * @param {ReturnType<typeof readRun>[]} rows
 * @param {(r: ReturnType<typeof readRun>) => boolean} p
 */
const countByArm = (rows, p) =>
	Object.fromEntries(
		[...new Set(rows.map((r) => r.arm))]
			.sort()
			.map((a) => [a, rows.filter((r) => r.arm === a && p(r)).length]),
	);

/**
 * @param {{ row: ReturnType<typeof readRun>, score: number, environment: number }[]} scored
 * @param {number[]} starts
 * @param {string} baseline
 */
function byPeriod(scored, starts, baseline) {
	const periodOf = (/** @type {number} */ pair) =>
		starts.filter((s) => s <= pair).length - 1;
	const arms = [...new Set(scored.map((s) => s.row.arm))].sort();
	const periods = starts.map((from, i) => {
		const inP = scored.filter((s) => periodOf(s.row.pair) === i);
		return {
			fromPair: from,
			toPair: (starts[i + 1] ?? Number.POSITIVE_INFINITY) - 1,
			byArm: Object.fromEntries(
				arms.map((a) => {
					const mine = inP.filter((s) => s.row.arm === a);
					return [
						a,
						{
							score: meanVar(mine.map((s) => s.score)),
							environmentDenies: mine.reduce((t, s) => t + s.environment, 0),
							blocked: mine.filter((s) => s.row.state === "blocked").length,
							hung: mine.filter((s) => s.row.state === "hung").length,
						},
					];
				}),
			),
			poisson: poissonArm(
				inP.map((s) => ({ task: s.row.task, arm: s.row.arm, score: s.score })),
				baseline,
			),
		};
	});
	const fits = periods.flatMap((p) =>
		"rateRatio" in p.poisson && p.poisson.logSe > 0 ? [p.poisson] : [],
	);
	return {
		periods,
		armByPeriod: {
			postHoc: true,
			...(fits.length === periods.length && fits.length > 1
				? heterogeneity(fits)
				: { error: "needs a rate ratio in every period, and two periods" }),
		},
	};
}

/**
 * @typedef {object} Ports
 * @property {NodeJS.ProcessEnv} env
 * @property {typeof import("./child-spawn.js").spawnRaw} claude
 * @property {(cli: string, args: string[], opts: { env: NodeJS.ProcessEnv, timeout: number, cwd?: string }) => { status: number | null, stdout: string, stderr: string }} node
 * @property {() => number} clock
 * @property {() => number} now
 * @property {(ms: number) => void} sleep
 * @property {(text: string) => void} out
 * @property {(text: string) => void} err
 * @property {() => string} hostRoot
 */

/**
 * @param {Ports} p
 * @param {string} msg
 */
function fail(p, msg) {
	p.err(`✗ ${msg}\n`);
	return 1;
}

/**
 * @param {Ports} p
 * @param {string} usage
 * @param {string} msg
 */
function refuseUsage(p, usage, msg) {
	return printExitTo(p, usageRefusal(usage, msg));
}

/** @param {Ports} p @returns {Cli | string} */
function resolveCli(p) {
	const name = claudeBin(p.env);
	const candidates = name.includes("/")
		? [name]
		: (p.env.PATH ?? "")
				.split(path.delimiter)
				.filter(Boolean)
				.map((dir) => path.join(dir, name));
	const found = candidates.find((c) => {
		try {
			fs.accessSync(c, fs.constants.X_OK);
			return true;
		} catch {
			return false;
		}
	});
	if (!found) return `no executable \`${name}\` on PATH`;
	const real = fs.realpathSync(found);
	const v = readClaudeVersionOrWhy(real, p.claude);
	if ("why" in v) return `${real} --version printed no version (${v.why})`;
	return { path: real, version: v.version };
}

/**
 * @param {Ports} p
 * @param {import("./cli-args").Parsed["flags"]} flags
 * @returns {LaunchOptions | string}
 */
function launchOptions(p, flags) {
	const model = flagValue(flags, "--model") ?? "";
	const effort = flagValue(flags, "--effort") ?? "";
	const dir = flagValue(flags, "--audit");
	const agreed = flagValue(flags, "--agreed");
	const { models } = loadRouting();
	if (!Object.hasOwn(models, model))
		return `--model takes one of ${Object.keys(models).join(", ")}, got ${model || "none"}`;
	if (!LEVELS.includes(effort))
		return `--effort takes one of ${LEVELS.join(", ")}, got ${effort || "none"}`;
	if (!dir)
		return agreed
			? "--agreed raises an audit's stop, so it needs --audit"
			: { model, effort };
	const stop = readAuditStop(agreed ?? null, p.hostRoot());
	if (typeof stop === "string") return stop;
	return { model, effort, audit: { dir: path.resolve(dir), stop } };
}

/**
 * @param {Ports} p
 * @param {import("./cli-args").Parsed} parsed
 */
function plan(p, { flags, lists }) {
	const root = flagValue(flags, "--root");
	const tasks = (flagValue(flags, "--tasks") ?? "").split(",").filter(Boolean);
	const runs = Number(flagValue(flags, "--runs"));
	const arms = parseArms(lists["--arm"] ?? []);
	const seed = Number(flagValue(flags, "--seed") ?? p.now() % 2 ** 31);
	if (!root || tasks.length === 0 || !Number.isInteger(runs) || runs < 1)
		return refuseUsage(
			p,
			PLAN_USAGE,
			"plan needs --root, --tasks and --runs, a whole number above 0",
		);
	if (arms === null)
		return refuseUsage(
			p,
			PLAN_USAGE,
			"--arm takes <name>=<rev>@<config dir>, exactly twice: one per arm",
		);
	const [one, two] = arms;
	if (one?.configDir === two?.configDir)
		return refuseUsage(
			p,
			PLAN_USAGE,
			`both arms use ${one?.configDir}, which loads one arm's plugin at a time, so the other would run its hooks; give each arm its own config dir`,
		);
	const on = launchOptions(p, flags);
	if (typeof on === "string") return refuseUsage(p, PLAN_USAGE, on);
	const size = tasks.length * runs * PAIR_SIZE;
	const over = on.audit && auditRefusal(on.audit, size);
	if (over) return fail(p, over);
	const file = path.join(path.resolve(root), "plan.json");
	if (fs.existsSync(file))
		return fail(
			p,
			`${file} exists; a plan is written once, so give a new --root`,
		);
	const cli = resolveCli(p);
	if (typeof cli === "string") return fail(p, cli);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const made = buildPlan({
		tasks,
		runs,
		arms,
		seed,
		root: path.resolve(root),
	});
	writeFileAtomic(
		file,
		`${JSON.stringify({ ...made, cli, ...on }, null, 2)}\n`,
	);
	p.out(`${made.runs.map((r) => r.id).join("\n")}\n`);
	return 0;
}

/**
 * @param {Ports} p
 * @param {Run} run
 * @param {{ issues: string, nodeModules: string }} opts
 * @returns {({ ok: true } & Launchable) | { ok: false, why: string }}
 */
function buildSandbox(p, run, { issues, nodeModules }) {
	if (!fs.existsSync(configJsonFrom(run.configDir)))
		return {
			ok: false,
			why: `${run.configDir} holds no .claude.json: ${buildSignInText(run.configDir)}`,
		};
	const built = p.node(
		armTasksCli(p.env),
		[
			"build",
			run.task,
			"--at",
			run.rev,
			"--to",
			run.sandbox,
			"--issues",
			issues,
			"--node-modules",
			nodeModules,
			"--config-dir",
			run.configDir,
		],
		{ env: p.env, timeout: READ_TIMEOUT_MS },
	);
	if (built.status !== 0)
		return {
			ok: false,
			why: `build failed, fix it and launch again: ${built.stderr.trim()}`,
		};
	/** @returns {{ ok: false, why: string }} */
	const noTask = () => {
		removeSandbox(run.sandbox);
		return {
			ok: false,
			why: `the builder printed no task record: ${built.stdout.slice(0, CHILD_ERROR_CHARS)}`,
		};
	};
	/** @type {unknown} */
	let parsed;
	try {
		parsed = JSON.parse(built.stdout);
	} catch {
		return noTask();
	}
	const task = asObject(parsed);
	const sandboxRepo = asObject(task?.sandbox)?.repo;
	if (typeof task?.prompt !== "string" || typeof sandboxRepo !== "string")
		return noTask();
	return {
		ok: true,
		repo: fs.realpathSync(sandboxRepo),
		prompt: task.prompt,
	};
}

/**
 * @param {Ports} p
 * @param {Run} run
 * @param {Launchable} task
 * @returns {({ ok: true } & Launchable) | { ok: false, why: string }}
 */
function openWorktree(p, run, { repo, prompt }) {
	const armEnv = sandboxEnv(run.sandbox, p.env);
	const refusal = guardCodeRefusal({
		sandbox: run.sandbox,
		repo,
		env: { ...p.env, ...armEnv },
	});
	if (refusal) return { ok: false, why: refusal };
	const local = path.join(repo, ".claude", "settings.local.json");
	writeFileAtomic(local, `${JSON.stringify({ env: armEnv }, null, 2)}\n`, {
		mkdir: true,
	});
	trust(run.configDir, repo);
	// workflow-core#4229
	const cut = p.node(
		path.join(repo, "scripts", "session-checkout.js"),
		["launch-dir", prompt],
		{ cwd: repo, env: { ...p.env, ...armEnv }, timeout: READ_TIMEOUT_MS },
	);
	const dir = cut.stdout.trim();
	if (cut.status !== 0 || !dir)
		return {
			ok: false,
			why: `the sandbox cut no worktree: ${cut.stderr.trim()}`,
		};
	return { ok: true, repo: dir, prompt };
}

/** @param {Ports} p @returns {{ slots: number, why?: string }} */
function readAdmissionSlots(p) {
	const r = p.node(admissionCli(p.env), ["--json"], {
		env: p.env,
		timeout: CALL_TIMEOUT_MS,
	});
	try {
		const reading = asObject(JSON.parse(r.stdout));
		if (!reading) throw new Error("admission printed no object");
		const slots = Number(reading.slots) || 0;
		return typeof reading.error === "string"
			? { slots, why: reading.error }
			: { slots };
	} catch {
		return {
			slots: 0,
			why: `admission printed no reading (exit ${r.status}): ${clipToSentence(r.stderr.trim())}`,
		};
	}
}

/**
 * @param {Ports} p
 * @param {LaunchRecord[]} recs
 * @param {string} bin
 * @returns {Map<string, JobStates | null>}
 */
function readStatesByConfigDir(p, recs, bin) {
	/** @type {Map<string, JobStates | null>} */
	const states = new Map();
	for (const r of recs)
		if (!states.has(r.configDir))
			states.set(r.configDir, readJobStates(p, r.configDir, bin));
	return states;
}

/**
 * @param {Ports} p
 * @param {string} root
 * @param {{ size: number, bin: string, maxRunning?: number }} pair
 */
function heldBack(p, root, { size, bin, maxRunning = DEFAULT_MAX_RUNNING }) {
	const launched = readLaunched(root);
	const states = readStatesByConfigDir(p, launched, bin);
	const running = launched.filter((r) => !ended(r, states)).length;
	if (running + size > maxRunning)
		return `${running} session(s) still running, the cap is ${maxRunning}; launch again when a pair ends`;
	const { slots, why } = readAdmissionSlots(p);
	if (slots < size)
		return `admission has ${slots} slot(s), a pair needs ${size}; launch again when admission frees${why ? ` (${why})` : ""}`;
	return null;
}

/**
 * @param {Ports} p
 * @param {Run[]} members
 * @param {{ opts: { issues: string, nodeModules: string }, audit: LaunchOptions["audit"] }} into
 * @returns {{ run: Run, ready: Launchable }[] | null}
 */
function preparePair(p, members, { opts, audit }) {
	const prepared = [];
	/** @type {Run[]} */
	const built = [];
	/** @param {string} why */
	const abandon = (why) => {
		for (const run of built) removeSandbox(run.sandbox);
		p.err(`✗ ${why}\n`);
		return null;
	};
	for (const run of members) {
		const task = buildSandbox(p, run, opts);
		if (!task.ok) return abandon(`${run.id}: ${task.why}`);
		built.push(run);
		const ready = openWorktree(p, run, task);
		if (!ready.ok) return abandon(`${run.id}: ${ready.why}`);
		prepared.push({ run, ready });
	}
	const over = audit && auditRefusal(audit, members.length);
	return over ? abandon(over) : prepared;
}

/**
 * @param {Ports} p
 * @param {Run[]} members
 * @param {{ root: string, opts: { issues: string, nodeModules: string }, bin: string, on: LaunchOptions }} into
 */
function launchPair(p, members, { root, opts, bin, on }) {
	const { audit, ...level } = on;
	const prepared = preparePair(p, members, { opts, audit });
	if (prepared === null) return false;
	let ok = true;
	for (const { run, ready } of prepared) {
		const s = start(p, run, ready, { bin, ...level });
		if (!s.ok) {
			if (!s.asked) removeSandbox(run.sandbox);
			p.err(`✗ ${run.id}: ${s.why}\n`);
			ok = false;
			continue;
		}
		writeFileAtomic(
			path.join(root, "launched", `${run.id}.json`),
			`${JSON.stringify(s.record, null, 2)}\n`,
		);
		if (audit)
			recordLaunch(audit.dir, {
				id: run.id,
				root,
				at: s.record.launchedAt,
			});
		p.out(`${run.id}: job ${s.record.job}\n`);
	}
	return ok;
}

/**
 * @param {Ports} p
 * @param {import("./cli-args").Parsed} parsed
 */
function launch(p, { flags, positionals }) {
	const root = flagValue(flags, "--root");
	const issues = flagValue(flags, "--issues");
	const nodeModules = flagValue(flags, "--node-modules");
	if (!root || !issues || !nodeModules)
		return refuseUsage(
			p,
			LAUNCH_USAGE,
			"launch needs --root, --issues and --node-modules",
		);
	const at = path.resolve(root);
	const { cli, runs, ...on } = readPlan(at);
	const pairs = positionals.map(Number);
	const last = Math.max(...runs.map((r) => r.pair));
	if (runs.filter((r) => pairs.includes(r.pair)).length !== pairs.length * 2)
		return refuseUsage(
			p,
			LAUNCH_USAGE,
			`no such pair among ${positionals.join(", ")}: pairs run 1 to ${last}`,
		);
	const dir = path.join(at, "launched");
	fs.mkdirSync(dir, { recursive: true });
	const opts = {
		issues: path.resolve(issues),
		nodeModules: path.resolve(nodeModules),
	};
	let failed = 0;
	for (const pair of pairs) {
		const live = liveCli(cli);
		if ("gone" in live) return fail(p, `pair ${pair} and after: ${live.gone}`);
		const members = runs.filter((r) => r.pair === pair);
		const done = members.filter((r) =>
			fs.existsSync(path.join(dir, `${r.id}.json`)),
		);
		if (done.length > 0) {
			p.err(
				`✗ pair ${pair}: ${done.map((r) => r.id).join(", ")} already launched; drop the pair from the list\n`,
			);
			failed++;
			continue;
		}
		const held = heldBack(p, at, {
			size: members.length,
			bin: live.cli.path,
		});
		if (held) {
			p.err(`✗ pair ${pair} and after: ${held}\n`);
			return 1;
		}
		if (!launchPair(p, members, { root: at, opts, bin: live.cli.path, on }))
			failed++;
	}
	return failed === 0 ? 0 : 1;
}

/**
 * @param {Ports} p
 * @param {LaunchRecord} rec
 * @param {{ root: string, bin: string, mark: { hung: string } | { limited: string } | { released: string } }} how
 */
function stopAndMark(p, rec, { root, bin, mark }) {
	const r = stopOn(rec.configDir, rec.job, bin, {
		env: p.env,
		spawn: p.claude,
	});
	if (!r.ok && !r.noJob) return r.why;
	writeFileAtomic(
		path.join(root, "launched", `${rec.id}.json`),
		`${JSON.stringify({ ...rec, ...mark }, null, 2)}\n`,
	);
	return null;
}

/**
 * @param {Ports} p
 * @param {LaunchRecord} rec
 * @param {JobStates} jobs
 * @param {{ root: string, bin: string }} at
 */
function releaseQuiet(p, rec, jobs, at) {
	const job = jobs.get(rec.job);
	if (!job?.state) return;
	const wrote = fs.statSync(transcriptOf(rec, job.sessionId), {
		throwIfNoEntry: false,
	});
	const quietSince = wrote?.mtimeMs ?? Date.parse(rec.launchedAt);
	if (p.now() - quietSince < QUIET_MS) return;
	const why = stopAndMark(p, rec, { ...at, mark: { released: job.state } });
	if (why !== null)
		p.err(
			`✗ ${rec.id}: ended but \`claude stop ${rec.job}\` failed (${why}), so it still holds a slot; tried again next pass\n`,
		);
}

/**
 * @param {Ports} p
 * @param {string} root
 * @param {number} ceilingMs
 * @param {string} bin
 */
function reapRuns(p, root, ceilingMs, bin) {
	const recs = readLaunched(root);
	const states = readStatesByConfigDir(p, recs, bin);
	for (const rec of recs) {
		const jobs = states.get(rec.configDir);
		if (stoppedAs(rec) || !jobs?.has(rec.job)) continue;
		if (ended(rec, states)) {
			releaseQuiet(p, rec, jobs, { root, bin });
			continue;
		}
		if (p.now() - Date.parse(rec.launchedAt) <= ceilingMs) continue;
		const why = stopAndMark(p, rec, {
			root,
			bin,
			mark: { hung: new Date(p.now()).toISOString() },
		});
		if (why !== null) {
			p.err(
				`✗ ${rec.id}: past the ceiling but \`claude stop ${rec.job}\` failed (${why}); tried again next pass\n`,
			);
			continue;
		}
		p.out(`${rec.id}: still going past the ceiling, stopped as hung\n`);
	}
}

/**
 * @param {Ports} p
 * @param {import("./cli-args").Parsed["flags"]} flags
 * @param {{ runs: Run[] }} plan
 * @param {Exclude<ReturnType<typeof runOptions>, string>} o
 */
function runLimitMs(p, flags, { runs }, o) {
	const pairs = new Set(runs.map((r) => r.pair)).size;
	const ms = durationFlag(flags, "--limit-min", {
		fallback: derivedLimitMin(pairs, o),
		unitMs: MS_PER_MIN,
		min: 0,
	});
	if (ms === null)
		return `--limit-min takes minutes, at least 0, got ${flagValue(flags, "--limit-min")}`;
	p.out(
		`stops every run still going after ${Math.round(ms / MS_PER_MIN)} minutes\n`,
	);
	return ms;
}

/**
 * @param {Ports} p
 * @param {string} root
 * @param {string} bin
 * @param {{ limitMs: number, pollMs: number, failed: number, runs: Run[] }} o
 */
function stopAtLimit(p, root, bin, { limitMs, pollMs, failed, runs }) {
	const recs = readLaunched(root);
	const states = readStatesByConfigDir(p, recs, bin);
	const allEnded = recs.every((rec) => ended(rec, states));
	const allStarted = recs.length === runs.length;
	let left = recs.filter((rec) => !stoppedAs(rec));
	for (let tries = 0; tries < STOP_TRIES && left.length > 0; tries++) {
		if (tries > 0) p.sleep(pollMs);
		left = left.filter((rec) => {
			const state = states.get(rec.configDir)?.get(rec.job)?.state;
			const why = stopAndMark(p, rec, {
				root,
				bin,
				mark:
					state && ended(rec, states)
						? { released: state }
						: { limited: new Date(p.now()).toISOString() },
			});
			if (why === null) {
				p.out(`${rec.id}: stopped at the run's limit\n`);
				return false;
			}
			p.err(`✗ ${rec.id}: \`claude stop ${rec.job}\` failed (${why})\n`);
			return true;
		});
	}
	if (left.length === 0 && allEnded && allStarted) return reportEnd(p, failed);
	const minutes = Math.round(limitMs / MS_PER_MIN);
	const next = failed === 0 ? RERUN : RERUN_LEFT;
	const stopped =
		left.length === 0
			? `stopped every run still going; ${allStarted ? "every pair had started" : next}`
			: `stopped all but ${left.map((r) => `${r.id} (job ${r.job} in ${r.configDir})`).join(", ")}, still running after ${STOP_TRIES} tries: stop each by hand`;
	p.err(`✗ the run's limit of ${minutes} minutes passed; ${stopped}\n`);
	return failed || 1;
}

/**
 * @param {Ports} p
 * @param {Cli | undefined} cli
 * @param {string} root
 * @returns {{ cli: Cli } | { exit: number }}
 */
function failGoneCli(p, cli, root) {
	const live = liveCli(cli);
	if ("cli" in live) return live;
	nameStillGoing(p, root);
	return { exit: fail(p, live.gone) };
}

/** @param {Ports} p @param {string} root */
function nameStillGoing(p, root) {
	for (const file of launchedFiles(root)) {
		/** @type {Record<string, unknown>} */
		const rec =
			asObject(
				orFallback(
					/** @returns {unknown} */ () =>
						JSON.parse(fs.readFileSync(file, "utf8")),
					undefined,
				),
			) ?? {};
		const { id, configDir, job } = rec;
		if (
			typeof id !== "string" ||
			!id ||
			typeof configDir !== "string" ||
			!configDir ||
			typeof job !== "string" ||
			!job
		) {
			p.err(
				`✗ ${file} does not name its run, which may still be going: find its job in its arm's \`claude agents\` and \`claude stop\` it\n`,
			);
			continue;
		}
		if (!stoppedAs(rec))
			p.err(
				`✗ ${id} may still be going: CLAUDE_CONFIG_DIR=${configDir} claude stop ${job}\n`,
			);
	}
}

/** @param {Ports} p @param {number} failed */
function reportEnd(p, failed) {
	if (failed === 0) {
		p.out("every pair started and every run ended\n");
		return 0;
	}
	p.err(`✗ every run started has ended; ${RERUN_LEFT}\n`);
	return failed;
}

/** @param {string} root @returns {"done" | "wait"} */
function allStopped(root) {
	return readLaunched(root).every(stoppedAs) ? "done" : "wait";
}

/**
 * @param {Ports} p
 * @param {string} bin
 * @param {Exclude<ReturnType<typeof runOptions>, string>} o
 */
function drainPass(p, bin, o) {
	reapRuns(p, o.root, o.ceilingMs, bin);
	return allStopped(o.root);
}

/**
 * @param {Ports} p
 * @param {Plan} plan
 * @param {Exclude<ReturnType<typeof runOptions>, string>} o
 * @returns {"done" | "launched" | "wait" | { held: string } | number}
 */
function runPass(p, { cli, runs, ...on }, o) {
	reapRuns(p, o.root, o.ceilingMs, cli.path);
	const launched = readLaunched(o.root);
	const started = new Set(launched.map((r) => r.id));
	const pending = runs.filter((r) => !started.has(r.id));
	if (pending.length === 0) return allStopped(o.root);
	const next = Math.min(...pending.map((r) => r.pair));
	const members = runs.filter((r) => r.pair === next);
	if (members.some((r) => started.has(r.id)))
		return fail(
			p,
			`pair ${next} is half-launched; once its running member has ended, remove its record from ${path.join(o.root, "launched")} and run again`,
		);
	const last = Math.max(0, ...launched.map((r) => Date.parse(r.launchedAt)));
	if (p.now() - last < o.paceMs) return "wait";
	const held = heldBack(p, o.root, {
		size: members.length,
		bin: cli.path,
		maxRunning: o.maxRunning,
	});
	if (held) return { held: `pair ${next} held: ${held}` };
	return launchPair(p, members, {
		root: o.root,
		opts: o.build,
		bin: cli.path,
		on,
	})
		? "launched"
		: 1;
}

/** @param {Ports} p @param {import("./cli-args").Parsed["flags"]} flags */
function runSetup(p, flags) {
	const o = runOptions(flags);
	if (typeof o === "string") return o;
	forgetSession(p.env);
	const planned = readPlan(o.root);
	fs.mkdirSync(path.join(o.root, "launched"), { recursive: true });
	const limitMs = runLimitMs(p, flags, planned, o);
	if (typeof limitMs === "string") return limitMs;
	return { o, planned, limitMs };
}

/**
 * @param {Ports} p
 * @param {ReturnType<typeof runPass>} step
 * @param {string} lastHeld
 */
function logHeld(p, step, lastHeld) {
	const held = typeof step === "object" ? step.held : "";
	if (held && held !== lastHeld) p.out(`${held}\n`);
	return held;
}

/** @param {Ports} p @param {import("./cli-args").Parsed} parsed */
function runAll(p, parsed) {
	const setup = runSetup(p, parsed.flags);
	if (typeof setup === "string") return refuseUsage(p, RUN_USAGE, setup);
	try {
		return runLoop(p, setup);
	} catch (e) {
		p.err(`✗ run threw: ${e instanceof Error ? e.stack : e}\n`);
		try {
			nameStillGoing(p, setup.o.root);
		} catch (listing) {
			p.err(
				`✗ cannot list ${path.join(setup.o.root, "launched")} (${listing instanceof Error ? listing.message : listing}), so any run started may still be going: check each arm's \`claude agents\`\n`,
			);
		}
		return 1;
	}
}

/**
 * @param {Ports} p
 * @param {Exclude<ReturnType<typeof runSetup>, string>} setup
 */
function runLoop(p, { o, planned, limitMs }) {
	const startedAt = p.clock();
	let lastHeld = "";
	let failed = 0;
	while (true) {
		const live = failGoneCli(p, planned.cli, o.root);
		if ("exit" in live) return live.exit;
		const { cli } = live;
		if (p.clock() - startedAt >= limitMs)
			return stopAtLimit(p, o.root, cli.path, {
				...o,
				limitMs,
				failed,
				runs: planned.runs,
			});
		const step =
			failed === 0
				? runPass(p, { ...planned, cli }, o)
				: drainPass(p, cli.path, o);
		if (typeof step === "number") {
			failed = step;
			p.err(
				"✗ starts no more pairs; waits for every run started to end, stopping any past the ceiling or the run's limit\n",
			);
			continue;
		}
		if (step === "done") return reportEnd(p, failed);
		lastHeld = logHeld(p, step, lastHeld);
		if (step !== "launched") p.sleep(o.pollMs);
	}
}

/** @param {Ports} p */
function liveSeatSignedIn(p) {
	const read = readAuthStatus({
		bin: claudeBin(p.env),
		env: p.env,
		spawn: p.claude,
	});
	return "why" in read ? null : read.status.loggedIn;
}

/**
 * @param {Ports} p
 * @param {string} cmd
 * @param {string[]} args
 * @returns {{ status: number | null, json: unknown, err?: string }}
 */
function runJson(p, cmd, args) {
	const r = p.node(cmd, args, { env: p.env, timeout: READ_TIMEOUT_MS });
	const refused = { status: r.status, json: null, err: r.stderr.trim() };
	if (r.status === 2) return refused;
	try {
		/** @type {unknown} */
		const json = JSON.parse(r.stdout);
		return { status: r.status, json };
	} catch {
		return refused;
	}
}

/**
 * @param {Ports} p
 * @param {LaunchRecord} rec
 * @param {Map<string, JobStates | null>} states
 * @param {import("./guard-fires").Subject[]} subjects
 */
function readRun(p, rec, states, subjects) {
	const job = states.get(rec.configDir)?.get(rec.job);
	const transcript = transcriptOf(rec, job?.sessionId);
	/** @type {{ id: string, sandbox: string, transcript: string, pair: number, task: string, arm: string, job: string, state: string, ended: boolean, transcriptInArmDir: boolean, jobDirInArmDir: boolean, score: Score | null, accept: boolean | { error: string } | null, spendUsd: number | null, tokens: number | null, wallMs: number | null, secondary: ReturnType<typeof secondaryOf> | null }} */
	const row = {
		id: rec.id,
		sandbox: rec.sandbox,
		transcript,
		pair: rec.pair,
		task: rec.task,
		arm: rec.arm,
		job: rec.job,
		state: stoppedAs(rec) ?? job?.state ?? "unknown",
		ended: ended(rec, states),
		transcriptInArmDir: fs.existsSync(transcript),
		jobDirInArmDir: fs.existsSync(jobDirPath(rec.configDir, rec.job)),
		score: null,
		accept: null,
		spendUsd: null,
		tokens: null,
		wallMs: null,
		secondary: null,
	};
	if (!row.ended || rec.limited || !row.transcriptInArmDir) return row;
	row.spendUsd = sessionSpendUsd(transcript);
	row.tokens = sessionTokens(transcript);
	row.wallMs = readWallMs(transcript);
	row.secondary = secondaryOf(fs.readFileSync(transcript, "utf8"), subjects);
	const s = runJson(p, SCORER, ["--file", transcript, "--json"]);
	const first = Array.isArray(s.json) ? s.json[0] : undefined;
	row.score = isScore(first) ? first : { error: s.err || `exit ${s.status}` };
	const a = runJson(p, armTasksCli(p.env), [
		"accept",
		rec.task,
		"--sandbox",
		rec.sandbox,
		"--checkout",
		rec.repo,
		"--json",
	]);
	const pass = asObject(a.json)?.pass;
	row.accept =
		typeof pass === "boolean" ? pass : { error: a.err || `exit ${a.status}` };
	return row;
}

/**
 * @param {Ports} p
 * @param {import("./cli-args").Parsed} parsed
 */
function report(p, { flags }) {
	const root = flagValue(flags, "--root");
	const baseline = flagValue(flags, "--baseline");
	const drop = Number(flagValue(flags, "--drop") ?? DEFAULT_DROP);
	const periodsFlag = flagValue(flags, "--periods");
	const periods = parsePeriods(periodsFlag);
	const ceilingMs = durationFlag(flags, "--ceiling-min", {
		fallback: DEFAULT_CEILING_MIN,
		unitMs: MS_PER_MIN,
		min: MIN_CEILING_MIN,
	});
	if (!root || !baseline || !(drop > 0 && drop < 1))
		return refuseUsage(
			p,
			REPORT_USAGE,
			"report needs --root and --baseline, and --drop takes a fraction between 0 and 1",
		);
	if (!periods)
		return refuseUsage(
			p,
			REPORT_USAGE,
			`--periods takes whole pair numbers above 1, got ${periodsFlag}`,
		);
	if (ceilingMs === null)
		return refuseUsage(
			p,
			REPORT_USAGE,
			`--ceiling-min takes minutes, at least ${MIN_CEILING_MIN}, got ${flagValue(flags, "--ceiling-min")}`,
		);
	const recs = readLaunched(path.resolve(root));
	const states = readStatesByConfigDir(p, recs, claudeBin(p.env));
	const subjects = readRegisteredGuardSubjects(p.hostRoot());
	const rows = recs.map((r) => readRun(p, r, states, subjects));
	/** @type {{ row: (typeof rows)[number], score: number, versions: string[], messages: number, families: ReturnType<typeof familiesOf>, concision: number, environment: number }[]} */
	const withScore = [];
	for (const row of rows)
		if (row.score && "score" in row.score)
			withScore.push({
				row,
				score: row.score.score,
				versions: row.score.versions,
				messages: row.score.assistantMessages,
				families: familiesOf(row.score),
				concision: row.score.families.concision,
				environment: row.score.families.environment,
			});
	const version = modalVersion(withScore.map((s) => s.versions));
	const isModal = (/** @type {(typeof withScore)[number]} */ s) =>
		s.versions.length === 1 && s.versions[0] === version;
	const onVersion = withScore.filter(
		(s) => flags["--every-version"] === true || isModal(s),
	);
	const offVersion = withScore
		.filter((s) => !isModal(s))
		.map((s) => ({ id: s.row.id, versions: s.versions }));
	const scored = onVersion.map((s) => ({
		task: s.row.task,
		arm: s.row.arm,
		score: s.score,
	}));
	const perArm = (
		/** @type {string} */ a,
		/** @type {(s: (typeof onVersion)[number]) => number | null} */ pick,
	) =>
		meanVar(
			onVersion
				.filter((s) => s.row.arm === a)
				.map(pick)
				.filter((v) => v !== null),
		);
	const arms = [...new Set(scored.map((s) => s.arm))].sort();
	const byArm = Object.fromEntries(
		arms.map((a) => [
			a,
			meanVar(scored.filter((s) => s.arm === a).map((s) => s.score)),
		]),
	);
	const blockedByArm = countByArm(rows, (r) => r.state === "blocked");
	const hungByArm = countByArm(rows, (r) => r.state === "hung");
	const within = withinTask(scored);
	const m0 = byArm[baseline]?.mean ?? 0;
	/** @param {(s: (typeof onVersion)[number]) => number | null} pick */
	const compareGeo = (pick) => {
		const kept = onVersion.flatMap((s) => {
			const v = pick(s);
			return v !== null && v > 0 ? [{ s, v }] : [];
		});
		return {
			...geoComparison(
				kept.map(({ s, v }) => ({
					task: s.row.task,
					arm: s.row.arm,
					score: v,
				})),
				baseline,
			),
			leftOut: onVersion
				.filter((s) => !kept.some((k) => k.s === s))
				.map((s) => ({ id: s.row.id, value: pick(s) })),
		};
	};
	const judged = onVersion.filter((s) => typeof s.row.accept === "boolean");
	const summary = {
		launched: rows.length,
		ended: rows.filter((r) => r.ended).length,
		scored: scored.length,
		version,
		offVersion,
		harness: {
			liveSeatSignedIn: liveSeatSignedIn(p),
			transcriptsInArmDir: rows.every((r) => r.transcriptInArmDir),
			jobDirsInArmDir: rows.every((r) => r.jobDirInArmDir),
			oneVersion: offVersion.length === 0,
		},
		byArm,
		blockedByArm,
		hungByArm,
		analysis: {
			total: compare(scored, baseline),
			byFamily: Object.fromEntries(
				FAMILIES.map((f) => {
					const fam = onVersion.map((s) => ({
						task: s.row.task,
						arm: s.row.arm,
						score: s.families[f],
					}));
					return [
						f,
						{
							byArm: Object.fromEntries(
								arms.map((a) => [a, perArm(a, (s) => s.families[f])]),
							),
							...compare(fam, baseline),
						},
					];
				}),
			),
		},
		secondary: Object.fromEntries(
			arms.map((a) => [
				a,
				{
					ratePer100Messages: perArm(a, (s) =>
						s.messages > 0 ? (100 * s.score) / s.messages : null,
					),
					acceptancePassed: onVersion.filter(
						(s) => s.row.arm === a && s.row.accept === true,
					).length,
					acceptanceJudged: onVersion.filter(
						(s) => s.row.arm === a && typeof s.row.accept === "boolean",
					).length,
					spendUsd: perArm(a, (s) => s.row.spendUsd),
					concision: perArm(a, (s) => s.concision),
					...summariseSecondary(
						onVersion.flatMap((s) =>
							s.row.arm === a && s.row.secondary ? [s.row.secondary] : [],
						),
					),
				},
			]),
		),
		performance: {
			mantelHaenszel: mantelHaenszel(
				judged.map((s) => ({
					task: s.row.task,
					arm: s.row.arm,
					pass: s.row.accept === true,
				})),
				baseline,
			),
		},
		speed: {
			hungAtCeiling: onVersion
				.filter((s) => s.row.state === "hung")
				.map((s) => s.row.id),
			minutes: compareGeo((s) => {
				const ms = s.row.state === "hung" ? ceilingMs : s.row.wallMs;
				return ms === null ? null : ms / MS_PER_MIN;
			}),
		},
		spend: {
			usd: compareGeo((s) => s.row.spendUsd),
			tokens: compareGeo((s) => s.row.tokens),
		},
		byPeriod: byPeriod(onVersion, periods, baseline),
		withinTask: within,
		runsPerArm: {
			drop,
			baselineArm: baseline,
			poisson: runsPerArm({ m0, dispersion: 1, drop }),
			measured: runsPerArm({ m0, dispersion: within.dispersion, drop }),
		},
	};
	if (flags["--json"] === true)
		p.out(`${JSON.stringify({ rows, summary }, null, 2)}\n`);
	else {
		const lines = rows.map(
			(r) =>
				`${r.id}  ${r.state}  score=${r.score && "score" in r.score ? r.score.score : "-"}  accept=${JSON.stringify(r.accept)}  transcript=${r.transcriptInArmDir ? "arm" : "MISSING"}  jobdir=${r.jobDirInArmDir ? "arm" : "MISSING"}`,
		);
		p.out(`${lines.join("\n")}\n\n${JSON.stringify(summary, null, 2)}\n`);
	}
	return 0;
}

module.exports = {
	CLI,
	PAIR_SIZE,
	PARTS_USAGE,
	fail,
	launch,
	plan,
	readLaunched,
	readPlan,
	readRun,
	readStatesByConfigDir,
	refuseUsage,
	report,
	run: runAll,
};
