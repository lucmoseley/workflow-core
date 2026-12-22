const { REPO_QUALIFIER } = require("./exempt-markers.js");

const NOT_CITATION_BEFORE = "#$&{";
const REPO_JOINERS = "./";
const ASCII_WORD = "A-Za-z0-9_";
const QUALIFIER_CHAR_RE = new RegExp(`[${ASCII_WORD}${REPO_JOINERS}-]`);
const GITHUB_SLUG_MAX = 140; // guess: a 39-char owner, "/", a 100-char name (workflow-core#7753)
const NAMED_REPO_RE = new RegExp(`(?:${REPO_QUALIFIER})$`, "i");
const REPO_JOINER_RE = new RegExp(`[${REPO_JOINERS}]`);
const ENDS_IN_WORD_RE = new RegExp(`[${ASCII_WORD}]$`);
const CITATION_RE = new RegExp(
	`(?<![${NOT_CITATION_BEFORE}])#([0-9]+)(?![${ASCII_WORD}])`,
	"g",
);

/** @param {string} before */
function isRepoQualified(before) {
	const last = before.at(-1) ?? "";
	if (ENDS_IN_WORD_RE.test(last)) return true;
	if (!REPO_JOINER_RE.test(last)) return false;
	const word = before.slice(0, -1);
	return ENDS_IN_WORD_RE.test(word) && !/#[0-9]+$/.test(word);
}

/**
 * @param {string} before
 * @returns {string | null}
 */
function qualifierOf(before) {
	let start = before.length;
	while (start > 0 && QUALIFIER_CHAR_RE.test(before.charAt(start - 1))) start--;
	return isRepoQualified(before) ? before.slice(start) : null;
}

/**
 * @param {string | null} qualifier
 * @returns {string | null}
 */
const namedRepo = (qualifier) =>
	qualifier === null
		? null
		: (NAMED_REPO_RE.exec(qualifier.slice(-GITHUB_SLUG_MAX))?.[0] ?? null);

/**
 * @typedef {{n: number, written: string, index: number, end: number,
 *   qualifier: string | null}} Citation
 */

/**
 * @param {string} text
 * @returns {Citation[]}
 */
function parseCitations(text) {
	return [...text.matchAll(CITATION_RE)].map((m) => {
		const index = m.index ?? 0;
		return {
			n: Number(m[1]),
			written: m[0],
			index,
			end: index + m[0].length,
			qualifier: qualifierOf(text.slice(0, index)),
		};
	});
}

/**
 * @param {string} text
 * @returns {Citation[]}
 */
const parseBareCitations = (text) =>
	parseCitations(text).filter((c) => c.qualifier === null);

/**
 * @param {string} message
 * @returns {Set<number>}
 */
const citedIssues = (message) =>
	new Set(parseBareCitations(message).map((c) => c.n));

/**
 * @param {string} text
 * @param {Citation[]} cited
 * @param {(c: Citation) => string} replace
 * @returns {string}
 */
const replaceCitations = (text, cited, replace) =>
	cited.reduceRight(
		(out, c) => out.slice(0, c.index) + replace(c) + out.slice(c.end),
		text,
	);

/** @param {number} n */
const buildBareCitationGrep = (n) =>
	`(^|[^${ASCII_WORD}${REPO_JOINERS}${NOT_CITATION_BEFORE}]|(^|[^${ASCII_WORD}])[${REPO_JOINERS}]|#[0-9]+[${REPO_JOINERS}])#${n}([^${ASCII_WORD}]|$)`;

module.exports = {
	buildBareCitationGrep,
	citedIssues,
	namedRepo,
	parseBareCitations,
	parseCitations,
	replaceCitations,
};
