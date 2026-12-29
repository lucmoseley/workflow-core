#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const crypto = require("node:crypto");
const { coreRoot, scriptPath } = require("./lib/script-path.js");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { caught, orFallback } = require("./lib/caught.js");
const { now } = require("./lib/clock.js");
const { noop } = require("./lib/noop.js");

const stamp = () => new Date(now()).toISOString();
const { readOwnIdentity, readProcStartOf } = require("./lib/arbiter-proc.js");
const {
	TRIM_PROMPT,
	buildChildLimits,
	chromeOutcome,
	chromeStandingLines,
	createTabTally,
	isBlankTab,
} = require("./lib/chrome-child.js");
const {
	MAX_SCREENS,
	desktopOutcome,
	desktopStandingLines,
	readActTiers,
} = require("./lib/desktop-child.mts");
const { startExecutor } = require("./lib/desktop-executor.mts");
const { createHelper, emptySummary } = require("./lib/desktop-helper.mts");
const { serveHelper } = require("./lib/desktop-server.mts");
const { spawnGitSync } = require("./lib/git.js");
const { hostRoot } = require("./lib/host-root.js");
const { shellQuote } = require("./lib/sh-quote.mts");
const { toWin } = require("./lib/windows-host.js");
const { UUID } = require("./lib/session-uuid.js");
const {
	deleteRecord,
	readRecord,
	writeRecord,
} = require("./lib/chrome-child-store.js");
const { takeChromeTurn } = require("./lib/chrome-turn.mts");
const {
	closeEnded,
	closeOwn,
	closeSession,
	listHeld,
	isSettled,
	isShut,
	readOpenGroups,
	sweep,
} = require("./lib/chrome-close.js");
const {
	closeOpenedSince,
	readChromeState,
	restampLaunch,
	trackChildWindows,
} = require("./lib/chrome-windows.mts");
const {
	readChromeProfiles,
	seatProfile,
	wakeChromeProfile,
} = require("./lib/chrome-profile.mts");
const {
	STREAM_ARGS,
	interruptWaitMs,
	startStreamChild,
	trimCaps,
} = require("./lib/chrome-stream.js");
const { parseGroupHwnd } = require("./lib/chrome-groups.mts");
const { readSessionTabs } = require("./lib/chrome-session-tabs.mts");
const { usedMarker } = require("./lib/chrome-used-marker.mts");
const { fromEnv } = require("./lib/session-id.js");
const { sessionRoot } = require("./lib/session-root.mts");
const { claudeBin } = require("./lib/claude-bin.js");
const { exitWith, parseOrExit, usageRefusal } = require("./lib/cli-args.js");
const { configDirs } = require("./lib/arbiter-store.js");
const { configDir } = require("./lib/config-dir.js");
const {
	JUDGE_REFUSED_EXIT,
	JUDGE_TIMEOUT_EXIT,
	judgeArgs,
} = require("./lib/gate-judge-mode.js");
const { LEVELS } = require("./lib/model-table.js");
const { buildSeatEnv } = require("./lib/seat-claude.js");
const { realKey } = require("./lib/deref.js");
const {
	buildLoginRemedy,
	launchAuthRefusal,
	NOT_LOGGED_IN,
	OUT_OF_TIME,
} = require("./lib/launch-auth.js");
const { buildChildLaunch, readJobSeatKey } = require("./lib/overflow-key.js");
const { spawnOutliving } = require("./lib/user-scope.js");
const { writeFd } = require("./lib/write-fd.js");
const { isObject } = require("./lib/json-shape.mts");

const USAGE = [
	`usage: node ${scriptPath("claude-child.js")} usage --config-dir <dir>`,
	`       node ${scriptPath("claude-child.js")} chrome --config-dir <dir> --pages <1-6> --prompt-file <f> [--schema <json>] [--hand-over]`,
	`       node ${scriptPath("claude-child.js")} chrome-close (--session <uuid> [--trap] | --own | --sweep | --held)`,
	`       node ${scriptPath("claude-child.js")} desktop --config-dir <dir> --screens <1-6> --prompt-file <f> [--browser-profile <dir>]`,
	`       node ${scriptPath("claude-child.js")} judge --config-dir <dir> --timeout-ms <n> --model <m> [--effort <level>] --schema <json> < prompt`,
].join("\n");

// workflow-core#1070 guess
const USAGE_TIMEOUT_MS = 60_000;
const MAX_PAGES = 6;

/**
 * @param {string} message
 * @param {1 | 2 | typeof JUDGE_TIMEOUT_EXIT | typeof JUDGE_REFUSED_EXIT} code
 * @returns {never}
 */
function fail(message, code) {
	writeFd(2, `claude-child: ${message}\n`);
	process.exit(code);
}

/**
 * @param {string} message
 * @returns {never}
 */
function refuseUsage(message) {
	return exitWith(usageRefusal(USAGE, `claude-child: ${message}`));
}

/** @param {string} seat */
const isSeat = (seat) => configDirs().some((s) => realKey(s) === realKey(seat));

/** @param {string | true | undefined} given */
function seatOrFail(given) {
	if (typeof given !== "string" || given === "")
		refuseUsage("--config-dir is required.");
	if (!isSeat(given))
		refuseUsage(
			`--config-dir '${given}' is not one of this machine's seats: ${configDirs().join(", ")}.`,
		);
	return given;
}

/**
 * @param {"--pages" | "--screens"} flag
 * @param {string | true | undefined} given
 * @param {number} max
 */
function countOrFail(flag, given, max) {
	const n = Number(given);
	if (typeof given !== "string" || !/^\d+$/.test(given) || n < 1)
		refuseUsage(`${flag} is a whole number from 1 to ${max}.`);
	if (n > max)
		refuseUsage(
			`${flag} is at most ${max} a child; split the task over several children.`,
		);
	return n;
}

/** @param {string | true | undefined} given */
function promptOrFail(given) {
	if (typeof given !== "string" || given === "")
		refuseUsage("--prompt-file is required.");
	try {
		return fs.readFileSync(given, "utf8");
	} catch (e) {
		return fail(
			`could not read the prompt file ${given} (${caught(e).message}).`,
			1,
		);
	}
}

/**
 * @param {string} name
 * @returns {string}
 */
function readyDir(name) {
	let dir = os.tmpdir();
	try {
		const { username, uid } = os.userInfo();
		dir = path.join(dir, `wfc-${name}-${username}`);
		fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
		const stat = fs.lstatSync(dir);
		if (!stat.isDirectory() || stat.uid !== uid)
			throw new Error("it is not this user's own directory");
	} catch (e) {
		throw new Error(
			`the child's working directory ${dir} could not be made ready (${caught(e).message}).`,
			{ cause: e },
		);
	}
	return dir;
}

/**
 * @param {string} name
 * @returns {string}
 */
function emptyDir(name) {
	const dir = readyDir(name);
	try {
		for (const entry of fs.readdirSync(dir))
			fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
	} catch (e) {
		throw new Error(
			`the child's working directory ${dir} could not be emptied (${caught(e).message}).`,
			{ cause: e },
		);
	}
	return dir;
}

/** @param {string | true | undefined} given */
function timeoutOrFail(given) {
	const ms = Number(given);
	if (typeof given !== "string" || !/^\d+$/.test(given) || ms < 1)
		refuseUsage("--timeout-ms is a whole number of milliseconds, 1 or more.");
	return ms;
}

/** @param {string | true | undefined} given */
function modelOrFail(given) {
	if (typeof given !== "string" || !given.trim())
		refuseUsage("--model names the judge's model, such as sonnet or opus.");
	return /** @type {string} */ (given);
}

/** @param {string | true | undefined} given */
function judgeEffortOrFail(given) {
	if (given === undefined) return;
	if (typeof given !== "string" || !LEVELS.includes(given))
		refuseUsage(`--effort is one of ${LEVELS.join(", ")}.`);
	return /** @type {string} */ (given);
}

/** @param {string | true | undefined} given */
function schemaOrFail(given) {
	const schema =
		typeof given === "string"
			? orFallback(() => JSON.parse(given), null)
			: null;
	if (!isObject(schema))
		refuseUsage("--schema is the answer's JSON schema, a JSON object.");
	return /** @type {object} */ (schema);
}

/**
 * @param {string} sessionId
 */
function startTrapCloser(sessionId) {
	spawnOutliving(
		process.execPath,
		[__filename, "chrome-close", "--session", sessionId, "--trap"],
		{ stdio: "ignore" },
	).unref();
}

/** @typedef {import("./lib/chrome-child-store.js").ChildRecord} ChildRecord */

/**
 * @param {string} sessionId
 * @param {string} seat
 * @param {string | null} profile
 * @returns {ChildRecord}
 */
function firstRecord(sessionId, seat, profile) {
	const me = readOwnIdentity();
	const record = {
		sessionId,
		seat,
		profile,
		session: fromEnv(),
		launcherPid: me.pid,
		launcherStart: me.procStart,
		childPid: null,
		childStart: null,
		startedAt: stamp(),
		attempts: 0,
	};
	writeRecord(record);
	return record;
}

/**
 * @param {ChildRecord} record
 * @param {number} pid
 * @param {string[]} said
 */
function recordChild(record, pid, said) {
	record.childPid = pid;
	record.childStart = readProcStartOf(pid);
	try {
		writeRecord(record);
	} catch (e) {
		said.push(
			`could not write the child's pid to its record (${caught(e).message}).`,
		);
	}
}

/**
 * @typedef {import("./lib/chrome-child.js").CutShort} CutShort
 * @typedef {import("./lib/chrome-child.js").Ended} Ended
 * @typedef {Record<string, unknown>} Row
 * @typedef {ReturnType<typeof startStreamChild>} StreamRun
 * @typedef {{stdout: string, stderr: string, exit: number}} Outcome
 */

/**
 * @template {Ended} E
 * @typedef {{
 *   sessionId: string,
 *   bin: string,
 *   args: string[],
 *   opts: import("node:child_process").SpawnOptions,
 *   prompt: string,
 *   limitMs: number,
 *   onRow: (row: Row) => void,
 *   setup: () => Promise<string | null>,
 *   spawned: (pid: number) => void,
 *   afterTurn: (run: StreamRun, first: {row: Row | undefined,
 *     cappedAtMs: number | undefined}) => Promise<E>,
 *   report: (ending: CutShort | E, row: Row | undefined) => Outcome | Promise<Outcome>,
 * }} StreamChild
 */

const TRAPPED = /** @type {const} */ (["SIGTERM", "SIGINT", "SIGHUP"]);

/** @param {(signal: NodeJS.Signals) => void} onSignal */
function trapSignals(onSignal) {
	for (const signal of TRAPPED) process.on(signal, onSignal);
	return () => {
		for (const signal of TRAPPED) process.off(signal, onSignal);
	};
}

/**
 * @template {Ended} E
 * @param {StreamChild<E>} child
 */
async function runStreamChild(child) {
	/** @type {Row | undefined} */
	let row;
	let reported = false;
	/** @param {CutShort | E} ending */
	const report = (ending) => {
		if (reported) return null;
		reported = true;
		const out = child.report(ending, row);
		if (out instanceof Promise) return out.then(print);
		print(out);
		return null;
	};
	/** @param {CutShort} ending */
	const cut = (ending) => {
		const done = report(ending);
		if (!(done instanceof Promise)) process.exit();
		done.then(
			() => process.exit(),
			(e) => fail(caught(e).message, 1),
		);
	};
	/** @type {StreamRun | undefined} */
	let started;
	trapSignals((signal) => {
		process.exitCode = 1;
		if (!started)
			return cut({
				kind: "failed",
				why: `no child was launched: ${signal} ended its setup.`,
			});
		started.signalGroup("SIGTERM");
		cut({ kind: "killed", signal });
	});
	const why = await child.setup();
	if (reported) return;
	if (why !== null) return cut({ kind: "failed", why });
	const run = startStreamChild(
		child.bin,
		[...child.args, "--session-id", child.sessionId],
		child.opts,
		child.onRow,
	);
	run.child.on("error", (e) =>
		cut({ kind: "failed", why: `the child did not finish (${e.message}).` }),
	);
	started = run;
	if (run.child.pid) child.spawned(run.child.pid);
	run.send(child.prompt);
	const first = await run.turn({
		capMs: child.limitMs,
		graceMs: interruptWaitMs(),
	});
	row = first.result;
	const ended = await child.afterTurn(run, {
		row,
		cappedAtMs: first.capped ? child.limitMs : undefined,
	});
	await report(ended);
}

/**
 * @typedef {import("./lib/chrome-child.js").OpenTab} OpenTab
 * @typedef {import("./lib/chrome-child.js").ChromeEnded
 *   & {held: OpenTab[]}} ChromeRan
 */

/**
 * @param {{bin: string, args: string[], env: NodeJS.ProcessEnv, seat: string,
 *   prompt: string, limitMs: number, handOver: boolean,
 *   notes: readonly string[],
 *   chromeBefore: ReturnType<typeof readChromeState>}} launch
 * @returns {StreamChild<ChromeRan>}
 */
function chromeChild({
	bin,
	args,
	env,
	seat,
	prompt,
	limitMs,
	handOver,
	notes,
	chromeBefore,
}) {
	const sessionId = crypto.randomUUID();
	const said = [...notes];
	const profile = seatProfile(seat);
	const tally = createTabTally();
	const windows = trackChildWindows(chromeBefore, {
		profile,
		session: fromEnv(),
		child: sessionId,
	});
	/** @type {ChildRecord | undefined} */
	let record;
	/** @type {number[]} */
	let heldWindows = [];

	/**
	 * @param {Partial<ChildRecord>} [over]
	 */
	const keep = (over = {}) => {
		const tabs = tally.left();
		try {
			const kept = readRecord(sessionId) ?? record;
			if (kept) writeRecord({ ...kept, tabs, seen: tally.seen(), ...over });
		} catch (e) {
			// workflow-core#5386
			said.push(`could not update the child's record (${caught(e).message}).`);
		}
		return tabs;
	};

	/** @param {StreamRun} run */
	const trimToHeld = async (run) => {
		if (tally.left().length > 1 && !run.gone) {
			run.send(TRIM_PROMPT);
			await run.turn(trimCaps());
		}
		const left = tally.left();
		return left.length === 1 && left.every(isBlankTab) ? [] : left;
	};

	const dropGroup = () => {
		const left = keep();
		try {
			const { outcome, reason } = closeEnded(sessionId);
			if (isSettled(outcome)) return [];
			said.push(
				`the child's tab group was not deleted (${reason ?? outcome}); the session-start sweep tries again.`,
			);
			return isShut(outcome) ? [] : left;
		} catch (e) {
			said.push(
				`the child's tab group was not deleted (${caught(e).message}).`,
			);
			return left;
		}
	};

	/** @param {OpenTab} heldTab */
	const holdGroup = (heldTab) => {
		keep();
		/** @type {string[]} */
		let groups = [];
		try {
			groups = readOpenGroups(sessionId);
		} catch (e) {
			said.push(
				`could not read the held tab's group (${caught(e).message}), so it is closed only while it shows a page the child listed.`,
			);
		}
		heldWindows = groups.map(parseGroupHwnd);
		keep({
			heldSince: stamp(),
			heldTab,
			groups,
			...(heldWindows.length > 0 ? { tabWindows: heldWindows } : {}),
		});
	};

	const claimWindows = () => {
		try {
			windows.claim();
		} catch (e) {
			// workflow-core#8515
			said.push(
				`could not record the child's Chrome window (${caught(e).message}).`,
			);
		}
	};

	/** @param {import("./lib/chrome-windows.mts").OpenedChrome} opened */
	const adoptWindow = (opened) => {
		try {
			windows.adopt(opened);
		} catch (e) {
			// workflow-core#8515
			said.push(
				`could not record the Chrome window opened for the child (${caught(e).message}).`,
			);
		}
	};

	/** @param {Row} row */
	const readRow = (row) => {
		const had = tally.left().length;
		const knew = tally.seen().length;
		tally.read(row);
		const has = tally.left().length;
		if (has !== had || tally.seen().length !== knew) keep();
		if (had === 0 && has > 0) claimWindows();
		if (had > 0 && has === 0) windows.passOver();
	};

	/** @param {boolean} sawEveryTab */
	const endGroup = (sawEveryTab) => {
		const isListedOut = sawEveryTab || !tally.hasCalled();
		if (isListedOut && tally.seen().length === 0 && tally.left().length === 0) {
			deleteRecord(sessionId);
			return [];
		}
		if (!sawEveryTab) claimWindows();
		return dropGroup();
	};

	/** @param {{kind: string, isAnswered: boolean, hasTabs: boolean}} ended */
	const closeWindows = ({ kind, isAnswered, hasTabs }) => {
		const sawEveryTab = isAnswered || kind === "failed";
		try {
			const end = windows.close({ sawEveryTab });
			said.push(...end.notes);
			if (hasTabs && end.tabWindows && heldWindows.length === 0)
				keep({ tabWindows: end.tabWindows });
		} catch (e) {
			// workflow-core#8515
			said.push(
				`could not close the child's Chrome windows (${caught(e).message}).`,
			);
		}
	};

	const startCloser = () => {
		try {
			startTrapCloser(sessionId);
		} catch (e) {
			// workflow-core#5386
			said.push(
				`no closer started (${caught(e).message}); the next session-start sweep deletes the tab group.`,
			);
		}
	};

	return {
		sessionId,
		bin,
		args,
		opts: { env },
		prompt,
		limitMs,
		onRow: readRow,
		async setup() {
			try {
				record = firstRecord(sessionId, seat, profile);
			} catch (e) {
				return `could not write the child's record (${caught(e).message}).`;
			}
			const why = await wakeChromeProfile(seat, {
				onOpened: adoptWindow,
				onLate: windows.expectLate,
				readState: windows.settleWake,
			});
			if (why !== null)
				said.push(`the seat's Chrome profile may not be loaded: ${why}.`);
			return null;
		},
		spawned(pid) {
			if (record) recordChild(record, pid, said);
		},
		async afterTurn(run, { row, cappedAtMs }) {
			const held = handOver && row ? await trimToHeld(run) : [];
			if (row && held.length === 0 && !run.gone) {
				const [status, signal] = await run.finish();
				const end = { status, signal, stopped: false, held };
				return { kind: "ended", cappedAtMs, ...end };
			}
			return { kind: "ended", cappedAtMs, ...(await stopOrWait(run)), held };
		},
		report(ending, row) {
			if (ending.kind === "failed" && record) deleteRecord(sessionId);
			const held = ending.kind === "ended" ? ending.held : [];
			const heldTab = held.at(-1);
			/** @type {OpenTab[]} */
			let left = [];
			if (heldTab) holdGroup(heldTab);
			else if (ending.kind === "killed") left = keep();
			else if (ending.kind === "ended") left = endGroup(Boolean(row));
			if (record)
				closeWindows({
					kind: ending.kind,
					isAnswered: Boolean(row),
					hasTabs: left.length + held.length > 0,
				});
			if (ending.kind === "killed") startCloser();
			return chromeOutcome({
				sessionId,
				row,
				left,
				held,
				ending,
				said,
				closeCommand: `node ${scriptPath("claude-child.js")} chrome-close --session ${sessionId}`,
			});
		},
	};
}

/**
 * @param {ReturnType<typeof startStreamChild>} run
 */
async function stopOrWait(run) {
	const stopped = !run.gone;
	const [status, signal] = stopped ? await run.stop() : await run.exited;
	return { stopped, status, signal };
}

const CHROME_NEEDS_LOGIN = "Claude Code keeps --chrome off on an API key";

/** @typedef {{bin: string, env: NodeJS.ProcessEnv, cwd: string}} Launch */

/**
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 * @param {string} [settings]
 * @param {number} [leftMs]
 * @returns {Launch & {args: string[]} | string}
 */
function buildAdmittedLaunch(cwd, env, settings, leftMs) {
	const bin = claudeBin(env);
	const args = settings === undefined ? [] : ["--settings", settings];
	return (
		launchAuthRefusal({ bin, env, cwd, settings, bg: false, leftMs }) ?? {
			bin,
			args,
			env,
			cwd,
		}
	);
}

/**
 * workflow-core#6831
 * @param {string} seat
 * @param {string} cwd
 * @param {string|null} loginNeed
 * @param {number} [leftMs]
 * @returns {Launch & {args: string[]} | string}
 */
function seatLaunch(seat, cwd, loginNeed, leftMs) {
	const seatEnv = buildSeatEnv(process.env, seat);
	if (loginNeed === null) {
		const child = buildChildLaunch(seat, seatEnv);
		if ("why" in child) return child.why;
		return buildAdmittedLaunch(cwd, child.env, child.settings, leftMs);
	}
	const launch = buildAdmittedLaunch(cwd, seatEnv, undefined, leftMs);
	if (typeof launch !== "string" || !launch.includes(NOT_LOGGED_IN))
		return launch;
	const job = readJobSeatKey(seat, seatEnv);
	if ("why" in job)
		return `The overflow job's seat cannot be told: ${job.why}. ${launch}`;
	if (job.keyVar === null) return launch;
	return `${seat} is this overflow job's seat (key=${job.keyVar}), and \`claude auth status\` there reads authMethod "none", so it has no claude.ai login. This child cannot bill the job's key instead: ${loginNeed}. ${buildLoginRemedy(seat)} Or run this from a session on a plan seat.`;
}

function closeOwnGroup() {
	const sid = fromEnv();
	if (!sid) return refuseUsage("--own needs CLAUDE_CODE_SESSION_ID.");
	const pages = readSessionTabs({}, sid);
	if (!pages) return fail(`no transcript of session ${sid} was found.`, 1);
	const seat = configDir();
	const end = closeOwn(
		{ sessionId: sid, seat, profile: seatProfile(seat) },
		pages,
	);
	if (end.exit === 0)
		fs.rmSync(usedMarker(sessionRoot(sid), sid), { force: true });
	return end;
}

/** @param {Record<string, string | true>} flags */
function runChromeClose(flags) {
	if (flags["--config-dir"] !== undefined)
		refuseUsage("chrome-close takes no --config-dir: a record names its seat.");
	const session = flags["--session"];
	const forms = [session, flags["--own"], flags["--sweep"], flags["--held"]];
	if (forms.filter((f) => f !== undefined).length !== 1)
		refuseUsage(
			"chrome-close takes one of --session, --own, --sweep or --held.",
		);
	if (flags["--trap"] && session === undefined)
		refuseUsage("--trap goes with --session.");
	let end;
	if (session !== undefined) {
		if (typeof session !== "string" || !UUID.test(session))
			refuseUsage(`--session '${session}' is not a session id.`);
		end = closeSession(session, { trap: flags["--trap"] === true });
	} else if (flags["--own"]) end = closeOwnGroup();
	else if (flags["--sweep"]) end = sweep();
	else end = listHeld();
	writeFd(1, `${JSON.stringify(end.line)}\n`);
	process.exitCode = end.exit;
}

/** @param {Outcome} out */
function print(out) {
	writeFd(2, out.stderr);
	writeFd(1, out.stdout);
	process.exitCode = out.exit;
}

/** @param {string} why */
const printUnlaunched = (why) =>
	print(
		chromeOutcome({
			sessionId: crypto.randomUUID(),
			row: undefined,
			left: [],
			held: [],
			ending: { kind: "failed", why },
			said: [],
			closeCommand: "",
		}),
	);

/**
 * @param {string} seat
 * @param {Record<string, string | true>} flags
 */
async function launchChrome(seat, flags) {
	const limits = buildChildLimits(
		countOrFail("--pages", flags["--pages"], MAX_PAGES),
		"WFC_CHROME_CHILD_LIMIT_MS",
	);
	const handOver = flags["--hand-over"] === true;
	const prompt = promptOrFail(flags["--prompt-file"]);
	const schema =
		flags["--schema"] === undefined ? null : schemaOrFail(flags["--schema"]);
	const launch = seatLaunch(seat, process.cwd(), CHROME_NEEDS_LOGIN);
	if (typeof launch === "string") return fail(launch, 1);
	const { bin, env } = launch;
	const untrap = trapSignals((signal) => {
		printUnlaunched(`no child was launched: ${signal} ended the wait.`);
		process.exit();
	});
	const turn = await takeChromeTurn({
		say: (line) => writeFd(2, `claude-child: ${line}\n`),
	});
	const chromeBefore = readChromeState();
	const sid = fromEnv();
	if (sid && !handOver && !(turn.ok && !turn.waited))
		restampLaunch({
			root: sessionRoot(sid),
			sid,
			launched: turn.ok,
			state: chromeBefore,
		});
	if (!turn.ok) return printUnlaunched(turn.why);
	untrap();
	return runStreamChild(
		chromeChild({
			bin,
			args: [
				"-p",
				"--chrome",
				"--tools",
				"",
				"--allowedTools",
				"mcp__claude-in-chrome__*",
				"--disallowedTools",
				"mcp__claude-in-chrome__file_upload",
				"--max-turns",
				String(limits.maxTurns),
				...STREAM_ARGS,
				...(schema ? ["--json-schema", JSON.stringify(schema)] : []),
				"--append-system-prompt",
				chromeStandingLines(handOver, limits),
			],
			env,
			seat,
			prompt,
			limitMs: limits.limitMs,
			handOver,
			notes: turn.notes,
			chromeBefore,
		}),
	);
}

/** @param {string | true | undefined} given */
function profileOrFail(given) {
	if (given === undefined) return null;
	if (typeof given !== "string" || !/^[A-Za-z0-9 ]+$/.test(given))
		return refuseUsage(
			"--browser-profile is a Chrome profile directory, such as 'Profile 3'.",
		);
	const read = readChromeProfiles();
	if ("why" in read)
		return fail(
			`--browser-profile cannot be checked: ${read.why}, so no profile is known to be Chrome's.`,
			1,
		);
	if (!Object.hasOwn(read.profiles, given))
		return refuseUsage(
			`--browser-profile '${given}' is not a profile in Chrome's Local State; its profiles are ${Object.keys(read.profiles).join(", ") || "none"}.`,
		);
	return given;
}

function actTiersOrFail() {
	const file = path.join(
		coreRoot(),
		".claude",
		"skills",
		"browser-ladder",
		"SKILL.md",
	);
	try {
		return readActTiers(fs.readFileSync(file, "utf8"));
	} catch (e) {
		return fail(
			`could not read the desktop child's tier table from ${file} (${caught(e).message}). Restore the section in that file, then launch again.`,
			1,
		);
	}
}

/**
 * @param {string} runId
 */
function desktopRunDir(runId) {
	const root = hostRoot();
	const scratch = path.join(root, ".claude", "tmp");
	const ignored =
		spawnGitSync(["check-ignore", "-q", path.join(scratch, "desktop")], {
			cwd: root,
		}).status === 0;
	const dir = ignored
		? path.join(scratch, "desktop", runId)
		: path.join(readyDir("desktop"), runId);
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	return dir;
}

/** @param {string} runId */
const desktopSocket = (runId) =>
	path.join(readyDir("desktop-sock"), `${runId}.sock`);

/**
 * @param {{launch: Launch & {args: string[]}, runDir: string,
 *   socket: string, screens: number, profile: string | null,
 *   actTiers: string, prompt: string}} desktop
 * @returns {StreamChild<Ended>}
 */
function desktopChild({
	launch,
	runDir,
	socket,
	screens,
	profile,
	actTiers,
	prompt,
}) {
	const helperWord = shellQuote(path.join(__dirname, "desktop-helper.mts"));
	const limits = buildChildLimits(screens, "WFC_DESKTOP_CHILD_LIMIT_MS");
	/** @type {Awaited<ReturnType<typeof startExecutor>> | undefined} */
	let executor;
	/** @type {ReturnType<typeof createHelper> | undefined} */
	let helper;
	/** @type {{close: () => Promise<void>} | undefined} */
	let server;
	/** @type {ReturnType<typeof readChromeState> | undefined} */
	let chromeBefore;
	const sessionId = crypto.randomUUID();
	return {
		sessionId,
		bin: launch.bin,
		args: [
			"-p",
			"--restricted",
			"--strict-mcp-config",
			"--tools",
			"Bash,Read",
			"--allowedTools",
			`Bash(node ${helperWord}:*)`,
			`Read(/${runDir}/**)`,
			"--permission-mode",
			"dontAsk",
			"--max-turns",
			String(limits.maxTurns),
			...STREAM_ARGS,
			"--append-system-prompt",
			desktopStandingLines(helperWord, profile !== null, limits, actTiers),
			...launch.args,
		],
		opts: {
			env: {
				...launch.env,
				WFC_DESKTOP_SOCKET: socket,
				WFC_DESKTOP_RUN: runDir,
			},
			cwd: runDir,
		},
		prompt,
		limitMs: limits.limitMs,
		onRow: noop,
		async setup() {
			if (profile !== null) chromeBefore = readChromeState();
			try {
				executor = await startExecutor();
				helper = createHelper({
					executor,
					runDir,
					browserProfile: profile,
					toWin,
				});
				server = await serveHelper(helper, socket);
			} catch (e) {
				return `the desktop helper did not start (${caught(e).message}).`;
			}
			return null;
		},
		spawned: noop,
		async afterTurn(run, { row, cappedAtMs }) {
			if (run.gone) await run.exited;
			else if (row) await run.finish();
			else await run.stop();
			return { kind: "ended", cappedAtMs };
		},
		async report(ending, row) {
			const summary = helper ? await helper.summary() : emptySummary();
			if (chromeBefore) closeChromeOpened(summary, chromeBefore);
			await server?.close();
			executor?.close();
			fs.rmSync(socket, { force: true });
			return desktopOutcome({ sessionId, row, summary, ending, said: [] });
		},
	};
}

/**
 * @param {import("./lib/desktop-helper.mts").DesktopSummary} summary
 * @param {ReturnType<typeof readChromeState>} before
 */
function closeChromeOpened(summary, before) {
	const only = new Set(
		summary.windowsLeftOpen
			.filter((w) => w.process.toLowerCase() === "chrome.exe")
			.map((w) => w.hwnd),
	);
	const { closed, notes } = closeOpenedSince(before, { only });
	const gone = new Set(closed);
	summary.windowsLeftOpen = summary.windowsLeftOpen.filter(
		(w) => !gone.has(w.hwnd),
	);
	summary.notes.push(...notes);
}

/**
 * @param {string} seat
 * @param {Record<string, string | true>} flags
 */
async function launchDesktop(seat, flags) {
	const screens = countOrFail("--screens", flags["--screens"], MAX_SCREENS);
	const prompt = promptOrFail(flags["--prompt-file"]);
	const profile = profileOrFail(flags["--browser-profile"]);
	const actTiers = actTiersOrFail();
	const runId = crypto.randomBytes(6).toString("hex");
	const runDir = desktopRunDir(runId);
	const launch = seatLaunch(seat, runDir, null);
	if (typeof launch === "string") return fail(launch, 1);
	return runStreamChild(
		desktopChild({
			launch,
			runDir,
			socket: desktopSocket(runId),
			screens,
			profile,
			actTiers,
			prompt,
		}),
	);
}

/** @type {Record<string, (seat: string, flags: Record<string, string | true>) => Promise<void>>} */
const LAUNCHERS = { chrome: launchChrome, desktop: launchDesktop };

/**
 * @param {number|undefined} boundMs
 * @param {number} startedAt
 */
const msLeft = (boundMs, startedAt) =>
	boundMs === undefined
		? undefined
		: Math.max(1, boundMs - (Date.now() - startedAt));

/**
 * @param {string} why
 * @param {1 | typeof JUDGE_REFUSED_EXIT} refusedExit
 */
const exitOfRefusal = (why, refusedExit) =>
	why.includes(OUT_OF_TIME) ? JUDGE_TIMEOUT_EXIT : refusedExit;

async function main() {
	const startedAt = Date.now();
	const { command, flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: { "--config-dir": "value" },
		commands: {
			usage: { usage: USAGE },
			chrome: {
				usage: USAGE,
				flags: {
					"--pages": "value",
					"--prompt-file": "value",
					"--schema": "value",
					"--hand-over": "boolean",
				},
			},
			"chrome-close": {
				usage: USAGE,
				flags: {
					"--session": "value",
					"--trap": "boolean",
					"--own": "boolean",
					"--sweep": "boolean",
					"--held": "boolean",
				},
			},
			judge: {
				usage: USAGE,
				flags: {
					"--timeout-ms": "value",
					"--model": "value",
					"--effort": "value",
					"--schema": "value",
				},
			},
			desktop: {
				usage: USAGE,
				flags: {
					"--screens": "value",
					"--prompt-file": "value",
					"--browser-profile": "value",
				},
			},
		},
	});
	if (command === "chrome-close") return runChromeClose(flags);
	const seat = seatOrFail(flags["--config-dir"]);
	const launcher = LAUNCHERS[String(command)];
	if (launcher) return launcher(seat, flags);

	/** @type {string[]} */
	let args;
	/** @type {import("node:child_process").SpawnSyncOptions} */
	let opts = {};
	/** @type {number | undefined} */
	let boundMs;
	/** @type {string | null} */
	let loginNeed = "/usage reads plan bars, which an API key has none of";
	/** @type {1 | typeof JUDGE_REFUSED_EXIT} */
	let refusedExit = 1;
	if (command === "judge") {
		loginNeed = null;
		refusedExit = JUDGE_REFUSED_EXIT;
		boundMs = timeoutOrFail(flags["--timeout-ms"]);
		args = judgeArgs({
			model: modelOrFail(flags["--model"]),
			effort: judgeEffortOrFail(flags["--effort"]),
			schema: schemaOrFail(flags["--schema"]),
		});
		let cwd;
		try {
			cwd = emptyDir("gate-judge");
		} catch (e) {
			return fail(caught(e).message, JUDGE_REFUSED_EXIT);
		}
		opts = { stdio: "inherit", cwd, killSignal: "SIGKILL" };
	} else {
		args = ["-p", "/usage", "--permission-mode", "manual"];
		opts = {
			stdio: ["ignore", "inherit", "inherit"],
			timeout: USAGE_TIMEOUT_MS,
		};
	}

	const cached =
		command === "usage"
			? ` Read the cached bars instead: node ${scriptPath("allowance.js")} --config-dir ${seat}`
			: "";
	const launch = seatLaunch(
		seat,
		typeof opts.cwd === "string" ? opts.cwd : process.cwd(),
		loginNeed,
		msLeft(boundMs, startedAt),
	);
	if (typeof launch === "string")
		return fail(`${launch}${cached}`, exitOfRefusal(launch, refusedExit));
	const { bin, env } = launch;
	if (boundMs !== undefined) opts.timeout = msLeft(boundMs, startedAt);
	const r = spawnSync(bin, [...launch.args, ...args], { ...opts, env });
	if (
		boundMs !== undefined &&
		r.error &&
		"code" in r.error &&
		r.error.code === "ETIMEDOUT"
	)
		fail(
			`the child was killed at its ${boundMs} ms bound.`,
			JUDGE_TIMEOUT_EXIT,
		);
	if (r.error)
		fail(`the child did not finish (${r.error.message}).${cached}`, 1);
	if (r.signal) fail(`the child was killed by ${r.signal}.`, 1);
	process.exitCode = r.status ?? 1;
}

main().catch((/** @type {unknown} */ e) => fail(caught(e).message, 1));
