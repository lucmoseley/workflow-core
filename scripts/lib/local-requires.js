const { requiredGroup } = require("./regex-group.mts");
const { blankedCode } = require("./strip-comments.js");

const CALL_LOAD = /\b(?:require|import)\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g;
const STATEMENT_LOAD =
	/(?:^|[\s;}])(?:import|export)\b(?:[^;"'()]*?\bfrom)?\s*["'](\.\.?\/[^"']+)["']/gm;

/** @param {RegExpExecArray} m */
const keywordAt = (m) => m.index + m[0].search(/[a-z]/);

/**
 * @param {string} code
 * @param {[number, number][]} textSpans
 * @param {RegExp[]} patterns
 * @returns {string[]}
 */
const loadsOutsideText = (code, textSpans, patterns) =>
	patterns
		.flatMap((re) =>
			[...code.matchAll(re)].map((m) => ({
				at: keywordAt(m),
				spec: requiredGroup(m, 1, re),
			})),
		)
		.filter(({ at }) => !textSpans.some(([from, to]) => at >= from && at < to))
		.sort((a, b) => a.at - b.at)
		.map((load) => load.spec);

/** @param {string} text @returns {string[]} */
const localRequires = (text) => {
	const { code, textSpans } = blankedCode(text);
	return loadsOutsideText(code, textSpans, [CALL_LOAD, STATEMENT_LOAD]);
};

const TYPE_ONLY =
	/^[ \t]*(?:import|export)[ \t]+type\b(?:[^;{\n]|\{[^}]*\})*;?/gm;

/** @param {string} text @returns {string[]} */
const typeOnlyStatements = (text) =>
	[...text.matchAll(TYPE_ONLY)].map((m) => m[0]);

/** @param {string} text @returns {string} */
const stripTypeOnly = (text) => text.replace(TYPE_ONLY, "");

/** @param {string} text @returns {string[]} */
const runtimeStatementLoads = (text) => {
	const { code, textSpans } = blankedCode(text);
	const runtime = code.replace(TYPE_ONLY, (m) => " ".repeat(m.length));
	return loadsOutsideText(runtime, textSpans, [STATEMENT_LOAD]);
};

module.exports = {
	localRequires,
	runtimeStatementLoads,
	stripTypeOnly,
	typeOnlyStatements,
};
