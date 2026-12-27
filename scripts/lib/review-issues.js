const { gh, buildGhReaders } = require("./gh.js");
const { parseReviewDate } = require("./morning-review.js");
const { takesLabel } = require("./takes-label.js");
const { objectsOrThrow } = require("./json-shape.mts");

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
	return objectsOrThrow(rows, what, {
		number: "number",
		title: "string",
		state: "string",
		createdAt: "string",
	})
		.flatMap((i) => {
			const { number, title, createdAt, body } = i;
			const rowState = i.state;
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
	(rows === undefined
		? []
		: objectsOrThrow(rows, what, { url: "string", body: "string" })
	).map(({ url, body }) => ({ url, body }));

module.exports = { REVIEW_LABEL, readReviewIssues };
