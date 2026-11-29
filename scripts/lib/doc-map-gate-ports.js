const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { CHILD_MAX_BUFFER } = require("./child-buffer.js");
const { gitBinary, gitSpawnOptions } = require("./git.js");
const { substituted } = require("./precommit-gate-verdicts.js");
const { childStatus, signalStatus } = require("./signal-status.js");

/**
 * @param {import("node:child_process").SpawnSyncReturns<unknown>} run
 * @param {number} otherwise
 */
const shellStatus = (run, otherwise) =>
	childStatus(run.status, run.signal, otherwise);

const HOOK_SIGNALS = new Set(["SIGHUP", "SIGINT", "SIGTERM"]);

class Interrupted extends Error {
	/** @param {NodeJS.Signals} signal */
	constructor(signal) {
		super(`interrupted by ${signal}`);
		this.status = signalStatus(signal);
	}
}

/**
 * @template {import("node:child_process").SpawnSyncReturns<unknown>} T
 * @param {T} run
 * @param {string} command
 * @returns {T}
 */
function ranOrThrow(run, command) {
	if (run.error) {
		const { code } = /** @type {NodeJS.ErrnoException} */ (run.error);
		throw new Error(
			`could not run ${command}${code ? ` (${code})` : ""}: ${run.error.message}`,
		);
	}
	if (run.signal && HOOK_SIGNALS.has(run.signal))
		throw new Interrupted(run.signal);
	return run;
}

/**
 * @param {string} scripts
 * @param {string[]} made
 * @param {{ cwd: string, env: NodeJS.ProcessEnv }} host
 * @returns {import("./doc-map-gate.js").DocMapGatePorts}
 */
function realPorts(scripts, made, { cwd, env }) {
	/**
	 * @param {string[]} args
	 * @param {Record<string, string>} [extra]
	 */
	const git = (args, extra) =>
		ranOrThrow(
			spawnSync(
				gitBinary(),
				args,
				gitSpawnOptions(
					{
						cwd,
						stdio: /** @type {const} */ (["ignore", "pipe", "ignore"]),
						env: extra ? { ...env, ...extra } : env,
					},
					args,
				),
			),
			`git ${args[0]}`,
		);

	/**
	 * @param {string} script
	 * @param {string[]} args
	 * @param {string} out
	 * @param {{ err: boolean, indexFile?: string }} opts
	 */
	const nodeInto = (script, args, out, opts) => {
		const fd = fs.openSync(out, "w");
		try {
			return ranOrThrow(
				spawnSync(process.execPath, [path.join(scripts, script), ...args], {
					cwd,
					stdio: ["ignore", fd, opts.err ? fd : "ignore"],
					env: opts.indexFile
						? { ...env, GIT_INDEX_FILE: opts.indexFile }
						: env,
				}),
				script,
			);
		} finally {
			fs.closeSync(fd);
		}
	};

	return {
		tmpdir: () => {
			const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-gate-"));
			made.push(dir);
			return dir;
		},
		extract: (prefix, indexFile) =>
			git(
				["checkout-index", "-a", `--prefix=${prefix}`],
				indexFile ? { GIT_INDEX_FILE: indexFile } : undefined,
			).status === 0,
		readHead: (indexFile) =>
			git(["read-tree", "HEAD"], { GIT_INDEX_FILE: indexFile }).status === 0,
		isFile: (file) =>
			fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false,
		mapDiffStatus: () =>
			git(["diff", "--quiet", "HEAD", "--", "docs/doc-map.md"]).status,
		stageOut: (rel, dest) => {
			const run = git(["cat-file", "-p", `:${rel}`]);
			if (run.status !== 0) return false;
			fs.writeFileSync(dest, run.stdout);
			return true;
		},
		deletedByCommit: (rel) => {
			const run = git([
				"--literal-pathspecs",
				"diff",
				"--cached",
				"--diff-filter=D",
				"--name-only",
				"-z",
				"--",
				rel,
			]);
			return run.status === 0
				? { ok: true, deleted: run.stdout.toString().replace(/\0/g, "") !== "" }
				: { ok: false, deleted: false };
		},
		check: (args, out) =>
			shellStatus(nodeInto("check-doc-map.js", args, out, { err: true }), 1),
		checkJson: (args, out, indexFile) => {
			nodeInto("check-doc-map.js", args, out, { err: false, indexFile });
		},
		read: (out) => fs.readFileSync(out, "utf8"),
		newFaults: (staged, baseline) => {
			const run = ranOrThrow(
				spawnSync(
					process.execPath,
					[
						path.join(scripts, "checker-new-faults.js"),
						"doc-map",
						staged,
						baseline,
					],
					{
						cwd,
						stdio: ["ignore", "pipe", "pipe"],
						env,
						encoding: "utf8",
						maxBuffer: CHILD_MAX_BUFFER,
					},
				),
				"checker-new-faults.js",
			);
			return {
				status: shellStatus(run, 2),
				stdout: run.stdout ?? "",
				stderr: run.stderr ?? "",
			};
		},
		readHeadMap: () => {
			const run = git(["cat-file", "-p", "HEAD:docs/doc-map.md"]);
			return run.status === 0 ? substituted(run.stdout.toString()) : "";
		},
	};
}

module.exports = { Interrupted, realPorts };
