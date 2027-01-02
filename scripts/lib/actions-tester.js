const crypto = require("node:crypto");
const path = require("node:path");
const { SHORT_SHA, spawnGitSync } = require("./git.js");
const {
	LANDER_GIT_TIMEOUT_MS,
	createRemoteRef,
	deleteRemoteRef,
	pushRemote,
	readGit,
} = require("./lander-git.js");
const { gh, ghJson } = require("./gh.js");
const { caught, parseErrorText } = require("./caught.js");
const { beatingBefore } = require("./lander-files.js");
const { noop } = require("./noop.js");
const { isNetworkFault } = require("./network-fault.js");
const { readJsonl } = require("./jsonl.js");
const { SUITE_WORKFLOW } = require("./suite-timings.js");
const { recordRun } = require("./lander-run-record.js");
const {
	ADOPTER_WORKFLOWS,
	NAMED_JOB,
	RETRY_STEP,
	RUNNER_STEPS,
	SHARD_JOB,
	SUITE_PASSED_JOB,
} = require("./lander-job-names.js");
const {
	CLEARED,
	parseFailingFiles,
	parseFailingTests,
	STILL_FAILING,
} = require("./suite-output.js");
const {
	LANDER_ISO_PREFIX,
	LANDER_ISO_SUITE_PREFIX,
	VERIFIED_BRANCH,
	VERIFIED_REF,
	batchBranch,
} = require("./landing-refs.js");
const { markersDir } = require("./marker-root.js");
const { DAY_MS, appendRetained } = require("./retained-jsonl.js");
const { writeFd } = require("./write-fd.js");
const { requiredGroup } = require("./regex-group.mts");
const {
	asObject,
	objectsOrThrow,
	isStringOrNull,
	isOptionalString,
	isOptionalNumber,
} = require("./json-shape.mts");

/** @typedef {import("./queue-lander.js").Verdict} Verdict */
/** @typedef {import("./queue-lander.js").QueueTester} QueueTester */
/** @typedef {import("./queue-lander.js").Placement} Placement */

// guess, workflow-core#4571
const APPEAR_MS = 3 * 60 * 1000;
// guess, workflow-core#2413
const RUN_BOUND_MS = 30 * 60 * 1000;
// guess, workflow-core#5529
const POLL_MS = 15 * 1000;
// measured 100 runs in ~6h of 2026-12-02's lander traffic, workflow-core#6366
const RUN_LIST_LIMIT = 100;
/** @type {Workflows} */
const CORE_WORKFLOWS = {
	suite: SUITE_WORKFLOW,
	named: "named-rerun.yml",
	suiteStep: "Vitest",
};
/** @type {Flags} */
const CORE_FLAGS = {
	requiresRun: true,
	parallel: true,
	repeatsGates: true,
	repeatsSuite: false,
};
/** @type {Flags} */
const ADOPTER_FLAGS = {
	requiresRun: false,
	parallel: false,
	repeatsGates: false,
	repeatsSuite: true,
};
// guess, workflow-core#1930
const NAMED_DAILY_CAP = 12;
const NAMED_RECORD = ".lander-named-runs.jsonl";
// guess, workflow-core#5529
const NAMED_RECORD_RETAIN_MS = 30 * DAY_MS;
// guess, workflow-core#5529
const NAMED_RUN_LIST_LIMIT = 50;
const TYPECHECK_STEP = "Typecheck";
const TYPE_ERROR = /\berror TS\d+: /;
const UNNAMED_STEP = "UNKNOWN STEP";
// guess, workflow-core#5529
const TYPE_ERRORS_MAX = 10;
// guess, workflow-core#5529
const RUNNER_RERUNS = 2;

/**
 * @typedef {{suite: string, named: string, suiteStep: string}} Workflows
 * @typedef {Required<Pick<QueueTester, "requiresRun" | "parallel"
 *   | "repeatsGates" | "repeatsSuite">>} Flags
 * @typedef {{run: number, attempt: number, shards: number, seconds: number}}
 *   Timed
 * @typedef {Verdict | {kind: "local", reason: string}
 *   | {kind: "unknown", reason: string, transient?: true, offActions: true}
 *   | (Extract<Verdict, {kind: "green" | "red"}> & {timed: Timed})}
 *   AskVerdict
 * @typedef {{databaseId: number, headSha: string, attempt: number,
 *   conclusion: string|null}} Run
 * @typedef {{databaseId: number, conclusion: string|null,
 *   startedAt: string}} Rival
 * @typedef {{name: string, conclusion: string|null, startedAt?: string,
 *   completedAt?: string}} Step
 * @typedef {{name: string, conclusion: string|null, databaseId?: number,
 *   steps?: Step[]}} Job
 * @typedef {object} Reads
 * @property {() => Run[]} runs
 * @property {(run: number) => Job[]} jobsOf
 * @property {(run: number) => string} failedLogOf
 * @property {(job: number) => string} jobLogOf
 * @property {(sha: string, files: string[]) => string[]} presentAt
 * @property {(run: number) => void} rerun
 * @property {(to: string, sha: string) => boolean} repush
 * @property {() => Rival[]} [rivals]
 * @typedef {AskVerdict | {kind: "pending", run: number|null}} RunVerdict
 * @typedef {RunVerdict
 *   | {kind: "runner", run: number, attempt: number, reason: string}
 *   | {kind: "jobless", run: number, reason: string}
 *   | {kind: "suitePassed", run: number, reason: string, timed: Timed}}
 *   SuiteRunVerdict
 * @typedef {{databaseId: number, displayTitle: string,
 *   conclusion: string|null}} NamedRun
 * @typedef {Pick<Reads, "jobsOf" | "failedLogOf" | "presentAt"> & {
 *   namedRuns: () => NamedRun[],
 *   dispatch: (inputs: {sha: string, files: string[], nonce: string}) => void,
 * }} NamedReads
 * @typedef {Omit<Reads, "runs"> & Pick<NamedReads, "namedRuns" | "dispatch">
 *   & {
 *   push: (branch: string, sha: string) => void,
 *   runsOn: (branch: string) => Run[],
 *   runsAt: (sha: string) => Rival[],
 *   hasMainSuite: (sha: string) => boolean,
 *   cancel: (run: number) => void,
 * }} QueueReads
 */

/**
 * @param {string} sha
 * @param {readonly Run[]} runs
 * @returns {Run|undefined}
 */
const newestRun = (sha, runs) =>
	runs
		.filter((r) => r.headSha === sha)
		.sort((a, b) => b.databaseId - a.databaseId)[0];

/** @typedef {{run: number, attempt: number}} RerunBound */

/**
 * workflow-core#8255
 * @param {Run} run
 * @param {RerunBound|null} after
 */
const isAwaitingRerun = (run, after) =>
	after !== null &&
	run.databaseId === after.run &&
	run.attempt <= after.attempt;

/** @param {readonly Job[]} jobs */
const isUnconcluded = (jobs) => jobs.some((j) => !j.conclusion);

/**
 * @param {Job[]} jobs
 * @returns {string|null}
 */
function greenGap(jobs) {
	const suite = jobs.find((j) => j.name === SUITE_PASSED_JOB);
	if (suite?.conclusion !== "success")
		return `its ${SUITE_PASSED_JOB} job is ${suite?.conclusion ?? "missing"}`;
	/** @type {Map<number, string|null>} */
	const passed = new Map();
	let count = 0;
	for (const j of jobs) {
		const m = j.name.match(SHARD_JOB);
		if (!m) continue;
		passed.set(Number(m[1]), j.conclusion);
		count = Number(m[2]);
	}
	if (count === 0) return "it lists no Vitest shard job";
	for (let k = 1; k <= count; k++)
		if (passed.get(k) !== "success")
			return `its Vitest shard ${k}/${count} is ${passed.get(k) ?? "missing"}`;
	return null;
}

/**
 * workflow-core#6417
 * @param {number} id
 * @param {Reads} reads
 * @returns {RunVerdict|null}
 */
function rivalVerdict(id, reads) {
	const rivals = reads.rivals?.() ?? [];
	const open = rivals.find((r) => r.databaseId !== id && !r.conclusion);
	if (open !== undefined) return { kind: "pending", run: open.databaseId };
	const read = rivals.find((r) => r.databaseId === id);
	const newer = rivals
		.filter((r) => read !== undefined && r.startedAt > read.startedAt)
		.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
	if (newer === undefined || newer.conclusion === "success") return null;
	return {
		kind: "unknown",
		reason: `run ${id} passed, but run ${newer.databaseId} at the sha, started later, ended ${newer.conclusion}, and main's ruleset reads the newest`,
	};
}

/** @param {Job} job */
const hasStartedStep = (job) =>
	(job.steps ?? []).some((s) => !!s.conclusion && s.conclusion !== "skipped");

/**
 * @param {string} sha
 * @param {Run} run
 * @param {Job[]} jobs
 * @param {On} on
 * @returns {RunVerdict}
 */
function passedVerdict(sha, run, jobs, { reads, suiteStep }) {
	const id = run.databaseId;
	const gap = greenGap(jobs);
	if (gap !== null)
		return { kind: "unknown", reason: `run ${id} passed, but ${gap}` };
	const rival = rivalVerdict(id, reads);
	if (rival !== null) return rival;
	const cleared = readCleared(sha, jobs, reads);
	return {
		kind: "green",
		run: id,
		...(cleared.length > 0 ? { cleared } : {}),
		timed: timing(run, jobs, suiteStep),
	};
}

/**
 * @param {string} sha
 * @param {On} on
 * @param {RerunBound|null} after
 * @returns {SuiteRunVerdict}
 */
function runVerdict(sha, on, after) {
	const { reads, fallsBack, suiteStep } = on;
	const run = newestRun(sha, reads.runs());
	if (run === undefined) return { kind: "pending", run: null };
	if (isAwaitingRerun(run, after) || !run.conclusion)
		return { kind: "pending", run: run.databaseId };
	const id = run.databaseId;
	const jobs = reads.jobsOf(id);
	if (isUnconcluded(jobs)) return { kind: "pending", run: id };
	if (run.conclusion === "success") return passedVerdict(sha, run, jobs, on);
	if (run.conclusion !== "failure")
		return { kind: "unknown", reason: `run ${id} ended ${run.conclusion}` };
	const unfailed = unfailedVerdict(run, jobs, suiteStep);
	if (unfailed !== null) return unfailed;
	const failed = jobs.filter((j) => j.conclusion === "failure");
	if (fallsBack && failed.length > 0 && !failed.some(hasStartedStep))
		return {
			kind: "local",
			reason: `run ${id}'s failed jobs started no step, as a spent Actions budget leaves them`,
		};
	const fault = runnerFault(failed);
	if (fault !== null)
		return {
			kind: "runner",
			run: id,
			attempt: run.attempt,
			reason: `run ${id}'s ${fault}, which judges no code`,
		};
	return judgeRed(sha, { run, jobs, failed }, on);
}

/**
 * @param {Run} run
 * @param {readonly Job[]} jobs
 * @param {string} suiteStep
 * @returns {Extract<SuiteRunVerdict, {kind: "suitePassed" | "jobless"}>|null}
 */
function unfailedVerdict(run, jobs, suiteStep) {
	const id = run.databaseId;
	const others = jobs.filter((j) => j.name !== SUITE_PASSED_JOB);
	if (
		!others.every(
			(j) => j.conclusion === "success" || j.conclusion === "skipped",
		)
	)
		return null;
	const failedSuitePassed = jobs.filter(
		(j) => j.name === SUITE_PASSED_JOB && j.conclusion === "failure",
	);
	if (failedSuitePassed.length === 0)
		return {
			kind: "jobless",
			run: id,
			reason: `run ${id} failed listing no failed job, which judges no code`,
		};
	return runnerFault(failedSuitePassed) === null
		? {
				kind: "suitePassed",
				run: id,
				reason: `run ${id} failed only at its ${SUITE_PASSED_JOB} job`,
				timed: timing(run, jobs, suiteStep),
			}
		: null;
}

/**
 * @typedef {{run: Run, jobs: Job[], failed: Job[]}} Ran
 */

/**
 * @param {string} sha
 * @param {Ran} ran
 * @param {Pick<On, "reads" | "fallsBack" | "suiteStep">} on
 * @returns {SuiteRunVerdict}
 */
function judgeRed(sha, ran, { reads, fallsBack, suiteStep }) {
	const id = ran.run.databaseId;
	const raw = reads.failedLogOf(id);
	const red = readRed(sha, ran, raw, reads);
	if (fallsBack && !red.typecheck && !red.retried) {
		const shard = unjudgedShard(ran.failed, raw);
		if (shard !== null || red.files.length === 0)
			return { kind: "local", reason: unjudgedReason(id, raw, shard) };
	}
	return { ...red, timed: timing(ran.run, ran.jobs, suiteStep) };
}

/**
 * @param {string} raw
 * @param {(job: string, step: string|undefined) => boolean} keep
 * @returns {string}
 */
const logLinesWhere = (raw, keep) =>
	raw
		.split("\n")
		.filter((l) => {
			const [job = "", step] = l.split("\t");
			return keep(job, step);
		})
		.join("\n");

/**
 * @param {string} raw
 * @param {string} job
 */
function jobLog(raw, job) {
	const shard = job.match(SHARD_JOB)?.[0];
	return logLinesWhere(raw, (name) =>
		shard ? name.match(SHARD_JOB)?.[0] === shard : name === job,
	);
}

/**
 * @param {readonly Job[]} failed
 * @param {string} raw
 * @returns {string|null}
 */
const unjudgedShard = (failed, raw) =>
	failed.find(
		(j) =>
			SHARD_JOB.test(j.name) &&
			parseFailingFiles(stripLogPrefix(jobLog(raw, j.name))).length === 0,
	)?.name ?? null;

/**
 * @param {number} id
 * @param {string} raw
 * @param {string|null} [job]
 */
function unjudgedReason(id, raw, job = null) {
	const said = stripLogPrefix(job === null ? raw : jobLog(raw, job))
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l !== "" && !l.startsWith("##["))
		.at(-1);
	return `run ${id}${job === null ? "" : `'s ${job} job`} failed naming no failing test file in the tree${said ? `, its last line: ${said}` : ""}`;
}

/**
 * @param {Pick<Run, "databaseId" | "attempt">} run
 * @param {readonly Job[]} jobs
 * @param {string} suiteStep
 * @returns {Timed}
 */
function timing(run, jobs, suiteStep) {
	const shards = jobs.filter((j) => SHARD_JOB.test(j.name));
	return {
		run: run.databaseId,
		attempt: run.attempt,
		shards: shards.length,
		seconds: shards.reduce((sum, j) => sum + stepSeconds(j, suiteStep), 0),
	};
}

/**
 * @param {Job} job
 * @param {string} name
 */
function stepSeconds(job, name) {
	const step = (job.steps ?? []).find((s) => s.name === name);
	if (!step?.startedAt || !step.completedAt) return 0;
	const ms = Date.parse(step.completedAt) - Date.parse(step.startedAt);
	return Number.isFinite(ms) && ms > 0 ? Math.round(ms / 1000) : 0;
}

/**
 * @param {string} sha
 * @param {Pick<Ran, "run" | "failed">} ran
 * @param {string} raw
 * @param {Pick<Reads, "presentAt">} reads
 * @returns {Extract<SuiteRunVerdict, {kind: "red"}>}
 */
function readRed(sha, { run, failed }, raw, reads) {
	const names = failed.map((j) => j.name);
	const shards = failed.filter((j) => j.name !== SUITE_PASSED_JOB);
	const atRetry =
		shards.length > 0 && shards.every((j) => hasFailedStep(j, RETRY_STEP));
	const typed = failed
		.filter((j) => hasFailedStep(j, TYPECHECK_STEP))
		.map((j) => j.name);
	const read = readFailed(sha, stripLogPrefix(raw), reads, atRetry);
	const retried = atRetry && read.files.length > 0;
	return {
		kind: "red",
		...read,
		run: run.databaseId,
		jobs: names,
		...(retried ? { retried } : {}),
		...(typed.length > 0 ? { typecheck: parseTypeErrors(raw, typed) } : {}),
	};
}

/**
 * @param {Job} job
 * @param {string} name
 */
const hasFailedStep = (job, name) =>
	(job.steps ?? []).some((s) => s.conclusion === "failure" && s.name === name);

/**
 * @param {string} log
 * @param {readonly string[]} jobs
 */
const parseTypeErrors = (log, jobs) =>
	stripLogPrefix(
		logLinesWhere(
			log,
			(job, step) =>
				jobs.includes(job) &&
				(step === TYPECHECK_STEP || step === UNNAMED_STEP),
		),
	)
		.split("\n")
		.filter((l) => TYPE_ERROR.test(l))
		.slice(0, TYPE_ERRORS_MAX)
		.map((l) => l.trim());

/**
 * @param {Job[]} failed
 * @returns {string|null}
 */
function runnerFault(failed) {
	for (const job of failed)
		for (const step of job.steps ?? [])
			if (step.conclusion === "failure" && RUNNER_STEPS.has(step.name))
				return `${job.name} job failed at its '${step.name}' step`;
	return null;
}

/**
 * @param {string} sha
 * @param {string} log
 * @param {Pick<Reads, "presentAt">} reads
 * @param {boolean} [atRetry]
 * @returns {{files: string[], failures?: import("./queue-lander.js").Failure[]}}
 */
function readFailed(sha, log, reads, atRetry = false) {
	const files = reads.presentAt(
		sha,
		atRetry ? parseRetryLine(log, STILL_FAILING) : parseFailingFiles(log),
	);
	const failures = parseFailingTests(log).filter((t) => files.includes(t.file));
	return { files, ...(failures.length > 0 ? { failures } : {}) };
}

/**
 * @param {string} sha
 * @param {readonly Job[]} jobs
 * @param {Pick<Reads, "jobLogOf" | "presentAt">} reads
 * @returns {string[]}
 */
function readCleared(sha, jobs, reads) {
	const retried = jobs.filter((j) =>
		(j.steps ?? []).some(
			(s) => s.conclusion === "success" && s.name === RETRY_STEP,
		),
	);
	if (retried.length === 0) return [];
	try {
		const files = retried.flatMap((j) => {
			if (j.databaseId === undefined)
				throw new Error(`job ${j.name} lists no id`);
			const own = logLinesWhere(
				reads.jobLogOf(j.databaseId),
				(_, step) => step === RETRY_STEP,
			);
			return parseRetryLine(stripLogPrefix(own), CLEARED);
		});
		return files.length > 0 ? reads.presentAt(sha, [...new Set(files)]) : [];
	} catch (err) {
		writeFd(
			2,
			`lander: flakes at ${sha.slice(0, SHORT_SHA)} unread: ${parseErrorText(err)}\n`,
		);
		return [];
	}
}

/**
 * @param {string} log
 * @param {string} prefix
 * @returns {string[]}
 */
function parseRetryLine(log, prefix) {
	const files = log.split("\n").flatMap((line) => {
		const at = line.indexOf(prefix);
		if (at === -1) return [];
		const named = line.slice(at + prefix.length).trim();
		return named === "none" ? [] : named.split(", ");
	});
	return [...new Set(files)];
}

/**
 * @param {string} log
 * @returns {string}
 */
const stripLogPrefix = (log) =>
	log
		.split("\n")
		.map((line) =>
			line
				.slice(line.lastIndexOf("\t") + 1)
				.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "")
				.replace(/\^\[\[[0-9;]*[A-Za-z]/g, ""),
		)
		.join("\n");

/**
 * @param {unknown} v
 * @returns {v is Run}
 */
function isRun(v) {
	const o = asObject(v);
	return (
		o !== null &&
		typeof o.databaseId === "number" &&
		typeof o.headSha === "string" &&
		typeof o.attempt === "number" &&
		isStringOrNull(o.conclusion)
	);
}

/**
 * @param {unknown} v
 * @returns {v is Step}
 */
function isStep(v) {
	const o = asObject(v);
	return (
		o !== null &&
		typeof o.name === "string" &&
		isStringOrNull(o.conclusion) &&
		isOptionalString(o.startedAt) &&
		isOptionalString(o.completedAt)
	);
}

/**
 * @param {unknown} v
 * @returns {v is Job}
 */
function isJob(v) {
	const o = asObject(v);
	return (
		o !== null &&
		typeof o.name === "string" &&
		isStringOrNull(o.conclusion) &&
		isOptionalNumber(o.databaseId) &&
		(o.steps === undefined || (Array.isArray(o.steps) && o.steps.every(isStep)))
	);
}

/**
 * @template T
 * @param {unknown} raw
 * @param {(v: unknown) => v is T} isItem
 * @param {string} what
 * @returns {T[]}
 */
function parseList(raw, isItem, what) {
	if (!Array.isArray(raw) || !raw.every(isItem))
		throw new Error(`gh answered ${what} that is not a list of ${what}`);
	return raw;
}

/** @typedef {Run & {headBranch: string, event: string, startedAt: string}} ListedRun */

/**
 * @param {unknown} v
 * @returns {v is ListedRun}
 */
const isListedRun = (v) => {
	const o = asObject(v);
	return (
		isRun(v) &&
		typeof o?.headBranch === "string" &&
		typeof o.event === "string" &&
		typeof o.startedAt === "string"
	);
};

/**
 * @param {readonly ListedRun[]} listed
 * @param {string} branch
 * @returns {Run[]}
 */
const pushRunsOn = (listed, branch) =>
	listed
		.filter((r) => r.headBranch === branch && r.event === "push")
		.map(({ databaseId, headSha, attempt, conclusion }) => ({
			databaseId,
			headSha,
			attempt,
			conclusion,
		}));

// workflow-core#6366
/**
 * @param {string} workflow
 * @returns {ListedRun[]}
 */
const listRuns = (workflow) =>
	parseList(
		JSON.parse(
			gh([
				"run",
				"list",
				"--workflow",
				workflow,
				"--limit",
				String(RUN_LIST_LIMIT),
				"--json",
				"databaseId,headSha,attempt,conclusion,headBranch,event,startedAt",
			]),
		),
		isListedRun,
		"runs",
	);

/**
 * @param {readonly ListedRun[]} listed
 * @param {string} sha
 * @returns {Rival[]}
 */
const runsAtSha = (listed, sha) =>
	listed
		.filter((r) => r.headSha === sha)
		.map(({ databaseId, conclusion, startedAt }) => ({
			databaseId,
			conclusion,
			startedAt,
		}));

/**
 * @param {string} root
 * @param {string} sha
 * @param {string} file
 */
function isMainFileAt(root, sha, file) {
	try {
		readGit(root, [
			"diff",
			"--quiet",
			sha,
			`refs/remotes/${VERIFIED_REF}`,
			"--",
			file,
		]);
		return true;
	} catch (err) {
		if (caught(err).status === 1) return false;
		throw err;
	}
}

const LOCAL_WORKFLOW_CALL =
	/^[ \t]*uses:[ \t]*["']?\.\/(\.github\/workflows\/[^"'\s#]+)/gm;

/**
 * @param {string} root
 * @param {string} sha
 * @param {string} workflow
 */
function hasMainSuiteAt(root, sha, workflow) {
	const seen = new Set([workflow]);
	const queue = [workflow];
	for (let file = queue.shift(); file; file = queue.shift()) {
		if (!isMainFileAt(root, sha, file)) return false;
		if (!readGit(root, ["ls-tree", "--name-only", sha, "--", file])) continue;
		const text = readGit(root, ["show", `${sha}:${file}`]);
		for (const call of text.matchAll(LOCAL_WORKFLOW_CALL)) {
			const called = requiredGroup(call, 1, LOCAL_WORKFLOW_CALL);
			if (!seen.has(called)) {
				seen.add(called);
				queue.push(called);
			}
		}
	}
	return true;
}

/**
 * @param {string} root
 * @returns {Omit<Reads, "runs">}
 */
function liveReads(root) {
	return {
		jobsOf: (run) =>
			parseList(
				asObject(JSON.parse(gh(["run", "view", String(run), "--json", "jobs"])))
					?.jobs,
				isJob,
				"jobs",
			),
		failedLogOf: (run) => gh(["run", "view", String(run), "--log-failed"]),
		jobLogOf: (job) => gh(["run", "view", "--job", String(job), "--log"]),
		presentAt: (sha, files) => {
			if (files.length === 0) return [];
			const args = ["ls-tree", "--name-only", sha, "--", ...files];
			const r = spawnGitSync(args, {
				cwd: root,
				encoding: "utf8",
				timeout: LANDER_GIT_TIMEOUT_MS,
			});
			if (r.error) throw r.error;
			if (r.status !== 0)
				throw Object.assign(
					new Error(`git ${args.join(" ")} exited ${r.status ?? r.signal}`),
					{ stderr: r.stderr },
				);
			const present = new Set(r.stdout.split("\n"));
			return files.filter((f) => present.has(f));
		},
		rerun: (run) => {
			gh(["run", "rerun", String(run), "--failed"]);
		},
		repush: (to, sha) => {
			if (deleteRemoteRef(root, to, sha) !== "deleted") return false;
			createRemoteRef(root, to, sha);
			return true;
		},
	};
}

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @typedef {object} Poll
 * @property {(ms: number) => Promise<void>} wait
 * @property {() => number} now
 * @typedef {{reads: Reads, branch: string, workflow: string,
 *   suiteStep: string, fallsBack: boolean} & Poll} On
 * @typedef {{record: string, reads: NamedReads, workflow: string} & Poll} Named
 */

/**
 * @template T
 * @param {() => T} read
 * @param {Poll} poll
 * @param {number} [start]
 * @returns {Promise<T>}
 */
async function pollRead(read, { wait, now }, start = now()) {
	while (true) {
		try {
			return read();
		} catch (err) {
			if (!isNetworkFault(err) || now() - start >= RUN_BOUND_MS) throw err;
			await wait(POLL_MS);
		}
	}
}

/**
 * @template {SuiteRunVerdict} T
 * @param {() => T} read
 * @param {(err: unknown) => AskVerdict} unread
 * @param {Poll} poll
 * @returns {Promise<T | AskVerdict>}
 */
async function pollRun(read, unread, poll) {
	const { wait, now } = poll;
	const start = now();
	/** @type {number|undefined} */
	let answered;
	while (true) {
		/** @type {T} */
		let v;
		try {
			v = await pollRead(read, poll, start);
		} catch (err) {
			return unread(err);
		}
		answered ??= now();
		if (
			v.kind !== "pending" ||
			(v.run === null && now() - answered >= APPEAR_MS) ||
			now() - start >= RUN_BOUND_MS
		)
			return v;
		await wait(POLL_MS);
	}
}

/**
 * @param {string} reason
 * @param {unknown} err
 * @returns {AskVerdict}
 */
const failedCall = (reason, err) => ({
	kind: "unknown",
	reason: `${reason}: ${parseErrorText(err)}`,
	...(isNetworkFault(err) ? {} : { offActions: true }),
});

/**
 * @param {string} reason
 * @param {unknown} err
 * @returns {AskVerdict}
 */
const unsent = (reason, err) => ({
	kind: "unknown",
	reason: `${reason}: ${parseErrorText(err)}`,
	...(isNetworkFault(err) ? { transient: true } : { offActions: true }),
});

const RERUN_REFUSED = /cannot be rerun/;

/** @param {unknown} err */
const isRerunRefused = (err) => RERUN_REFUSED.test(parseErrorText(err));

/**
 * @param {string} workflow
 * @param {unknown} err
 * @returns {AskVerdict}
 */
const unreadable = (workflow, err) =>
	failedCall(`${workflow} runs unreadable`, err);

/**
 * @param {string} workflow
 * @param {unknown} err
 * @returns {AskVerdict}
 */
const unrerun = (workflow, err) => unsent(`${workflow} runs unreadable`, err);

/** @param {AskVerdict} v */
const isNoRun = (v) => v.kind === "red" && v.noRun === true;

/**
 * @param {RunVerdict} v
 * @returns {AskVerdict}
 */
function settle(v) {
	if (v.kind !== "pending") return v;
	return v.run === null
		? { kind: "red", files: [], noRun: true }
		: {
				kind: "unknown",
				reason: `run ${v.run} unfinished after ${RUN_BOUND_MS / 60_000} min`,
			};
}

/**
 * @param {string} reason
 * @returns {AskVerdict}
 */
const offActions = (reason) => ({ kind: "unknown", reason, offActions: true });

/**
 * @param {Extract<SuiteRunVerdict, {kind: "suitePassed"}>} v
 * @returns {AskVerdict}
 */
const buildSuitePassedRed = ({ run, timed }) => ({
	kind: "red",
	files: [],
	run,
	jobs: [SUITE_PASSED_JOB],
	timed,
});

/**
 * @param {string} sha
 * @param {RerunBound|null} after
 * @param {On} suite
 * @param {{reruns?: number, repushed?: boolean, askedAgain?: boolean}} [ask]
 * @returns {Promise<AskVerdict>}
 */
async function suiteVerdict(
	sha,
	after,
	suite,
	{ reruns = 0, repushed = false, askedAgain = false } = {},
) {
	const { reads } = suite;
	const v = await pollRun(
		() => runVerdict(sha, suite, after),
		(err) => unreadable(suite.workflow, err),
		suite,
	);
	// workflow-core#6416
	if (v.kind === "suitePassed" && !suite.fallsBack && (repushed || askedAgain))
		return buildSuitePassedRed(v);
	if (v.kind === "jobless" || v.kind === "suitePassed") {
		if (repushed)
			return offActions(`${v.reason}, after ${suite.branch} was pushed again`);
		return repushedOverRunVerdict(sha, suite, { bound: v.run, why: v.reason });
	}
	if (v.kind !== "runner") return settle(v);
	if (reruns >= RUNNER_RERUNS)
		return offActions(`${v.reason}, on ${reruns + 1} attempts`);
	try {
		reads.rerun(v.run);
	} catch (err) {
		if (!isRerunRefused(err)) return unrerun(suite.workflow, err);
		return repushedOverRunVerdict(
			sha,
			suite,
			{ bound: v.run, why: `${v.reason}; GitHub would not rerun it` },
			reruns + 1,
		);
	}
	return suiteVerdict(sha, v, suite, {
		reruns: reruns + 1,
		repushed,
	});
}

/**
 * @param {string} sha
 * @param {string} title
 * @param {NamedReads} reads
 * @returns {RunVerdict}
 */
function namedRunVerdict(sha, title, reads) {
	const run = reads.namedRuns().find((r) => r.displayTitle === title);
	if (run === undefined) return { kind: "pending", run: null };
	if (!run.conclusion) return { kind: "pending", run: run.databaseId };
	const id = run.databaseId;
	const jobs = reads.jobsOf(id);
	if (isUnconcluded(jobs)) return { kind: "pending", run: id };
	if (run.conclusion === "success") {
		const job = jobs.find((j) => j.name === NAMED_JOB);
		return job?.conclusion === "success"
			? { kind: "green", named: id }
			: {
					kind: "unknown",
					reason: `run ${id} passed, but its ${NAMED_JOB} job is ${job?.conclusion ?? "missing"}`,
				};
	}
	if (run.conclusion !== "failure")
		return { kind: "unknown", reason: `run ${id} ended ${run.conclusion}` };
	const raw = reads.failedLogOf(id);
	const failed = readFailed(sha, stripLogPrefix(raw), reads);
	return failed.files.length > 0
		? { kind: "red", ...failed, run: id }
		: offActions(unjudgedReason(id, raw));
}

/**
 * @param {string} file
 * @param {number} nowMs
 * @returns {number}
 */
function readDispatchesToday(file, nowMs) {
	const day = new Date(nowMs).toISOString().slice(0, 10);
	const rows = readJsonl(file)?.rows ?? [];
	return rows.filter((r) => String(r.at).startsWith(day) && !r.isolation)
		.length;
}

/**
 * @param {string} root
 * @param {string} workflow
 * @returns {Omit<Reads, "runs"> & NamedReads}
 */
const liveNamedReads = (root, workflow) => ({
	...liveReads(root),
	namedRuns: () =>
		objectsOrThrow(
			ghJson([
				"run",
				"list",
				"--workflow",
				workflow,
				"--limit",
				String(NAMED_RUN_LIST_LIMIT),
				"--json",
				"databaseId,displayTitle,conclusion",
			]),
			`${workflow}'s named runs`,
			{ databaseId: "number", displayTitle: "string" },
		).map(({ databaseId, displayTitle, conclusion }) => ({
			databaseId,
			displayTitle,
			conclusion: typeof conclusion === "string" ? conclusion : null,
		})),
	dispatch: ({ sha, files, nonce }) => {
		gh([
			"workflow",
			"run",
			workflow,
			"--ref",
			VERIFIED_BRANCH,
			"-f",
			`sha=${sha}`,
			"-f",
			`files=${files.join("\n")}`,
			"-f",
			`nonce=${nonce}`,
		]);
	},
});

/**
 * @param {Named} named
 * @param {string} sha
 * @param {string[]} files
 * @param {boolean} isolation
 * @returns {Promise<AskVerdict>}
 */
async function namedVerdict(
	{ record, reads, workflow, wait, now },
	sha,
	files,
	isolation,
) {
	/** @type {(reason: string) => AskVerdict} */
	const unknown = (reason) => ({ kind: "unknown", reason });
	/** @type {string[]} */
	let present;
	try {
		present = reads.presentAt(sha, files);
	} catch (err) {
		return unknown(
			`tree at ${sha.slice(0, SHORT_SHA)} unread: ${parseErrorText(err)}`,
		);
	}
	if (present.length === 0) return { kind: "green" };
	if (!isolation && readDispatchesToday(record, now()) >= NAMED_DAILY_CAP)
		return offActions(`${workflow}'s ${NAMED_DAILY_CAP}-a-day cap is spent`);
	const nonce = crypto.randomUUID();
	try {
		reads.dispatch({ sha, files: present, nonce });
	} catch (err) {
		return unsent(`${workflow} did not dispatch`, err);
	}
	const entry = {
		at: new Date(now()).toISOString(),
		sha,
		files: present,
		nonce,
		...(isolation ? { isolation } : {}),
	};
	if (!appendRetained(record, entry, NAMED_RECORD_RETAIN_MS, { now }))
		writeFd(2, `lander: named-run record unwritten: ${record}\n`);
	const title = `named-rerun ${sha} ${nonce}`;
	const v = await pollRun(
		() => namedRunVerdict(sha, title, reads),
		(err) => unreadable(workflow, err),
		{ wait, now },
	);
	if (v.kind !== "pending") return v;
	return v.run === null
		? offActions(`${workflow} listed no run titled ${title}`)
		: unknown(`run ${v.run} unfinished after ${RUN_BOUND_MS / 60_000} min`);
}

/**
 * @param {string} root
 * @param {Workflows} workflows
 * @returns {QueueReads}
 */
const liveQueueReads = (root, workflows) => ({
	...liveNamedReads(root, workflows.named),
	push: (branch, sha) => {
		pushRemote(root, ["--force", `${sha}:refs/heads/${branch}`]);
	},
	runsOn: (branch) => pushRunsOn(listRuns(workflows.suite), branch),
	runsAt: (sha) => runsAtSha(listRuns(workflows.suite), sha),
	hasMainSuite: (sha) =>
		hasMainSuiteAt(root, sha, `.github/workflows/${workflows.suite}`),
	cancel: (run) => {
		gh(["run", "cancel", String(run)]);
	},
});

/**
 * @typedef {object} QueueTesterOptions
 * @property {string} root
 * @property {Workflows} [workflows]
 * @property {Flags} [flags]
 * @property {QueueTester} [fallback]
 * @property {(line: string) => void} [say]
 * @property {() => void} [beat]
 * @property {QueueReads} [reads]
 * @property {(ms: number) => Promise<void>} [wait]
 * @property {() => number} [now]
 * @property {(run: import("./lander-run-record.js").RunLine) => void} [record]
 */

/**
 * @param {QueueTesterOptions} options
 * @returns {QueueTester}
 */
function queueTester({
	root,
	workflows = CORE_WORKFLOWS,
	flags = CORE_FLAGS,
	fallback,
	say = (line) => writeFd(2, `${line}\n`),
	beat = noop,
	reads = beatingBefore(beat, liveQueueReads(root, workflows)),
	wait = sleep,
	now = Date.now,
	record = (run) => recordRun(root, run),
}) {
	const poll = { wait, now };
	/** @type {Named} */
	const named = {
		record: path.join(markersDir(root), NAMED_RECORD),
		reads,
		workflow: workflows.named,
		wait,
		now,
	};
	/**
	 * @param {string} sha
	 * @returns {AskVerdict|null}
	 */
	function behindVerdict(sha) {
		const at = sha.slice(0, SHORT_SHA);
		try {
			if (!reads.hasMainSuite(sha)) return null;
		} catch (err) {
			return failedCall(`${workflows.suite} unread at ${at}`, err);
		}
		return offActions(
			`no run was listed at ${at} within ${APPEAR_MS / 60_000} min of either push, though its ${workflows.suite} and the workflows it calls are main's: Actions is behind, not the tree`,
		);
	}
	/**
	 * @param {Placement} place
	 * @param {string} sha
	 * @param {string[]} files
	 * @param {boolean} again
	 * @returns {Promise<AskVerdict>}
	 */
	async function ask(place, sha, files, again) {
		const alone = files.length > 0 && place.kind === "iso";
		const branch = alone ? `${LANDER_ISO_PREFIX}${place.k}` : suiteRef(place);
		if (alone || files.length === 0) {
			try {
				reads.push(branch, sha);
			} catch (err) {
				return unpushed(branch, sha, err);
			}
		}
		if (alone) return namedVerdict(named, sha, files, true);
		/** @type {On} */
		const on = {
			...poll,
			branch,
			workflow: workflows.suite,
			suiteStep: workflows.suiteStep,
			fallsBack: fallback !== undefined,
			reads: buildSuiteReads(reads, place, branch, sha),
		};
		if (files.length === 0 && !again)
			return wholeVerdict(sha, on, behindVerdict);
		const { cleared: _, ...v } =
			/** @type {AskVerdict & {cleared?: string[]}} */ (
				await rerunVerdict(sha, files, on, named)
			);
		return v;
	}
	return {
		...flags,
		start(place, sha) {
			reads.push(suiteRef(place), sha);
		},
		async verdict(place, sha, files = [], again = false) {
			const asked = await ask(place, sha, files, again);
			const v = isNoRun(asked) ? (behindVerdict(sha) ?? asked) : asked;
			const why = fallback ? offActionsReason(v) : null;
			if (fallback && why !== null) {
				say(
					`lander: ${placeName(place)} at ${sha.slice(0, SHORT_SHA)} tested locally: ${why}`,
				);
				return fallback.verdict(place, sha, files, again);
			}
			if (files.length === 0 && "timed" in v)
				record({
					sha,
					kind: "whole",
					files: 0,
					shards: v.timed.shards,
					verdict: v.kind,
					tester: "actions",
					suiteSeconds: v.timed.seconds,
					run: v.timed.run,
					attempt: v.timed.attempt,
				});
			return toVerdict(v);
		},
		cancel(place, keep) {
			const listed = reads.runsOn(suiteRef(place));
			for (const r of listed)
				if (!r.conclusion && r.headSha !== keep) reads.cancel(r.databaseId);
			return [...new Set(listed.map((r) => r.headSha))];
		},
	};
}

/**
 * @param {Omit<QueueTesterOptions, "workflows" | "flags" | "fallback">
 *   & {fallback: QueueTester}} options
 * @returns {QueueTester}
 */
const adopterTester = (options) =>
	queueTester({
		...options,
		workflows: ADOPTER_WORKFLOWS,
		flags: ADOPTER_FLAGS,
	});

/**
 * @param {AskVerdict} v
 * @returns {string|null}
 */
function offActionsReason(v) {
	if (v.kind === "local") return v.reason;
	if (isNoRun(v))
		return `no run was listed at the sha within ${APPEAR_MS / 60_000} min`;
	if (v.kind === "unknown" && "offActions" in v) return v.reason;
	return null;
}

/**
 * @param {AskVerdict} v
 * @returns {Verdict}
 */
function toVerdict(v) {
	if (v.kind === "local") return { kind: "unknown", reason: v.reason };
	if ("offActions" in v) {
		const { offActions: _, ...rest } = v;
		return rest;
	}
	if ("timed" in v) {
		const { timed: _, ...rest } = v;
		return rest;
	}
	return v;
}

/**
 * @param {Placement} place
 */
const placeName = (place) =>
	place.kind === "batch" ? `batch ${place.slot}` : `run alone ${place.k}`;

/**
 * workflow-core#6417
 * @param {QueueReads} reads
 * @param {Placement} place
 * @param {string} branch
 * @param {string} sha
 * @returns {Reads}
 */
const buildSuiteReads = (reads, place, branch, sha) => ({
	...reads,
	runs: () => reads.runsOn(branch),
	...(place.kind === "batch" ? { rivals: () => reads.runsAt(sha) } : {}),
});

/** @param {Placement} place */
const suiteRef = (place) =>
	place.kind === "batch"
		? batchBranch(place.slot)
		: `${LANDER_ISO_SUITE_PREFIX}${place.k}`;

/**
 * @param {string} branch
 * @param {string} sha
 * @param {unknown} err
 * @param {boolean} [again]
 * @returns {AskVerdict}
 */
const unpushed = (branch, sha, err, again = false) =>
	unsent(
		`${branch} not pushed${again ? " again" : ""} at ${sha.slice(0, SHORT_SHA)}`,
		err,
	);

/**
 * @param {string} sha
 * @param {string[]} files
 * @param {On} on
 * @param {Named} named
 * @returns {Promise<AskVerdict>}
 */
async function rerunVerdict(sha, files, on, named) {
	const { reads } = on;
	/** @type {Run[]} */
	let listed;
	try {
		listed = await pollRead(reads.runs, on);
	} catch (err) {
		return unreadable(on.workflow, err);
	}
	const run = newestRun(sha, listed);
	if (run?.conclusion === "failure") {
		try {
			reads.rerun(run.databaseId);
		} catch (err) {
			if (!isRerunRefused(err)) return unrerun(on.workflow, err);
			return repushedOverRunVerdict(sha, on, {
				bound: newestId(listed),
				why: `run ${run.databaseId} failed and GitHub would not rerun it`,
			});
		}
		return suiteVerdict(
			sha,
			{ run: run.databaseId, attempt: run.attempt },
			on,
			{ askedAgain: true },
		);
	}
	if (files.length > 0)
		return run === undefined
			? namedVerdict(named, sha, files, false)
			: suiteVerdict(sha, null, on);
	if (run !== undefined)
		return repushedOverRunVerdict(sha, on, {
			bound: newestId(listed),
			why: `run ${run.databaseId} at ${sha.slice(0, SHORT_SHA)} was asked again`,
		});
	const v = await newerVerdict(sha, on, newestId(listed));
	return isNoRun(v) ? pushedAgainVerdict(sha, on) : v;
}

/**
 * @param {string} sha
 * @param {On} on
 * @param {(sha: string) => AskVerdict|null} behindVerdict
 * @returns {Promise<AskVerdict>}
 */
async function wholeVerdict(sha, on, behindVerdict) {
	const v = await suiteVerdict(sha, null, on);
	if (!isNoRun(v)) return v;
	const behind = behindVerdict(sha);
	if (behind === null) return v;
	const again = await pushedAgainVerdict(sha, on);
	return isNoRun(again) ? behind : again;
}

/**
 * @param {string} sha
 * @param {On} on
 * @returns {Promise<AskVerdict>}
 */
async function pushedAgainVerdict(sha, on) {
	/** @type {Run[]} */
	let listed;
	try {
		listed = await pollRead(on.reads.runs, on);
	} catch (err) {
		return unreadable(on.workflow, err);
	}
	return pushedVerdict(sha, on, newestId(listed));
}

/** @param {readonly Pick<Run, "databaseId">[]} listed */
const newestId = (listed) => Math.max(0, ...listed.map((r) => r.databaseId));

/**
 * @param {string} sha
 * @param {On} on
 * @param {number} bound
 * @param {number} [reruns]
 * @returns {Promise<AskVerdict>}
 */
const pushedVerdict = async (sha, on, bound, reruns = 0) =>
	repushFailure(on, sha) ??
	newerVerdict(sha, on, bound, { reruns, repushed: true });

/**
 * workflow-core#6400
 * @param {string} sha
 * @param {On} on
 * @param {{bound: number, why: string}} over
 * @param {number} [reruns]
 * @returns {Promise<AskVerdict>}
 */
async function repushedOverRunVerdict(sha, on, { bound, why }, reruns = 0) {
	const v = await pushedVerdict(sha, on, bound, reruns);
	return isNoRun(v)
		? offActions(`${why}, and no run followed ${on.branch} pushed again`)
		: v;
}

/**
 * @param {string} sha
 * @param {On} on
 * @param {number} bound
 * @param {{reruns?: number, repushed?: boolean}} [ask]
 * @returns {Promise<AskVerdict>}
 */
function newerVerdict(sha, on, bound, ask) {
	const { reads } = on;
	return suiteVerdict(
		sha,
		null,
		{
			...on,
			reads: {
				...reads,
				runs: () => reads.runs().filter((r) => r.databaseId > bound),
			},
		},
		ask,
	);
}

/**
 * @param {On} on
 * @param {string} sha
 * @returns {AskVerdict|null}
 */
function repushFailure({ reads, branch }, sha) {
	/** @type {boolean} */
	let pushed;
	try {
		pushed = reads.repush(branch, sha);
	} catch (err) {
		return unpushed(branch, sha, err, true);
	}
	return pushed
		? null
		: {
				kind: "unknown",
				reason: `${branch} moved off ${sha.slice(0, SHORT_SHA)} before it was pushed again`,
			};
}

module.exports = { adopterTester, queueTester };
