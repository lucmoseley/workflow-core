const path = require("node:path");
const { launchAuthRefusal } = require("./launch-auth.js");
const { buildSeatEnv, runClaude } = require("./seat-claude.js");
const { settleSeatTokens } = require("./seat-token.mts");
const { buildArmGuardEnv } = require("./arm-guard-code.mts");
const { throttleEnv } = require("./throttle-paths.js");
const { asObject } = require("./json-shape.mts");
const { launchSpelling } = require("./model-table.js");

/** @typedef {import("./run-arm.js").Ports} Ports */
/** @typedef {import("./run-arm.js").Run} Run */
/** @typedef {import("./run-arm.js").LaunchRecord} LaunchRecord */
/** @typedef {import("./run-arm.js").JobStates} JobStates */
/** @typedef {import("./run-arm.js").Job} Job */

// guess, workflow-core#5529
const CALL_TIMEOUT_MS = 120_000;

/**
 * @param {string} sandbox
 * @param {NodeJS.ProcessEnv} env
 */
function sandboxEnv(sandbox, env) {
	return {
		WFC_GH: path.join(sandbox, "bin", "gh"),
		GH_HOST: "gh-stub.invalid",
		GIT_ALLOW_PROTOCOL: "file",
		DISABLE_AUTOUPDATER: "1",
		WFC_ARM_TASKS: "",
		...buildArmGuardEnv(sandbox),
		...throttleEnv(env),
	};
}

/**
 * @param {Ports} p
 * @param {Run} run
 * @param {import("./run-arm.js").Launchable} ready
 * @param {{ bin: string, model: string, effort: string }} on
 * @returns {{ ok: true, record: LaunchRecord } | { ok: false, why: string, asked: boolean }}
 */
function start(p, run, { repo, prompt }, { bin, model, effort }) {
	const env = {
		...p.env,
		...sandboxEnv(run.sandbox, p.env),
		CLAUDE_CONFIG_DIR: run.configDir,
		PATH: `${path.join(run.sandbox, "bin")}:${p.env.PATH}`,
	};
	const refusal = launchAuthRefusal({
		bin,
		env,
		cwd: repo,
		bg: true,
		spawn: p.claude,
	});
	if (refusal) return { ok: false, why: refusal, asked: false };
	const launched = p.claude(
		bin,
		[
			"--bg",
			"--model",
			launchSpelling(model),
			"--effort",
			effort,
			"--permission-mode",
			"auto",
			prompt,
		],
		{ cwd: repo, timeout: CALL_TIMEOUT_MS, env },
	);
	const job = /backgrounded\s+·\s+(\S+)/.exec(launched.stdout)?.[1];
	if (launched.status !== 0 || !job)
		return {
			ok: false,
			asked: true,
			why: `launch failed (${launched.status}), check \`CLAUDE_CONFIG_DIR=${run.configDir} claude agents\` before relaunching: ${`${launched.stdout}${launched.stderr}`.trim()}`,
		};
	return {
		ok: true,
		record: {
			...run,
			repo,
			job,
			launchedAt: new Date(p.now()).toISOString(),
		},
	};
}

/**
 * @param {unknown} v
 * @returns {v is Job & { id: string }}
 */
function isJobRow(v) {
	const o = asObject(v);
	return (
		o !== null &&
		typeof o.id === "string" &&
		typeof o.sessionId === "string" &&
		typeof o.state === "string" &&
		typeof o.kind === "string"
	);
}

/**
 * @param {Ports} p
 * @param {string} configDir
 * @param {string} bin
 * @returns {JobStates | null}
 */
function readJobStates(p, configDir, bin) {
	settleSeatTokens([configDir], { bin, env: p.env, spawn: p.claude });
	const r = runClaude(["agents", "--json", "--all"], {
		env: buildSeatEnv(p.env, configDir),
		timeout: CALL_TIMEOUT_MS,
		bin,
		spawn: p.claude,
	});
	try {
		/** @type {unknown} */
		const rows = JSON.parse(r.stdout);
		if (!Array.isArray(rows)) return null;
		return new Map(rows.filter(isJobRow).map((j) => [j.id, j]));
	} catch {
		return null;
	}
}

module.exports = { CALL_TIMEOUT_MS, readJobStates, sandboxEnv, start };
