const { caught } = require("./caught.js");
const { HOOK_GIT_TIMEOUT_MS } = require("./git.js");
const { withGitReadMemo } = require("./git-read-memo.js");
const { startEntryClock } = require("./hook-deadline.js");
const { guardDisabled } = require("./workflow-core-config.js");
const { emit, guardFile } = require("./guard-entry.js");
const { writeLatches } = require("./guard-render.js");
const { logger, readPayload } = require("./entry-input.js");
const { hostRoot } = require("./host-root.js");
const { isAdmittedTo, readDispatchRows } = require("./guard-cores.js");
const { loadCores } = require("./guard-core-load.js");
const { hostAdapters } = require("./guard-host-ports.js");
const { dispatch } = require("./guard-judge.js");

/**
 * @param {string} [only]
 */
function runDispatch(only) {
	withGitReadMemo(() => runEntry(only));
}

/** @param {string} [only] */
function runEntry(only) {
	const root = hostRoot(process.cwd(), { timeoutMs: HOOK_GIT_TIMEOUT_MS });
	if (guardDisabled(guardFile(), { root })) return;
	const entryLog = logger(guardFile(), root);
	let payload;
	try {
		payload = readPayload("call", entryLog);
	} catch (e) {
		entryLog(`${caught(e).message} — the entry exits non-zero`);
		throw e;
	}
	if (!payload) return;
	const event = String(payload.hook_event_name ?? "");
	startEntryClock(event);
	const cores = admittedCores(event, payload, only, entryLog);
	if (
		only !== undefined &&
		cores.length === 0 &&
		!readDispatchRows(event).some((r) => r.name === only)
	)
		entryLog(`--only names no ${event} core: ${only} — nothing run`);
	const { output, latches, stepSets } = dispatch(cores, {
		payload,
		root,
		adapters: hostAdapters(root, entryLog),
		logFor: (name) => logger(name, root),
		disabled: (name) => guardDisabled(name, { root }),
		persistChars: () => require("./rule-emission.js").readHookPersistChars(),
	});
	if (output)
		emit(/** @type {import("./guard-entry.js").HookEvent} */ (event), output);
	for (const { latches: l, log } of latches)
		writeLatches({ root, payload, log }, l);
	for (const set of stepSets) runSteps(set);
}

/** @param {import("./guard-judge.js").StepSet} set */
function runSteps({ steps, log }) {
	for (const step of steps) {
		try {
			step();
		} catch (e) {
			log(`a step after the pass threw: ${caught(e).message}`);
		}
	}
}

/**
 * @param {string} event
 * @param {Record<string, unknown>} payload
 * @param {string} [only]
 * @param {(what: string) => void} [log]
 */
function admittedCores(event, payload, only, log) {
	return loadCores(event, {
		keep: (row) =>
			(only === undefined || row.name === only) &&
			isAdmittedTo(row, payload, log),
	});
}

module.exports = { admittedCores, runDispatch };
