const { caught } = require("./caught.js");
const { gh, parseErrLine } = require("./gh.js");
const { parseFilingRef } = require("./orphan-filings.js");
const { recordOwnAct } = require("./own-acts.js");
const { requireKey } = require("./workflow-core-config.js");

/**
 * @typedef {{ ok: true, repo: string, number: number }} Named
 * @typedef {{ ok: false, kind: "no-issue" | "no-tracker" | "refused", why: string }} Unclosed
 */

/**
 * @param {string} ref
 * @param {string} root
 * @returns {Named | Unclosed}
 */
function resolveFiling(ref, root) {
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

/**
 * @param {string} ref
 * @param {{ comment: string, root: string }} how
 * @returns {Named | Unclosed}
 */
function closeFiledIssue(ref, { comment, root }) {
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

module.exports = { closeFiledIssue };
