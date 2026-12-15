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
	required: ["waits", "bases"],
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

const GATE_JUDGE_FLAGS = [
	"--model",
	GATE_MODEL,
	"--schema",
	JSON.stringify(JUDGE_SCHEMA),
];

const JUDGE_TIMEOUT_EXIT = /** @type {const} */ (124);
/* guess, #7589 */
const JUDGE_REFUSED_EXIT = /** @type {const} */ (125);

module.exports = {
	BASIS_CLASSES,
	GATE_JUDGE_FLAGS,
	JUDGE_ARGS,
	JUDGE_REFUSED_EXIT,
	JUDGE_TIMEOUT_EXIT,
	judgeArgs,
	WAIT_ON,
};
