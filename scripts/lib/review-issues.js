const { gh, buildGhReaders } = require("./gh.js");
const { parseReviewDate } = require("./morning-review.js");
const { takesLabel } = require("./takes-label.js");
const { numberedObjectsIn, objectsIn } = require("./json-shape.js");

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
	return numberedObjectsIn(rows)
		.flatMap((i) => {
			const { number, title, createdAt, body } = i;
			const rowState = i.state;
			return typeof title === "string" &&
				parseReviewDate(title) &&
				typeof rowState === "string" &&
				typeof createdAt === "string"
				? [
						{
							number,
							title,
							state: rowState,
							createdAt,
							body: typeof body === "string" ? body : "",
							...(withComments ? { comments: parseComments(i.comments) } : {}),
						},
					]
				: [];
		})
		.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

/**
 * @param {unknown} rows
 * @returns {import("./review-reversal.js").Comment[]}
 */
const parseComments = (rows) =>
	objectsIn(rows).flatMap(({ url, body }) =>
		typeof url === "string" && typeof body === "string" ? [{ url, body }] : [],
	);

module.exports = { REVIEW_LABEL, readReviewIssues };
