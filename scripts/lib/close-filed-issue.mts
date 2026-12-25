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

export function closeFiledIssue(
	ref: string,
	{ comment, root }: { comment: string; root: string },
): Named | Unclosed {
	const filing = resolveFiling(ref, root);
	if (!filing.ok) return filing;
	const { repo } = filing;
	const n = String(filing.number);
	try {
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
		const state = gh([
			"issue",
			"view",
			n,
			"--repo",
			repo,
			"--json",
			"state",
			"-q",
			".state",
		]);
		if (String(state).trim() !== "CLOSED")
			throw new Error(`it reads back as ${String(state).trim()}`);
	} catch (e) {
		return { ok: false, kind: "refused", why: parseErrLine(e) };
	}
	recordOwnAct("close", repo, filing.number);
	return filing;
}
