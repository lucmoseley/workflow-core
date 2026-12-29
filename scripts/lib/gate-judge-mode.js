const path = require("node:path");
const { spawnRaw } = require("./child-spawn.js");
const { configDirFrom } = require("./config-dir.js");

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

// guess, workflow-core#4964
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
/* guess, workflow-core#7589 */
const JUDGE_REFUSED_EXIT = /** @type {const} */ (125);

module.exports = {
	BASIS_CLASSES,
	JUDGE_REFUSED_EXIT,
	JUDGE_TIMEOUT_EXIT,
	JUDGE_SCHEMA,
	judgeArgs,
	judgeFlags,
	spawnJudge,
	WAIT_ON,
};
