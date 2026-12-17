const { requiredGroup } = require("./regex-group.mts");
const { blankedCode, stripComments } = require("./strip-comments.js");

const CALL_LOAD = /\b(?:require|import)\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g;
const STATEMENT_LOAD =
	/(?:^|[\s;}])(?:import|export)\b(?:[^;"'()]*?\bfrom)?\s*["'](\.\.?\/[^"']+)["']/gm;

/** @param {string} text @returns {string[]} */
const localRequires = (text) => {
	const { code, textSpans } = blankedCode(text);
	return [CALL_LOAD, STATEMENT_LOAD]
		.flatMap((re) =>
			[...code.matchAll(re)]
				.map((m) => ({ m, at: m.index + m[0].search(/[a-z]/) }))
				.filter(
					({ at }) => !textSpans.some(([from, to]) => at >= from && at < to),
				)
				.map(({ m, at }) => ({
					at,
					spec: requiredGroup(m, 1, re),
				})),
		)
		.sort((a, b) => a.at - b.at)
		.map((load) => load.spec);
};

const TYPE_ONLY =
	/^[ \t]*(?:import|export)[ \t]+type\b(?:[^;{\n]|\{[^}]*\})*;?/gm;

/** @param {string} text @returns {string[]} */
const typeOnlyStatements = (text) =>
	[...text.matchAll(TYPE_ONLY)].map((m) => m[0]);

/** @param {string} text @returns {string} */
const stripTypeOnly = (text) => text.replace(TYPE_ONLY, "");

/** @param {string} text @returns {string[]} */
const runtimeStatementLoads = (text) =>
	[...stripTypeOnly(stripComments(text)).matchAll(STATEMENT_LOAD)].map((m) =>
		requiredGroup(m, 1, STATEMENT_LOAD),
	);

module.exports = {
	localRequires,
	runtimeStatementLoads,
	stripTypeOnly,
	typeOnlyStatements,
};
