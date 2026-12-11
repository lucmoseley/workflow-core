// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	commitAll,
	freshSandbox,
	gitRepo,
	issueClaims,
	live,
	readListedLocks,
	store,
} from "./lib/arbiter-testkit.ts";
import { GRAPHQL_FAKE } from "./lib/gh-fake.ts";
import { installGhStubServer } from "./lib/gh-stub.ts";
import { defineTemplate, identityRepoTemplate } from "./lib/git-fixture.ts";
import { hexShaCommit } from "./lib/hex-sha-fixture.ts";
import { buildEntry, writeRegister } from "./lib/rulings-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const {
	digestAt,
	readSnapshot,
}: typeof import("./lib/census-digest.js") = require("./lib/census-digest.js");

const SCRIPT = path.resolve(__dirname, "resolve-ticket.js");
const ME = "sess-me";

const writeConfig = (repo: string) => {
	fs.mkdirSync(path.join(repo, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(repo, ".claude", "workflow-core.json"),
		JSON.stringify({ contract: 1, founder: "T", tracker: "acme/widgets" }),
	);
};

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

const stubGh = installGhStubServer(HANDLER);

const MAP =
	"## Decisions so far\n\n- #530 — neighbour's line\n\n## Not yet specified\n\nfog\n";

const BODY = "## Acceptance criteria\n\n- [x] it works\n";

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

const TRAILER =
	"**Bound:** read it all.\n**Practice:** ran — docs/practice/test-design-and-reliability.md\n**Values:** ";

const COMMENT = `## Resolution\n\nDone.\n\n${TRAILER}none\n**Outstanding:** none.\n`;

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
const DECISION = ["--decision", "one call resolves"];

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

describe("the open sub-issues it refuses to strand (#3637)", () => {
	const buildChild = (
		number: number,
		kidState: string,
		repo = "acme/widgets",
	) => ({
		number,
		state: kidState,
		title: `child ${number}`,
		html_url: `https://github.com/${repo}/issues/${number}`,
	});

	it.each([
		["completed", COMMENT, DECISION],
		[
			"not planned",
			"Dropped.\n\n**Bound:** read the ticket.\n",
			[...DECISION, "--reason", "not planned"],
		],
	])(
		"refuses a %s close with an open child, naming it and the remedy",
		(_, comment, args) => {
			setUp();
			put("subs.json", [
				buildChild(535, "closed"),
				buildChild(536, "open"),
				buildChild(9, "open", "acme/other"),
			]);
			const r = run(args, comment);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("#534 has 2 open sub-issues");
			expect(r.stderr).toContain("#536 (child 536)");
			expect(r.stderr).toContain("acme/other#9 (child 9)");
			expect(r.stderr).not.toContain("#535");
			expect(r.stderr).toContain("takes:children");
			expect(r.stderr).toContain(
				"closing its last child through resolve-ticket.js moves it to takes:triage; a close elsewhere waits for the refill loop's next container sweep",
			);
			untouched();
		},
	);

	it("closes once every child is closed", () => {
		setUp();
		put("subs.json", [buildChild(535, "closed"), buildChild(536, "closed")]);
		const r = run(DECISION);
		expect(r.status).toBe(0);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
	});
});

describe("the takes:children parent its close leaves childless (#6537)", () => {
	const buildKid = (number: number, kidState: string) => ({
		number,
		state: kidState,
		title: `child ${number}`,
		url: `https://api.github.com/repos/acme/widgets/issues/${number}`,
	});
	const readParentLabels = () =>
		(JSON.parse(read("parent.json")).labels as { name: string }[]).map(
			(l) => l.name,
		);

	it.each([
		[["takes:children"], "its last child has closed, so /triage decides"],
		[["takes:children", "kind:spec"], "spec-commits.js 528"],
	])(
		"retags a %j parent takes:triage in the same call, printing why",
		(labels, why) => {
			setUp({ parentLabels: labels });
			put("parent-subs.json", [buildKid(533, "closed"), buildKid(534, "open")]);
			const r = run([]);
			expect(r.status).toBe(0);
			expect(readParentLabels()).toEqual([
				...labels.filter((l) => l !== "takes:children"),
				"takes:triage",
			]);
			expect(r.stdout).toContain("parent #528: takes:children → takes:triage");
			expect(r.stdout).toContain(why);
		},
	);

	it("takes the child it just closed as closed where the sub-issue read still lists it open", () => {
		setUp({ parentLabels: ["takes:children"] });
		put("parent-subs.json", [buildKid(534, "open")]);
		put("parent-subs-stale", "");
		expect(run([]).status).toBe(0);
		expect(readParentLabels()).toEqual(["takes:triage"]);
	});

	it("leaves a parent that still has another open child", () => {
		setUp({ parentLabels: ["takes:children"] });
		put("parent-subs.json", [buildKid(533, "open"), buildKid(534, "open")]);
		const r = run([]);
		expect(r.status).toBe(0);
		expect(readParentLabels()).toEqual(["takes:children"]);
		expect(readWrites().filter((c) => c.startsWith("issue edit"))).toEqual([]);
	});

	it("leaves a parent that is no container", () => {
		setUp({ parentLabels: ["takes:triage"] });
		put("parent-subs.json", [buildKid(534, "open")]);
		expect(run([]).status).toBe(0);
		expect(readCalls().some((c) => c.includes("528/sub_issues"))).toBe(false);
	});

	it("exits 1 after the close where the parent's repo cannot be read, saying it was not retagged", () => {
		setUp({ parentLabels: ["takes:children"] });
		const issue = JSON.parse(read("issue.json"));
		put("issue.json", {
			...issue,
			parent_issue_url: "https://api.github.com/acme/528",
		});
		const r = run([]);
		expect(r.status).toBe(1);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
		expect(readParentLabels()).toEqual(["takes:children"]);
		expect(r.stderr).toContain(
			"its repo could not be read, so it was not retagged",
		);
	});

	it("exits 1 after the close where the parent's children cannot be read, printing the retag to run", () => {
		setUp({ parentLabels: ["takes:children"] });
		put("parent-subs-fail", "");
		const r = run([]);
		expect(r.status).toBe(1);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
		expect(readParentLabels()).toEqual(["takes:children"]);
		expect(r.stderr).toContain(
			"gh issue edit 528 --repo acme/widgets --add-label takes:triage --remove-label takes:children",
		);
		expect(claimed()).toBe(false);
	});
});

describe("a successful resolve", () => {
	it("comments, closes, releases the claim and appends one map line, leaving the assignee", () => {
		setUp();
		const r = run(DECISION);
		expect(r.status).toBe(0);
		expect(JSON.parse(read("comments.json"))[0].body).toBe(
			`${COMMENT.trimEnd()}\n\n**Compactions:** 0 (session ${ME})\n`,
		);
		expect(JSON.parse(read("issue.json"))).toMatchObject({
			state: "closed",
			reason: "completed",
		});
		expect(claimed()).toBe(false);
		expect(readActs()).toEqual(["close acme/widgets#534"]);
		expect(readMapLines()).toEqual(["- #534 — one call resolves"]);
		expect(read("map.md")).toContain("- #530 — neighbour's line");
		expect(readCalls().some((c) => c.includes("assignee"))).toBe(false);
		expect(readCalls().some((c) => c.startsWith("issue edit 534"))).toBe(false);
	});

	it("closes as not planned with no Values, Practice or Outstanding line (#1707, #2325)", () => {
		setUp();
		const r = run(
			[...DECISION, "--reason", "not planned"],
			"Dropped.\n\n**Bound:** read the ticket.\n",
		);
		expect(r.status).toBe(0);
		expect(JSON.parse(read("issue.json")).reason).toBe("not planned");
	});

	it("accepts a comment naming a commit sha that carries a Door line (#895)", () => {
		setUp();
		const r = run(
			DECISION,
			`Done in \`3dd809ef\`.\n\n**Door:** two-way — revert 3dd809ef.\n${TRAILER}none\n**Outstanding:** none.\n`,
		);
		expect(r.status).toBe(0);
	});

	it.each([
		["no sha", "Decided: keep the old shape.\n"],
		["an issue number or a digit run", "Ruled at #1234 and run 12345678.\n"],
		["a hex word of letters alone (#1247)", "The cafebabe was defaced.\n"],
		["a session id", "Seen by session 182bfe06-7681-406e-a5d6-3bc73a946663.\n"],
	])("owes no Door line where the comment names %s (#895)", (_, prose) => {
		setUp();
		expect(
			run(DECISION, `${prose}\n${TRAILER}none\n**Outstanding:** none.\n`)
				.status,
		).toBe(0);
	});

	it("passes a Values line listing house and untraced values (#1707)", () => {
		setUp();
		const r = run(
			DECISION,
			`Done.\n\n${TRAILER}10 tool calls — house: #1684; cap of 3 — untraced — delegated — no goal turns on a retry cap\n**Outstanding:** none.\n`,
		);
		expect(r.status).toBe(0);
	});

	it("exempts a not-planned close naming a sha from the Door line (#895)", () => {
		setUp();
		const r = run(
			[...DECISION, "--reason", "not planned"],
			"Superseded by 3dd809ef.\n\n**Bound:** read the ticket.\n",
		);
		expect(r.status).toBe(0);
	});

	it("releases this session's claims on clean files, naming them, and keeps the one on a dirty file (#3565)", () => {
		setUp();
		gitRepo(sb);
		for (const rel of ["clean.md", "dirty.md", "other.md"])
			fs.writeFileSync(path.join(sb.repo, rel), `${rel}\n`);
		commitAll(sb, "seed");
		const me = live(sb, ME);
		store.acquire("clean.md", me);
		store.acquire("dirty.md", me);
		store.acquire("other.md", live(sb, "sess-other"));
		fs.writeFileSync(path.join(sb.repo, "dirty.md"), "mine\n");
		const r = run(DECISION);
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^Released clean\.md — /m);
		expect(
			readListedLocks()
				.map((l) => l.path)
				.sort(),
		).toEqual(["dirty.md", "other.md"]);
	});

	it("needs no decision line where the parent is not a map", () => {
		setUp({ parentLabels: ["kind:spec"] });
		expect(run([]).status).toBe(0);
		expect(readWrites().some((c) => c.startsWith("issue edit"))).toBe(false);
	});
});

describe("a build close's untagged guess on its Values line (#5647)", () => {
	const closing = (values: string) =>
		`Done.\n\n${TRAILER}${values}\n**Outstanding:** none.\n`;
	const guessEntry = "X = 0.25 (a first guess)";

	it.each([["takes:implement"], ["wayfinder:task"]])(
		"refuses %s, naming the entry and both tags",
		(label) => {
			setUp({ labels: [label, "kind:ticket"] });
			const r = run(
				DECISION,
				closing(`10 tool calls — house: #1684; ${guessEntry}`),
			);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`  - ${guessEntry}\n`);
			expect(r.stderr).not.toContain("10 tool calls");
			expect(r.stderr).toContain(
				'"<entry> — delegated — <why no goal of the founder\'s turns on it>" or "<entry> — house: #<the ruling that set it>"',
			);
			untouched();
		},
	);

	const refusedNaming = (entry: string, comment = closing(entry)) => {
		const r = run(DECISION, comment);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  - ${entry}\n`);
		expect(r.stderr).toContain("— delegated — <why no goal");
		untouched();
	};

	it.each([
		["untraced", "cap of 3 — untraced"],
		["an estimate", "40 KiB — estimated from one run"],
		["a guess", "timeout 30 s — my guess"],
	])("refuses a value marked %s", (_, entry) => {
		setUp();
		refusedNaming(entry);
	});

	it("reads a tag inside the entry's own parentheses as that entry's", () => {
		setUp();
		const r = run(
			DECISION,
			closing("X = 0.25 (a first guess; delegated — no goal turns on it)"),
		);
		expect(r.status).toBe(0);
	});

	it("skips a Values line quoted in a fenced block", () => {
		setUp();
		const r = run(
			DECISION,
			`Done.\n\n\`\`\`\n**Values:** ${guessEntry}\n\`\`\`\n\n${TRAILER}none\n**Outstanding:** none.\n`,
		);
		expect(r.status).toBe(0);
	});

	it.each([
		[
			"delegated",
			`${guessEntry} — delegated — a test fixture no goal turns on`,
		],
		["house", `${guessEntry} — house: #5619`],
		["house in another tracker", `${guessEntry} — house: mantahostels#1728`],
	])("passes the same entry tagged %s", (_, entry) => {
		setUp();
		expect(run(DECISION, closing(entry)).status).toBe(0);
	});

	it("reads a marker inside a code span as a mention", () => {
		setUp();
		const r = run(
			DECISION,
			closing("the marker words (`untraced`, `first guess`) — from #5619"),
		);
		expect(r.status).toBe(0);
	});

	it("refuses a delegated tag with no reason", () => {
		setUp();
		refusedNaming(`${guessEntry} — delegated —`);
	});

	it("passes an untagged guess on a ticket that is not a build", () => {
		setUp({ labels: ["wayfinder:grilling", "kind:ticket"] });
		expect(run(DECISION, closing(guessEntry)).status).toBe(0);
	});

	it("exempts a not-planned build close", () => {
		setUp();
		const r = run(
			[...DECISION, "--reason", "not planned"],
			`Dropped.\n\n**Bound:** read the ticket.\n**Values:** ${guessEntry}\n`,
		);
		expect(r.status).toBe(0);
	});
});

const BOUND_REFUSAL =
	"no **Bound:** line, or an empty one — say on that line what you read in full and what you only sampled or cited";

describe("refusals, all before any write", () => {
	it("refuses a comment with no Bound line, saying what the line must hold and leaving the issue and its claim untouched", () => {
		setUp();
		const r = run(DECISION, "Done.\n\n**Outstanding:** none.\n");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(BOUND_REFUSAL);
		untouched();
	});

	it.each([
		["an empty Bound line", "**Bound:**   \n"],
		["an empty Bound line, its text on the next", "**Bound:**\nread it all.\n"],
	])("refuses %s, saying what the line must hold (#2364)", (_, bound) => {
		setUp();
		const r = run(
			DECISION,
			`Done.\n\n${bound}**Practice:** ran — docs/practice/test-design-and-reliability.md\n**Values:** none\n**Outstanding:** none.\n`,
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(BOUND_REFUSAL);
		untouched();
	});

	it("refuses a comment with no Values line, printing the line's form and leaving the issue and its claim untouched (#1707)", () => {
		setUp();
		const r = run(
			DECISION,
			"Done.\n\n**Bound:** read it all.\n**Outstanding:** none.\n",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("the comment has no **Values:** line");
		expect(r.stderr).toContain(
			'"**Values:** <value> — house: #<the ruling that made it a house decision>; <value> — untraced", or "**Values:** none"',
		);
		untouched();
	});

	it.each([
		["an empty Values line", "**Values:**\n"],
		[
			"an empty Values line, its value on the next (#1750)",
			"**Values:**\nnone\n",
		],
	])("refuses %s (#1707)", (_, values) => {
		setUp();
		const r = run(
			DECISION,
			`Done.\n\n**Bound:** read it all.\n${values}**Outstanding:** none.\n`,
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("no **Values:** line, or an empty one");
		untouched();
	});

	it("refuses a comment with no Practice line, naming its four forms and leaving the issue and its claim untouched (#2325)", () => {
		setUp();
		const r = run(
			DECISION,
			"Done.\n\n**Bound:** read it all.\n**Values:** none\n**Outstanding:** none.\n",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("the comment has no **Practice:** line");
		for (const form of [
			'"**Practice:** ran — <note>"',
			'"**Practice:** covered — <note>, <Researched date>"',
			'"**Practice:** skipped — <exempt kind>"',
			'"**Practice:** none-fits — nearest <craft>"',
		])
			expect(r.stderr).toContain(form);
		untouched();
	});

	it("refuses an empty Practice line (#2325)", () => {
		setUp();
		const r = run(
			DECISION,
			"Done.\n\n**Bound:** read it all.\n**Practice:**\n**Values:** none\n**Outstanding:** none.\n",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("no **Practice:** line, or an empty one");
		untouched();
	});

	describe("a decision ticket's reply-only Practice skip (#4535)", () => {
		const skipped = (kind: string) =>
			`Done.\n\n**Bound:** read it all.\n**Practice:** skipped — ${kind}\n**Values:** none\n**Outstanding:** none.\n`;

		it.each([
			["takes:wayfinder", ["takes:wayfinder", "kind:ticket"]],
			["a wayfinder: label", ["wayfinder:grilling", "kind:ticket"]],
		])(
			"refuses one on an issue labelled %s, leaving it untouched",
			(_, labels) => {
				setUp({ labels });
				const r = run(
					DECISION,
					skipped("a reply that only answers a question"),
				);
				expect(r.status).toBe(2);
				expect(r.stderr).toContain(
					"A decision ticket's resolution is a decision, not a reply",
				);
				untouched();
			},
		);

		it("passes another exempt kind on a decision ticket", () => {
			setUp({ labels: ["takes:wayfinder", "kind:ticket"] });
			const r = run(DECISION, skipped("a revert"));
			expect(r.stderr).not.toContain("not a reply");
			expect(r.status).toBe(0);
		});

		it("passes the reply-only kind on a build ticket", () => {
			setUp();
			const r = run(DECISION, skipped("a reply that only answers a question"));
			expect(r.stderr).not.toContain("not a reply");
			expect(r.status).toBe(0);
		});
	});

	describe("a whole-spec review's TICKETED lines (#4492)", () => {
		const review = (finding: string) =>
			`## Whole-spec review\n\n1. **Duplicated Code, ${finding}** The filter is spelt out at 8 sites.\n2. **§N7, FIXED \`a3ffe7ad6\`.** Moved.\n\n${TRAILER}none\n**Door:** two-way — revert a3ffe7ad6.\n**Outstanding:** #600 (the filter).\n\n**Reviewed through:** 39ebdf38e279f005d505ab6780242507818865d9\n`;

		it("refuses a TICKETED line naming no exception, quoting it and the three tags, and writes nothing", () => {
			setUp();
			const r = run(DECISION, review("TICKETED #600."));
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(
				"1. **Duplicated Code, TICKETED #600.** The filter is spelt out at 8 sites.",
			);
			for (const tag of [
				"`claimed by <session name>`",
				"`needs its own design: <reason>`",
				"`exposed, not caused`",
			])
				expect(r.stderr).toContain(tag);
			untouched();
		});

		it.each([
			"TICKETED #600, claimed by brisk-otter.",
			"TICKETED #600, needs its own design: the seat model is changing.",
			"TICKETED #600, exposed, not caused.",
		])("passes a TICKETED line tagged %s", (finding) => {
			setUp();
			expect(run(DECISION, review(finding)).status).toBe(0);
		});

		it("leaves an untagged TICKETED line alone where the comment carries no Reviewed through line", () => {
			setUp();
			const r = run(
				DECISION,
				`Done.\n\n- **Removal leftover, TICKETED #600.**\n\n${TRAILER}none\n**Outstanding:** #600 (the leftover).\n`,
			);
			expect(r.status).toBe(0);
		});
	});

	it("refuses a comment with no Outstanding line, leaving the issue and its claim untouched", () => {
		setUp();
		const r = run(DECISION, `Done.\n\n${TRAILER}none\n`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("the comment has no **Outstanding:** line");
		untouched();
	});

	it("passes an Outstanding line whose items cite open issues (#984)", () => {
		setUp();
		const r = run(
			DECISION,
			`Done.\n\n${TRAILER}none\n**Outstanding:** #600 (log rotation), other#7 (the warn).\n`,
		);
		expect(r.status).toBe(0);
		expect(
			readCalls().some((c) => c.includes('owner: "acme", name: "other"')),
		).toBe(true);
	});

	it.each([
		[
			"a reason beside none",
			"none — but check the dashboard by eye",
			"`none` stands alone",
		],
		["a closed carrier", "#600 (log rotation)", "acme/widgets#600 is closed"],
		[
			"the ticket itself",
			"#534 (the rest)",
			"acme/widgets#534 is the issue in hand",
		],
	])(
		"refuses %s on the Outstanding line, naming the accepted form and writing nothing (#984)",
		(_, line, why) => {
			setUp();
			put("gql-closed", "600");
			const r = run(
				DECISION,
				`Done.\n\n${TRAILER}none\n**Outstanding:** ${line}\n`,
			);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(why);
			expect(r.stderr).toContain("`**Outstanding:** none`, or");
			untouched();
		},
	);

	it.each([
		["no Door line", ""],
		["a Door line with neither label", "**Door:** probably fine.\n"],
		[
			"an empty Door line, its label on the next (#1750)",
			"**Door:**\ntwo-way\n",
		],
	])("refuses a comment naming a commit sha with %s (#895)", (_, door) => {
		setUp();
		const r = run(
			DECISION,
			`Fixed in 605c04ec.\n\n${door}${TRAILER}none\n**Outstanding:** none.\n`,
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("names a commit sha but has no **Door:** line");
		expect(r.stderr).toContain(
			'"**Door:** two-way — <what undoing it takes>", or "**Door:** one-way — <which entry on the one-way list in docs/agents/issue-tracker.md>',
		);
		untouched();
	});

	it("refuses a roadmap card's own issue, pointing at /card-close", () => {
		setUp({ title: "search-v1 — Build search", parentLabels: null });
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("/card-close 534");
		expect(r.stderr).toContain('re-run with --reason "not planned"');
		untouched();
	});

	it("lets a not-planned close abandon a card's own issue", () => {
		setUp({ title: "search-v1 — Build search", parentLabels: null });
		expect(run(["--reason", "not planned"]).status).toBe(0);
	});

	it("does not take a card-prefixed child for the card's own issue", () => {
		setUp({ title: "search-v1 — one slice of it" });
		expect(run(DECISION).status).toBe(0);
	});

	const labellings: [string, string[]][] = [
		["a kind:ticket", ["takes:implement", "kind:ticket"]],
		["an issue without kind:ticket", ["takes:implement", "wayfinder:task"]],
	];

	it.each(labellings)(
		"refuses %s with an unticked criterion carrying no waived note",
		(_, labels) => {
			setUp({
				labels,
				body: "## Acceptance criteria\n\n- [x] done\n- [ ] still open\n",
			});
			const r = run(DECISION);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("- [ ] still open");
			expect(r.stderr).toContain(
				"Tick each one you verified (issue-body.js tick), or annotate it **waived:** <why>",
			);
			untouched();
		},
	);

	it.each(labellings)(
		"skips the criteria on a not-planned close of %s",
		(_, labels) => {
			setUp({
				labels,
				body: "## Acceptance criteria\n\n- [ ] never started\n",
			});
			expect(run([...DECISION, "--reason", "not planned"]).status).toBe(0);
		},
	);

	it.each(labellings)(
		"passes %s whose criteria are all ticked or waived",
		(_, labels) => {
			setUp({
				labels,
				body: "## Acceptance criteria\n\n- [x] done\n- [ ] not met **waived:** out of reach\n",
			});
			expect(run(DECISION).status).toBe(0);
		},
	);

	it("passes an issue with no criteria section", () => {
		setUp({
			labels: ["takes:implement"],
			body: "## What to build\n\n- [ ] a list that is not criteria\n",
		});
		expect(run(DECISION).status).toBe(0);
	});

	it.each([
		["no decision line", [] as string[], "--decision"],
		// #7471
		[
			"a decision line that is only its own #534 prefix",
			["--decision", "#534 —"],
			'--decision "<one-line gist>" is required',
		],
		[
			"a multi-line decision line",
			["--decision", "one\ntwo"],
			"more than one line",
		],
	])(
		"refuses a map parent with %s, leaving the issue and its claim untouched",
		(_, args, says) => {
			setUp();
			const r = run(args);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(says);
			untouched();
		},
	);

	it("refuses an unknown flag as an unexpected argument, naming --decision and leaving the issue and its claim untouched", () => {
		setUp();
		const r = run(["--no-such-flag", "one call resolves"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("unexpected argument '--no-such-flag'");
		expect(r.stderr).toContain('--decision "<gist>"');
		untouched();
	});

	it.each([
		["no issue number", ["--comment-file", "x"], "an issue number is required"],
		[
			"an unknown reason",
			["534", "--comment-file", "x", "--reason", "dup"],
			`--reason is completed or "not planned", not 'dup'`,
		],
	])(
		"exits 2 on a usage error: %s, saying what it requires",
		(_, args, says) => {
			const r = runInProcess(SCRIPT, args, { env: process.env });
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(says);
		},
	);
});

describe("census rows the ticket's commits expired (#1876)", () => {
	const guardRel = "scripts/guard-one.sh";
	const writeGuard = (body: string) => {
		fs.mkdirSync(path.join(sb.repo, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(sb.repo, guardRel), body);
	};
	const writeAnchors = (root = sb.repo) =>
		fs.writeFileSync(
			path.join(root, "scripts/instruction-surface-anchors.json"),
			JSON.stringify({
				guards: {
					[guardRel]: {
						digest: digestAt(readSnapshot(root, "HEAD"), guardRel),
						verdict: "v",
					},
				},
			}),
		);
	const anchored = () => {
		gitRepo(sb);
		writeGuard("#!/bin/sh\necho rule one\n");
		commitAll(sb, "seed");
		writeAnchors();
		commitAll(sb, "anchor");
	};

	it("refuses a close whose commit changed what a measured guard prints, naming the row and the re-anchor", () => {
		setUp({ parentLabels: null });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  ${guardRel}\n`);
		expect(r.stderr).toContain(`--rebaseline --only ${guardRel}`);
		expect(r.stderr).toContain("**Census:**");
		untouched();
	});

	it("passes where the session's worktree holds the re-anchor the host checkout lacks (#5965; pair: refuses a close whose commit changed what a measured guard prints)", () => {
		setUp({ parentLabels: null });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		const wt = path.join(sb.repo, ".claude", "worktrees", "q");
		execFileSync("git", ["worktree", "add", "-q", "--detach", wt], {
			cwd: sb.repo,
		});
		writeAnchors(wt);
		execFileSync("git", ["commit", "-qam", "Re-anchor the guard (#534)"], {
			cwd: wt,
		});
		const r = run([], COMMENT, wt);
		expect(r.stderr).not.toContain("**Census:**");
		expect(r.status).toBe(0);
	});

	it("passes a close whose only expiring commit is dated before the issue was created (#5947)", () => {
		setUp({ parentLabels: null, createdAt: "2050-01-01T00:00:00Z" });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain("**Census:**");
	});

	it("skips the census check, saying so, where the issue gives no creation time (#5947)", () => {
		setUp({ parentLabels: null, createdAt: "" });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"#534: census check skipped — #534 gives no creation time to bound its commit walk (none).",
		);
	});

	it("refuses a close whose commit reworded a rule file a measured guard prints (#1914)", () => {
		setUp({ parentLabels: null });
		const rule = path.join(sb.repo, "docs/agents/rules/one.txt");
		fs.mkdirSync(path.dirname(rule), { recursive: true });
		fs.writeFileSync(rule, "Rule one.\n");
		gitRepo(sb);
		writeGuard("#!/bin/sh\nrule_text one\n");
		commitAll(sb, "seed");
		fs.writeFileSync(
			path.join(sb.repo, "scripts/instruction-surface-anchors.json"),
			JSON.stringify({
				guards: {
					[guardRel]: {
						digest: digestAt(readSnapshot(sb.repo, "HEAD"), guardRel),
						verdict: "v",
					},
				},
			}),
		);
		commitAll(sb, "anchor");
		fs.writeFileSync(rule, "Rule one, reworded.\n");
		commitAll(sb, "Reword the rule (#534)");
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  ${guardRel}\n`);
		untouched();
	});

	it("names each row the ticket's commits expired, one through a rule file its core's deeper lib names (#3411)", () => {
		setUp({ parentLabels: null });
		const core = "scripts/lib/four.js";
		const write = (rel: string, body: string) => {
			fs.mkdirSync(path.dirname(path.join(sb.repo, rel)), { recursive: true });
			fs.writeFileSync(path.join(sb.repo, rel), body);
		};
		gitRepo(sb);
		writeGuard("#!/bin/sh\necho rule one\n");
		write(core, "module.exports = { decide: () => null };\n");
		write(
			"scripts/lib/four-host.js",
			'const { refusal } = require("./deeper");\nmodule.exports = { buildHostPorts: () => ({ refusal }) };\n',
		);
		write(
			"scripts/lib/deeper.js",
			'module.exports = { refusal: () => readRuleTextOr("deep") };\n',
		);
		write(
			"scripts/lib/guard-cores.json",
			JSON.stringify({
				PreToolUse: [
					{
						name: "four",
						core: "four.js",
						host: "four-host.js",
						tools: "Bash",
						failure: "open",
					},
				],
			}),
		);
		write("docs/agents/rules/deep.txt", "Deep.\n");
		commitAll(sb, "seed");
		write(
			"scripts/instruction-surface-anchors.json",
			JSON.stringify({
				guards: Object.fromEntries(
					[guardRel, core].map((rel) => [
						rel,
						{
							digest: digestAt(readSnapshot(sb.repo, "HEAD"), rel),
							verdict: "v",
						},
					]),
				),
			}),
		);
		commitAll(sb, "anchor");
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		write("docs/agents/rules/deep.txt", "Deep, reworded.\n");
		commitAll(sb, "Reword the deep rule (#534)");
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  ${guardRel}\n`);
		expect(r.stderr).toContain(`  ${core}\n`);
		untouched();
	});

	describe("a reachReads record the ticket's commits drifted (#7726)", () => {
		const jsGuard = "scripts/guard-reads.js";
		const lib = "scripts/lib/reads.js";
		const write = (rel: string, body: string) => {
			fs.mkdirSync(path.dirname(path.join(sb.repo, rel)), { recursive: true });
			fs.writeFileSync(path.join(sb.repo, rel), body);
		};
		const reanchor = (reachReads: string[]) =>
			write(
				"scripts/instruction-surface-anchors.json",
				JSON.stringify({
					guards: {
						[jsGuard]: {
							digest: digestAt(readSnapshot(sb.repo, "HEAD"), jsGuard),
							verdict: "v",
							payloads: [
								{ name: "quiet", argv: ["node", "-e", ""], stdin: "" },
							],
						},
					},
					reachReads,
				}),
			);
		const buildNestedReadRepo = (reachReads: string[]) => {
			gitRepo(sb);
			write(jsGuard, 'require("./lib/reads.js");\n');
			write(lib, "module.exports = {};\n");
			write("docs/data.json", "{}\n");
			commitAll(sb, "seed");
			reanchor([]);
			commitAll(sb, "anchor");
			write(
				lib,
				'const path = require("node:path");\nmodule.exports = { at: (root) => path.join(root, "docs", "data.json") };\n',
			);
			commitAll(sb, "Read a nested file root-relative (#534)");
			reanchor(reachReads);
			const dirty = execFileSync("git", ["status", "--porcelain"], {
				cwd: sb.repo,
				encoding: "utf8",
			});
			if (dirty !== "") commitAll(sb, "Re-anchor the guard (#534)");
		};

		it("refuses a close whose commits left the record stale, naming the drift and --only reachReads", () => {
			setUp({ parentLabels: null });
			buildNestedReadRepo([]);
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("(+docs/data.json)");
			expect(r.stderr).toContain("--rebaseline --only reachReads");
			expect(r.stderr).not.toContain("Re-measure each");
			expect(r.stderr).toContain("**Census:**");
			untouched();
		});

		it("passes where the re-anchor recorded the new read (pair: refuses a close whose commits left the record stale)", () => {
			setUp({ parentLabels: null });
			buildNestedReadRepo(["docs/data.json"]);
			const r = run([]);
			expect(r.stderr).not.toContain("**Census:**");
			expect(r.status).toBe(0);
		});
	});

	const anchorsRel = "scripts/instruction-surface-anchors.json";
	const rewordAndReanchor = () => {
		const stale = fs.readFileSync(path.join(sb.repo, anchorsRel), "utf8");
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		writeAnchors();
		return stale;
	};

	it("passes where HEAD re-anchored the row and a neighbour's dirty copy holds the old digest (#3521)", () => {
		setUp({ parentLabels: null });
		anchored();
		const stale = rewordAndReanchor();
		commitAll(sb, "Re-anchor the guard (#534)");
		fs.writeFileSync(path.join(sb.repo, anchorsRel), stale);
		expect(run([]).status).toBe(0);
	});

	it("refuses where only a neighbour's dirty copy re-anchored the row (#3521)", () => {
		setUp({ parentLabels: null });
		anchored();
		rewordAndReanchor();
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  ${guardRel}\n`);
		untouched();
	});

	it("passes where the ticket's commit only cut comments", () => {
		setUp({ parentLabels: null });
		anchored();
		writeGuard("#!/bin/sh\n# why it says so\necho rule one\n");
		commitAll(sb, "Explain the guard (#534)");
		expect(run([]).status).toBe(0);
	});

	it("passes where the change came from another tracker's #534", () => {
		setUp({ parentLabels: null });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (gadgets#534)");
		expect(run([]).status).toBe(0);
	});

	it("passes a comment whose Census line says why the row is left", () => {
		setUp({ parentLabels: null });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		expect(
			run([], `${COMMENT}**Census:** re-measured under #535.\n`).status,
		).toBe(0);
	});

	it("refuses an empty Census line, its value on the next, naming the guard whose row expired (#1750)", () => {
		setUp({ parentLabels: null });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		const r = run([], `${COMMENT}**Census:**\nre-measured under #535.\n`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  ${guardRel}\n`);
		untouched();
	});

	describe("a payload replay through a file the digest leaves out (#7477)", () => {
		const jsGuard = "scripts/guard-words.js";
		const words = "scripts/lib/words.json";
		const write = (rel: string, body: string, root = sb.repo) => {
			fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
			fs.writeFileSync(path.join(root, rel), body);
		};
		const printsWord = [
			"node",
			"-e",
			'process.stdout.write(require("./scripts/lib/words.json").word)',
		];
		const writeRow = (
			verdict: string,
			root: string,
			argv: string[] | null = printsWord,
		) =>
			write(
				anchorsRel,
				JSON.stringify({
					guards: {
						[jsGuard]: {
							digest: digestAt(readSnapshot(root, "HEAD"), jsGuard),
							verdict,
							...(argv && { payloads: [{ name: "word", argv, stdin: "" }] }),
						},
					},
				}),
				root,
			);
		const wordsGuard =
			'const { word } = require("./lib/words.json");\nprocess.stdout.write(word);\n';
		const printer = "scripts/print-word.js";
		const seeded = (repo: string, files: Record<string, string>) => {
			identityRepoTemplate(repo);
			writeConfig(repo);
			for (const [rel, body] of Object.entries(files)) write(rel, body, repo);
			commitAll({ repo }, "seed");
		};
		const repos = defineTemplate({
			words: (repo) => {
				seeded(repo, {
					[jsGuard]: wordsGuard,
					[words]: '{ "word": "one", "unread": 1 }\n',
				});
				writeRow("prints one", repo);
				commitAll({ repo }, "anchor");
			},
			unpaid: (repo) => {
				seeded(repo, {
					[jsGuard]: wordsGuard,
					[words]: '{ "word": "one", "unread": 1 }\n',
				});
				writeRow("prints one", repo, null);
				commitAll({ repo }, "anchor");
			},
			faultingReplay: (repo) => {
				seeded(repo, {
					[guardRel]: "#!/bin/sh\necho rule one\n",
					[jsGuard]: wordsGuard,
					[words]: '{ "word": "one" }\n',
				});
				const snap = readSnapshot(repo, "HEAD");
				write(
					anchorsRel,
					JSON.stringify({
						guards: {
							[guardRel]: { digest: digestAt(snap, guardRel), verdict: "v" },
							[jsGuard]: {
								digest: digestAt(snap, jsGuard),
								verdict: "v",
								payloads: {},
							},
						},
					}),
					repo,
				);
				commitAll({ repo }, "anchor");
			},
			printer: (repo) => {
				seeded(repo, {
					[jsGuard]: 'process.stdout.write("guard");\n',
					[printer]: 'process.stdout.write("one");\n',
				});
				writeRow("prints one", repo, ["node", printer]);
				commitAll({ repo }, "anchor");
			},
		});
		const anchoredWords = () => repos.instantiate(sb.repo, "words");

		it("refuses a close whose commit moved a payload's output, naming the row, the payload and the verdict to rewrite", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			write(words, '{ "word": "two", "unread": 1 }\n');
			commitAll(sb, "Change the word (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`  ${jsGuard}: word at `);
			expect(r.stderr).toContain(`rewrite the row's verdict in ${anchorsRel}`);
			expect(r.stderr).not.toContain("--rebaseline --only");
			untouched();
		});

		it("refuses a close whose commit reached a row with no payloads only through such a file, naming it unchecked (#7746)", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "unpaid");
			write(words, '{ "word": "one", "unread": 2 }\n');
			commitAll(sb, "Change the unread key (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("so whether its output moved went unchecked");
			expect(r.stderr).toContain(`  ${jsGuard} at `);
			expect(r.stderr).toContain(`Give each row payloads in ${anchorsRel}`);
			expect(r.stderr).not.toContain("--rebaseline --only");
			expect(r.stderr).toContain("**Census:**");
			untouched();
		});

		it("passes once a later commit gives the row payloads its output held through (pair: refuses a close whose commit reached a row with no payloads)", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "unpaid");
			write(words, '{ "word": "one", "unread": 2 }\n');
			commitAll(sb, "Change the unread key (#534)");
			writeRow("prints one", sb.repo);
			commitAll(sb, "Give the row payloads (#534)");
			const r = run([]);
			expect(r.stderr).not.toContain("**Census:**");
			expect(r.status).toBe(0);
		});

		it("passes once a later commit rewrites the row's verdict (pair: refuses a close whose commit moved a payload's output)", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			write(words, '{ "word": "two", "unread": 1 }\n');
			commitAll(sb, "Change the word (#534)");
			writeRow("prints two", sb.repo);
			commitAll(sb, "Re-measure the guard (#534)");
			expect(run([]).status).toBe(0);
		});

		it("still refuses a digest-expired row where the replay faults (pair: refuses a close whose commit moved a payload's output)", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "faultingReplay");
			writeGuard("#!/bin/sh\necho rule one, reworded\n");
			write(words, '{ "word": "two" }\n');
			commitAll(sb, "Reword the guard and the word (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`  ${guardRel}\n`);
			untouched();
		});

		it("refuses a close whose commit changed only the program a payload runs, naming the row and the payload", () => {
			setUp({ parentLabels: null });
			repos.instantiate(sb.repo, "printer");
			write(printer, 'process.stdout.write("two");\n');
			commitAll(sb, "Change the printer (#534)");
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`  ${jsGuard}: word at `);
			expect(r.stderr).toContain(`rewrite the row's verdict in ${anchorsRel}`);
			untouched();
		});

		it("passes where the commit changed the data file but no payload's output", () => {
			setUp({ parentLabels: null });
			anchoredWords();
			write(words, '{ "word": "one", "unread": 2 }\n');
			commitAll(sb, "Change the unread field (#534)");
			expect(run([]).status).toBe(0);
		});
	});
});

describe("commits the pushed ref lacks (#3101)", () => {
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: sb.repo, encoding: "utf8" }).trim();
	const push = () => git("update-ref", "refs/remotes/origin/main", "HEAD");
	const fix = () => {
		fs.writeFileSync(
			path.join(sb.repo, ".claude", "workflow-core.json"),
			JSON.stringify({
				contract: 1,
				founder: "T",
				tracker: "acme/widgets",
				modules: [],
			}),
		);
		gitRepo(sb);
		commitAll(sb, "seed");
		push();
		fs.writeFileSync(path.join(sb.repo, "fix.txt"), "fixed\n");
		commitAll(sb, "Fix the stop (#534)");
	};

	it("refuses a close whose commit is not on the pushed ref, naming it and the escape", () => {
		setUp({ parentLabels: null });
		fix();
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("#534's commit is not on origin/main");
		expect(r.stderr).toContain(" Fix the stop (#534)\n");
		expect(r.stderr).toContain("**Unlanded:**");
		untouched();
	});

	it("passes once the commit is pushed", () => {
		setUp({ parentLabels: null });
		fix();
		push();
		expect(run([]).status).toBe(0);
	});

	it("takes the pushed ref from the host root's config, not the worktree's (#4280)", () => {
		setUp({ parentLabels: null });
		fix();
		const wt = path.join(sb.repo, ".claude", "worktrees", "q");
		git("worktree", "add", "-q", "--detach", wt);
		fs.writeFileSync(
			path.join(wt, ".claude", "workflow-core.json"),
			JSON.stringify({ contract: 1, tracker: "acme/widgets", modules: [] }),
		);
		git("update-ref", "refs/remotes/origin/queue/q", "HEAD~1");
		const r = run([], COMMENT, wt);
		expect(r.stderr).toContain("#534's commit is not on origin/queue/q");
		untouched();
	});

	it("refuses a close whose comment names a commit off HEAD that origin/main lacks (#3092)", () => {
		setUp({ parentLabels: null });
		fix();
		push();
		git("checkout", "-q", "-b", "side");
		fs.writeFileSync(path.join(sb.repo, "side.txt"), "fixed\n");
		commitAll(sb, "Fix the stop");
		const sha = git("rev-parse", "HEAD");
		git("checkout", "-q", "-");
		const r = run(
			[],
			`${COMMENT}Fixed in ${sha}.\n**Door:** two-way — revert it.\n`,
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			`  ${git("rev-parse", "--short", sha)} Fix the stop\n`,
		);
		untouched();
	});

	it("refuses a close whose comment names such a commit by an all-digit short sha (#3230)", () => {
		setUp({ parentLabels: null });
		fix();
		push();
		git("checkout", "-q", "-b", "side");
		const { sha, short } = hexShaCommit(sb.repo, "Fix the stop", "digits");
		git("checkout", "-q", "-");
		const r = run([], `${COMMENT}Fixed in ${short}.\n`);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			`  ${git("rev-parse", "--short", sha)} Fix the stop\n`,
		);
		untouched();
	});

	it("passes a comment whose Unlanded line says why", () => {
		setUp({ parentLabels: null });
		fix();
		expect(
			run([], `${COMMENT}**Unlanded:** a neighbour's cite in passing.\n`)
				.status,
		).toBe(0);
	});
});

describe("the map append", () => {
	it("exits 1 naming the map when it has no Decisions so far section, writing nothing", () => {
		setUp({ map: "## Something else\n\nbody\n" });
		const r = run(DECISION);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("map #528 has no '## Decisions so far'");
		untouched();
	});

	it("exits 1 when a neighbour's Decisions line vanishes during the append, quoting the lost line and keeping its own", () => {
		setUp();
		put("clobber", "## Decisions so far\n\n## Not yet specified\n\nfog\n");
		const r = run(DECISION);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("- #530 — neighbour's line");
		expect(readMapLines()).toEqual(["- #534 — one call resolves"]);
	});
});

describe("a review record in the close comment (#3846)", () => {
	const gitHere = (...args: string[]) =>
		execFileSync("git", args, { cwd: sb.repo, encoding: "utf8" }).trim();
	const Tier =
		"**Review tier:** escalated — secret handling; not mission-critical.";
	const Head =
		"**Review findings:** base aaaaaaa1, reviewed bbbbbbb2, landed ccccccc3";
	const onTicket = (...bodies: string[]) =>
		put(
			"comments.json",
			bodies.map((body) => ({
				user: { login: "me" },
				body,
				created_at: "2026-11-01T12:00:00Z",
			})),
		);
	const closing = (record: string) =>
		`${COMMENT}**Door:** two-way — revert it.\n${record}\n`;
	const refused = (record: string, text: string) => {
		const before = posted();
		const r = run(DECISION, closing(record));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(text);
		expect(r.stderr).toContain("Nothing written.");
		expect(posted()).toBe(before);
		expect(JSON.parse(read("issue.json")).state).toBe("open");
	};
	const passes = (record: string) => {
		const r = run(DECISION, closing(record));
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
	};

	it("refuses a note after the landed sha, naming the remedy, under a tier on an earlier comment or its own", () => {
		setUp();
		onTicket(Tier);
		refused(
			`${Head} (queued on landing), paths a.ts`,
			"record not in the form",
		);
		onTicket();
		refused(
			`${Tier}\n${Head.replace("ccccccc3", "pending (ccccccc3 on landing)")}`,
			"need not have reached main yet",
		);
	});

	it("refuses disposition lines cut off from their record", () => {
		setUp();
		onTicket(Tier);
		refused(
			`${Head}, paths a.ts\nThe findings were:\n- FIXED: a leak (Focus)`,
			"1 - FIXED or - TICKETED line past a line that ends its list",
		);
	});

	it("passes a plain pushed sha with its list straight under it, prose after", () => {
		setUp();
		onTicket(Tier);
		passes(
			`${Head}, paths a.ts\n- FIXED: a leak (Focus)\nFocus 1, Standards 0.`,
		);
	});

	it("passes prose under a record whose defects sit under the next, as #3737's does", () => {
		setUp();
		onTicket(Tier);
		passes(
			`${Head}, paths a.ts\nIts defects are under the next.\n${Head.replace("ccccccc3", "ddddddd4")}, paths b.ts\n- FIXED: a leak (Focus)`,
		);
	});

	it("passes an ordinary review report with no counted tier above it, a backticked mention, and a declined line past the prose", () => {
		setUp();
		onTicket("**Review tier:** standard");
		passes("**Review findings:** 2 fixed, 1 declined.");
		setUp();
		onTicket(Tier);
		passes(
			`\`**Review findings:** base <sha>\` names the form.\n${Head}\nProse.\n- DECLINED: not one (Spec)`,
		);
	});

	it("reads a dash with no space as a disposition line, so one past prose is refused", () => {
		setUp();
		onTicket(Tier);
		refused(
			`${Head}, paths a.ts\n-FIXED: a leak (Focus)\nProse.\n-TICKETED #9: a lock (Spec)`,
			"1 - FIXED or - TICKETED line past a line that ends its list",
		);
	});

	it.each([
		[
			3817,
			"**Review findings:** base fa86cc9ed7c333202bc6b4e5c4939f1934f45641, reviewed 22018e4b7e5113b0a141a9db4f82a6203cf45fe3, landed 88a44510b, paths scripts/lib/read-hidden.js scripts/write-secret.js. scripts/write-secret.test.ts and docs/test-read-edges.json joined with the fixes.",
			'"scripts/write-secret.js."',
		],
		[
			3826,
			"**Review findings:** base `88a44510be20f03e872e02ed3b05e0b496d58577`, reviewed `98f36d9c9a871ecd5c577b1f7b08856bd0e1b398`, landed `6a459da0c`, paths `scripts/lib/read-hidden.js,scripts/test_write_secret_tty.py`. Landed names the commit queued on `landing`, not yet on `main`.",
			'"scripts/test_write_secret_tty.py. Landed names the commit queued on landing"',
		],
		[
			2085,
			"**Review findings:** base 23f76f5f0305f7a3dd6768e82d27557778208484, reviewed 75982fd5ef153713a69fd079009076d5b795bde1, landed 19ba39677, paths scripts/lib/atomic-write.js, scripts/lib/atomic-write.test.ts and the 27 routed sites, tests and manifest in that commit",
			'"scripts/lib/atomic-write.test.ts and the 27 routed sites"',
		],
	])(
		"refuses #%s's filed record, the note read as paths (#3907)",
		(_, record, entry) => {
			setUp();
			onTicket(Tier);
			refused(record, entry);
		},
	);

	it("refuses a path-shaped entry the record's replay never changed, judged in this checkout (#3907)", () => {
		setUp();
		onTicket(Tier);
		gitRepo(sb);
		commitAll(sb, "seed");
		const base = gitHere("rev-parse", "HEAD");
		fs.writeFileSync(path.join(sb.repo, "changed.ts"), "1\n");
		commitAll(sb, "Change");
		const landed = gitHere("rev-parse", "HEAD");
		const head = `**Review findings:** base ${base}, reviewed ${landed}, landed ${landed}`;
		refused(`${head}, paths changed.ts other.ts`, "no note after them");
		refused(`${head}, paths changed.ts other.ts`, '"other.ts"');
		passes(`${head}, paths changed.ts`);
	});

	it("refuses a record under no tier or the standard tier, naming the tier owed (#3907)", () => {
		setUp();
		onTicket();
		refused(`${Head}, paths a.ts`, "under no tier line");
		onTicket("**Review tier:** standard");
		refused(`${Head}, paths a.ts`, "under the tier standard");
		refused(`${Head}, paths a.ts`, "as plain prose");
	});

	it("refuses a record under a tier in no known word on an earlier comment (#3907)", () => {
		setUp();
		onTicket("**Review tier:** mission critical");
		refused(`${Head}, paths a.ts`, "under the tier mission");
	});

	it("refuses a base this checkout does not hold, and takes a directory the replay changes under as a path (#3907)", () => {
		setUp();
		onTicket(Tier);
		gitRepo(sb);
		commitAll(sb, "seed");
		const base = gitHere("rev-parse", "HEAD");
		fs.mkdirSync(path.join(sb.repo, "dir"));
		fs.writeFileSync(path.join(sb.repo, "dir", "a.ts"), "1\n");
		commitAll(sb, "Change");
		const landed = gitHere("rev-parse", "HEAD");
		refused(
			`**Review findings:** base ${"e".repeat(40)}, reviewed ${landed}, landed ${landed}, paths dir`,
			"naming the base its review ran from",
		);
		passes(
			`**Review findings:** base ${base}, reviewed ${landed}, landed ${landed}, paths dir ./dir/a.ts`,
		);
	});

	const buildReplay = () => {
		gitRepo(sb);
		fs.mkdirSync(path.join(sb.repo, "dir"));
		fs.writeFileSync(path.join(sb.repo, "untouched.ts"), "0\n");
		fs.writeFileSync(path.join(sb.repo, "dir", "a.ts"), "0\n");
		commitAll(sb, "seed");
		const base = gitHere("rev-parse", "HEAD");
		fs.mkdirSync(path.join(sb.repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(sb.repo, "dir", "a.ts"), "1\n");
		fs.writeFileSync(path.join(sb.repo, "docs", "my file.md"), "1\n");
		commitAll(sb, "Change");
		const landed = gitHere("rev-parse", "HEAD");
		return (paths: string) =>
			`**Review findings:** base ${base}, reviewed ${landed}, landed ${landed}, paths ${paths}`;
	};

	it("refuses a path its replay leaves unchanged with a remedy that, followed, clears it (#4050)", () => {
		setUp();
		onTicket(Tier);
		const record = buildReplay();
		refused(
			record("dir/a.ts,untouched.ts"),
			'write the record with the marker\'s paths= less any of "untouched.ts" it names',
		);
		passes(record("dir/a.ts"));
	});

	it.each([
		"docs/my file.md",
		"dir/a.ts,docs/my file.md",
		"`dir/a.ts`, `docs/my file.md`",
	])("takes a path holding a space as one path: paths %s (#4050)", (paths) => {
		setUp();
		onTicket(Tier);
		passes(buildReplay()(paths));
	});

	it("judges a comma-separated entry holding a space whole though its words name changed paths (#4050)", () => {
		setUp();
		onTicket(Tier);
		refused(
			buildReplay()("dir/a.ts,docs/my file.md,dir a.ts"),
			'less any of "dir a.ts" it names',
		);
	});

	it("names an entry holding a space whole where no word of it changed (#4050)", () => {
		setUp();
		onTicket(Tier);
		refused(
			buildReplay()("dir/a.ts,docs/no file.md"),
			'whose paths hold "docs/no file.md", no path changed',
		);
	});

	it.each([
		"- Fixed: a leak",
		"- **FIXED**: a leak",
		"* FIXED: a leak",
		"1. FIXED: a leak",
		"- Fix: a leak",
		"- Fixes: a leak",
		"- TICKET #12: a leak",
		"- Ticket #12: a leak",
		"- Fixing: a leak",
		"- TICKETING: a leak",
	])("refuses the disposition line %s (#3907)", (line) => {
		setUp();
		onTicket(Tier);
		refused(
			`${Head}, paths a.ts\n${line} (Focus)`,
			"1 disposition line not spelt - FIXED or - TICKETED, so they count 0. Correct it: write the record with each line spelt",
		);
	});

	it("refuses a tier in no known word in the comment, a record under it or none (#3907)", () => {
		setUp();
		onTicket();
		refused("**Review tier:** mission critical", "a tier in no known word");
		refused(
			`**Review tier:** mission critical\n${Head}, paths a.ts`,
			"**Review tier:** mission critical",
		);
	});

	it("passes a tier or record only named: in backticks, in a fence, in a quote, in a quoted line (#3907)", () => {
		setUp();
		onTicket(Tier);
		passes(
			`\`**Review tier:** mission critical\` and "**Review tier:** nope" name the form.\n\`\`\`\n${Head} (queued)\n\`\`\`\n> ${Head} (queued)`,
		);
	});

	it("fails open with a note where the ticket's comments cannot be read, the second-post check then stopping the close", () => {
		setUp();
		put("comments-fail", "");
		const r = run(DECISION, closing(`${Head} (queued)`));
		expect(r.stdout).toContain("review record check skipped");
		expect(r.status).toBe(1);
		fs.rmSync(state("comments-fail"));
		expect(posted()).toBe(0);
	});

	it("adds no comments read for a close that names no record, beside the second-post check's and the named gates'", () => {
		setUp();
		expect(run(DECISION).status).toBe(0);
		expect(readCalls().filter((c) => c.includes("/comments"))).toHaveLength(2);
	});
});

describe("the gated issues a close names (#6539)", () => {
	const Gate =
		"**Gated until:** 2999-12-06 — only the republish to both fixed links is left";

	const putOpen = () =>
		put("open.json", [
			{ number: 385, title: "Widen two reference pages", body: `x\n${Gate}\n` },
			{ number: 400, title: "Never named", body: `x\n${Gate}\n` },
		]);

	it("prints the gated sibling its parent's body names, with its gate line, and not one left unnamed", () => {
		setUp({
			parentLabels: ["kind:spec"],
			map: "The pages' layout is #385's.\n",
		});
		putOpen();
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("GATES TO RE-JUDGE — #534's close names 1");
		expect(r.stdout).toContain("#385  Widen two reference pages");
		expect(r.stdout).toContain(Gate);
		expect(r.stdout).not.toContain("#400");
	});

	it("prints no gate a wayfinder:map parent's body names, whose list names most of its children (#7473)", () => {
		setUp({ map: `${MAP}\nThe pages' layout is #385's.\n` });
		putOpen();
		const r = run(DECISION);
		expect(r.status).toBe(0);
		expect(r.stdout).not.toContain("GATES TO RE-JUDGE");
		expect(r.stdout).not.toContain("#385");
	});

	it("prints the gated issue its resolution comment names", () => {
		setUp({ parentLabels: null });
		putOpen();
		const r = run([], COMMENT.replace("Done.", "Done; overtakes #385."));
		expect(r.stdout).toContain("#385  Widen two reference pages");
	});

	it("warns and still closes where the open issues cannot be read", () => {
		setUp({ parentLabels: ["kind:spec"], map: "#385\n" });
		put("open-fail", "");
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(
			"#534 is closed, but the open gated issues it names were not read",
		);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
	});
});

describe("a re-run after a partial failure", () => {
	it("posts no second comment when the close failed, and finishes the close", () => {
		setUp();
		put("close-fails", "");
		const first = run(DECISION);
		expect(first.status).toBe(1);
		expect(first.stderr).toContain("Re-run to finish");
		expect(posted()).toBe(1);
		expect(claimed()).toBe(true);
		expect(readActs()).toEqual([]);

		fs.rmSync(state("close-fails"));
		const again = run(DECISION);
		expect(again.status).toBe(0);
		expect(again.stdout).toContain("not posted again");
		expect(posted()).toBe(1);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
		expect(readMapLines()).toHaveLength(1);
	});

	it("retries no close on a closed issue and adds no second map line", () => {
		setUp();
		put("edit-fails", "");
		expect(run(DECISION).status).toBe(1);
		expect(readMapLines()).toEqual([]);

		fs.rmSync(state("edit-fails"));
		const again = run(DECISION);
		expect(again.status).toBe(0);
		expect(again.stdout).toContain("already closed");
		expect(readMapLines()).toHaveLength(1);

		const third = run(DECISION);
		expect(third.status).toBe(0);
		expect(posted()).toBe(1);
		expect(readCalls().filter((c) => c.startsWith("issue close"))).toHaveLength(
			1,
		);
		expect(readMapLines()).toHaveLength(1);
		expect(readActs()).toEqual(["close acme/widgets#534"]);
	});
});

describe("the **Compactions:** line", () => {
	const lastPosted = () => JSON.parse(read("comments.json")).at(-1).body;
	const compacted = (keys: string[]) => {
		const dir = path.join(sb.repo, ".claude", "tmp", "markers");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, `.session-ceiling-compactions-${ME}`),
			`${keys.join("\n")}\n`,
		);
	};

	it("ends a kind:ticket's comment with this session's autocompaction count", () => {
		setUp();
		compacted(["c1", "c2", "pending:2026-11-05T00:00:00Z"]);
		expect(run(DECISION).status).toBe(0);
		expect(lastPosted()).toBe(
			`${COMMENT.trimEnd()}\n\n**Compactions:** 3 (session ${ME})\n`,
		);
	});

	it("writes 0 for a session that never autocompacted", () => {
		setUp();
		expect(run(DECISION).status).toBe(0);
		expect(
			lastPosted().endsWith(`
**Compactions:** 0 (session ${ME})
`),
		).toBe(true);
	});

	it("writes no line on an issue that is not a kind:ticket", () => {
		setUp({ labels: ["takes:implement", "kind:spec"], body: "Spec.\n" });
		compacted(["c1"]);
		expect(run(DECISION).status).toBe(0);
		expect(lastPosted()).toBe(COMMENT);
	});

	it("keeps this session's line where the comment already carries it", () => {
		setUp();
		compacted(["c1"]);
		const own = `${COMMENT}**Compactions:** 7 (session ${ME})\n`;
		expect(run(DECISION, own).status).toBe(0);
		expect(lastPosted()).toBe(own);
	});

	it("adds its own line beside one quoted from another session (#4410)", () => {
		setUp();
		compacted(["c1"]);
		const quoted = `${COMMENT}**Compactions:** 10 (session sess-before)\n`;
		expect(run(DECISION, quoted).status).toBe(0);
		expect(lastPosted()).toBe(
			`${quoted.trimEnd()}\n\n**Compactions:** 1 (session ${ME})\n`,
		);
	});
});

describe("the founder's-words conditions (#7409)", () => {
	const wordsBody = `${BODY}\n## T's words\n\n> Make it blue\n`;

	it("refuses a close of a ticket quoting the founder with no Conditions block, writing nothing", () => {
		setUp({ body: wordsBody, parentLabels: null });
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("has no **Conditions:** block");
		untouched();
	});

	it("closes one whose Conditions block gives each condition its evidence", () => {
		setUp({ body: wordsBody, parentLabels: null });
		const r = run(
			[],
			`${COMMENT}\n**Conditions:**\n- "Make it blue" — \`colour: blue\`\n`,
		);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});
});

describe("the rulings in force on the ticket, read before its close posts (#7736)", () => {
	const seedRegister = (status: string) =>
		writeRegister(
			sb.repo,
			[
				buildEntry("R1", {
					statement: "Every move's form video explains form aloud.",
					governs: ["guides/page.html"],
					keys: ["form-video"],
					status,
					...(status === "in-force" ? {} : { supersededBy: "R1" }),
				}),
			],
			{ "form-video": ["narrated"] },
		);
	afterEach(() =>
		fs.rmSync(path.join(sb.repo, ".claude", "rulings"), {
			recursive: true,
			force: true,
		}),
	);
	const Pick = COMMENT.replace(
		"Done.",
		"Pick: a clinic clip (0:14, no voice).",
	);

	it("prints the entries on its keys and paths before anything posts, then closes on the digest", () => {
		seedRegister("in-force");
		setUp({ body: `${BODY}\nKeys: form-video\n`, parentLabels: null });
		const first = run([], Pick);
		expect(first.status).toBe(2);
		expect(first.stdout).toContain(
			"Rulings in force on this ticket's keys and paths",
		);
		expect(first.stdout).toContain(
			'R1 (binding; keys: form-video; governs: guides/page.html) — "Every move\'s form video explains form aloud."',
		);
		expect(first.stderr).toContain("Nothing written.");
		untouched();
		const digest = /--rulings-read ([0-9a-f]+)/.exec(first.stderr)?.[1];
		expect(digest).toBeDefined();
		const r = run(["--rulings-read", String(digest)], Pick);
		expect(r.status).toBe(0);
		expect(JSON.parse(read("issue.json")).state).toBe("closed");
	});

	it("matches a governed path the close comment declares", () => {
		seedRegister("in-force");
		setUp({ parentLabels: null });
		const r = run(
			[],
			COMMENT.replace("Done.", "Done.\n\nPaths: guides/page.html"),
		);
		expect(r.status).toBe(2);
		expect(r.stdout).toContain("R1 (binding;");
	});

	it("asks for no read while the register holds no in-force entry", () => {
		seedRegister("superseded");
		setUp({ body: `${BODY}\nKeys: form-video\n`, parentLabels: null });
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stdout).not.toContain("Rulings in force");
	});
});

describe("a close recording an answered round (#7737)", () => {
	const Refused =
		"the comment records an answered round but cites no rulings-register entry";

	it.each([
		["an answered Round line", "Done: answered Round 2 on the cache key."],
		["a question and its letter", "Done: the founder took Q1 (B)."],
		["a question and its letter unspaced (#7791)", "Done: he took Q1(B)."],
		[
			"a round answered here beside a cited one (#7791)",
			"Done: per #7722 Q1 (C), the founder took Q2 (A).",
		],
		[
			"a round cited by this ticket's own number (#7791)",
			"Done: the founder took #534 Q1 (B).",
		],
		[
			"a round cited by this ticket's repo-qualified number (#7791)",
			"Done: the founder took owner/repo#534 Q1 (B).",
		],
		[
			"a round on the line after a citation (#7791)",
			"Done: read #7722\nQ1 (B) taken.",
		],
	])("refuses %s citing no register id, writing nothing", (_, said) => {
		setUp({ parentLabels: null });
		const r = run([], COMMENT.replace("Done.", said));
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(Refused);
		expect(r.stderr).toContain("record-ruling.mts");
		untouched();
	});

	it.each([
		["a register id", "Done: the founder took Q1 (B), recorded as R4."],
		[
			"only cited past answers (#7791)",
			"Done: per his #7722 Q1 (C) answer and #7508's Q2 (A).",
		],
		[
			"a Rulings: none line",
			"Done: answered Round 2; he asked a question back.\n\nRulings: none — keys checked: cache",
		],
	])("passes one naming %s", (_, said) => {
		setUp({ parentLabels: null });
		const r = run([], COMMENT.replace("Done.", said));
		expect(r.stderr).not.toContain(Refused);
		expect(r.status).toBe(0);
	});
});
