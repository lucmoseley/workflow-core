const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { hostRoot } = require("./host-root.js");
const { guardDisabled } = require("./workflow-core-config.js");
const { caught } = require("./caught.js");
const { HOOK_GIT_TIMEOUT_MS } = require("./git.js");
const { logger, readPayload } = require("./entry-input.js");

/**
 * @typedef {typeof import("./hook-events.js").AFTER_EVENTS} AfterEvents
 * @typedef {"PreToolUse" | AfterEvents[number] | "UserPromptSubmit" | "SessionStart"} HookEvent
 * @typedef {object} Injection
 * @property {string[]} injectRules
 * @property {string[]} [skip]
 * @property {string} [prelude]
 * @property {string} [latchAfter]
 * @property {{ name: string, text: string }[]} [latchWrites]
 * @typedef {{ launch: { script: string, log: string } }} Launch
 * @typedef {{ context: string, latchWrites?: { name: string, text: string }[] }} Context
 * @typedef {{ deny: string, latchWrites?: { name: string, text: string }[] }} Deny
 * @typedef {Injection | Deny | Launch | Context} Decision
 * @typedef {import("./kit-context.js").KitContext} KitContext
 * @typedef {import("./kit-context.js").PortEnv} PortEnv
 */

function guardFile() {
	return path.basename(process.argv[1] || "guard");
}

/**
 * @param {unknown} named
 * @param {HookEvent} declared
 * @returns {HookEvent}
 */
const contextEvent = (named, declared) =>
	typeof named === "string" &&
	/** @type {readonly string[]} */ (
		require("./hook-events.js").AFTER_EVENTS
	).includes(named)
		? /** @type {HookEvent} */ (named)
		: declared;

/**
 * @param {HookEvent} event
 * @param {Record<string, unknown>} output
 */
function emit(event, output) {
	require("./write-fd.js").writeFd(
		1,
		JSON.stringify(require("./hook-envelope.js").envelope(event, output)),
	);
}

/**
 * @param {unknown} v
 */
const textOf = (v) => (typeof v === "string" ? v : "");

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} name
 */
const scratchDir = (env, name) => `${env.TMPDIR || "/tmp"}/wfc-${name}`;

/**
 * @param {string} dir
 */
function makeDir(dir) {
	try {
		fs.mkdirSync(dir, { recursive: true });
		return true;
	} catch {
		return false;
	}
}

/**
 * @param {string} text
 * @param {number} n
 * @returns {string[][]}
 */
function tabRecords(text, n) {
	const { trimEndRun } = require("./trim-run.mts");
	return text
		.split("\n")
		.slice(0, -1)
		.map((line) => {
			/** @type {string[]} */
			const out = [];
			let rest = trimEndRun(line.replace(/^\t+/, ""), "\t");
			while (out.length < n - 1) {
				const at = rest.indexOf("\t");
				if (at < 0) break;
				out.push(rest.slice(0, at));
				rest = rest.slice(at).replace(/^\t+/, "");
			}
			out.push(rest);
			while (out.length < n) out.push("");
			return out;
		});
}

/**
 * @param {Launch["launch"]} launch
 * @param {string} root
 * @param {(what: string, detail?: string) => void} log
 */
function startDetached({ script, log: logName }, root, log) {
	if (!path.isAbsolute(script))
		throw new Error(`launch script ${script} is no absolute path`);
	const { markersDir } = require("./marker-root.js");
	const fd = fs.openSync(path.join(markersDir(root), logName), "a");
	try {
		const child = spawn(process.env.WFC_NODE || process.execPath, [script], {
			detached: true,
			stdio: ["ignore", fd, fd],
		});
		child.on("error", (e) =>
			log(`${script} did not start — ${caught(e).message}`),
		);
		child.unref();
	} finally {
		fs.closeSync(fd);
	}
}

/**
 * @param {Record<string, unknown>} payload
 * @param {{ field: string | string[], top?: boolean }} where
 */
function subjectFor(payload, { field, top }) {
	const record = /** @type {Record<string, unknown> | undefined} */ (
		top ? payload : payload.tool_input
	);
	for (const f of [field].flat()) {
		const v = record?.[f];
		if (typeof v === "string" && v) return v;
	}
	return null;
}

/**
 * @param {HookEvent} event
 * @param {string} [byHand]
 */
function refuseIfRunByHand(event, byHand) {
	if (process.argv.length <= 2) return false;
	const instead = byHand
		? `; run ${require("./script-path.js").resolveScriptPaths(byHand)}`
		: "";
	require("./write-fd.js").writeFd(
		2,
		`${guardFile()}: a ${event} hook, which reads its payload on stdin and takes no arguments — refused before reading stdin, nothing done${instead}\n`,
	);
	process.exitCode = 1;
	return true;
}

/**
 * @template {object} P
 * @param {{ field: string, noun: string, event?: HookEvent,
 *   top?: boolean, name?: string, onThrow?: "refuse", byHand?: string,
 *   decide: (subject: string, ctx: KitContext & P) => Decision | null,
 *   ports?: (env: PortEnv) => P }} spec
 */
function run({
	field,
	noun,
	event = "PreToolUse",
	top,
	name,
	onThrow,
	byHand,
	decide,
	ports,
}) {
	if (refuseIfRunByHand(event, byHand)) return;
	let entryLog = logger(guardFile());
	try {
		const file = guardFile();
		const root = hostRoot(process.cwd(), { timeoutMs: HOOK_GIT_TIMEOUT_MS });
		entryLog = logger(file, root);
		if (guardDisabled(name ?? file, { root })) return;
		const payload = readPayload(noun, entryLog);
		if (!payload) return;
		const subject = subjectFor(payload, { field, top });
		if (subject === null)
			return entryLog(`no ${field} in payload — ${noun} allowed unchecked`);
		/** @type {PortEnv} */
		const env = { root, payload, log: entryLog };
		const { kitContext, sharedReaders } = require("./kit-context.js");
		const own = ports ? ports(env) : /** @type {P} */ ({});
		const ctx = kitContext(env, sharedReaders(root, entryLog));
		const judge =
			onThrow === "refuse"
				? require("./refuse-on-throw.js").refuseOnThrow(file, decide)
				: decide;
		const decision = judge(subject, { ...ctx, ...own });
		if (!decision) return;
		if (
			event !== "PreToolUse" &&
			("deny" in decision || "injectRules" in decision)
		)
			return entryLog(
				`a ${event} guard answered a PreToolUse decision — dropped`,
			);
		const { render, writeLatches } = require("./guard-render.js");
		const out = render(decision, {
			...env,
			name: file,
			corePaths: ctx.corePaths,
		});
		if (out.launch) return startDetached(out.launch, root, entryLog);
		if (out.deny)
			emit(event, {
				permissionDecision: "deny",
				permissionDecisionReason: out.deny,
			});
		else if (out.context)
			emit(contextEvent(payload.hook_event_name, event), {
				additionalContext: out.context,
			});
		writeLatches(env, out.latches);
	} catch (e) {
		entryLog(`guard threw — allowed unchecked: ${caught(e).message}`);
	}
}

module.exports = {
	emit,
	guardFile,
	makeDir,
	run,
	scratchDir,
	subjectFor,
	tabRecords,
	textOf,
};
