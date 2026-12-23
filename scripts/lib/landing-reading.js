const { caught, parseErrorText } = require("./caught.js");
const { now } = require("./check.js");
const { readCommitsBy } = require("./arbiter-ledger.js");
const { readTopLevel } = require("./git-tree.js");
const {
	commitStates,
	fetchedGit,
	buildStateLine,
} = require("./landing-status.js");
const { ownQueueRef } = require("./landing-refs.js");
const {
	buildHeldLine,
	buildUnreadLine,
	readHeldExit,
} = require("./landing-stall.js");
const { shaState } = require("./landing-wait.js");
const { isNetworkFault } = require("./network-fault.js");
const { buildQueueLine, queueGaugeOf } = require("./queue-gauge.js");
const { queueGit } = require("./queue-lander-adapters.js");
const { queueLogFile, readQueueRows } = require("./queue-log.js");
const {
	buildQueueRefLine,
	readQueueRefStates,
} = require("./queue-ref-status.js");

/**
 * @typedef {import("./landing-wait.js").Reading} Reading
 * @typedef {import("./landing-wait.js").ShaState} ShaState
 * @typedef {import("./landing-status.js").CommitState["kind"]} CommitKind
 * @typedef {import("./queue-ref-status.js").RefState["state"]} RefKind
 * @typedef {object} Site
 * @property {string} root
 * @property {string} cwd
 * @property {string} sessionId
 * @property {string|null} ledgerRoot
 * @property {(line: string) => void} fail
 */

/**
 * @param {Site} site
 * @param {readonly string[]} waited
 * @returns {Reading|import("./landing-wait.js").Fault}
 */
function readLanding(site, waited) {
	const { root, cwd, sessionId, ledgerRoot, fail } = site;
	const commits = ledgerRoot ? readCommitsBy(sessionId, ledgerRoot) : null;
	if (!commits) {
		fail(
			`the commit ledger of session ${sessionId} would not read; no state claimed`,
		);
		return { fault: 1, network: false };
	}
	/** @type {string[]} */
	const lines = [];
	/** @type {Map<string, CommitKind>} */
	const commitKinds = new Map();
	if (commits.length === 0)
		lines.push(`Session ${sessionId} made no commit here.`);
	const shas = [...new Set([...commits, ...waited])];
	if (shas.length > 0)
		try {
			const tree = readTopLevel(cwd) ?? root;
			const queue = ownQueueRef(tree, root);
			const git = fetchedGit(root, tree);
			for (const entry of commitStates(shas, git)) {
				lines.push(buildStateLine(entry, git.subjectOf(entry.sha), queue));
				commitKinds.set(entry.sha, entry.state.kind);
			}
		} catch (err) {
			const e = caught(err);
			fail(
				`could not read origin's main and queue refs: ${String(e.stderr || e.message).trim()}\nNo state claimed. Check \`git fetch origin\` works.`,
			);
			return { fault: 1, network: isNetworkFault(err) };
		}
	const refKinds = readQueueInto(lines, site);
	/** @type {Map<string, ShaState>} */
	const states = new Map();
	for (const sha of new Set([
		...commitKinds.keys(),
		...(refKinds?.keys() ?? []),
	])) {
		const s = shaState(commitKinds.get(sha), refKinds?.get(sha));
		if (s) states.set(sha, s);
	}
	return { lines, states, queueRead: refKinds !== null };
}

/**
 * @param {string[]} lines
 * @param {Site} site
 * @returns {Map<string, RefKind>|null}
 */
function readQueueInto(lines, { root, cwd, fail }) {
	try {
		/** @type {Map<string, RefKind>} */
		const refKinds = new Map();
		const refs = queueGit(root).refs();
		const rows = readQueueRows(queueLogFile(root));
		for (const s of readQueueRefStates(root, readTopLevel(cwd), refs, rows)) {
			lines.push(buildQueueRefLine(s));
			refKinds.set(s.sha, s.state);
		}
		const held = readHeldExit(root, now());
		if (held.kind === "held") lines.push(`held: ${buildHeldLine(held)}`);
		if (held.kind === "unread") fail(buildUnreadLine(held));
		lines.push(buildQueueLine(queueGaugeOf(refs.queue, rows, now())));
		return refKinds;
	} catch (err) {
		fail(`could not read the landing queue: ${parseErrorText(err)}`);
		return null;
	}
}

module.exports = { readLanding };
