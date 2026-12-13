const path = require("node:path");
const { reviewSuffix } = require("./review-suffix.js");

/**
 * @param {string} axis
 * @param {string} sid
 */
const reviewArtefactPath = (axis, sid) =>
	path.join(".claude", "tmp", `review-${axis}${reviewSuffix(sid)}.md`);

/**
 * @param {string} named
 * @param {string} sid
 */
function isReviewArtefactPath(named, sid) {
	const tail = `${reviewSuffix(sid)}.md`;
	const base = path.basename(named);
	if (!base.startsWith("review-") || !base.endsWith(tail)) return false;
	const axis = base.slice("review-".length, -tail.length);
	if (!/^[a-z]+$/.test(axis)) return false;
	const want = reviewArtefactPath(axis, sid);
	const got = path.normalize(named);
	return got === want || got.endsWith(`${path.sep}${want}`);
}

module.exports = { isReviewArtefactPath, reviewArtefactPath };
