#!/usr/bin/env node

const fs = require("node:fs");

const RUNS_PATH =
	/^repos\/[^/]+\/[^/]+\/actions\/workflows\/([^/]+)\/runs\?(.*)$/;

const FILTERS = /(?:^|&)(?:branch|event|head_sha|status|created)=/;

/** @typedef {{ databaseId: number, headSha?: string, url?: string, createdAt?: string, headBranch?: string | null, conclusion?: string | null, updatedAt?: string }} FakeRun */

/**
 * workflow-core#6366
 * @param {string[]} argv
 * @param {Record<string, FakeRun[]>} byFile
 * @returns {string | null}
 */
function answerRunsRead(argv, byFile) {
	const m = argv[0] === "api" ? RUNS_PATH.exec(argv[1] ?? "") : null;
	if (m === null) return null;
	const query = new URLSearchParams(m[2]);
	const per = Number(query.get("per_page") ?? 30);
	const page = Number(query.get("page") ?? 1);
	const rows = FILTERS.test(m[2] ?? "")
		? []
		: (byFile[m[1] ?? ""] ?? []).slice((page - 1) * per, page * per);
	return JSON.stringify({
		workflow_runs: rows.map((r) => ({
			id: r.databaseId,
			head_sha: r.headSha,
			html_url: r.url,
			created_at: r.createdAt,
			head_branch: r.headBranch === undefined ? "main" : r.headBranch,
			conclusion: r.conclusion,
			updated_at: r.updatedAt,
		})),
	});
}

if (require.main === module) {
	const [rowsFile, ...argv] = process.argv.slice(2);
	const out = answerRunsRead(
		argv,
		JSON.parse(fs.readFileSync(String(rowsFile), "utf8")),
	);
	if (out === null) process.exit(3);
	process.stdout.write(out);
}

module.exports = { answerRunsRead };
