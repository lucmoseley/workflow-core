const { scriptPath, coreScriptPath } = require("./script-path.js");
const { shellQuote } = require("./sh-quote.js");

/**
 * @param {() => string} arbiter
 * @returns {(text: TemplateStringsArray, ...words: (string | number | string[])[]) => string}
 */
const arbiterCommandAt =
	(arbiter) =>
	(text, ...words) => {
		const quoted = words.map((word) =>
			[word]
				.flat()
				.map((w) => shellQuote(String(w)))
				.join(" "),
		);
		return `node ${arbiter()} ${String.raw({ raw: text }, ...quoted)}`;
	};

/** @param {NodeJS.ProcessEnv} env */
const buildArbiterCommandIn = (env) =>
	arbiterCommandAt(() => scriptPath("session-arbiter.js", env));

const buildArbiterCommand = buildArbiterCommandIn(process.env);

// #6004
const coreFormArbiterCommand = arbiterCommandAt(() =>
	coreScriptPath("session-arbiter.js"),
);

module.exports = {
	buildArbiterCommand,
	buildArbiterCommandIn,
	coreFormArbiterCommand,
};
