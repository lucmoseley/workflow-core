import { caught } from "./caught.js";
import { gh, parseErrLine } from "./gh.js";
import { parseFilingRef } from "./orphan-filings.js";
import { recordOwnAct } from "./own-acts.js";
import { requireKey } from "./workflow-core-config.js";

interface Named {
	ok: true;
	repo: string;
	number: number;
}

interface Closed extends Named {
	already: boolean;
}

interface Unclosed {
	ok: false;
	kind: "no-issue" | "no-tracker" | "refused";
	why: string;
}

function resolveFiling(ref: string, root: string): Named | Unclosed {
	const parsed = parseFilingRef(ref);
	if (parsed === null)
		return { ok: false, kind: "no-issue", why: "is no issue URL or #<n>" };
	if (parsed.repo !== null)
		return { ok: true, repo: parsed.repo, number: parsed.number };
	try {
		return {
			ok: true,
			repo: requireKey("tracker", { root }),
			number: parsed.number,
		};
	} catch (e) {
		return {
			ok: false,
			kind: "no-tracker",
			why: `names no repository, and no tracker resolves (${caught(e).message.trim()})`,
		};
	}
}

const readState = (n: string, repo: string) =>
	String(
		gh(["issue", "view", n, "--repo", repo, "--json", "state", "-q", ".state"]),
	).trim();

export function closeFiledIssue(
	ref: string,
	{ comment, root }: { comment: string; root: string },
): Closed | Unclosed {
	const filing = resolveFiling(ref, root);
	if (!filing.ok) return filing;
	const { repo } = filing;
	const n = String(filing.number);
	try {
		if (readState(n, repo) === "CLOSED") return { ...filing, already: true };
		gh([
			"issue",
			"close",
			n,
			"--repo",
			repo,
			"--reason",
			"completed",
			"--comment",
			comment,
		]);
		const state = readState(n, repo);
		if (state !== "CLOSED") throw new Error(`it reads back as ${state}`);
	} catch (e) {
		return { ok: false, kind: "refused", why: parseErrLine(e) };
	}
	recordOwnAct("close", repo, filing.number);
	return { ...filing, already: false };
}
