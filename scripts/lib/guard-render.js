const fs = require("node:fs");
const { caught } = require("./caught.js");
const { agentKey, bare, latchPath, warnId } = require("./kit-context.js");
const { trimEndRun } = require("./trim-run.mts");

const ruleText = () => require("./rule-text.js");

/**
 * @typedef {import("./guard-entry.js").Decision} Decision
 * @typedef {import("./guard-entry.js").Injection} Injection
 * @typedef {import("./guard-entry.js").Launch} Launch
 * @typedef {import("./kit-context.js").PortEnv} PortEnv
 */

/**
 * @param {string} reason
 * @param {string} prelude
 */
const refusal = (reason, prelude) =>
	prelude ? `${reason}\n\nThe guard also had this to say:\n${prelude}` : reason;

/**
 * @typedef {{ name: string, text: string }} Latch
 * @typedef {{ deny?: string, context?: string, launch?: Launch["launch"],
 *   latches: Latch[], droppedText?: string }} Rendered
 * @typedef {PortEnv & { name: string, room?: () => number,
 *   corePaths?: (text: string) => string }} RenderAt
 */

/**
 * @param {Decision} decision
 * @param {RenderAt} at
 * @returns {Rendered}
 */
function render(decision, at) {
	if ("launch" in decision) return { launch: decision.launch, latches: [] };
	if ("deny" in decision)
		return { deny: decision.deny, latches: decision.latchWrites ?? [] };
	if (!("context" in decision)) return renderInjection(decision, at);
	const context = respelled(decision.context, at.corePaths);
	if (!at.room || context.length <= at.room())
		return { context, latches: decision.latchWrites ?? [] };
	at.log("a core's context overran the persist room — dropped");
	return { latches: [], droppedText: context };
}

/**
 * @param {Decision} decision
 */
const hasOwnText = (decision) =>
	"context" in decision || ("injectRules" in decision && !!decision.prelude);

/**
 * @param {Injection} decision
 * @param {RenderAt} at
 * @returns {Rendered}
 */
function renderInjection(
	decision,
	{ payload, root, name, log, room, corePaths },
) {
	const { prelude: written = "" } = decision;
	const prelude = respelled(written, corePaths);
	const overRoom = !!prelude && !!room && prelude.length > room();
	if (overRoom) log("a core's prelude overran the persist room");
	const kept = overRoom ? "" : prelude;
	const flagged = overRoom ? { droppedText: prelude } : {};
	const key = agentKey(payload);
	if (!key) {
		log("no session_id in payload — rule injection skipped");
		return { ...(kept ? { context: kept } : {}), latches: [], ...flagged };
	}
	/** @type {{ cap: number, texts: Map<string, string> }} */
	let rules;
	try {
		rules = readRules(decision.injectRules, root);
	} catch (e) {
		return refuseUnreadable(e, { name, log, prelude });
	}
	const { cap, texts } = rules;
	const skipped = new Set((decision.skip ?? []).map(bare));
	const want = [...texts].filter(
		([id]) => !skipped.has(id) && !fs.existsSync(latchPath(root, id, key)),
	);
	if (want.length === 0 && !kept) return { latches: [], ...flagged };
	const fit = fitCap(kept, want, cap, room ? room() : Number.POSITIVE_INFINITY);
	if ("deny" in fit) {
		log(`rule fragment over the emission ceiling — refusing: ${fit.id}`);
		return {
			deny: refusal(overCapReason({ name, cap, root, ...fit }), prelude),
			latches: [],
		};
	}
	return {
		...(fit.out ? { context: fit.out } : {}),
		latches: [
			...fit.emitted.map((id) => ({ name: id, text: "" })),
			...(overRoom ? [] : ownLatches(decision)),
		],
		...flagged,
	};
}

/**
 * @param {{ name: string, id: string, bytes: number, cap: number, root: string }} over
 */
function overCapReason({ name, id, bytes, cap, root }) {
	const file = ruleText().fragmentPath(id, root);
	const own = Buffer.byteLength(
		trimEndRun(fs.readFileSync(file, "utf8"), "\n"),
	);
	const madeOf =
		bytes > own
			? `${own} of them ${file}'s own and ${bytes - own} added by its {rule:} includes, plugin-root script paths and qualified citations`
			: `from ${own} in ${file}`;
	return `${name}: rule id "${id}" resolves to ${bytes} bytes, ${madeOf}, over the ${cap}-byte emission ceiling, so it can never be injected. Shorten the fragment or what it includes, or split the rule.`;
}

/**
 * @param {string} text
 * @param {((text: string) => string) | undefined} corePaths
 */
const respelled = (text, corePaths) =>
	text && corePaths ? corePaths(text) : text;

/**
 * @param {string[]} ids
 * @param {string} root
 */
function readRules(ids, root) {
	const { readRuleText } = ruleText();
	const { readRuleCap } = require("./rule-emission.js");
	return {
		cap: ids.length > 0 ? readRuleCap() : Number.POSITIVE_INFINITY,
		texts: new Map(ids.map((id) => [bare(id), readRuleText(id, root)])),
	};
}

/**
 * @param {Injection} decision
 * @returns {Latch[]}
 */
const ownLatches = ({ latchAfter, latchWrites = [] }) => [
	...(latchAfter ? [{ name: warnId(latchAfter), text: "" }] : []),
	...latchWrites,
];

/**
 * @param {unknown} e
 * @param {{ name: string, log: (what: string) => void, prelude: string }} at
 * @returns {Rendered}
 */
function refuseUnreadable(e, { name, log, prelude }) {
	const msg = caught(e).message;
	const { RuleMissing } = ruleText();
	log(`rule fragment unreadable — refusing: ${msg}`);
	return {
		deny: refusal(
			e instanceof RuleMissing
				? `${name}: ${e.brief} This refusal holds whatever the guard's failure policy, until the fragment is restored from origin/main, or the change that removed it is reverted (mantahostels#1762).`
				: `${name}: ${msg}`,
			prelude,
		),
		latches: [],
	};
}

/**
 * @param {string} prelude
 * @param {[string, string][]} want
 * @param {number} cap
 * @param {number} room
 * @returns {{ out: string, emitted: string[] } | { deny: true, id: string, bytes: number }}
 */
function fitCap(prelude, want, cap, room) {
	let out = prelude;
	/** @type {string[]} */
	const emitted = [];
	for (const [id, text] of want) {
		const candidate = out ? `${out}\n\n${text}` : text;
		if (Buffer.byteLength(candidate) <= cap && candidate.length <= room) {
			out = candidate;
			emitted.push(id);
			continue;
		}
		if (emitted.length === 0 && Buffer.byteLength(text) > cap)
			return { deny: true, id, bytes: Buffer.byteLength(text) };
		break;
	}
	return { out, emitted };
}

/**
 * @param {PortEnv} env
 * @param {Latch[]} latches
 */
function writeLatches({ root, payload, log }, latches) {
	const key = agentKey(payload);
	if (!key) return;
	for (const { name, text } of latches) {
		try {
			fs.writeFileSync(latchPath(root, name, key), text);
		} catch {
			log(`latch ${name} unwritable — said again on the next trigger`);
		}
	}
}

/** @param {import("./guard-judge.js").PassStepSet} set */
function runPassSteps({ passSteps, log }) {
	for (const step of passSteps) {
		try {
			step();
		} catch (e) {
			log(`a step after the pass threw: ${caught(e).message}`);
		}
	}
}

module.exports = { hasOwnText, render, runPassSteps, writeLatches };
