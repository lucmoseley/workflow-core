/** @typedef {"opened"|"left"|"timeout"|"refused"|"killed"} QueueExitReason */
/** @typedef {"count"|"memory"|"windows"|"peer"|"turn"|"session-cap"} HeldLimb */

const path = require("node:path");
const { markersDir } = require("./marker-root.js");
const { DAY_MS, appendRetained } = require("./retained-jsonl.js");
const { repoRoot } = require("./test-pass-marker.js");

const QUEUE_EXIT_LOG = ".suite-queue-exits.jsonl";
const BACKGROUND_ENV = "WFC_QUEUE_BACKGROUND";
const SEED_OUTCOME_ENV = "WFC_TSC_SEED";
// guess, #1157
const QUEUE_EXIT_RETAIN_MS = 30 * DAY_MS;

/**
 * @param {string} root
 * @returns {string|null}
 */
function queueExitLogPath(root) {
	const canonical = repoRoot(root);
	return canonical ? path.join(markersDir(canonical), QUEUE_EXIT_LOG) : null;
}

/**
 * @param {{ file: string|null, kind: string, lane?: import("./part-suite-peak.js").PartKind, slotFree?: boolean, session: string|null, label: string, err: { write: (s: string) => unknown } }} waiter
 * @returns {(reason: QueueExitReason, waitMs: number, extra?: object) => void}
 */
function queueExitLogger({ file, kind, lane, slotFree, session, label, err }) {
	return (reason, waitMs, extra = {}) => {
		const landed = appendRetained(
			file,
			{
				at: new Date().toISOString(),
				waitS: Math.round(waitMs / 1000),
				reason,
				kind,
				...(lane === undefined ? {} : { lane }),
				...(slotFree === undefined ? {} : { slotFree }),
				session,
				empty: reason === "left",
				pid: process.pid,
				...(process.env[BACKGROUND_ENV] === "1" ? { background: true } : {}),
				...seedField(kind),
				...extra,
			},
			QUEUE_EXIT_RETAIN_MS,
		);
		if (!landed && file)
			err.write(
				`${label}: this exit was not logged to ${file}, so the daily queue-wait figure will not count it.\n`,
			);
	};
}

/**
 * #7297
 * @param {string} kind
 * @returns {{ seed?: string }}
 */
function seedField(kind) {
	const seed = process.env[SEED_OUTCOME_ENV];
	return kind === "tsc" && seed ? { seed } : {};
}

/** @param {{ background?: boolean }} e */
const isBackground = (e) => e.background === true;

/**
 * @param {{ session?: string | null, pid: number }} w
 */
const waitOwner = (w) => w.session ?? `(no session, pid ${w.pid})`;

/**
 * @param {[number, number][]} iv
 * @returns {number}
 */
function unionS(iv) {
	let ms = 0;
	let reach = Number.NEGATIVE_INFINITY;
	for (const [a, b] of [...iv].sort((x, y) => x[0] - y[0])) {
		ms += Math.max(0, b - Math.max(a, reach));
		reach = Math.max(reach, b);
	}
	return ms / 1000;
}

/**
 * @param {{ st: number, en: number, session?: string | null, pid: number }[]} waits
 * @param {number} from
 * @param {number} to
 * @returns {number}
 */
function sessionWallS(waits, from, to) {
	/** @type {Map<string, [number, number][]>} */
	const byOwner = new Map();
	for (const w of waits) {
		const st = Math.max(w.st, from);
		const en = Math.min(w.en, to);
		if (en <= st) continue;
		byOwner.set(waitOwner(w), [...(byOwner.get(waitOwner(w)) ?? []), [st, en]]);
	}
	return [...byOwner.values()].reduce((s, iv) => s + unionS(iv), 0);
}

module.exports = {
	BACKGROUND_ENV,
	isBackground,
	QUEUE_EXIT_RETAIN_MS,
	SEED_OUTCOME_ENV,
	sessionWallS,
	unionS,
	waitOwner,
	queueExitLogPath,
	queueExitLogger,
};
