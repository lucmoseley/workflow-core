const path = require("node:path");
const { readJobRow } = require("./burn-mode.js");
const { caught } = require("./caught.js");
const { spawnRaw } = require("./child-spawn.js");
const { configDirFrom } = require("./config-dir.js");
const { isObject } = require("./json-shape.mts");

const WAIT_ON = /** @type {const} */ (["time", "data"]);
const BASIS_CLASSES = /** @type {const} */ ([
	"derived",
	"inherited",
	"restated",
	"asserted",
]);

const JUDGE_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: ["waits", "bases", "arrival"],
	properties: {
		waits: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["sentence", "on", "window", "basisNamesWindow"],
				properties: {
					sentence: { type: "string" },
					on: { enum: WAIT_ON },
					window: { type: "string" },
					basisNamesWindow: { type: "boolean" },
				},
			},
		},
		bases: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["basis", "class"],
				properties: {
					basis: { type: "string" },
					class: { enum: BASIS_CLASSES },
				},
			},
		},
		arrival: {
			type: "object",
			additionalProperties: false,
			required: ["at", "words"],
			properties: {
				at: { type: ["string", "null"] },
				words: { type: "string" },
			},
		},
	},
};

/** @param {string | undefined} effort */
const buildEffortFlags = (effort) => (effort ? ["--effort", effort] : []);

/**
 * @typedef {{model: string, effort?: string | undefined, schema: object}} JudgeSpec
 */

/** @param {JudgeSpec} spec */
const judgeArgs = ({ model, effort, schema }) => [
	"-p",
	"--model",
	model,
	...buildEffortFlags(effort),
	"--tools",
	"",
	"--setting-sources",
	"",
	"--strict-mcp-config",
	"--disable-slash-commands",
	"--no-session-persistence",
	"--output-format",
	"json",
	"--json-schema",
	JSON.stringify(schema),
];

/** @param {JudgeSpec} spec */
const judgeFlags = ({ model, effort, schema }) => [
	"--model",
	model,
	...buildEffortFlags(effort),
	"--schema",
	JSON.stringify(schema),
];

const LAUNCHER = path.join(__dirname, "..", "claude-child.js");

// guess, #4964
const LAUNCHER_GRACE_MS = 5000;

/**
 * @param {string} prompt
 * @param {{boundMs: number, env: NodeJS.ProcessEnv} & JudgeSpec} opts
 */
const spawnJudge = (prompt, { boundMs, env, ...spec }) =>
	spawnRaw(
		process.execPath,
		[
			LAUNCHER,
			"judge",
			"--config-dir",
			configDirFrom(env.CLAUDE_CONFIG_DIR),
			"--timeout-ms",
			String(boundMs),
			...judgeFlags(spec),
		],
		{
			input: prompt,
			env,
			timeout: boundMs + LAUNCHER_GRACE_MS,
			killSignal: "SIGKILL",
		},
	);

const JUDGE_TIMEOUT_EXIT = /** @type {const} */ (124);
/* guess, #7589 */
const JUDGE_REFUSED_EXIT = /** @type {const} */ (125);

/** @param {string} stderr */
const lastLine = (stderr) =>
	(stderr.trim().split("\n").at(-1) ?? "").replace(/^claude-child: /, "");

/**
 * @typedef {{status: number|null, signal: NodeJS.Signals|null, error?: Error,
 *   stdout: string, stderr: string}} JudgeRun
 * @typedef {(prompt: string, opts: {boundMs: number, env: NodeJS.ProcessEnv})
 *   => JudgeRun} JudgePort
 */

/**
 * @param {JudgeRun} r
 * @param {number} boundMs
 * @returns {string | null}
 */
function nameLaunchFault(r, boundMs) {
	const bound = `${Math.round(boundMs / 100) / 10} s`;
	if (r.error && caught(r.error).code !== "ETIMEDOUT")
		return `the launcher did not run: ${caught(r.error).message}`;
	if (r.error || r.signal || r.status === JUDGE_TIMEOUT_EXIT)
		return `the judge did not answer within ${bound}`;
	if (r.status === JUDGE_REFUSED_EXIT)
		return `the launch was refused: ${lastLine(r.stderr)}`;
	if (r.status !== 0)
		return `the judge exited ${r.status}${r.stderr.trim() ? `: ${lastLine(r.stderr)}` : ""}`;
	return null;
}

/**
 * @template T
 * @param {string} prompt
 * @param {{boundMs: number, env: NodeJS.ProcessEnv, schema: object,
 *   parse: (value: unknown) => T|null, judge?: JudgePort}} opts
 * @returns {{reading: T}|{why: string}}
 */
function askJudge(prompt, { boundMs, env, schema, parse, judge }) {
	const launch =
		judge ??
		((text, opts) => spawnJudge(text, { ...opts, ...readJobRow(env), schema }));
	/** @type {JudgeRun} */
	let r;
	try {
		r = launch(prompt, { boundMs, env });
	} catch (e) {
		return { why: `the judge was not launched: ${caught(e).message}` };
	}
	const why = nameLaunchFault(r, boundMs);
	if (why) return { why };
	/** @type {unknown} */
	let row;
	try {
		row = JSON.parse(r.stdout);
	} catch {
		return { why: "the judge's reply was not JSON" };
	}
	if (!isObject(row) || row.is_error === true)
		return {
			why: `the judge's call failed${isObject(row) && typeof row.result === "string" ? `: ${row.result.split("\n")[0]}` : ""}`,
		};
	const reading = parse(row.structured_output);
	return reading
		? { reading }
		: { why: "the judge's reply did not fit its schema" };
}

module.exports = {
	askJudge,
	BASIS_CLASSES,
	JUDGE_REFUSED_EXIT,
	JUDGE_TIMEOUT_EXIT,
	JUDGE_SCHEMA,
	judgeArgs,
	judgeFlags,
	spawnJudge,
	WAIT_ON,
};
