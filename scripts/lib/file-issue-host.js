const fs = require("node:fs");
const { gh } = require("./gh.js");
const { runLinkSync } = require("./link-writer.js");
const { readGateWrite } = require("./gate-judge.js");
const { readHuman } = require("./founder-act.mts");
const { JUDGE_BOUND_MS } = require("./judge-call.mts");
const { now } = require("./check.js");
const { readFdAll } = require("./read-fd.js");
const { gitReader } = require("./git.js");
const { readCommit } = require("./commit-sha.js");
const { readSessionCalls } = require("./session-calls.mts");
const { worktreeRoot } = require("./host-root.js");
const { loadRegister } = require("./rulings.mts");
const { addDebt, filingDebt } = require("./rulings-owed.mts");
const { readHomeRefusal } = require("./commit-home.mts");
const { fromEnv } = require("./session-id.js");
const { hostFindingsStore } = require("./findings-log-store.mts");
const { readCoreRoute } = require("./core-route.mts");
const { readTrackedFiles } = require("./title-area.mts");
const { readSubsystemMap } = require("./findings-log.mts");
const { appendSignatureLine } = require("./fault-signature.js");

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

/** @returns {import("./file-issue-core.js").FileIssuePorts} */
const buildHostPorts = () => ({
	gh,
	link,
	judge: (body) => readGateWrite(body, { route: "file-issue" }),
	judgeHuman: (ticket) =>
		readHuman(ticket, {
			route: "file-issue",
			issue: null,
			leftMs: JUDGE_BOUND_MS,
			env: process.env,
		}),
	readBody: (file) =>
		file === "-"
			? readFdAll(0).toString("utf8")
			: fs.readFileSync(file, "utf8"),
	readCommit: (rev) => readCommit(gitReader(), rev),
	now,
	readSession: (session) => readSessionCalls(session),
	readRulings: (root) => loadRegister(root ?? worktreeRoot()),
	readHomeRefusal: () => readHomeRefusal(worktreeRoot()),
	findings: hostFindingsStore,
	coreRoute: readCoreRoute,
	tracked: () => readTrackedFiles(),
	subsystems: readSubsystemMap,
	sessionId: () => fromEnv(),
	oweFiling: (sessionId, repo, n) => {
		addDebt(sessionId, filingDebt(repo, n));
	},
	appendSignature,
});

module.exports = { buildHostPorts, link };
