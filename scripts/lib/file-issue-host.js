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
const { requireKey } = require("./workflow-core-config.js");
const { readHomeRefusal } = require("./commit-home.mts");
const { SCRATCH_DIR } = require("./scratch-dir.js");
const { fromEnv } = require("./session-id.js");
const { reviewSuffix } = require("./review-suffix.js");
const { writeFileAtomic } = require("./atomic-write.js");
const { hostFindingsStore } = require("./findings-log-store.mts");

/** @type {import("./file-issue-core.js").FileIssuePorts["link"]} */
function link(repo, parent, child) {
	const r = runLinkSync("sub-issue", [String(parent), String(child)], {
		repo,
	});
	if (r.code === 0) return { ok: r.out.trim(), warning: r.warning };
	return { error: r.err || "no output" };
}

/** @type {import("./file-issue-core.js").FileIssuePorts["fileRuleReview"]} */
function fileRuleReview(title, body) {
	const { openTrackingIssue } = require("./tracking-issue.js");
	const same = openTrackingIssue({ title, repo: requireKey("tracker") });
	if (same) return { open: same.number };
	const { fileThrough, readFilerOutcome } = require("./file-through.js");
	const { buildScriptFilerArgv } = require("./script-filer-argv.js");
	const { takesLabel } = require("./takes-label.js");
	const run = fileThrough(
		[
			...buildScriptFilerArgv({
				title,
				labels: [takesLabel("triage")],
				placement: {
					standalone:
						"the rulings register's read rule spans every repo, so no map holds its review",
				},
				origin: "found-in-passing",
			}),
			"--fingerprint-file",
			".claude/rulings/register.jsonl",
			"--fingerprint-check",
			"whole-set-read",
			"--fingerprint-kind",
			"cost",
		],
		body,
		worktreeRoot(),
	);
	const logged = /^Logged: .*$/m.exec(run.stdout);
	if (run.status === 0 && logged) return { logged: logged[0] };
	const outcome = readFilerOutcome(run);
	return "n" in outcome ? { n: outcome.n } : { why: outcome.why };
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
});

module.exports = { buildHostPorts, link };
