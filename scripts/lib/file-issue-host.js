const fs = require("node:fs");
const path = require("node:path");
const { gh } = require("./gh.js");
const { runLinkSync } = require("./link-writer.js");
const { readGateWrite } = require("./gate-judge.js");
const { now } = require("./check.js");
const { readFdAll } = require("./read-fd.js");
const { gitReader } = require("./git.js");
const { readCommit } = require("./commit-sha.js");
const { readSessionCalls } = require("./session-calls.mts");
const { worktreeRoot } = require("./host-root.js");
const { loadRegister } = require("./rulings.mts");
const { addDebt, filingDebt } = require("./rulings-owed.mts");
const { requireKey } = require("./workflow-core-config.js");
const { readHomeRefusal } = require("./commit-home.mts");
const { SCRATCH_DIR } = require("./scratch-dir.js");
const { fromEnv } = require("./session-id.js");
const { reviewSuffix } = require("./review-suffix.js");
const { writeFileAtomic } = require("./atomic-write.js");
const { hostFindingsStore } = require("./findings-log-store.mts");
const {
	fingerprintKey,
	readFingerprint,
	readSubsystemMap,
	recordSighting,
	subsystemOf,
} = require("./findings-log.mts");
const { readTrackedFiles } = require("./title-area.mts");
const { appendSignatureLine } = require("./fault-signature.js");
const { originLabel } = require("./issue-origin.js");
const { takesLabel } = require("./takes-label.js");
const { caught } = require("./caught.js");

/** @type {import("./file-issue-core.js").FileIssuePorts["link"]} */
function link(repo, parent, child) {
	const r = runLinkSync("sub-issue", [String(parent), String(child)], {
		repo,
	});
	if (r.code === 0) return { ok: r.out.trim(), warning: r.warning };
	return { error: r.err || "no output" };
}

/** @param {Record<string, unknown>} line */
const appendSignature = (line) => {
	appendSignatureLine(worktreeRoot(), line);
};

/** @type {import("./file-issue-core.js").FileIssuePorts["fileRuleReview"]} */
function fileRuleReview(title, body) {
	const { openTrackingIssue } = require("./tracking-issue.js");
	const repo = requireKey("tracker");
	const same = openTrackingIssue({ title, repo });
	if (same) return { open: same.number };
	try {
		const print = readFingerprint(
			{
				file: ".claude/rulings/register.jsonl",
				check: "whole-set-read",
				kind: "cost",
			},
			() => readTrackedFiles(),
		);
		if ("refusal" in print) return { why: print.refusal };
		const fingerprint = fingerprintKey(print);
		const { sighting } = recordSighting(
			{
				store: hostFindingsStore(repo),
				gh,
				repo,
				now,
				appendSignature,
				vet: require("./file-issue-core.js").buildPromotionVet(
					buildHostPorts(),
					repo,
				),
			},
			{
				type: "sighting",
				fingerprint,
				subsystem: subsystemOf(print.file, readSubsystemMap()),
				title,
				body,
				labels: [takesLabel("triage"), originLabel("found-in-passing")],
				declared: null,
				session: fromEnv(),
				source: null,
				time: new Date(now()).toISOString(),
			},
		);
		return { logged: { fingerprint, sighting } };
	} catch (e) {
		return { why: caught(e).message };
	}
}

/** @type {import("./file-issue-core.js").FileIssuePorts["writeRulingsSet"]} */
function writeRulingsSet(text, digest) {
	const session = fromEnv();
	const dir = path.join(worktreeRoot(), SCRATCH_DIR);
	const file = path.join(
		dir,
		`rulings-set-${digest}${session ? reviewSuffix(session) : ""}.txt`,
	);
	fs.mkdirSync(dir, { recursive: true });
	writeFileAtomic(file, text);
	return file;
}

/** @returns {import("./file-issue-core.js").FileIssuePorts} */
const buildHostPorts = () => ({
	gh,
	link,
	judge: (body) => readGateWrite(body, { route: "file-issue" }),
	readBody: (file) =>
		file === "-"
			? readFdAll(0).toString("utf8")
			: fs.readFileSync(file, "utf8"),
	readCommit: (rev) => readCommit(gitReader(), rev),
	now,
	readSession: (session) => readSessionCalls(session),
	readRulings: () => loadRegister(worktreeRoot()),
	fileRuleReview,
	writeRulingsSet,
	readHomeRefusal: () => readHomeRefusal(worktreeRoot()),
	findings: hostFindingsStore,
	tracked: () => readTrackedFiles(),
	subsystems: readSubsystemMap,
	sessionId: () => fromEnv(),
	oweFiling: (sessionId, repo, n) => {
		addDebt(sessionId, filingDebt(repo, n));
	},
	appendSignature,
});

module.exports = { buildHostPorts, link };
