const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { caught } = require("./caught.js");
const { collect } = require("./file-ci-time.js");
const { ghJson } = require("./gh.js");
const { objectsOrThrow } = require("./json-shape.mts");
const { hostRoot } = require("./host-root.js");
const { LANDER_BATCH_PREFIX, VERIFIED_BRANCH } = require("./landing-refs.js");
const {
	SUITE_WORKFLOW,
	downloadReports,
	readReports,
} = require("./suite-timings.js");

// guess: a week of sweeps at four a day, #5137
const RUNS_LISTED = 30;
// https://docs.github.com/en/rest/actions/workflow-runs: the most one page holds
const SUITE_RUNS_LISTED = 100;

/**
 * @param {string} run
 * @param {string} dir
 * @returns {import("./file-ci-time.js").Sweep|null}
 */
function sweepAt(run, dir) {
	if (!fs.existsSync(dir)) return null;
	const rows = readReports(dir, hostRoot());
	return rows.length > 0 ? { run, rows } : null;
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function localRuns(dir) {
	return fs
		.readdirSync(dir, { withFileTypes: true })
		.filter((e) => e.isDirectory())
		.map((e) => e.name)
		.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
}

/**
 * @param {string} run
 * @param {string} dir
 * @param {(why: string) => never} skip
 * @returns {boolean}
 */
function downloadRun(run, dir, skip) {
	try {
		return downloadReports(run, dir);
	} catch (e) {
		const err = caught(e);
		return skip(
			`GitHub unreachable downloading run ${run}'s vitest reports: ${(String(err.stderr ?? "") || err.message).trim()}`,
		);
	}
}

/**
 * @param {string} what
 * @param {string[]} args
 * @param {(why: string) => never} skip
 * @returns {unknown}
 */
function listRuns(what, args, skip) {
	try {
		return ghJson(["run", "list", "--workflow", SUITE_WORKFLOW, ...args]);
	} catch (e) {
		return skip(`GitHub unreachable listing ${what}: ${String(e)}`);
	}
}

/**
 * @param {(why: string) => never} skip
 * @returns {{ id: string, completed: boolean }[]}
 */
function listSweepRuns(skip) {
	const what = `${SUITE_WORKFLOW} runs on ${VERIFIED_BRANCH}`;
	const answer = listRuns(
		what,
		[
			"--branch",
			VERIFIED_BRANCH,
			"--limit",
			String(RUNS_LISTED),
			"--json",
			"databaseId,status",
		],
		skip,
	);
	const listed = objectsOrThrow(answer, what, { databaseId: "number" }).map(
		({ databaseId, status }) => ({ databaseId, status }),
	);
	return listed
		.sort((a, b) => b.databaseId - a.databaseId)
		.map((r) => ({
			id: String(r.databaseId),
			completed: r.status === "completed",
		}));
}

const SUITE_RUN_FIELDS = "databaseId,headBranch,headSha";

/**
 * @param {import("./check.js").Ctx} ctx
 * @returns {{ id: string, sha: string }[]}
 */
function listSuiteRuns(ctx) {
	const reports = ctx.value("--reports", "");
	const local = reports && path.join(reports, "runs.json");
	if (local && !fs.existsSync(local))
		ctx.skip(
			`${local} is missing, so no run's commit is known: it holds what \`gh run list --json ${SUITE_RUN_FIELDS}\` prints for the runs beside it.`,
		);
	const what = local || `${SUITE_WORKFLOW} runs`;
	/** @type {unknown} */
	const answer = local
		? JSON.parse(fs.readFileSync(local, "utf8"))
		: listRuns(
				what,
				["--limit", String(SUITE_RUNS_LISTED), "--json", SUITE_RUN_FIELDS],
				(why) => ctx.skip(why),
			);
	return objectsOrThrow(answer, what, {
		databaseId: "number",
		headBranch: "string",
		headSha: "string",
	})
		.filter(
			({ headBranch }) =>
				headBranch === VERIFIED_BRANCH ||
				headBranch.startsWith(LANDER_BATCH_PREFIX),
		)
		.sort((a, b) => b.databaseId - a.databaseId)
		.map((r) => ({ id: String(r.databaseId), sha: r.headSha }));
}

/**
 * @param {string[]} runs
 * @param {(run: string, dir: string) => import("./file-ci-time.js").Sweep|null} read
 * @param {(why: string) => never} skip
 * @param {(file: string, run: string) => boolean} [canTime]
 */
function collectRemote(runs, read, skip, canTime) {
	const work = fs.mkdtempSync(path.join(os.tmpdir(), "sweep-reports-"));
	try {
		return collect(
			runs,
			(run) => {
				const dir = path.join(work, run);
				if (!downloadRun(run, dir, skip)) return null;
				const sweep = read(run, dir);
				fs.rmSync(dir, { recursive: true, force: true });
				return sweep;
			},
			canTime,
		);
	} finally {
		fs.rmSync(work, { recursive: true, force: true });
	}
}

/**
 * @param {import("./check.js").Ctx} ctx
 * @param {string[]} runs
 * @param {{ keep?: (sweep: import("./file-ci-time.js").Sweep) => import("./file-ci-time.js").Sweep,
 *   canTime?: (file: string, run: string) => boolean }} [only]
 */
function readRuns(ctx, runs, { keep = (sweep) => sweep, canTime } = {}) {
	const reports = ctx.value("--reports", "");
	const read = (/** @type {string} */ run, /** @type {string} */ dir) => {
		const sweep = sweepAt(run, dir);
		return sweep && keep(sweep);
	};
	const { sweeps, passedOver } = reports
		? collect(runs, (run) => read(run, path.join(reports, run)), canTime)
		: collectRemote(runs, read, (why) => ctx.skip(why), canTime);
	if (passedOver.length > 0)
		ctx.say(
			`Passed over ${passedOver.length} run(s) with no vitest reports: ${passedOver.join(", ")}.`,
		);
	return sweeps;
}

/** @param {import("./check.js").Ctx} ctx */
function readSweeps(ctx) {
	const reports = ctx.value("--reports", "");
	return readRuns(
		ctx,
		reports
			? localRuns(reports)
			: listSweepRuns((why) => ctx.skip(why)).map((r) => r.id),
	);
}

module.exports = {
	downloadRun,
	listSuiteRuns,
	listSweepRuns,
	localRuns,
	readRuns,
	readSweeps,
};
