import { readCommitsBy } from "./arbiter-ledger.js";
import { caught, parseErrorText } from "./caught.js";
import { now } from "./check.js";
import { readTopLevel } from "./git-tree.js";
import { ownQueueRef } from "./landing-refs.js";
import {
	buildHeldLine,
	buildUnreadLine,
	readHeldExit,
} from "./landing-stall.js";
import type { CommitState } from "./landing-status.js";
import { buildStateLine, commitStates, fetchedGit } from "./landing-status.js";
import type { Fault, Reading, ShaState } from "./landing-wait.js";
import { shaState } from "./landing-wait.js";
import { isNetworkFault } from "./network-fault.js";
import { buildQueueLine, queueGaugeOf } from "./queue-gauge.js";
import { queueGit } from "./queue-lander-adapters.js";
import { queueLogFile, readQueueRows } from "./queue-log.js";
import type { RefState } from "./queue-ref-status.js";
import { buildQueueRefLine, readQueueRefStates } from "./queue-ref-status.js";

interface Site {
	root: string;
	cwd: string;
	sessionId: string;
	ledgerRoot: string | null;
	fail: (line: string) => void;
}

export function readLanding(
	site: Site,
	waited: readonly string[],
): Reading | Fault {
	const { root, cwd, sessionId, ledgerRoot, fail } = site;
	const commits = ledgerRoot ? readCommitsBy(sessionId, ledgerRoot) : null;
	if (!commits) {
		fail(
			`the commit ledger of session ${sessionId} would not read; no state claimed`,
		);
		return { fault: 1, network: false };
	}
	const lines: string[] = [];
	const commitKinds = new Map<string, CommitState["kind"]>();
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
	const states = new Map<string, ShaState>();
	for (const sha of new Set([
		...commitKinds.keys(),
		...(refKinds?.keys() ?? []),
	])) {
		const s = shaState(commitKinds.get(sha), refKinds?.get(sha));
		if (s) states.set(sha, s);
	}
	return { lines, states, queueRead: refKinds !== null };
}

function readQueueInto(
	lines: string[],
	{ root, cwd, fail }: Site,
): Map<string, RefState["state"]> | null {
	try {
		const refKinds = new Map<string, RefState["state"]>();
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
