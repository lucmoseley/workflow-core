const fs = require("node:fs");
const { gh } = require("./gh.js");
const { runLinkSync } = require("./link-writer.js");
const { readGateWrite } = require("./gate-judge.js");
const { now } = require("./check.js");
const { readFdAll } = require("./read-fd.js");
const { gitReader } = require("./git.js");
const { readCommit } = require("./commit-sha.js");
const { readSessionCalls } = require("./session-calls.mts");
const { worktreeRoot } = require("./host-root.js");
const { loadRegister } = require("./rulings.js");
const { requireKey } = require("./workflow-core-config.js");
const { objectsOrThrow } = require("./json-shape.mts");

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
	const repo = requireKey("tracker");
	const listed = objectsOrThrow(
		JSON.parse(
			gh([
				"issue",
				"list",
				"--repo",
				repo,
				"--state",
				"open",
				"--search",
				`"${title}" in:title`,
				"--json",
				"number,title",
			]),
		),
		"gh issue list",
	);
	const same = listed.find((i) => i.title === title);
	if (same) return { open: Number(same.number) };
	const { fileThrough, readFilerOutcome } = require("./file-through.js");
	const { buildScriptFilerArgv } = require("./script-filer-argv.js");
	const { takesLabel } = require("./takes-label.js");
	const outcome = readFilerOutcome(
		fileThrough(
			buildScriptFilerArgv({
				title,
				labels: [takesLabel("triage")],
				placement: {
					standalone:
						"the rulings register's read rule spans every repo, so no map holds its review",
				},
				origin: "found-in-passing",
			}),
			body,
			worktreeRoot(),
		),
	);
	return "n" in outcome ? { n: outcome.n } : { why: outcome.why };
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
});

module.exports = { buildHostPorts, link };
