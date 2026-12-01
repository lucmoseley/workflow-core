const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { recordRed } = require("./after-commit-notice-host.js");
const { CHILD_MAX_BUFFER } = require("./child-buffer.mts");
const { scrubbedGitEnv, spawnGitSync } = require("./git.js");
const { dispatch } = require("./precommit-dispatch.js");
const { coreRoot } = require("./script-path.js");
const steps = require("./post-commit-steps.js");
const { fromEnv } = require("./session-id.js");
const { readDeclaredCommand } = require("./workflow-core-config.js");

/**
 * @typedef {import("./post-commit-steps.js").ProgramResult} ProgramResult
 * @typedef {import("./post-commit-steps.js").RunIo & {
 *   committedTree: () => string,
 * }} AfterIo
 * @typedef {import("./precommit-dispatch.js").Row & {
 *   script: string,
 *   run: (
 *     io: AfterIo,
 *     programs: import("./post-commit-steps.js").Programs,
 *   ) => ProgramResult | Promise<ProgramResult>,
 * }} AfterRow
 */

/** @type {ProgramResult} */
const SILENT = Object.freeze({ exit: 0, stdout: "", stderr: "" });

const QUEUE_REFUSED_EXIT = 75;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

/**
 * @param {string} file
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} env
 * @returns {ProgramResult}
 */
function spawnIn(file, args, cwd, env) {
	const r = spawnSync(file, args, {
		cwd,
		env: scrubbedGitEnv(env),
		stdio: ["ignore", "pipe", "pipe"],
		encoding: "utf8",
		maxBuffer: CHILD_MAX_BUFFER,
	});
	if (r.error) throw r.error;
	return { exit: r.status ?? 2, stdout: r.stdout, stderr: r.stderr };
}

/**
 * @param {AfterIo} io
 * @returns {ProgramResult}
 */
function typecheckRow(io) {
	const command = readDeclaredCommand("typecheck", { root: io.cwd });
	if (!command) return SILENT;
	const r = spawnIn(
		"sh",
		["-c", 'sh -c "$1" </dev/null 2>&1', "sh", command],
		io.committedTree(),
		io.env,
	);
	if (r.exit === 0) return SILENT;
	if (r.exit === QUEUE_REFUSED_EXIT)
		return {
			exit: 0,
			stdout: "",
			stderr: `after-commit: \`${command}\` was refused before it ran (exit ${QUEUE_REFUSED_EXIT}), so nothing type-checked this commit:\n${r.stdout}`,
		};
	const sid = fromEnv(io.env);
	if (sid) {
		recordRed(io.cwd, sid, { command, output: r.stdout });
		return SILENT;
	}
	return {
		exit: 0,
		stdout: "",
		stderr: `after-commit: \`${command}\` is RED on the committed tree — reporting only, the commit stands. ci.yml's Typecheck step is the gate.\n${r.stdout}`,
	};
}

/**
 * @param {string} script
 * @param {(io: AfterIo) => { args: string[], cwd: string }} at
 * @returns {AfterRow["run"]}
 */
const checkerRow = (script, at) => (io) => {
	const { args, cwd } = at(io);
	return spawnIn(
		process.execPath,
		[path.join(coreRoot(io.env), script), ...args],
		cwd,
		io.env,
	);
};

/**
 * @param {AfterIo} io
 * @returns {string}
 */
function parentOf(io) {
	const r = spawnGitSync(
		["rev-parse", "--verify", "-q", `${io.readCommitted()}^`],
		{ cwd: io.cwd, env: io.env, encoding: "utf8" },
	);
	return r.status === 0 ? String(r.stdout).trim() : EMPTY_TREE;
}

/** @type {AfterRow[]} */
const AFTER_ROWS = [
	{
		id: "new-shared-faults",
		script: `scripts/${steps.PROGRAM_FILES.newSharedFaults}`,
		arm: { always: true },
		policy: "warn",
		run: steps.newSharedFaultsRow,
	},
	{
		id: "instruction-surface",
		script: `scripts/${steps.PROGRAM_FILES.instructionSurface}`,
		arm: { always: true },
		policy: "warn",
		run: steps.touchedByRow(steps.PROGRAM_FILES.instructionSurface),
	},
	{
		id: "guard-registry",
		script: `scripts/${steps.PROGRAM_FILES.guardRegistry}`,
		arm: { always: true },
		policy: "warn",
		run: steps.touchedByRow(steps.PROGRAM_FILES.guardRegistry),
	},
	{
		id: "typecheck",
		script: "scripts/lib/after-commit-rows.js",
		arm: { pattern: /\.(js|ts|tsx|mts)$|^tsconfig\.json$/ },
		policy: "warn",
		run: typecheckRow,
	},
	{
		id: "user-settings-drift",
		script: "scripts/check-user-settings-drift.js",
		arm: { always: true },
		policy: "warn",
		quietPass: true,
		run: checkerRow("scripts/check-user-settings-drift.js", (io) => ({
			args: ["--warn"],
			cwd: io.cwd,
		})),
	},
	{
		id: "code-standards",
		script: "scripts/check-code-standards.js",
		arm: { always: true },
		policy: "warn",
		quietPass: true,
		run: checkerRow("scripts/check-code-standards.js", (io) => ({
			args: ["--touching", parentOf(io), "--warn"],
			cwd: io.committedTree(),
		})),
	},
];

/**
 * @param {import("./post-commit-steps.js").HookIo} io
 * @param {string} commit
 * @returns {import("./precommit-dispatch.js").StagedEntry[]}
 */
function readCommitPaths(io, commit) {
	const r = spawnGitSync(
		[
			"diff-tree",
			"--no-commit-id",
			"--name-status",
			"--no-renames",
			"-r",
			"--root",
			"-z",
			commit,
		],
		{ cwd: io.cwd, env: io.env, encoding: "utf8" },
	);
	if (r.status !== 0 || r.error)
		throw new Error("could not read the commit's paths from git");
	const fields = String(r.stdout).split("\0").slice(0, -1);
	const entries = [];
	for (let i = 0; i + 1 < fields.length; i += 2)
		entries.push({ status: String(fields[i]), path: String(fields[i + 1]) });
	return entries;
}

/**
 * @param {import("./post-commit-steps.js").HookIo} io
 * @param {{
 *   commit: string,
 *   write: (fd: number, text: string) => void,
 *   interrupted?: () => Promise<number | null>,
 *   committedTree: () => string,
 *   rows?: AfterRow[],
 *   programs?: import("./post-commit-steps.js").Programs,
 *   ran?: (id: string) => void,
 * }} opts
 * @returns {Promise<number>}
 */
function runAfterCommit(
	io,
	{
		commit,
		write,
		interrupted = async () => null,
		committedTree,
		rows = AFTER_ROWS,
		programs = steps.PROGRAMS,
		ran = () => undefined,
	},
) {
	/** @type {AfterIo} */
	const run = {
		...steps.buildRunIo(io),
		readCommitted: () => commit,
		committedTree,
	};
	return dispatch({
		rows,
		gates: "all",
		voice: { hook: "after-commit", noun: "step" },
		ports: {
			staged: () => readCommitPaths(io, commit),
			computed: () => [],
			exists: (rel) => fs.existsSync(path.join(io.cwd, rel)),
			load: (row) => async () => {
				try {
					return await row.run(run, programs);
				} finally {
					ran(row.id);
				}
			},
			write,
			interrupted,
		},
	});
}

module.exports = { AFTER_ROWS, runAfterCommit };
