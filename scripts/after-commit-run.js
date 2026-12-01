#!/usr/bin/env node
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
	didNotRun,
	recordNotice,
} = require("./lib/after-commit-notice-host.js");
const { AFTER_ROWS, runAfterCommit } = require("./lib/after-commit-rows.js");
const { pidAlive } = require("./lib/arbiter-proc.js");
const { writeFileAtomic } = require("./lib/atomic-write.js");
const { caught, ignoreFailure, orFallback } = require("./lib/caught.js");
const { parseOrExit } = require("./lib/cli-args.js");
const { readText } = require("./lib/file-read.js");
const { scrubbedGitEnv } = require("./lib/git.js");
const { readTopLevel } = require("./lib/git-tree.js");
const { catchSignals, readHookGitDir } = require("./lib/hook-entry.js");
const {
	createIsolated,
	removeIsolated,
	sweepIsolated,
} = require("./lib/isolated-worktree.js");
const { fromEnv } = require("./lib/session-id.js");
const { sleepSync } = require("./lib/sleep-sync.mts");
const { writeFd } = require("./lib/write-fd.js");

const RUN_FILE = "wfc-after-commit.json";
const LOG_FILE = "wfc-after-commit.log";
const RUNNER = __filename;
// guess, #6226
const NICENESS = 10;
// guess, #6226: a superseded run records its notice and exits well inside it
const SUPERSEDE_WAIT_MS = 10_000;

/** @typedef {{ pid: number, commit: string }} RunRecord */

/**
 * @param {string} file
 * @returns {RunRecord | null}
 */
function readRun(file) {
	return orFallback(() => {
		/** @type {unknown} */
		const v = JSON.parse(fs.readFileSync(file, "utf8"));
		const r = /** @type {Partial<RunRecord>} */ (v);
		return typeof r.pid === "number" && typeof r.commit === "string"
			? { pid: r.pid, commit: r.commit }
			: null;
	}, null);
}

/**
 * @param {number} pid
 * @returns {boolean}
 */
function isRunner(pid) {
	return orFallback(
		() =>
			fs
				.readFileSync(`/proc/${pid}/cmdline`, "utf8")
				.includes(path.basename(RUNNER)),
		false,
	);
}

/**
 * @param {number} pid
 * @param {NodeJS.Signals} signal
 */
const signalGroup = (pid, signal) => {
	ignoreFailure(() => process.kill(-pid, signal));
	ignoreFailure(() => process.kill(pid, signal));
};

/**
 * @param {RunRecord} older
 * @returns {boolean}
 */
function killedOlder(older) {
	if (!isRunner(older.pid)) return false;
	signalGroup(older.pid, "SIGTERM");
	const until = Date.now() + SUPERSEDE_WAIT_MS;
	while (pidAlive(older.pid) && Date.now() < until) sleepSync(50);
	if (!pidAlive(older.pid)) return false;
	signalGroup(older.pid, "SIGKILL");
	return true;
}

/** @param {string} sha */
const short = (sha) => sha.slice(0, 9);

/**
 * @param {string} gitDir
 * @param {number} pid
 * @returns {string}
 */
const doneFileOf = (gitDir, pid) =>
	path.join(gitDir, `${RUN_FILE}.${pid}.done`);

/**
 * @param {string} gitDir
 * @param {RunRecord} older
 * @param {string} commit
 * @param {(text: string) => void} record
 */
function endOlder(gitDir, older, commit, record) {
	if (older.pid === process.pid) return;
	const killed = killedOlder(older);
	const doneFile = doneFileOf(gitDir, older.pid);
	const done = readText(doneFile);
	if (done.state === "absent") return;
	const finished = new Set(done.state === "read" ? done.data.split("\n") : []);
	record(
		didNotRun(
			older.commit,
			AFTER_ROWS.map((r) => r.id).filter((id) => !finished.has(id)),
			killed
				? `the run for the newer commit ${short(commit)} replaced it`
				: "it ended before it finished, killed from outside or stopped with the machine",
		),
	);
	ignoreFailure(() => fs.rmSync(doneFile));
}

/**
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 * @param {string} commit
 * @param {(text: string) => void} record
 * @returns {{ runFile: string, doneFile: string } | null}
 */
function claimRun(cwd, env, commit, record) {
	const gitDir = readHookGitDir(cwd, env);
	if (!gitDir) return null;
	const runFile = path.join(gitDir, RUN_FILE);
	const doneFile = doneFileOf(gitDir, process.pid);
	const older = readRun(runFile);
	fs.writeFileSync(doneFile, "");
	writeFileAtomic(runFile, JSON.stringify({ pid: process.pid, commit }));
	if (older) endOlder(gitDir, older, commit, record);
	return { runFile, doneFile };
}

/**
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, commit: string }} io
 * @returns {Promise<number>}
 */
async function runDetached({ cwd, env, commit }) {
	ignoreFailure(() => os.setPriority(NICENESS));
	const sid = fromEnv(env);
	/** @param {string} text */
	const record = (text) => {
		if (sid) recordNotice(cwd, sid, text);
		else writeFd(2, `${text}\n`);
	};
	const claimed = claimRun(cwd, env, commit, record);
	const supersededBy = () => {
		if (!claimed) return null;
		const now = readRun(claimed.runFile);
		return now && now.pid !== process.pid ? now.commit : null;
	};
	/** @type {string | null} */
	let isolated = null;
	const toplevel = readTopLevel(cwd) ?? cwd;
	const committedTree = () => {
		if (isolated) return isolated;
		sweepIsolated(toplevel, { err: { write: () => true } });
		const made = createIsolated(toplevel, {
			tree: `${commit}^{tree}`,
			err: { write: () => true },
		});
		if (made.dir === null) throw new Error(made.error);
		isolated = made.dir;
		return isolated;
	};
	const ran = new Set();
	let said = "";
	const signalled = catchSignals();
	try {
		const code = await runAfterCommit(
			{ cwd, env },
			{
				commit,
				write: (_fd, text) => {
					said += text;
				},
				interrupted: async () => {
					const sig = await signalled();
					if (sig !== null) return sig;
					return supersededBy() === null ? null : 143;
				},
				committedTree,
				ran: (id) => {
					ran.add(id);
					if (claimed)
						ignoreFailure(() => fs.appendFileSync(claimed.doneFile, `${id}\n`));
				},
			},
		);
		if (said.trim())
			record(`After-commit report on ${short(commit)}:\n${said}`);
		const unrun = AFTER_ROWS.map((r) => r.id).filter((id) => !ran.has(id));
		if (code !== 0 && unrun.length > 0) {
			const newer = supersededBy();
			record(
				didNotRun(
					commit,
					unrun,
					newer
						? `the run for the newer commit ${short(newer)} replaced it`
						: `a signal stopped it (exit ${code})`,
				),
			);
		}
		return 0;
	} catch (e) {
		if (said.trim())
			record(`After-commit report on ${short(commit)}:\n${said}`);
		record(
			didNotRun(
				commit,
				AFTER_ROWS.map((r) => r.id).filter((id) => !ran.has(id)),
				`it threw: ${caught(e).message.split("\n")[0]}`,
			),
		);
		return 0;
	} finally {
		if (isolated)
			removeIsolated(toplevel, isolated, { err: { write: () => true } });
		if (claimed) {
			ignoreFailure(() => fs.rmSync(claimed.doneFile));
			if (readRun(claimed.runFile)?.pid === process.pid)
				ignoreFailure(() => fs.rmSync(claimed.runFile));
		}
	}
}

/**
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, commit: string }} io
 * @returns {Promise<{ started: true } | { started: false, why: string }>}
 */
function startDetached({ cwd, env, commit }) {
	const { spawn } = require("node:child_process");
	const gitDir = readHookGitDir(cwd, env);
	return new Promise((resolve) => {
		/** @type {number | undefined} */
		let log;
		try {
			if (gitDir) log = fs.openSync(path.join(gitDir, LOG_FILE), "w");
			const child = spawn(process.execPath, [RUNNER, commit], {
				cwd,
				env: scrubbedGitEnv(env),
				detached: true,
				stdio: ["ignore", log ?? "ignore", log ?? "ignore"],
			});
			child.once("spawn", () => {
				child.unref();
				resolve({ started: true });
			});
			child.once("error", (e) => resolve({ started: false, why: e.message }));
		} catch (e) {
			resolve({ started: false, why: caught(e).message });
		} finally {
			if (log !== undefined) {
				const fd = log;
				ignoreFailure(() => fs.closeSync(fd));
			}
		}
	});
}

/**
 * @param {{ cwd: string, env: NodeJS.ProcessEnv, commit: string }} io
 * @returns {Promise<string>}
 */
async function startAfterCommit(io) {
	const sid = fromEnv(io.env);
	if (!sid) {
		const { spawnSync } = require("node:child_process");
		const r = spawnSync(process.execPath, [RUNNER, io.commit], {
			cwd: io.cwd,
			env: scrubbedGitEnv(io.env),
			stdio: ["ignore", "inherit", "pipe"],
			encoding: "utf8",
		});
		return r.error
			? `${didNotRun(
					io.commit,
					AFTER_ROWS.map((row) => row.id),
					`it could not start: ${r.error.message}`,
				)}\n`
			: (r.stderr ?? "");
	}
	const r = await startDetached(io);
	if (!r.started)
		recordNotice(
			io.cwd,
			sid,
			didNotRun(
				io.commit,
				AFTER_ROWS.map((row) => row.id),
				`it could not start: ${r.why}`,
			),
		);
	return "";
}

module.exports = { startAfterCommit };

if (require.main === module) {
	const {
		positionals: [commit = ""],
	} = parseOrExit(process.argv.slice(2), {
		usage: "usage: after-commit-run.js <commit>",
		min: 1,
		max: 1,
	});
	runDetached({ cwd: process.cwd(), env: process.env, commit }).then(
		(code) => process.exit(code),
		() => process.exit(0),
	);
}
