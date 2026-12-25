const { caught, orFallback } = require("./caught.js");
const { HOOK_GIT_TIMEOUT_MS } = require("./git.js");
const { withGitReadMemo } = require("./git-read-memo.js");
const { startEntryClock } = require("./hook-deadline.js");
const { declaredRunners, guardDisabled } = require("./workflow-core-config.js");
const { emit, guardFile } = require("./guard-entry.js");
const { runPassSteps, writeLatches } = require("./guard-render.js");
const { logger, readPayload } = require("./entry-input.js");
const { hostRoot, readGitDirs } = require("./host-root.js");
const { isAdmittedTo, readDispatchRows } = require("./guard-cores.js");
const { loadCores } = require("./guard-core-load.js");
const { hostAdapters } = require("./guard-host-ports.js");
const { JOIN, dispatch } = require("./guard-judge.js");
const { agentKey, latchPath } = require("./kit-context.js");
const { dataOrNull, readText } = require("./file-read.js");
const { checkSharedGit } = require("./shared-git-settings.mts");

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
	const settings =
		only === undefined && event === "PreToolUse" && payload.tool_name === "Bash"
			? sayGitSettings({ root, payload, log: entryLog })
			: "";
	const cores = admittedCores(event, payload, only, {
		log: entryLog,
		runners: () => declaredRunners(root),
	});
	if (
		only !== undefined &&
		cores.length === 0 &&
		!readDispatchRows(event).some((r) => r.name === only)
	)
		entryLog(`--only names no ${event} core: ${only} — nothing run`);
	const {
		output: judged,
		latches,
		stepSets,
	} = dispatch(cores, {
		payload,
		root,
		adapters: hostAdapters(root, entryLog),
		logFor: (name) => logger(name, root),
		disabled: (name) => guardDisabled(name, { root }),
		persistChars: () =>
			require("./rule-emission.js").readHookPersistChars() -
			(settings === "" ? 0 : settings.length + JOIN.length),
	});
	const output = withContext(settings, judged);
	if (output)
		emit(/** @type {import("./guard-entry.js").HookEvent} */ (event), output);
	for (const { latches: l, log } of latches)
		writeLatches({ root, payload, log }, l);
	for (const set of stepSets) runPassSteps(set);
}

/**
 * @param {string} said
 * @param {import("./guard-judge.js").Output | null} output
 */
const withContext = (said, output) =>
	said === ""
		? output
		: {
				...output,
				additionalContext: [said, output?.additionalContext]
					.filter(Boolean)
					.join(JOIN),
			};

/**
 * @param {import("./kit-context.js").PortEnv} env
 * @returns {string}
 */
function sayGitSettings(env) {
	const { root, payload, log } = env;
	const common =
		readGitDirs(root)?.commonDir ??
		orFallback(
			() => require("./git-file.js").readRepoCommonDir(root)?.common,
			null,
		);
	if (!common) return "";
	const key = agentKey(payload);
	/** @param {string} name */
	const latch = (name) => `shared-git.${name}`;
	const fresh = checkSharedGit(common, log).filter(
		({ name, text, isStanding }) =>
			!isStanding ||
			key === null ||
			dataOrNull(readText(latchPath(root, latch(name), key))) !== text,
	);
	if (fresh.length === 0) return "";
	writeLatches(
		env,
		fresh
			.filter((f) => f.isStanding)
			.map(({ name, text }) => ({ name: latch(name), text })),
	);
	return `THE SHARED REPOSITORY'S GIT SETTINGS WERE WRONG, read from ${common} before this command ran:\n${fresh.map((f) => `- ${f.text}`).join("\n")}`;
}

/**
 * @param {string} event
 * @param {Record<string, unknown>} payload
 * @param {string} [only]
 * @param {import("./guard-cores.js").AdmitReads} [reads]
 */
function admittedCores(event, payload, only, reads) {
	return loadCores(event, {
		keep: (row) =>
			(only === undefined || row.name === only) &&
			isAdmittedTo(row, payload, reads),
	});
}

module.exports = { admittedCores, runDispatch };
