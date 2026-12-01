#!/usr/bin/env node
// #6110

const fs = require("node:fs");

const ISSUES_PATH = /^repos\/[^/]+\/[^/]+\/issues$/;

/** @typedef {{ number: number, title?: string, labels?: string[], closedAt?: string | null, createdAt?: string, pull_request?: object }} FakeIssue */

/**
 * @param {string[]} argv
 * @param {string} key
 */
const field = (argv, key) =>
	argv.find((a) => a.startsWith(`${key}=`))?.slice(key.length + 1);

/**
 * @param {string[]} argv
 * @param {FakeIssue[]} rows
 * @returns {string | null}
 */
function answerIssuesRead(argv, rows) {
	if (argv[0] !== "api" || !ISSUES_PATH.test(argv[1] ?? "")) return null;
	const state = field(argv, "state") ?? "open";
	const label = field(argv, "labels");
	const page = rows
		.filter(
			(r) => state === "all" || (state === "closed") === Boolean(r.closedAt),
		)
		.filter((r) => !label || (r.labels ?? []).includes(label))
		.map(({ closedAt, createdAt, labels, ...r }) => ({
			...r,
			labels: (labels ?? []).map((name) => ({ name })),
			closed_at: closedAt ?? null,
			created_at: createdAt ?? "2026-09-01T00:00:00Z",
		}));
	return JSON.stringify([page]);
}

if (require.main === module) {
	const [rowsFile, ...argv] = process.argv.slice(2);
	const out = answerIssuesRead(
		argv,
		JSON.parse(fs.readFileSync(String(rowsFile), "utf8")),
	);
	if (out === null) process.exit(3);
	process.stdout.write(out);
}

module.exports = { answerIssuesRead };
