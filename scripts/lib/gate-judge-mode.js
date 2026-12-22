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

/**
 * @param {string} model
 * @param {object} schema
 */
const judgeArgs = (model, schema) => [
	"-p",
	"--model",
	model,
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

const GATE_MODEL = "haiku";

const JUDGE_ARGS = judgeArgs(GATE_MODEL, JUDGE_SCHEMA);

/**
 * @param {string} model
 * @param {object} schema
 */
const judgeFlags = (model, schema) => [
	"--model",
	model,
	"--schema",
	JSON.stringify(schema),
];

const GATE_JUDGE_FLAGS = judgeFlags(GATE_MODEL, JUDGE_SCHEMA);

const LAUNCHER = path.join(__dirname, "..", "claude-child.js");

// guess, #4964
const LAUNCHER_GRACE_MS = 5000;

/**
 * @param {string} prompt
 * @param {{boundMs: number, env: NodeJS.ProcessEnv, model: string, schema: object}} opts
 */
const spawnJudge = (prompt, { boundMs, env, model, schema }) =>
	spawnRaw(
		process.execPath,
		[
			LAUNCHER,
			"judge",
			"--config-dir",
			configDirFrom(env.CLAUDE_CONFIG_DIR),
			"--timeout-ms",
			String(boundMs),
			...judgeFlags(model, schema),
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

module.exports = {
	BASIS_CLASSES,
	GATE_JUDGE_FLAGS,
	GATE_MODEL,
	JUDGE_ARGS,
	JUDGE_REFUSED_EXIT,
	JUDGE_TIMEOUT_EXIT,
	JUDGE_SCHEMA,
	judgeArgs,
	spawnJudge,
	WAIT_ON,
};
