const { gh, buildGhReaders } = require("./gh.js");
const { parseReviewDate } = require("./morning-review.js");
const { takesLabel } = require("./takes-label.js");
const { numberedObjectsOrThrow, objectsOrThrow } = require("./json-shape.js");

const REVIEW_LABEL = takesLabel("wayfinder");

/**
 * @param {string} repo
 * @param {"all" | "open" | "closed"} state
 * @param {{withComments?: boolean, more?: string[], run?: typeof gh}} opts
 * @returns {{number: number, title: string, state: string, createdAt: string,
 *   body: string, comments?: import("./review-reversal.js").Comment[]}[]}
 */
function readReviewIssues(
	repo,
	state,
	{ withComments = false, more = [], run = gh },
) {
	const rows = buildGhReaders(run).ghIssueListAll("review issues", [
		"--repo",
		repo,
		"--state",
		state,
		"--label",
		REVIEW_LABEL,
		...more,
		"--json",
		`number,title,state,createdAt,body${withComments ? ",comments" : ""}`,
	]);
	const what = `${repo}'s ${state} review issues`;
	return numberedObjectsOrThrow(rows, what)
		.flatMap((i) => {
			const { number, title, createdAt, body } = i;
			const rowState = i.state;
			if (
				typeof title !== "string" ||
				typeof rowState !== "string" ||
				typeof createdAt !== "string"
			)
				throw new Error(
					`${what}: #${number} lacks a title, state or createdAt`,
				);
			return parseReviewDate(title)
				? [
						{
							number,
							title,
							state: rowState,
							createdAt,
							body: typeof body === "string" ? body : "",
							...(withComments
								? {
										comments: parseComments(
											i.comments,
											`#${number}'s comments`,
										),
									}
								: {}),
						},
					]
				: [];
		})
		.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

/**
 * @param {unknown} rows
 * @param {string} what
 * @returns {import("./review-reversal.js").Comment[]}
 */
const parseComments = (rows, what) =>
	(rows === undefined ? [] : objectsOrThrow(rows, what)).map(
		({ url, body }, i) => {
			if (typeof url !== "string" || typeof body !== "string")
				throw new Error(`${what}: row ${i} lacks a url or body`);
			return { url, body };
		},
	);

module.exports = { REVIEW_LABEL, readReviewIssues };
