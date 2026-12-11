const { scriptPath, coreScriptPath } = require("./script-path.js");
const { shellQuote } = require("./sh-quote.mts");

/**
 * @param {() => string} arbiterPath
 * @returns {(text: TemplateStringsArray, ...words: (string | number | string[])[]) => string}
 */
const buildArbiterCommandAt =
	(arbiterPath) =>
	(text, ...words) => {
		const quoted = words.map((word) =>
			[word]
				.flat()
				.map((w) => shellQuote(String(w)))
				.join(" "),
		);
		return `node ${arbiterPath()} ${String.raw({ raw: text }, ...quoted)}`;
	};

/** @param {NodeJS.ProcessEnv} env */
const buildArbiterCommandIn = (env) =>
	buildArbiterCommandAt(() => scriptPath("session-arbiter.js", env));

const buildArbiterCommand = buildArbiterCommandIn(process.env);

// workflow-core#6004
const buildCoreFormArbiterCommand = buildArbiterCommandAt(() =>
	coreScriptPath("session-arbiter.js"),
);

module.exports = {
	buildArbiterCommand,
	buildArbiterCommandIn,
	buildCoreFormArbiterCommand,
};
