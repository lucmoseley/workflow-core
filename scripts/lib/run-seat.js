const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { orFallback } = require("./caught.js");
const { asObject } = require("./json-shape.mts");
const { gitRead } = require("./dirty-tree.js");
const { readAncestorsOf } = require("./proc-stat.js");
const { subagentDirOf } = require("./transcript.js");

const SEAT_ENV = "WFC_RUN_SEAT";

// measured #7979: the Bash tool writes every call's stdout, foreground or not, to <tmp>/<project>/<session>/tasks/<id>.output
const TASK_FILE = /\/([^/]+)\/([^/]+)\/tasks\/(\w+)\.output$/;

/**
 * @typedef {{ project: string, session: string, id: string }} BashTask
 * @typedef {"main" | "linked"} CheckoutKind
 * @typedef {{ checkout: CheckoutKind | null, task: BashTask | null, atMs: number }} RunSeat
 * @typedef {"launched" | "moved" | false} Background
 */

// measured #7979: a run piped into `tail` has a pipe for stdout; the Bash tool's shell above it holds the task file
/**
 * @param {{ readLink?: (file: string) => string, pids?: () => number[] }} [options]
 * @returns {BashTask | null}
 */
function ownBashTask({
	readLink = fs.readlinkSync,
	pids = () => [process.pid, ...readAncestorsOf(process.pid)],
} = {}) {
	for (const pid of pids()) {
		const target = orFallback(() => readLink(`/proc/${pid}/fd/1`), "");
		const m = TASK_FILE.exec(target);
		if (m?.[1] && m[2] && m[3])
			return { project: m[1], session: m[2], id: m[3] };
	}
	return null;
}

/**
 * @param {string} cwd
 * @returns {CheckoutKind | null}
 */
function checkoutKind(cwd) {
	const dirs = gitRead(
		["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"],
		cwd,
	)
		?.trim()
		.split("\n");
	if (dirs?.length !== 2) return null;
	return dirs[0] === dirs[1] ? "main" : "linked";
}

/**
 * @param {string} dir
 * @param {number} sinceMs
 * @returns {string[]}
 */
function subagentFilesSince(dir, sinceMs) {
	return orFallback(() => fs.readdirSync(dir), /** @type {string[]} */ ([]))
		.filter((name) => name.endsWith(".jsonl"))
		.map((name) => path.join(dir, name))
		.filter((file) =>
			orFallback(() => fs.statSync(file).mtimeMs >= sinceMs, false),
		);
}

/**
 * @param {BashTask} task
 * @param {{ configDir?: string, sinceMs?: number }} [options]
 * @returns {Background | null}
 */
function taskBackground(
	task,
	{
		configDir = process.env.CLAUDE_CONFIG_DIR ||
			path.join(os.homedir(), ".claude"),
		sinceMs = 0,
	} = {},
) {
	const main = path.join(
		configDir,
		"projects",
		task.project,
		`${task.session}.jsonl`,
	);
	const launched = new RegExp(`running in background with ID: ${task.id}\\b`);
	const moved = `moved to the background (ID: ${task.id})`;
	let read = false;
	for (const file of [
		main,
		...subagentFilesSince(subagentDirOf(main), sinceMs),
	]) {
		const text = orFallback(() => fs.readFileSync(file, "utf8"), null);
		if (text === null) continue;
		read = true;
		if (launched.test(text)) return "launched";
		if (text.includes(moved)) return "moved";
	}
	return read ? false : null;
}

/**
 * @param {{ env?: NodeJS.ProcessEnv, cwd?: string, task?: () => BashTask | null, now?: () => number }} [options]
 */
function pinRunSeat({
	env = process.env,
	cwd = process.cwd(),
	task = ownBashTask,
	now = Date.now,
} = {}) {
	/** @type {RunSeat} */
	const seat = {
		checkout: checkoutKind(cwd),
		task: task(),
		atMs: now(),
	};
	env[SEAT_ENV] = JSON.stringify(seat);
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {RunSeat | null}
 */
function readRunSeat(env = process.env) {
	const raw = orFallback(
		/** @returns {unknown} */ () => JSON.parse(env[SEAT_ENV] ?? ""),
		null,
	);
	const seat = asObject(raw);
	if (!seat) return null;
	const task = asObject(seat.task);
	return {
		checkout:
			seat.checkout === "main" || seat.checkout === "linked"
				? seat.checkout
				: null,
		task:
			typeof task?.project === "string" &&
			typeof task.session === "string" &&
			typeof task.id === "string"
				? { project: task.project, session: task.session, id: task.id }
				: null,
		atMs: Number.isFinite(seat.atMs) ? Number(seat.atMs) : 0,
	};
}

// measured #7979: a call can pass its timeout after its row is written, so `false` is the foreground at the write; `bashTask` resolves it later
/**
 * @param {RunSeat | null} seat
 * @returns {{ checkout: CheckoutKind | null, bashTask: string | null, background: Background | null }}
 */
function seatFields(seat) {
	return {
		checkout: seat?.checkout ?? null,
		bashTask: seat?.task?.id ?? null,
		background: seat?.task
			? taskBackground(seat.task, { sinceMs: seat.atMs })
			: null,
	};
}

module.exports = {
	SEAT_ENV,
	checkoutKind,
	ownBashTask,
	pinRunSeat,
	readRunSeat,
	seatFields,
	taskBackground,
};
