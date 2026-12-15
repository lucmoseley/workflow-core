import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { freshSandbox, issueClaims, store } from "./arbiter-testkit.ts";
import { GRAPHQL_FAKE } from "./gh-fake.ts";
import { installGhStubServer } from "./gh-stub.ts";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.resolve(__dirname, "..", "resolve-ticket.js");
export const ME = "sess-me";

export const writeConfig = (repo: string) => {
	fs.mkdirSync(path.join(repo, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(repo, ".claude", "workflow-core.json"),
		JSON.stringify({ contract: 1, founder: "T", tracker: "acme/widgets" }),
	);
};

const HANDLER = `${GRAPHQL_FAKE}
const fs = require("node:fs");
const path = require("node:path");
const S = env.STUB_DIR;
const f = (n) => path.join(S, n);
const a = argv;
fs.appendFileSync(f("calls"), a.join(" ") + "\\n");
const say = (o) => { out(typeof o === "string" ? o : JSON.stringify(o)); exit(0); };
const no = (m) => { err(m + "\\n"); exit(1); };
const { readText } = require("./file-read.js");
const optional = (n) => { const r = readText(f(n)); return r.state === "read" ? r.data : null; };
const issue = () => JSON.parse(fs.readFileSync(f("issue.json"), "utf8"));
const comments = () => JSON.parse(fs.readFileSync(f("comments.json"), "utf8"));
if (a[0] === "api") {
	if (a[1] === "user") say({ login: "me" });
	if (a[1] === "graphql") {
		// Every cited number open, unless the gql-closed file lists it (#984).
		serveHandlerAnswer(answerGraphql(a, optional("gql-closed")?.split(" ") ?? [], []));
	}
	if (a[1] === "repos/acme/widgets/issues/534") say(issue());
	if (a[1] === "repos/acme/widgets/issues/534/sub_issues")
		say([JSON.parse(optional("subs.json") ?? "[]")]);
	if (a[1] === "repos/acme/widgets/issues/528/sub_issues") {
		if (fs.existsSync(f("parent-subs-fail"))) no("HTTP 502: Bad Gateway");
		const closed = issue().state === "closed" && !fs.existsSync(f("parent-subs-stale"));
		say([JSON.parse(optional("parent-subs.json") ?? "[]").map((k) =>
			k.number === 534 && closed ? { ...k, state: "closed" } : k)]);
	}
	if (a[1] === "repos/acme/widgets/issues/534/comments") {
		if (fs.existsSync(f("comments-fail"))) no("HTTP 502: Bad Gateway");
		say([comments()]);
	}
	if (a[1] === "repos/acme/widgets/issues" && a.includes("state=open")) {
		if (fs.existsSync(f("open-fail"))) no("HTTP 502: Bad Gateway");
		say([JSON.parse(optional("open.json") ?? "[]")]);
	}
	if (a[1] === "repos/acme/widgets") say({ open_issues_count: 0 });
	const other = new RegExp("^repos/acme/widgets/issues/([0-9]+)$").exec(a[1]);
	if (other && optional(\`issue-\${other[1]}.json\`) !== null) say(optional(\`issue-\${other[1]}.json\`));
	const parent = a[1] === "repos/acme/widgets/issues/528" || a[1] === "acme/528" ? optional("parent.json") : null;
	if (parent !== null) say({ ...JSON.parse(parent), body: fs.readFileSync(f("map.md"), "utf8") });
	no("HTTP 404: Not Found");
}
if (a[0] === "issue" && a[1] === "comment") {
	fs.writeFileSync(f("comments.json"), JSON.stringify([...comments(), { user: { login: "me" }, body: stdin, created_at: "2026-12-07T00:00:00Z" }]));
	say("https://github.com/acme/widgets/issues/534#issuecomment-1\\n");
}
if (a[0] === "issue" && a[1] === "close") {
	if (fs.existsSync(f("close-fails"))) no("HTTP 502: Bad Gateway");
	fs.writeFileSync(f("issue.json"), JSON.stringify({ ...issue(), state: "closed", reason: a[a.indexOf("--reason") + 1] }));
	say("");
}
if (a[0] === "issue" && a[1] === "view" && a[2] === "528") say({ body: fs.readFileSync(f("map.md"), "utf8") });
if (a[0] === "issue" && a[1] === "edit" && a[2] === "528" && a.includes("--add-label")) {
	const p = JSON.parse(fs.readFileSync(f("parent.json"), "utf8"));
	const drop = a[a.indexOf("--remove-label") + 1];
	const add = a[a.indexOf("--add-label") + 1];
	p.labels = [...p.labels.filter((l) => l.name !== drop), { name: add }];
	fs.writeFileSync(f("parent.json"), JSON.stringify(p));
	say("");
}
if (a[0] === "issue" && a[1] === "edit" && a[2] === "528") {
	if (fs.existsSync(f("edit-fails"))) no("HTTP 502: Bad Gateway");
	fs.writeFileSync(f("map.md"), fs.readFileSync(path.resolve(cwd, a[a.indexOf("--body-file") + 1]), "utf8"));
	if (fs.existsSync(f("clobber"))) { fs.copyFileSync(f("clobber"), f("map.md")); fs.rmSync(f("clobber")); }
	say("");
}
no("gh stub: unsupported: " + a.join(" "));
`;

export const MAP =
	"## Decisions so far\n\n- #530 — neighbour's line\n\n## Not yet specified\n\nfog\n";

export const BODY = "## Acceptance criteria\n\n- [x] it works\n";

export const TRAILER =
	"**Bound:** read it all.\n**Practice:** ran — docs/practice/test-design-and-reliability.md\n**Values:** ";

export const COMMENT = `## Resolution\n\nDone.\n\n${TRAILER}none\n**Outstanding:** none.\n`;

export const DECISION = ["--decision", "one call resolves"];

export function resolveTicketSandbox() {
	const sb = freshSandbox((s) => writeConfig(s.repo));

	const state = (name: string) => path.join(sb.dir, "gh", name);
	const put = (name: string, value: string | object) => {
		fs.mkdirSync(path.join(sb.dir, "gh"), { recursive: true });
		fs.writeFileSync(
			state(name),
			typeof value === "string" ? value : JSON.stringify(value),
		);
	};
	const read = (name: string) => fs.readFileSync(state(name), "utf8");

	const stubGh = installGhStubServer(HANDLER);

	const setUp = ({
		title = "resolve-ticket: resolve a ticket in one call",
		labels = ["takes:implement", "kind:ticket"],
		body = BODY,
		parentLabels = ["wayfinder:map"] as string[] | null,
		map = MAP,
		createdAt = "2000-01-01T00:00:00Z",
	} = {}) => {
		put("issue.json", {
			number: 534,
			created_at: createdAt,
			title,
			state: "open",
			labels: labels.map((name) => ({ name })),
			body,
			parent_issue_url:
				parentLabels === null
					? null
					: "https://api.github.com/repos/acme/widgets/issues/528",
		});
		put("comments.json", []);
		put("map.md", map);
		if (parentLabels !== null)
			put("parent.json", {
				number: 528,
				title: "Map: claim, file and resolve",
				state: "open",
				labels: parentLabels.map((name) => ({ name })),
				parent_issue_url: null,
			});
		issueClaims.claimIssue(534, { sessionId: ME });
	};

	const run = (args: string[], comment = COMMENT, cwd?: string) => {
		put("comment.md", comment);
		return runInProcess(
			SCRIPT,
			["534", "--comment-file", state("comment.md"), ...args],
			{
				cwd,
				env: {
					...process.env,
					...stubGh(sb.dir).env,
					CLAUDE_CODE_SESSION_ID: ME,
					CLAUDE_JOB_DIR: sb.dir,
					STUB_DIR: path.join(sb.dir, "gh"),
				},
			},
		);
	};
	const readCalls = () =>
		fs.existsSync(state("calls"))
			? read("calls").split("\n").filter(Boolean)
			: [];
	const readWrites = () =>
		readCalls().filter((c) => /^issue (comment|close|edit)/.test(c));
	const posted = () => JSON.parse(read("comments.json")).length;
	const claimed = () => issueClaims.readIssueClaims(534).length > 0;
	const readActs = () => store.readActsBy(ME, [sb.repo]).acts;
	const readMapLines = () =>
		read("map.md")
			.split("\n")
			.filter((l) => l.startsWith("- #534"));

	const untouched = () => {
		expect(readWrites()).toEqual([]);
		expect(claimed()).toBe(true);
		expect(readActs()).toEqual([]);
	};

	return {
		sb,
		state,
		put,
		read,
		setUp,
		run,
		readCalls,
		readWrites,
		posted,
		claimed,
		readActs,
		readMapLines,
		untouched,
	};
}
