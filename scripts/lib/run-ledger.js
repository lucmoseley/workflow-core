const fs = require("node:fs");
const path = require("node:path");
const { markersDir } = require("./marker-root.js");
const { DAY_MS, appendRetained } = require("./retained-jsonl.js");
const { gitRead } = require("./dirty-tree.js");
const { caught, ignoreFailure } = require("./caught.js");
const { originFields } = require("./run-origin.mts");

const RUN_LEDGER = ".test-runs.jsonl";
const ROW_NOTE_ENV = "WFC_RUN_ROW_NOTE";
// guess, workflow-core#2824
const RETAIN_MS = 30 * DAY_MS;

/** @typedef {import("./test-pass-marker.js").RunRow} RunRow */

/**
 * @param {RunRow} m
 * @param {boolean} fullFlag
 */
function ranFull({ scope }, fullFlag) {
	const total = scope?.modulesTotal ?? 0;
	return Boolean(
		scope?.full ||
			fullFlag ||
			(total > 0 && (scope?.modulesRun ?? 0) >= 0.9 * total),
	);
}

/** @param {string[]|null|undefined} argv */
const hasFullFlag = (argv) =>
	argv?.some((a) => a.startsWith("--full")) ?? false;

/**
 * @param {{ argv: string[]|null|undefined, touched: boolean, full: boolean,
 *   lander: boolean, suite?: string, viaChanged?: boolean,
 *   fileFilters?: boolean }} launch
 * @returns {string}
 */
function kindOfLaunch({
	argv,
	touched,
	full,
	lander,
	suite = "vitest",
	viaChanged = false,
	fileFilters = false,
}) {
	if (touched) return "touched";
	if (suite === "pytest") return "pytest";
	const fullFlag = hasFullFlag(argv);
	if (lander && fullFlag) return "lander";
	if (full || fullFlag) return "full";
	if (argv?.includes("--adopt")) return "adopt";
	if (argv?.includes("--changed") || viaChanged) return "changed";
	if (!argv) return fileFilters ? "named" : "bare";
	const named =
		argv.includes("--retest") ||
		argv.includes("-t") ||
		argv.some((a) => !a.startsWith("-"));
	return named ? "named" : "bare";
}

/**
 * @param {RunRow} m
 * @returns {string}
 */
const kindOf = (m) =>
	kindOfLaunch({
		argv: m.argv,
		touched: Boolean(m.scope?.touched),
		full: ranFull(m, hasFullFlag(m.argv)),
		lander: Boolean(m.lander),
		suite: m.suite,
		viaChanged: Boolean(m.scope?.viaChanged),
		fileFilters: Boolean(m.scope?.fileFilters?.length),
	});

/**
 * @param {RunRow} m
 * @returns {string|null}
 */
function fullCauseOf({ argv, scope }) {
	const flag = argv?.find((a) => a.startsWith("--full="));
	if (flag) return flag.slice("--full=".length);
	if (scope?.fullCause) return scope.fullCause;
	return argv?.includes("--full") ? "bare --full" : null;
}

/** @param {RunRow} m @param {boolean} green */
function verdictOf(m, green) {
	if (m.ceilingKill) return "killed";
	if (m.stalled) return "stalled";
	return green ? "green" : "red";
}

/** @param {RunRow["scope"]} scope */
const scopeFields = (scope) => ({
	resolvedFiles: scope?.resolvedFiles ?? null,
	leftOut: scope?.leftOut ?? null,
	...(scope?.boundedFrom ? { boundedFrom: scope.boundedFrom } : {}),
	touchedBase: scope?.touchedBase ?? null,
	wholeSlot: scope?.wholeSlot === true,
	ranFiles: scope?.modulesRun ?? null,
	...scope?.prep,
});

/**
 * @param {RunRow} m
 * @param {{ green: boolean, origin: import("./run-origin.mts").OriginFields }} where
 */
function buildLedgerLine(m, { green, origin }) {
	const kind = kindOf(m);
	const fullCause =
		kind === "full" || kind === "lander" ? fullCauseOf(m) : null;
	return {
		startedAt: m.startedAt ?? null,
		at: m.at ?? new Date().toISOString(),
		durationMs: m.durationMs ?? null,
		kind,
		...(fullCause ? { fullCause } : {}),
		verdict: verdictOf(m, green),
		suite: m.suite ?? "vitest",
		session: m.sessionId ?? null,
		lander: m.lander === true,
		sha: m.sha,
		treeAtEnd: m.treeAtEnd ?? null,
		argv: m.argv ?? null,
		...scopeFields(m.scope),
		cachedFiles: Array.isArray(m.cached) ? m.cached.length : null,
		memory: m.memory ?? null,
		...(m.admission ? { admission: m.admission } : {}),
		...(typeof m.machine?.load1AtStart === "number"
			? { load1AtStart: m.machine.load1AtStart }
			: {}),
		...origin,
	};
}

/** @param {string} tree */
const headSha = (tree) =>
	gitRead(["rev-parse", "HEAD"], tree)?.trim() || "unknown";

/** @param {string} root */
const ledgerFile = (root) => path.join(markersDir(root), RUN_LEDGER);

/** @param {string} ledger */
function noteRow(ledger) {
	const note = process.env[ROW_NOTE_ENV];
	if (!note) return;
	try {
		fs.appendFileSync(note, `${ledger}\n`);
	} catch (e) {
		process.stderr.write(
			`run-ledger: the queue's note was not signed (${caught(e).message}), so this run will show twice in ${ledger}\n`,
		);
	}
}

/**
 * @param {string} root
 * @param {Record<string, unknown> & { at: string }} row
 * @returns {boolean}
 */
function appendRow(root, row) {
	const ledger = ledgerFile(root);
	const landed = appendRetained(
		ledger,
		{ ...row, repo: path.basename(root) },
		RETAIN_MS,
	);
	if (landed) noteRow(ledger);
	return landed;
}

/** @param {string} root @param {RunRow} marker @param {boolean} green */
function appendLedgerLine(root, marker, green) {
	if (marker.refused) return;
	ignoreFailure(() =>
		appendRow(root, buildLedgerLine(marker, { green, origin: originFields() })),
	);
}

/**
 * @param {string} root
 * @param {string} tree
 * @param {{ suite: string, sessionId?: string|null, argv: string[],
 *   leftOut: string[],
 *   touchedBase: import("./test-pass-marker.js").TouchedBase,
 *   prep?: import("./run-prep.mts").RunPrep|null }} run
 */
function appendEmptyTouchedLine(
	root,
	tree,
	{ suite, sessionId, argv, leftOut, touchedBase, prep = null },
) {
	const at = new Date().toISOString();
	appendLedgerLine(
		root,
		{
			sha: headSha(tree),
			at,
			startedAt: at,
			durationMs: 0,
			suite,
			scope: {
				modulesRun: 0,
				modulesTotal: 0,
				tests: 0,
				skipped: 0,
				touched: true,
				resolvedFiles: 0,
				leftOut,
				touchedBase,
				...(prep ? { prep } : {}),
			},
			sessionId,
			argv,
		},
		true,
	);
}

module.exports = {
	ROW_NOTE_ENV,
	RUN_LEDGER,
	appendEmptyTouchedLine,
	appendLedgerLine,
	appendRow,
	headSha,
	kindOfLaunch,
	ledgerFile,
	noteRow,
};
