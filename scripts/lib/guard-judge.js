// code-edges loads: guard-cores.json host

const fs = require("node:fs");
const path = require("node:path");

const { CORE_FAULT_TEXT } = require("./core-fault.js");
const { noop } = require("./noop.js");
const { caught } = require("./caught.js");
const { watchRepoFault } = require("./refuse-on-throw.js");
const { withGitReadMemo, withoutGitReadMemo } = require("./git-read-memo.js");
const { withScriptParseMemo } = require("./script-parse-memo.mts");
const { subjectFor } = require("./guard-entry.js");
const { hasOwnText, render } = require("./guard-render.js");
const { kitContext } = require("./kit-context.js");
const { sessionDir, sessionTree } = require("./host-root.js");
const { TreeUnresolved } = require("./tree-or.js");
const { corePath, isEnabledOn } = require("./guard-cores.js");
const { treePorts } = require("./guard-host-ports.js");
const { SCRATCH_DIR } = require("./scratch-dir.js");

/**
 * @typedef {import("./guard-render.js").Latch} Latch
 * @typedef {import("./core-contract.js").CoreDecision} CoreDecision
 * @typedef {import("./core-contract.js").Core} Core
 * @typedef {"deny" | "allow"} Permission
 * @typedef {{ permissionDecision: "deny", reason: string, context?: undefined,
 *   updatedInput?: undefined } | { permissionDecision?: "allow",
 *   context?: string, updatedInput?: Record<string, unknown> }} Part
 * @typedef {{ permissionDecision?: Permission,
 *   permissionDecisionReason?: string, additionalContext?: string,
 *   updatedInput?: Record<string, unknown> }} Output
 * @typedef {import("./guard-host-ports.js").TreePorts} TreePorts
 * @typedef {import("./guard-host-ports.js").Adapters} Adapters
 * @typedef {import("./core-contract.js").CoreContext} CoreContext
 */

const JOIN = "\n\n";

/**
 * @param {Part[]} parts
 * @returns {Output | null}
 */
function merge(parts) {
	/** @type {Output} */
	const out = {};
	const reasons = parts.flatMap((x) =>
		x.permissionDecision === "deny" ? [x.reason] : [],
	);
	if (reasons.length > 0) {
		out.permissionDecision = "deny";
		out.permissionDecisionReason = reasons.join(JOIN);
	} else if (parts.some((x) => x.permissionDecision === "allow")) {
		out.permissionDecision = "allow";
		const rewrite = parts.find((x) => x.updatedInput)?.updatedInput;
		if (rewrite) out.updatedInput = rewrite;
	}
	const context = parts.flatMap((x) => (x.context ? [x.context] : []));
	if (context.length > 0) out.additionalContext = context.join(JOIN);
	return Object.keys(out).length > 0 ? out : null;
}

/**
 * @typedef {{ payload: Record<string, unknown>, root: string,
 *   adapters: Adapters,
 *   logFor: (name: string) => (what: string, detail?: string) => void,
 *   disabled: (name: string) => boolean, persistChars: () => number }} DispatchEnv
 * @typedef {{ latches: Latch[], log: (what: string) => void }} LatchSet
 * @typedef {{ decision: CoreDecision, name: string,
 *   env: import("./kit-context.js").PortEnv }} Answer
 * @typedef {{ part?: Part, answer?: Answer }} Judgement
 * @typedef {{ part?: Part, latchSet?: LatchSet, droppedText?: string }} Outcome
 * @typedef {{ name: string, text: string }} Dropped
 * @typedef {{ parts: Part[], latches: LatchSet[], dropped: Dropped[] }} Fitted
 */

/**
 * @param {Core[]} cores
 * @param {DispatchEnv} env
 * @returns {{ output: Output | null, latches: LatchSet[] }}
 */
function dispatch(cores, env) {
	// #4127
	const scoped =
		env.payload.hook_event_name === "PostToolUse"
			? withoutGitReadMemo
			: withGitReadMemo;
	return scoped(() => withScriptParseMemo(() => judgeAndMerge(cores, env)));
}

/**
 * @param {Core[]} cores
 * @param {DispatchEnv} env
 * @returns {{ output: Output | null, latches: LatchSet[] }}
 */
function judgeAndMerge(cores, env) {
	const { payload, adapters, disabled } = env;
	const host = { disabled, moduleOn: adapters.moduleOn };
	const tree = lazyTree(payload, adapters, env.root);
	const judged = cores
		.filter((core) => isEnabledOn(core, host))
		.map((core) => runCore(core, env, tree));
	/** @type {{ file: string | null } | undefined} */
	let resolved;
	const overflow = () => {
		resolved ??= { file: overflowPath(payload, env.root) };
		return resolved.file;
	};
	const reserve = noticeRoom(judged, env.persistChars, overflow);
	const { parts, latches, dropped } = fitToCap(
		judged,
		() => env.persistChars() - reserve,
	);
	if (dropped.length > 0)
		parts.push({
			context: overRoomNotice(
				dropped.map((d) => d.name),
				writeOverflow(overflow(), dropped, env.logFor("guard-dispatch")),
			),
		});
	return { output: withChainNotice(merge(parts), payload), latches };
}

const CHAIN_NOTICE =
	"Nothing in this command ran: the refusal dropped all of it, the steps no guard named included. Rerun those too, not just the corrected step.";

/**
 * #7513
 * @param {Output | null} output
 * @param {Record<string, unknown>} payload
 * @returns {Output | null}
 */
function withChainNotice(output, payload) {
	if (
		output?.permissionDecision !== "deny" ||
		payload.hook_event_name !== "PreToolUse" ||
		payload.tool_name !== "Bash"
	)
		return output;
	const command = subjectFor(payload, { field: "command" });
	if (command === null || !holdsSeveral(command)) return output;
	return {
		...output,
		permissionDecisionReason: `${output.permissionDecisionReason}${JOIN}${CHAIN_NOTICE}`,
	};
}

/**
 * @param {string} command
 */
function holdsSeveral(command) {
	try {
		return require("./shell-parse.js").parseCommandWords(command).length > 1;
	} catch {
		return true;
	}
}

/**
 * @param {Record<string, unknown>} payload
 * @param {string} root
 * @returns {string | null}
 */
function overflowPath(payload, root) {
	const { scratchStem } = require("./scratch-stem.mts");
	const stem = scratchStem(
		typeof payload.session_id === "string" ? payload.session_id : "",
	);
	return stem && path.join(root, SCRATCH_DIR, `hook-overflow-${stem}.md`);
}

/**
 * @param {string | null} file
 * @param {Dropped[]} dropped
 * @param {(what: string) => void} log
 * @returns {string | null}
 */
function writeOverflow(file, dropped, log) {
	if (!file) {
		log("no session_id in payload — dropped advice unsaved");
		return null;
	}
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(
			file,
			`${dropped.map((d) => `## ${d.name}\n\n${d.text}`).join(JOIN)}\n`,
		);
		return file;
	} catch (e) {
		log(
			`dropped advice unsaved, the cap line names no file: ${caught(e).message}`,
		);
		return null;
	}
}

/**
 * @param {Judgement[]} judged
 * @param {() => number} cap
 * @param {() => string | null} overflow
 */
function noticeRoom(judged, cap, overflow) {
	const names = judged.flatMap(({ answer }) =>
		answer && hasOwnText(answer.decision) ? [answer.name] : [],
	);
	if (names.length === 0) return 0;
	const silent = judged.map(({ part, answer }) => ({
		part,
		answer: answer && {
			...answer,
			env: { ...answer.env, log: noop },
		},
	}));
	return fitToCap(silent, cap).dropped.length > 0
		? overRoomNotice(names, overflow()).length + JOIN.length
		: 0;
}

/**
 * @param {Judgement[]} judged
 * @param {() => number} cap
 * @returns {Fitted}
 */
function fitToCap(judged, cap) {
	/** @type {Fitted} */
	const fitted = { parts: [], latches: [], dropped: [] };
	let used = 0;
	for (const { part, answer } of judged) {
		const spent = used;
		/** @type {Outcome} */
		const outcome = answer
			? answered(answer, () => persistRoom(cap(), spent))
			: { part };
		if (answer && outcome.droppedText)
			fitted.dropped.push({ name: answer.name, text: outcome.droppedText });
		if (outcome.latchSet) fitted.latches.push(outcome.latchSet);
		if (!outcome.part) continue;
		fitted.parts.push(outcome.part);
		if (outcome.part.context) used = persistUsed(used, outcome.part.context);
	}
	return fitted;
}

/**
 * @param {number} cap
 * @param {number} used
 */
const persistRoom = (cap, used) => cap - used - (used > 0 ? JOIN.length : 0);

/**
 * @param {number} used
 * @param {string} context
 */
const persistUsed = (used, context) =>
	used + (used > 0 ? JOIN.length : 0) + context.length;

/**
 * @param {string[]} names
 * @param {string | null} file
 */
const overRoomNotice = (names, file) =>
	`Over the hook context cap, these guards' advice was dropped unread: ${names.join(", ")}.${file ? ` Read it in full in ${file}.` : ""}`;

/**
 * @param {Record<string, unknown>} payload
 * @param {Adapters} adapters
 * @param {string} root
 * @returns {() => TreePorts}
 */
function lazyTree(payload, adapters, root) {
	/** @type {{ ports: TreePorts } | { fault: Error } | undefined} */
	let found;
	return () => {
		found ??= resolveTree(payload, adapters, root);
		if ("fault" in found) throw found.fault;
		return found.ports;
	};
}

/**
 * @param {Record<string, unknown>} payload
 * @param {Adapters} adapters
 * @param {string} root
 * @returns {{ ports: TreePorts } | { fault: Error }}
 */
function resolveTree(payload, adapters, root) {
	const cwd = sessionDir(payload, adapters.fallbackCwd);
	const dir = sessionTree({ cwd });
	if (dir === null) return { fault: new TreeUnresolved(cwd) };
	return { ports: dir === root ? adapters : treePorts(dir) };
}

/**
 * @param {import("./core-contract.js").LoadedCore} core
 * @param {{ payload: Record<string, unknown>, root: string, adapters: Adapters,
 *   log: (what: string, detail?: string) => void }} env
 * @param {() => TreePorts} tree
 * @returns {CoreContext}
 */
function coreContext(core, { payload, root, adapters, log }, tree) {
	/** @type {import("./core-contract.js").HostBuilder | undefined} */
	const build = core.host && require(corePath(core.host)).buildHostPorts;
	const own = build ? build({ root, log }) : {};
	const session =
		typeof payload.session_id === "string" ? payload.session_id : "";
	return kitContext(
		{ root, payload, log },
		{
			...adapters,
			session,
			tree,
			...own,
		},
	);
}

/**
 * @param {Core} core
 * @param {DispatchEnv} env
 * @param {() => TreePorts} tree
 * @returns {Judgement}
 */
function runCore(core, { payload, root, adapters, logFor }, tree) {
	const log = logFor(core.name);
	if ("loadFault" in core) return { part: thrown(core, core.loadFault, log) };
	const subject = subjectFor(payload, core);
	if (subject === null) {
		log(
			`no ${[core.field].flat().join(" or ")} in payload — ${core.noun} allowed unchecked`,
		);
		return {};
	}
	let decision;
	/** @type {{ ctx: CoreContext, isRepoFault: (e: unknown) => boolean } | undefined} */
	let watched;
	try {
		watched = watchRepoFault(
			coreContext(core, { payload, root, adapters, log }, tree),
		);
		decision = core.decide(subject, watched.ctx);
	} catch (e) {
		if (watched?.isRepoFault(e)) {
			log(caught(e).message);
			return {};
		}
		return { part: thrown(core, caught(e).message, log) };
	}
	return decision
		? { answer: { decision, name: core.name, env: { payload, root, log } } }
		: {};
}

/**
 * @param {Answer} answer
 * @param {() => number} room
 * @returns {Outcome}
 */
function answered({ decision, name, env }, room) {
	const r = render(decision, { ...env, name, room });
	if (r.launch) {
		env.log("a dispatcher core answered a launch — dropped");
		return {};
	}
	const latchSet = { latches: r.latches, log: env.log };
	const base = r.droppedText
		? { latchSet, droppedText: r.droppedText }
		: { latchSet };
	if (r.deny)
		return { ...base, part: { permissionDecision: "deny", reason: r.deny } };
	const rewrite = decision.updatedInput
		? {
				permissionDecision: /** @type {const} */ ("allow"),
				updatedInput: decision.updatedInput,
			}
		: {};
	const part = { ...(r.context ? { context: r.context } : {}), ...rewrite };
	return Object.keys(part).length > 0 ? { ...base, part } : base;
}

/**
 * @param {Core} core
 * @param {string} msg
 * @param {(what: string) => void} log
 * @returns {Part | undefined}
 */
function thrown(core, msg, log) {
	if (core.failure !== "closed") {
		log(`core threw — allowed unchecked: ${msg}`);
		return;
	}
	log(`core threw — refused: ${msg}`);
	return {
		permissionDecision: "deny",
		reason: `${core.name} ${CORE_FAULT_TEXT}, and it fails closed: ${msg}`,
	};
}

module.exports = { CHAIN_NOTICE, coreContext, dispatch, lazyTree };
