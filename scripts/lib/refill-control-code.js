const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");
const { pidLock } = require("./pid-lock.js");
const { linkOf } = require("./pinned-code.js");
const { procRoot } = require("./proc-root.mts");
const { refillPath } = require("./refill-dir.js");
const { relativeUnder } = require("./is-under.mts");
const { childStatus } = require("./signal-status.js");

const PROGRAM_NAME = "refill-loop.js";
const PROGRAM = path.join("scripts", PROGRAM_NAME);
const PID_FILE = ".refill-loop.pid";
const CODE_DIR = ".refill-loop-code";
const CONTROL_COMMANDS = new Set(["start", "stop", "set", "status"]);

/** @param {string} codeDir */
const bootLinkOf = (codeDir) => linkOf(codeDir, "current");

/** @param {string} codeDir */
const bootLinkProgram = (codeDir) => path.join(bootLinkOf(codeDir), PROGRAM);

/** @param {unknown} err */
const isGone = (err) => caught(err).code === "ENOENT";

/** @param {string} file */
function throughBootLink(file) {
	const codeDir = refillPath(CODE_DIR);
	let realCodeDir;
	try {
		realCodeDir = fs.realpathSync(codeDir);
	} catch (err) {
		if (isGone(err)) return null;
		throw err;
	}
	const rel = relativeUnder(realCodeDir, file);
	if (!rel) return null;
	const [, ...inTip] = rel.split(path.sep);
	return path.join(bootLinkOf(codeDir), ...inTip);
}

/**
 * @param {number} pid
 * @returns {{program: string}|{unread: string}}
 */
function readRunningProgram(pid) {
	try {
		const argv = fs
			.readFileSync(`${procRoot()}/${pid}/cmdline`, "utf8")
			.split("\0");
		const arg = argv.find((a) => path.basename(a) === PROGRAM_NAME);
		return arg
			? {
					program: path.resolve(
						fs.readlinkSync(`${procRoot()}/${pid}/cwd`),
						arg,
					),
				}
			: {
					unread: `pid ${pid} runs no ${PROGRAM_NAME}: "${argv.join(" ").trim()}"`,
				};
	} catch (err) {
		if (isGone(err)) return { unread: `pid ${pid} is gone` };
		throw err;
	}
}

/**
 * @param {number|null} pid
 * @param {string} codeDir
 */
function readControlProgram(pid, codeDir) {
	const running = pid === null ? null : readRunningProgram(pid);
	const candidates = [
		running !== null && "program" in running ? running.program : null,
		bootLinkProgram(codeDir),
	];
	for (const program of candidates) {
		if (program === null) continue;
		try {
			return fs.realpathSync(program);
		} catch (err) {
			if (!isGone(err)) throw err;
		}
	}
	return null;
}

const readLiveControlProgram = () =>
	readControlProgram(
		pidLock(refillPath(PID_FILE), PROGRAM_NAME).holder(),
		refillPath(CODE_DIR),
	);

/**
 * @param {string} self
 * @returns {string|null}
 */
function readPinnedCopy(self) {
	const program = readLiveControlProgram();
	if (program === null) return null;
	const copy = path.join(path.dirname(program), path.basename(self));
	try {
		const real = fs.realpathSync(copy);
		return real === fs.realpathSync(self) ? null : real;
	} catch (err) {
		if (isGone(err)) return null;
		throw err;
	}
}

/** @typedef {(file: string, args: string[], env: NodeJS.ProcessEnv) => void} Exec */
const proc = /** @type {NodeJS.Process & {execve: Exec}} */ (process);

/** @param {string} copy */
const execCopy = (copy) =>
	proc.execve(
		process.execPath,
		[process.execPath, ...process.execArgv, copy, ...process.argv.slice(2)],
		process.env,
	);

/**
 * @param {string} self
 * @param {(line: string) => void} say
 * @returns {string|null}
 */
function readPinnedCopyOrSay(self, say) {
	try {
		return readPinnedCopy(self);
	} catch (err) {
		say(
			`${path.basename(self)}: no pinned copy read, running ${self}: ${caught(err).message}`,
		);
		return null;
	}
}

/**
 * @param {string} self
 * @param {(line: string) => void} say
 */
function runPinnedCopy(self, say) {
	const pinned = readPinnedCopyOrSay(self, say);
	if (pinned === null) return;
	try {
		execCopy(pinned);
	} catch (err) {
		say(
			`${path.basename(self)}: ${pinned} would not run, running ${self}: ${caught(err).message}`,
		);
	}
}

/**
 * @param {string[]} argv
 * @param {string} self
 */
function handOff(argv, self) {
	if (!CONTROL_COMMANDS.has(String(argv[0]))) return null;
	const program = readLiveControlProgram();
	if (program === null || program === fs.realpathSync(self)) return null;
	const r = spawnSync(process.execPath, [program, ...argv], {
		stdio: "inherit",
	});
	if (r.error) throw r.error;
	return childStatus(r.status, r.signal, 1);
}

module.exports = {
	CODE_DIR,
	PID_FILE,
	PROGRAM,
	PROGRAM_NAME,
	bootLinkOf,
	bootLinkProgram,
	execCopy,
	handOff,
	readPinnedCopyOrSay,
	readRunningProgram,
	runPinnedCopy,
	throughBootLink,
};
