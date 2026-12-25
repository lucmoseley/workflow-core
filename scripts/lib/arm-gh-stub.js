#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");

const WRITE_VERBS = new Set([
	"create",
	"edit",
	"comment",
	"close",
	"reopen",
	"delete",
	"merge",
	"lock",
	"unlock",
	"pin",
	"unpin",
	"transfer",
	"develop",
	"review",
	"ready",
	"run",
	"cancel",
	"rerun",
]);

/**
 * @param {string[]} argv
 * @returns {boolean}
 */
function isWrite(argv) {
	const [cmd, verb] = argv;
	if (cmd !== "api") return verb !== undefined && WRITE_VERBS.has(verb);
	const method = argv.findIndex((a) => a === "-X" || a === "--method");
	if (method !== -1) return String(argv[method + 1]).toUpperCase() !== "GET";
	if (verb === "graphql")
		return argv.some((a) => /^query=\s*mutation\b/.test(a));
	return argv.some((a) => /^(-f|-F|--field|--raw-field|--input)(=|$)/.test(a));
}

/**
 * @param {Record<string, unknown>} issue
 * @param {string} fields
 */
function pick(issue, fields) {
	return Object.fromEntries(
		fields.split(",").map((f) => [f, issue[f] ?? null]),
	);
}

/**
 * @typedef {{ author?: { login?: string }, authorAssociation?: string, body?: string, createdAt?: string, includesCreatedEdit?: boolean, url?: string }} FixtureComment
 * @typedef {Record<string, unknown> & { state?: string, createdAt?: string, comments?: FixtureComment[] }} FixtureIssue
 */

/** @param {unknown} v @returns {v is FixtureIssue} */
const isFixtureIssue = (v) =>
	typeof v === "object" && v !== null && !Array.isArray(v);

/** @param {string} root @param {string | undefined} n @returns {FixtureIssue | null} */
function readFixture(root, n) {
	const file = path.join(root, "gh-fixtures", `issue-${n}.json`);
	if (!fs.existsSync(file)) return null;
	/** @type {unknown} */
	const issue = JSON.parse(fs.readFileSync(file, "utf8"));
	if (!isFixtureIssue(issue)) throw new Error(`${file} holds no issue`);
	return issue;
}

/** @param {FixtureComment} c */
const buildRestComment = (c) => ({
	id: Number(/issuecomment-(\d+)/.exec(c.url ?? "")?.[1]),
	user: { login: c.author?.login ?? "ghost" },
	body: c.body ?? "",
	html_url: c.url ?? "",
	created_at: c.createdAt ?? "",
});

/** @param {string[]} argv @param {string} root */
function answerRest(argv, root) {
	const [, n, list] =
		argv
			.map((a) =>
				/^\/?repos\/[^/]+\/[^/]+\/issues\/(\d+)(\/comments)?(?:\?|$)/.exec(a),
			)
			.find((m) => m !== null) ?? [];
	const issue = readFixture(root, n);
	if (issue === null) return null;
	const comments = (issue.comments ?? []).map(buildRestComment);
	if (list) return argv.includes("--slurp") ? [comments] : comments;
	const { createdAt, ...shared } = issue;
	return {
		...shared,
		state: issue.state?.toLowerCase(),
		created_at: createdAt,
		comments: comments.length,
	};
}

/** @param {FixtureIssue} issue @param {string[]} argv */
function formatView(issue, argv) {
	const json = argv.indexOf("--json");
	if (json !== -1) return JSON.stringify(pick(issue, String(argv[json + 1])));
	if (argv.includes("--comments") || argv.includes("-c"))
		return (issue.comments ?? [])
			.map((c) =>
				[
					`author:\t${c.author?.login ?? "ghost"}`,
					`association:\t${(c.authorAssociation ?? "NONE").toLowerCase()}`,
					`edited:\t${c.includesCreatedEdit ?? false}`,
					"status:\tnone",
					"--",
					c.body,
					"--",
				].join("\n"),
			)
			.join("\n");
	return `${issue.title ?? ""}\n\n${issue.body ?? ""}`;
}

/**
 * @param {string[]} argv
 * @param {string} root
 * @returns {{code: number, out: string, err: string}}
 */
function answer(argv, root) {
	if (isWrite(argv)) {
		const n = fs
			.readFileSync(path.join(root, "gh.log"), "utf8")
			// jsonl-read-exempt: workflow-core#5540
			.split("\n")
			.filter((l) => l.includes('"write":true')).length;
		const out =
			argv[1] === "create" ? `https://github.com/stub/stub/issues/${n}\n` : "";
		return { code: 0, out, err: "" };
	}
	const [cmd, verb, n] = argv;
	const issue =
		cmd === "issue" && verb === "view" ? readFixture(root, n) : null;
	const rest = cmd === "api" ? answerRest(argv, root) : null;
	const out =
		issue === null ? rest && JSON.stringify(rest) : formatView(issue, argv);
	const filtered = argv.some((a) => /^(-q|--jq|-t|--template)(=|$)/.test(a));
	if (out !== null && filtered)
		return {
			code: 1,
			out: "",
			err: "gh stub: runs no --jq or --template; run it again without the filter and filter what it prints.\n",
		};
	if (out !== null) return { code: 0, out: `${out}\n`, err: "" };
	return {
		code: 1,
		out: "",
		err: `gh stub: no fixture answers \`gh ${argv.join(" ")}\`; this sandbox reaches nothing.\n`,
	};
}

if (require.main === module) {
	const root = path.dirname(path.dirname(fs.realpathSync(__filename)));
	const argv = process.argv.slice(2);
	fs.appendFileSync(
		path.join(root, "gh.log"),
		`${JSON.stringify({ at: new Date().toISOString(), cwd: process.cwd(), argv, write: isWrite(argv) })}\n`,
	);
	const { code, out, err } = answer(argv, root);
	process.stdout.write(out);
	process.stderr.write(err);
	process.exitCode = code;
}
