import { queueBranch } from "./landing-refs.js";
import type { Git } from "./queued-citations.js";
import { firstErrLine, liveGit, readFetchedHeads } from "./queued-citations.js";
import { withoutStamps } from "./stamp-paths.js";

export interface QueueHeldFile {
	path: string;
	sessionId: null;
	session: string;
	tickets: number[];
}
export type QueueHolders =
	| { ok: true; files: QueueHeldFile[] }
	| { ok: false; why: string };

const SUBJECT_TICKET = /\(#(\d+)\)\s*$/;

const linesOf = (out: string) => out.split("\n").filter(Boolean);

function readFilesChangedBy(
	git: Git,
	main: string,
	{ name, sha }: { name: string; sha: string },
): QueueHeldFile[] {
	const base = git(["merge-base", main, sha]).trim();
	if (base === sha) return [];
	const paths = withoutStamps(
		linesOf(git(["diff", "--name-only", "--no-renames", base, sha])),
	);
	const subjects = linesOf(
		git(["log", "--no-merges", "--format=%s", sha, "--not", main]),
	);
	const tickets = [
		...new Set(
			subjects.flatMap((s) => {
				const m = s.match(SUBJECT_TICKET);
				return m ? [Number(m[1])] : [];
			}),
		),
	].sort((a, b) => a - b);
	const cite = tickets.map((n) => `#${n}`).join(", ");
	const session = `${queueBranch(name)}${cite ? ` (${cite})` : ""}`;
	return paths.map((path) => ({ path, sessionId: null, session, tickets }));
}

export function readQueueHolders(root: string): QueueHolders {
	const git = liveGit(root);
	try {
		const heads = readFetchedHeads(git);
		if (heads === null) return { ok: true, files: [] };
		return {
			ok: true,
			files: heads.queued.flatMap((q) =>
				readFilesChangedBy(git, heads.main, q),
			),
		};
	} catch (e) {
		return { ok: false, why: firstErrLine(e) };
	}
}
