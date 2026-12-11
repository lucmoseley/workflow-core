const NOT_CITATION_BEFORE = "#$&{";
const REPO_JOINERS = "./";
const WORD = "A-Za-z0-9_";
const REPO_JOINER_RE = new RegExp(`[${REPO_JOINERS}]`);
const CITATION_RE = new RegExp(
	`(?<![${NOT_CITATION_BEFORE}])#(\\d+)(?!\\w)`,
	"g",
);

/** @param {string} before */
function isRepoQualified(before) {
	const last = before.at(-1) ?? "";
	if (/\w/.test(last)) return true;
	if (!REPO_JOINER_RE.test(last)) return false;
	const word = before.slice(0, -1);
	return /\w$/.test(word) && !/#\d+$/.test(word);
}

/**
 * @typedef {{n: number, written: string, index: number, end: number,
 *   bare: boolean}} Citation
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
			bare: !isRepoQualified(text.slice(0, index)),
		};
	});
}

/**
 * @param {string} text
 * @returns {Citation[]}
 */
const parseBareCitations = (text) => parseCitations(text).filter((c) => c.bare);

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
	`(^|[^${WORD}${REPO_JOINERS}${NOT_CITATION_BEFORE}]|(^|[^${WORD}])[${REPO_JOINERS}]|#[0-9]+[${REPO_JOINERS}])#${n}([^${WORD}]|$)`;

module.exports = {
	buildBareCitationGrep,
	citedIssues,
	parseBareCitations,
	parseCitations,
	replaceCitations,
};
