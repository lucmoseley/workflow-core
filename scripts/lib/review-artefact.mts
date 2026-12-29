import path from "node:path";
import { reviewSuffix } from "./review-suffix.js";

export const reviewArtefactPath = (axis: string, sid: string) =>
	path.join(".claude", "tmp", `review-${axis}${reviewSuffix(sid)}.md`);

export function isReviewArtefactPath(named: string, sid: string) {
	const tail = `${reviewSuffix(sid)}.md`;
	const base = path.basename(named);
	if (!base.startsWith("review-") || !base.endsWith(tail)) return false;
	const axis = base.slice("review-".length, -tail.length);
	if (!/^[a-z]+$/.test(axis)) return false;
	const want = reviewArtefactPath(axis, sid);
	const got = path.normalize(named);
	return got === want || got.endsWith(`${path.sep}${want}`);
}
