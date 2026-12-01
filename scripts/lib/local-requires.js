const { requiredGroup } = require("./regex-group.mts");
const { stripComments } = require("./strip-comments.js");

const CALL_LOAD = /\b(?:require|import)\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g;
const STATEMENT_LOAD =
	/(?:^|[\s;}])(?:import|export)\b(?:[^;"'()]*?\bfrom)?\s*["'](\.\.?\/[^"']+)["']/gm;

/** @param {string} text @returns {string[]} */
const localRequires = (text) => {
	const code = stripComments(text);
	return [CALL_LOAD, STATEMENT_LOAD]
		.flatMap((re) =>
			[...code.matchAll(re)].map((m) => ({
				at: m.index,
				spec: requiredGroup(m, 1, re),
			})),
		)
		.sort((a, b) => a.at - b.at)
		.map((load) => load.spec);
};

const TYPE_ONLY = /^[\s;}]?(?:import|export) type\b/;

/** @param {string} text @returns {string[]} */
const runtimeStatementLoads = (text) =>
	[...stripComments(text).matchAll(STATEMENT_LOAD)].flatMap((m) =>
		TYPE_ONLY.test(m[0]) ? [] : [requiredGroup(m, 1, STATEMENT_LOAD)],
	);

module.exports = { localRequires, runtimeStatementLoads };
