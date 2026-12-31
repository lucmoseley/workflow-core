const { execFile, spawn } = require("node:child_process");
const path = require("node:path");
const { CHILD_MAX_BUFFER } = require("./child-buffer.mts");
const {
	NOT_STATED,
	PRINTING_FIX,
	RUNS_BY_DUE,
	REPAIR_STATES,
	SHAPE_STATES,
	parseVerdict,
} = require("./gate-check.js");
const { namesDuetRef } = require("./duet-dispatch.mts");
const { SINCE_SKEW_MS } = require("./gh.js");
const { readJsonLogged, writeJson } = require("./refill-json.js");
const { WATCH_CLOSED_LABEL } = require("./watch-label.js");
const { asObject, stringRecord } = require("./json-shape.mts");

// guess, workflow-core#2279
const GATE_SWEEP_MS = 30 * 60 * 1000;
// guess, workflow-core#3092
const JUDGE_EVERY_MS = 6 * 60 * 60 * 1000;
// guess, lucmoseley/mantahostels#3869
const REJUDGE_UNCHECKED_MS = 14 * 24 * 60 * 60 * 1000;
// guess, workflow-core#5696
const REJUDGE_UNMET_MS = 14 * 24 * 60 * 60 * 1000; // ruling:R7738-876
const ROOT_SWEEP_TIMEOUT_MS = GATE_SWEEP_MS;

// guess, workflow-core#6539
const CLOSE_MEMORY_MS = 7 * 24 * 60 * 60 * 1000;

const CHECK_GATES = path.join(__dirname, "..", "check-gates.js");
const NAMED_GATES = path.join(__dirname, "..", "named-gates.mts");
const RELEASE_DUE = path.join(__dirname, "..", "report-release-due.js");
// guess, workflow-core#5435
const RELEASE_DUE_TIMEOUT_MS = 2 * 60 * 1000;

/** @typedef {{root: string, number: number, prompt: string}} Judgement */

/** @typedef {Judgement & {gate: string|null, closes: number[]}} StoredJudgement */

/**
 * @typedef {object} GateStore
 * @property {Record<string, string>} readings
 * @property {Record<string, number>} queuedAt
 * @property {StoredJudgement[]} pending
 * @property {number|null} lastSweepAt
 * @property {Record<string, number>} closesSince
 * @property {Record<string, number>} closeQueuedAt
 * @property {Record<string, string>} parentQueuedLine
 */

/** @param {string} root @param {number} n */
const keyOf = (root, n) => `${root}#${n}`;

/** @typedef {{number: number, closed: boolean}} PromptRow */

/** @param {PromptRow} row */
const buildMetAct = ({ number, closed }) =>
	closed
		? `reopen it (gh issue reopen ${number}), claim it, remove its ${WATCH_CLOSED_LABEL} label, comment the evidence and strip the marker`
		: "comment the evidence and strip the marker";

/** @param {PromptRow} row */
const buildWatchNote = ({ closed }) =>
	closed
		? `, the issue closed under ${WATCH_CLOSED_LABEL}, so judge it unclaimed: claim-issue.js refuses a closed issue`
		: "";

/** @param {PromptRow} row */
const buildJudgementPrompt = (row) =>
	`/triage ${row.number} — its Gated on: reading changed${buildWatchNote(row)}. Run check-gates.js --issue ${row.number} and judge the reading against the condition: met, ${buildMetAct(row)}; unmet, leave the gate and end.`;

/** @param {string} state */
const buildRewriteStep = (state) =>
	SHAPE_STATES.has(state)
		? "rewrite the check: as its check-gates.js reading names"
		: `rewrite the check: so that it prints what it saw (for example ${PRINTING_FIX})`;

/** @param {PromptRow} row @param {string} state */
const buildRepairPrompt = (row, state) =>
	`/triage ${row.number} — its Gated on: check reads ${state}${buildWatchNote(row)}. Judge the condition by hand: met, ${buildMetAct(row)}; unmet, ${buildRewriteStep(state)}, run check-gates.js --issue ${row.number} to see it print, and end.`;

/** @param {PromptRow} row */
const buildUncheckedPrompt = (row) =>
	`/triage ${row.number} — its Gated on: line carries no check:${buildWatchNote(row)}. Judge the condition by hand: met, ${buildMetAct(row)}; unmet, leave the gate, and where one command could test the condition add it as the line's check: segment so that it prints what it saw (for example ${PRINTING_FIX}), run check-gates.js --issue ${row.number} to see it print, and end.`;

/** @param {PromptRow} row */
const buildDuePrompt = (row) =>
	`/triage ${row.number} — its Gated on: line's runs-by date has come${buildWatchNote(row)}. Run its check now on the data there is (the waived one, where a **Waived check:** line names it) and comment its result, or, where that data cannot judge it, put the waiver or the gate back to the founder as a priced round; then strip the gate line and end.`;

/** @param {number[]} closes */
const buildCloseClause = (closes) =>
	`${closes.map((c) => `#${c}`).join(", ")} closed and named it: re-read its gate against what that close did. A comment newer than the close already re-judged it, end without change; overtaken, comment the evidence and strip the gate line; still holding, leave it and end.`;

/**
 * @param {number} number
 * @param {string|null} gate
 * @param {number[]} closes
 */
function buildPendingPrompt(number, gate, closes) {
	if (closes.length === 0) return gate ?? `/triage ${number}`;
	const clause = buildCloseClause(closes);
	return gate === null
		? `/triage ${number} — ${clause}`
		: `${gate} Also, ${clause}`;
}

/** @param {string} state */
const buildStateSeen = (state) => `[${state}]`;

/** @param {unknown} raw @returns {Record<string, unknown>} */
const recordOf = (raw) => asObject(raw) ?? {};

/** @param {unknown} raw @returns {number[]} */
const closesOf = (raw) =>
	Array.isArray(raw)
		? raw.filter((c) => typeof c === "number" && Number.isInteger(c))
		: [];

/** @param {unknown} raw @returns {StoredJudgement[]} */
function judgementsOf(raw) {
	if (!Array.isArray(raw)) return [];
	return raw.flatMap((item) => {
		const { root, number, prompt, gate, closes } = recordOf(item);
		if (
			typeof root !== "string" ||
			typeof number !== "number" ||
			!Number.isInteger(number) ||
			typeof prompt !== "string"
		)
			return [];
		return [
			{
				root,
				number,
				prompt,
				gate: typeof gate === "string" || gate === null ? gate : prompt,
				closes: closesOf(closes),
			},
		];
	});
}

/** @param {unknown} raw @returns {Record<string, number>} */
function numberRecord(raw) {
	/** @type {Record<string, number>} */
	const out = {};
	for (const [k, v] of Object.entries(recordOf(raw)))
		if (typeof v === "number") out[k] = v;
	return out;
}

/**
 * @param {string} file
 * @param {(line: string) => void} log
 * @returns {GateStore}
 */
function readGateStore(file, log) {
	const raw = recordOf(readJsonLogged(file, log));
	return {
		readings: stringRecord(raw.readings),
		queuedAt: numberRecord(raw.queuedAt),
		pending: judgementsOf(raw.pending),
		lastSweepAt: typeof raw.lastSweepAt === "number" ? raw.lastSweepAt : null,
		closesSince: numberRecord(raw.closesSince),
		closeQueuedAt: numberRecord(raw.closeQueuedAt),
		parentQueuedLine: stringRecord(raw.parentQueuedLine),
	};
}

/**
 * @typedef {{number: number, closed: boolean, seen: string|null} & (
 *   {kind: "reading"} | {kind: "repair", state: string} | {kind: "unchecked"} | {kind: "due"}
 * )} SweptRow
 */

/**
 * @param {string} stdout
 * @returns {SweptRow[] | null}
 */
function sweptRows(stdout) {
	let rows;
	try {
		rows = recordOf(JSON.parse(stdout)).rows;
	} catch {
		return null;
	}
	if (!Array.isArray(rows)) return null;
	return rows.flatMap(
		/** @returns {SweptRow[]} */ (r) => {
			const { number, state, reading, condition, closed: raw } = recordOf(r);
			if (typeof number !== "number") return [];
			if (typeof condition === "string" && namesDuetRef(condition)) return [];
			const closed = raw === true;
			if (typeof state === "string" && REPAIR_STATES.has(state))
				return [
					{
						number,
						closed,
						seen: buildStateSeen(state),
						kind: "repair",
						state,
					},
				];
			if (state === RUNS_BY_DUE)
				return [{ number, closed, seen: buildStateSeen(state), kind: "due" }];
			if (state === NOT_STATED)
				return [
					{ number, closed, seen: buildStateSeen(state), kind: "unchecked" },
				];
			return [
				{
					number,
					closed,
					seen:
						state === "READING" && typeof reading === "string" ? reading : null,
					kind: "reading",
				},
			];
		},
	);
}

/** @param {SweptRow} row */
function buildPrompt(row) {
	switch (row.kind) {
		case "reading":
			return buildJudgementPrompt(row);
		case "repair":
			return buildRepairPrompt(row, row.state);
		case "unchecked":
			return buildUncheckedPrompt(row);
		case "due":
			return buildDuePrompt(row);
	}
}

/**
 * @param {SweptRow["kind"]} kind
 * @param {string} seen
 * @param {string|undefined} stored
 */
function changedBound(kind, seen, stored) {
	if (kind !== "reading") return JUDGE_EVERY_MS;
	const verdict = parseVerdict(seen);
	if (verdict === "unmet") return REJUDGE_UNMET_MS;
	if (
		verdict === "met" &&
		(stored === undefined || parseVerdict(stored) !== "met")
	)
		return 0;
	return JUDGE_EVERY_MS;
}

/**
 * @param {SweptRow} row
 * @param {string|undefined} stored
 * @param {number|undefined} last
 * @param {number} now
 * @returns {row is SweptRow & {seen: string}}
 */
function isDue(row, stored, last, now) {
	if (row.seen === null) return false;
	const unchanged = stored === row.seen;
	if (unchanged && row.kind !== "unchecked") return false;
	const bound = unchanged
		? REJUDGE_UNCHECKED_MS
		: changedBound(row.kind, row.seen, stored);
	return last === undefined || now - last >= bound;
}

/**
 * @param {StoredJudgement[]} pending
 * @param {string} root
 * @param {SweptRow} row
 */
function enqueue(pending, root, row) {
	setPending(pending, root, row.number, (j) => ({
		gate: buildPrompt(row),
		closes: j?.closes ?? [],
	}));
}

/**
 * @param {string} root
 * @param {number} number
 * @param {string|null} gate
 * @param {number[]} closes
 * @returns {StoredJudgement}
 */
const buildStoredJudgement = (root, number, gate, closes) => ({
	root,
	number,
	prompt: buildPendingPrompt(number, gate, closes),
	gate,
	closes,
});

/**
 * @param {StoredJudgement[]} pending
 * @param {string} root
 * @param {number} number
 * @param {(j: StoredJudgement|undefined) => {gate: string|null, closes: number[]}} next
 */
function setPending(pending, root, number, next) {
	const at = pending.findIndex((j) => j.root === root && j.number === number);
	const { gate, closes } = next(at < 0 ? undefined : pending[at]);
	const judgement = buildStoredJudgement(root, number, gate, closes);
	if (at < 0) pending.push(judgement);
	else pending[at] = judgement;
}

/**
 * @param {GateStore} store
 * @param {string} root
 * @param {SweptRow[]} rows
 * @param {number} now
 */
function withSweep(store, root, rows, now) {
	const gated = new Set(rows.map((r) => keyOf(root, r.number)));
	/** @param {string} k */
	const kept = (k) => !k.startsWith(`${root}#`) || gated.has(k);
	/** @type {Record<string, string>} */
	const readings = {};
	for (const [k, v] of Object.entries(store.readings))
		if (kept(k)) readings[k] = v;
	/** @type {Record<string, number>} */
	const queuedAt = {};
	for (const [k, v] of Object.entries(store.queuedAt))
		if (kept(k)) queuedAt[k] = v;
	const pending = store.pending.flatMap((j) => {
		if (kept(keyOf(j.root, j.number))) return [j];
		if (j.closes.length === 0) return [];
		return [buildStoredJudgement(j.root, j.number, null, j.closes)];
	});
	/** @type {number[]} */
	const queued = [];
	for (const row of rows) {
		const key = keyOf(root, row.number);
		if (!isDue(row, readings[key], queuedAt[key], now)) continue;
		readings[key] = row.seen;
		queuedAt[key] = now;
		queued.push(row.number);
		enqueue(pending, root, row);
	}
	return { store: { ...store, readings, queuedAt, pending }, queued };
}

/**
 * @typedef {{number: number, gateLine: string, parent: number|null, dateByParentOnly: boolean}} NamedRow
 * @typedef {{closing: number, closedAt: string, gated: NamedRow[]}} NamedClose
 */

/**
 * @param {string} stdout
 * @returns {{closes: NamedClose[], unread: number[]} | null}
 */
function parseNamedCloses(stdout) {
	let raw;
	try {
		raw = recordOf(JSON.parse(stdout));
	} catch {
		return null;
	}
	if (!Array.isArray(raw.closes)) return null;
	const closes = raw.closes.flatMap((c) => {
		const { closing, closedAt, gated } = recordOf(c);
		if (
			typeof closing !== "number" ||
			typeof closedAt !== "string" ||
			!Array.isArray(gated)
		)
			return [];
		return [
			{
				closing,
				closedAt,
				gated: gated.flatMap((g) => {
					const { number, gateLine, parent, dateByParentOnly } = recordOf(g);
					const line = typeof gateLine === "string" ? gateLine : "";
					if (namesDuetRef(line) || typeof number !== "number") return [];
					return [
						{
							number,
							gateLine: line,
							parent: typeof parent === "number" ? parent : null,
							dateByParentOnly: dateByParentOnly === true,
						},
					];
				}),
			},
		];
	});
	const unread = (Array.isArray(raw.unread) ? raw.unread : []).flatMap((u) => {
		const { closing } = recordOf(u);
		return typeof closing === "number" ? [closing] : [];
	});
	return { closes, unread };
}

/**
 * workflow-core#7473
 * @param {NamedClose[]} closes
 * @param {GateStore} store
 * @param {string} root
 * @param {SweptRow[]} rows
 */
function withoutUnmovedReadings(closes, store, root, rows) {
	const unmoved = new Set(
		rows
			.filter(
				(r) =>
					r.kind === "reading" &&
					r.seen !== null &&
					store.readings[keyOf(root, r.number)] === r.seen,
			)
			.map((r) => r.number),
	);
	return closes.map((c) => ({
		...c,
		gated: c.gated.filter((g) => !unmoved.has(g.number)),
	}));
}

/**
 * @param {Record<string, string>} lines
 * @param {string} root
 * @param {NamedRow} row
 */
function markParentLine(
	lines,
	root,
	{ number, gateLine, parent, dateByParentOnly },
) {
	if (parent === null) return true;
	const parentKey = `${keyOf(root, number)}<${parent}`;
	// workflow-core#8696
	if (dateByParentOnly && lines[parentKey] === gateLine) return false;
	lines[parentKey] = gateLine;
	return true;
}

/**
 * @param {GateStore} store
 * @param {string} root
 * @param {NamedClose[]} closes
 * @param {number} now
 */
function withCloses(store, root, closes, now) {
	/** @type {Record<string, number>} */
	const closeQueuedAt = {};
	for (const [k, at] of Object.entries(store.closeQueuedAt))
		if (now - at < CLOSE_MEMORY_MS) closeQueuedAt[k] = at;
	const parentQueuedLine = { ...store.parentQueuedLine };
	const pending = [...store.pending];
	/** @type {number[]} */
	const queued = [];
	for (const { closing, closedAt, gated } of closes)
		for (const row of gated) {
			const { number } = row;
			const key = `${keyOf(root, closing)}@${closedAt}>${number}`;
			if (closeQueuedAt[key] !== undefined) continue;
			closeQueuedAt[key] = now;
			const fresh = markParentLine(parentQueuedLine, root, row);
			if (
				!fresh &&
				!pending.some((j) => j.root === root && j.number === number)
			)
				continue;
			queued.push(number);
			setPending(pending, root, number, (j) => ({
				gate: j?.gate ?? null,
				closes: [...(j?.closes ?? []), closing],
			}));
		}
	return {
		store: {
			...store,
			pending,
			closeQueuedAt,
			parentQueuedLine,
			closesSince: { ...store.closesSince, [root]: now },
		},
		queued,
	};
}

/**
 * @param {string} file
 * @param {{root: string, issues: number[]}[]} tried
 * @param {(line: string) => void} log
 */
function dropTried(file, tried, log) {
	const store = readGateStore(file, log);
	const pending = store.pending.filter(
		(j) => !tried.some((t) => t.root === j.root && t.issues.includes(j.number)),
	);
	if (pending.length !== store.pending.length)
		writeJson(file, { ...store, pending });
}

/**
 * @param {string} file
 * @param {{root: string, number: number, seen: string, now: number}} judged
 * @param {(line: string) => void} log
 */
function recordJudged(file, { root, number, seen, now }, log) {
	const store = readGateStore(file, log);
	const key = keyOf(root, number);
	writeJson(file, {
		...store,
		readings: { ...store.readings, [key]: seen },
		queuedAt: { ...store.queuedAt, [key]: now },
		pending: store.pending.filter(
			(j) => !(j.root === root && j.number === number),
		),
	});
}

/**
 * @param {string} script
 * @param {string[]} args
 * @param {{root: string, env: NodeJS.ProcessEnv, exitMatters: boolean}} run
 * @returns {Promise<{stdout: string} | {error: string}>}
 */
function runJson(script, args, { root, env, exitMatters }) {
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [script, ...args], {
			cwd: root,
			env,
			stdio: ["ignore", "pipe", "ignore"],
			timeout: ROOT_SWEEP_TIMEOUT_MS,
		});
		let stdout = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (d) => {
			if (stdout.length < CHILD_MAX_BUFFER) stdout += d;
		});
		child.on("error", (err) => resolve({ error: err.message }));
		child.on("close", (code, signal) => {
			if (signal) resolve({ error: `killed by ${signal}` });
			else if (exitMatters && code !== 0) resolve({ error: `exited ${code}` });
			else resolve({ stdout });
		});
	});
}

/**
 * @param {string} root
 * @param {{env: NodeJS.ProcessEnv, script?: string}} opts
 * @returns {Promise<{stdout: string} | {error: string}>}
 */
function runCheckGates(root, { env, script = CHECK_GATES }) {
	return runJson(script, ["--json"], { root, env, exitMatters: false });
}

/**
 * @param {string} root
 * @param {{env: NodeJS.ProcessEnv, since: number, script?: string}} opts
 * @returns {Promise<{stdout: string} | {error: string}>}
 */
function runNamedGates(root, { env, since, script = NAMED_GATES }) {
	return runJson(script, ["--since", new Date(since).toISOString()], {
		root,
		env,
		exitMatters: true,
	});
}

/**
 * @param {string} root
 * @param {{env: NodeJS.ProcessEnv, script?: string}} opts
 * @returns {Promise<string|null>}
 */
function runReleaseDue(root, { env, script = RELEASE_DUE }) {
	return new Promise((resolve) => {
		execFile(
			process.execPath,
			[script],
			{
				cwd: root,
				env: { ...env, WFC_REPO_ROOT: root },
				encoding: "utf8",
				timeout: RELEASE_DUE_TIMEOUT_MS,
			},
			(err, stdout, stderr) => {
				const out = `${stdout}${stderr}`.trim();
				const said = /\b(Filed|Refreshed)\b/.test(out);
				if (!err && !said) return resolve(null);
				resolve(`release-due in ${root}: ${out || err?.message}`);
			},
		);
	});
}

/**
 * @param {{file: string,
 *   runRoot: (root: string) => Promise<{stdout: string} | {error: string}>,
 *   runCloses: (root: string, since: number) => Promise<{stdout: string} | {error: string}>,
 *   log: (line: string) => void, cadenceMs: number}} deps
 */
function gateSweeper({ file, runRoot, runCloses, log, cadenceMs }) {
	/** @type {Promise<void>|null} */
	let inFlight = null;

	/** @param {string} root @param {SweptRow[]|null} rows @param {number} now */
	async function sweepCloses(root, rows, now) {
		const since =
			(readGateStore(file, log).closesSince[root] ?? now - cadenceMs) -
			SINCE_SKEW_MS;
		const r = await runCloses(root, since);
		const read = "error" in r ? null : parseNamedCloses(r.stdout);
		if (read === null) {
			log(
				`close sweep in ${root}: ${"error" in r ? r.error : "no closes in named-gates.mts's envelope"}; retried next sweep`,
			);
			return;
		}
		if (read.unread.length > 0)
			log(
				`close sweep in ${root}: closed ${read.unread.map((n) => `#${n}`).join(", ")} could not be read, so the gates they name were not queued`,
			);
		const before = readGateStore(file, log);
		const { store, queued } = withCloses(
			before,
			root,
			withoutUnmovedReadings(read.closes, before, root, rows ?? []),
			now,
		);
		writeJson(file, store);
		if (queued.length > 0)
			log(
				`close sweep in ${root}: a closed issue names gated ${queued.map((n) => `#${n}`).join(", ")}; judgement queued`,
			);
	}

	/** @param {string[]} roots @param {number} now */
	async function sweep(roots, now) {
		for (const root of roots) {
			const r = await runRoot(root);
			const rows = "error" in r ? null : sweptRows(r.stdout);
			await sweepCloses(root, rows, now);
			if (rows === null) {
				log(
					`gate sweep in ${root}: ${"error" in r ? r.error : "no rows in check-gates.js's envelope"}; readings kept`,
				);
				continue;
			}
			const { store, queued } = withSweep(
				readGateStore(file, log),
				root,
				rows,
				now,
			);
			writeJson(file, store);
			if (queued.length > 0)
				log(
					`gate sweep in ${root}: reading or repair state changed, or an unchecked gate came due, on ${queued.map((n) => `#${n}`).join(", ")}; judgement queued`,
				);
		}
	}

	return {
		busy: () => inFlight !== null,
		/**
		 * @param {string[]} roots
		 * @param {number} now
		 * @returns {Promise<void>|null}
		 */
		startIfDue(roots, now) {
			if (inFlight !== null) return null;
			const store = readGateStore(file, log);
			if (store.lastSweepAt !== null && now - store.lastSweepAt < cadenceMs)
				return null;
			writeJson(file, { ...store, lastSweepAt: now });
			const started = sweep(roots, now).finally(() => {
				inFlight = null;
			});
			inFlight = started;
			return started;
		},
	};
}

module.exports = {
	GATE_SWEEP_MS,
	dropTried,
	gateSweeper,
	readGateStore,
	recordJudged,
	runCheckGates,
	runNamedGates,
	runReleaseDue,
};
