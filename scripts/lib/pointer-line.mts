import { ISSUE_REF } from "./exempt-markers.js";

const COMMENT_LINE = /^(?:\/\/|#)(.*)$/;
const LONE_REF = new RegExp(`^${ISSUE_REF}$`);

export function parsePointerLine(line: string): string[] | null {
	const body = COMMENT_LINE.exec(line.trim())?.[1];
	if (body === undefined) return null;
	const words = body.trim().split(/\s+/);
	return words.every((w) => LONE_REF.test(w)) ? words : [];
}
