import { gitOutcome } from "./git.js";

const ABSENT =
	/path '[^']*' (?:does not exist|exists on disk, but not in)|invalid object name 'HEAD'|ambiguous argument ':[^']*': unknown revision or path not in the working tree/;

export const INDEX_REV = "";

export function readBlobText(rev: string, rel: string, cwd?: string): string {
	const r = gitOutcome(["show", `${rev}:${rel}`], [], cwd);
	if (r.ok) return r.out;
	if (!r.isUnrun && ABSENT.test(r.why)) return "";
	throw new Error(
		`reading ${rel} at ${rev === INDEX_REV ? "the index" : rev} failed: ${r.why}`,
	);
}
