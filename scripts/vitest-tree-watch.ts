import { readAlreadyRedLines } from "./lib/already-red.js";
import { caught } from "./lib/caught.js";
import { repoRoot } from "./lib/git.js";
import type { FileResult } from "./lib/pass-store.js";
import { isRowlessRun, record as recordFileResults } from "./lib/pass-store.js";
import { install, readAudits, remove } from "./lib/read-audit.js";
import type { RecordedRun } from "./lib/row-measure.js";
import { keepRun } from "./lib/row-measure.js";
import { readRunAdmission, readRunMemory } from "./lib/run-memory.js";
import type { Watch } from "./lib/run-steadiness.js";
import { unwatchedRun, watchRun } from "./lib/run-steadiness.js";
import { readLaunch, takeRunReport } from "./lib/suite-handoff.js";
import {
	beat,
	INFLIGHT_ENV,
	type Pace,
	stallMs,
	tearingDown,
	UNPACED,
} from "./lib/test-inflight.js";
import {
	FAIL_STORE,
	failureRecoveryCommand,
	markerFrom,
	record,
	recordFailure,
	storePath,
} from "./lib/test-pass-marker.js";
import { endOfRunTreeIdentity, format } from "./lib/tree-drift.js";
import { hasOwnScopeHitCap } from "./lib/user-scope.js";

let treeRoot = process.cwd();

let watch: Watch | null = null;

let auditDir: string | null = null;

function armAudit() {
	auditDir = isRowlessRun() ? null : install(treeRoot);
}

function disarmAudit(recorded: RecordedRun | null) {
	keepRun(auditDir, recorded);
	remove(auditDir);
	auditDir = null;
}

interface RunVitest {
	pool?: { close?: unknown };
	config?: { teardownTimeout?: number };
}

let vitestOfRun: RunVitest | null = null;

const isRunVitest = (v: unknown): v is RunVitest =>
	typeof v === "object" && v !== null;

export function setup(project: {
	config?: { root?: string };
	vitest?: unknown;
}) {
	const root = project?.config?.root;
	if (typeof root === "string" && root) treeRoot = root;
	watch = watchRun(treeRoot);
	armAudit();
	vitestOfRun = isRunVitest(project?.vitest) ? project.vitest : null;
}

/* workflow-core#7658 */
const nameTeardownStep = (label: string) => {
	if (process.env[INFLIGHT_ENV]) tearingDown(treeRoot, label);
};

function paceWithin(window: number): Pace {
	if (!process.env[INFLIGHT_ENV]) return UNPACED;
	const deadline = window
		? performance.now() + window
		: Number.POSITIVE_INFINITY;
	return {
		beat: () => beat(treeRoot),
		spent: () => performance.now() > deadline,
	};
}

/* `vitest` awaits the forks workers' exit only after globalSetup teardown, and
 * `pool` is private to it; its own later `close()` finds nothing left. workflow-core#6357 */
export async function teardown() {
	nameTeardownStep("closing the worker pool (vitest-tree-watch.ts)");
	await closePoolFirst();
	runTeardown();
	nameTeardownStep(
		"vitest-temp-root.ts's teardown and vitest's own close, after vitest-tree-watch.ts's teardown",
	);
}

async function closePoolFirst() {
	if (vitestOfRun === null) return;
	const close = vitestOfRun.pool?.close;
	if (typeof close !== "function") {
		process.stderr.write(
			"vitest-tree-watch: vitest has no pool.close to await, so a worker may outlast teardownTimeout (workflow-core#6357)\n",
		);
		return;
	}
	// guess, workflow-core#6357
	const timeout = vitestOfRun.config?.teardownTimeout;
	const bound = (typeof timeout === "number" ? timeout : 10_000) / 2;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			close.call(vitestOfRun.pool),
			new Promise((_, reject) => {
				timer = setTimeout(
					() => reject(new Error(`still closing after ${bound} ms`)),
					bound,
				);
			}),
		]);
	} catch (e) {
		process.stderr.write(
			`vitest-tree-watch: the pool would not close before the recording (${caught(e).message}), so a worker may outlast teardownTimeout (workflow-core#6357)\n`,
		);
	} finally {
		clearTimeout(timer);
	}
}

function recordFiles(
	marker: { sha: string; at?: string; treeAtEnd?: string },
	files: { results: FileResult[]; shared: string[]; clean: boolean } | null,
	{
		steadiness,
		root,
	}: {
		steadiness: import("./lib/run-steadiness.js").Steadiness;
		root: string | null;
	},
) {
	if (!files || !marker.at) return null;
	const run = {
		sha: marker.sha,
		at: marker.at,
		tree: marker.treeAtEnd ?? null,
		root: treeRoot,
		files: files.results,
		shared: files.shared,
		clean: files.clean,
		steadiness,
	};
	const pace = paceWithin(stallMs());
	nameTeardownStep("reading the read audit (vitest-tree-watch.ts)");
	const audits = readAuditsOrNone(pace);
	nameTeardownStep("recording pass-store rows (vitest-tree-watch.ts)");
	recordFileResults({ ...run, audits }, { storeRoot: root, pace });
	return run;
}

function readAuditsOrNone(pace: Pace) {
	if (auditDir === null) return null;
	try {
		return readAudits(auditDir, treeRoot, { pace });
	} catch (e) {
		process.stderr.write(
			`vitest-tree-watch: the read audit will not read (${caught(e).message ?? e}), so no file records a row (workflow-core#4916)\n`,
		);
		return null;
	}
}

function reportFailure(
	marker: ReturnType<typeof markerFrom>,
	root: string,
	announce: boolean,
) {
	if (announce)
		process.stderr.write(
			`\n  The failing test names are recorded in ${storePath(root, FAIL_STORE)}, so this run\n` +
				"  need not be repeated to recover them. This run's line, names only:\n" +
				`    ${failureRecoveryCommand(root, marker)}\n`,
		);
	const owners = readAlreadyRedLines(marker, root);
	if (owners.length > 0) process.stderr.write(`\n${owners.join("\n")}\n`);
}

// `vitest` calls `teardown()` with no arguments.
export function runTeardown(rootOverride?: string | null) {
	nameTeardownStep("recording the run's marker (vitest-tree-watch.ts)");
	const { before, after, drifted, steadiness } = (
		watch ?? unwatchedRun(treeRoot)
	).close();

	const moved = format(drifted);
	if (moved) process.stderr.write(`${moved}\n`);

	const { outcome, ...report } = takeRunReport();
	const launch = readLaunch();
	const buildMarkerRun = () => ({
		...report,
		isolated: launch.isolated,
		argv: launch.argv,
		narrowedFrom: launch.narrowedFrom,
		memory: readRunMemory(),
		admission: readRunAdmission(),
		treeAtEnd: endOfRunTreeIdentity(treeRoot),
	});

	const root = rootOverride ?? repoRoot(treeRoot);

	let recorded: RecordedRun | null = null;
	const capped = outcome === true && hasOwnScopeHitCap();
	if (outcome === true && after && !capped) {
		const marker = markerFrom(before, after, drifted, buildMarkerRun());
		record(marker, { root });
		recorded = recordFiles(marker, report.files, { steadiness, root });
	}

	if (outcome === false && after) {
		const marker = markerFrom(before, after, drifted, buildMarkerRun());
		const written = recordFailure(marker, { root });
		recorded = recordFiles(marker, report.files, { steadiness, root });
		if (root !== null) {
			nameTeardownStep(
				"naming failures already red on the base (vitest-tree-watch.ts)",
			);
			reportFailure(marker, root, written && rootOverride == null);
		}
	}
	nameTeardownStep(
		"keeping and removing the read audit (vitest-tree-watch.ts)",
	);
	disarmAudit(recorded);
}
