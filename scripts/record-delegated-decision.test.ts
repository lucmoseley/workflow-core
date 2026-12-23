// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { freshSandbox } from "./lib/arbiter-testkit.ts";
import { readDelegated } from "./lib/delegated-ledger.mts";
import { installGhStubServer } from "./lib/gh-stub.ts";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "record-delegated-decision.js");

const repos = defineTemplate(emptyRepoTemplate);

const sb = freshSandbox((s) => {
	repos.instantiate(s.repo);
	fs.mkdirSync(path.join(s.repo, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(s.repo, ".claude", "workflow-core.json"),
		JSON.stringify({ contract: 1, founder: "T", tracker: "acme/widgets" }),
	);
});

const stub = (name: string) => path.join(sb.dir, "gh", name);
const ledger = () =>
	path.join(sb.repo, ".claude", "tmp", "markers", "delegated-decisions.jsonl");

const HANDLER = `const fs = require("node:fs");
const path = require("node:path");
const f = (n) => path.join(env.STUB_DIR, n);
const a = argv;
const say = (o) => { out(typeof o === "string" ? o : JSON.stringify(o)); exit(0); };
const comments = () => fs.existsSync(f("comments.json")) ? JSON.parse(fs.readFileSync(f("comments.json"), "utf8")) : [];
if (a[0] === "api" && a[1] === "user") say({ login: "me" });
if (a[0] === "api" && a[1] === "repos/acme/widgets/issues/534/comments") say([comments()]);
if (a[0] === "issue" && a[1] === "comment" && a[2] === "534") {
	if (fs.existsSync(f("comment-fails"))) { err("HTTP 502: Bad Gateway\\n"); exit(1); }
	const url = "https://github.com/acme/widgets/issues/534#issuecomment-" + (comments().length + 1);
	fs.writeFileSync(f("comments.json"), JSON.stringify([...comments(), { user: { login: "me" }, body: stdin, html_url: url, created_at: "2026-10-18T01:00:00Z" }]));
	say(fs.existsSync(f("no-url")) ? "" : url + "\\n");
}
err("gh stub: unsupported: " + a.join(" ") + "\\n");
exit(1);
`;
const serveGh = installGhStubServer(HANDLER);

const FIELDS: Record<string, string> = {
	"--question": "Which cache key shape for the shortlist?",
	"--taken": "(A) key on repo and issue",
	"--taken-figure": "55%",
	"--runner-up": "(B) key on issue alone",
	"--runner-up-figure": "45%",
	"--rung-rulings": "#1969 ruled one ranking across repos",
	"--rung-web": "none",
	"--rung-subagent": "none",
	"--still-caught": "yes",
	"--reverse": "switch the key to issue alone in pick-next.js",
	"--governs": "none",
};

const run = (fields: Record<string, string> = FIELDS, n = "534") => {
	fs.mkdirSync(path.join(sb.dir, "gh"), { recursive: true });
	return runInProcess(SCRIPT, [n, ...Object.entries(fields).flat()], {
		env: {
			...process.env,
			...serveGh(sb.dir).env,
			CLAUDE_CODE_SESSION_ID: "sess-me",
			STUB_DIR: path.join(sb.dir, "gh"),
		},
	});
};

const readPosted = (): { body: string; html_url: string }[] =>
	fs.existsSync(stub("comments.json"))
		? JSON.parse(fs.readFileSync(stub("comments.json"), "utf8"))
		: [];
const readLedger = () =>
	fs.existsSync(ledger())
		? fs
				.readFileSync(ledger(), "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];

const readTracked = () => readDelegated(sb.repo).rows;

const COMMENT = `**Delegated decision:**

- Id: R534-1
- Question: Which cache key shape for the shortlist?
- Taken: (A) key on repo and issue — 55%
- Runner-up: (B) key on issue alone — 45%
- Rung 1, past rulings: #1969 ruled one ranking across repos
- Rung 2, web or vendor docs: none
- Rung 3, fresh subagent: none
- Still caught: yes
- To reverse: switch the key to issue alone in pick-next.js
- Governs: none
`;

describe("a recorded decision", () => {
	it("posts the comment in the spec's shape and appends the same entry to the ledger", () => {
		const r = run();
		expect(r.status).toBe(0);
		expect(readPosted().map((c) => c.body)).toEqual([COMMENT]);
		expect(readLedger()).toEqual([
			expect.objectContaining({
				id: "R534-1",
				repo: "acme/widgets",
				issue: 534,
				comment: "https://github.com/acme/widgets/issues/534#issuecomment-1",
				session: "sess-me",
				question: "Which cache key shape for the shortlist?",
				taken: { option: "(A) key on repo and issue", figure: 55 },
				runnerUp: { option: "(B) key on issue alone", figure: 45 },
				rungs: {
					rulings: "#1969 ruled one ranking across repos",
					web: "none",
					subagent: "none",
				},
				stillClose: true,
				reverse: "switch the key to issue alone in pick-next.js",
			}),
		]);
	});

	it("appends the slim row to the tracked ledger once (#8369)", () => {
		run();
		run();
		expect(readTracked()).toEqual([
			{
				id: "R534-1",
				issue: 534,
				comment: "https://github.com/acme/widgets/issues/534#issuecomment-1",
				governs: [],
			},
		]);
	});

	it("mints past the issue's posted Id: lines with no local counter (#8369)", () => {
		fs.mkdirSync(path.join(sb.dir, "gh"), { recursive: true });
		fs.writeFileSync(
			stub("comments.json"),
			JSON.stringify([
				{
					user: { login: "me" },
					body: COMMENT.replace("R534-1", "R534-3").replace(
						"cache key shape",
						"retry count",
					),
					html_url: "https://github.com/acme/widgets/issues/534#issuecomment-1",
					created_at: "2026-10-18T00:00:00Z",
				},
			]),
		);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("decision R534-4");
		expect(readTracked().map((row) => row.id)).toEqual(["R534-4"]);
	});

	it("records a clear call too, as still caught: no", () => {
		const r = run({ ...FIELDS, "--still-caught": "no" });
		expect(r.status).toBe(0);
		expect(readPosted()[0].body).toContain("- Still caught: no\n");
		expect(readLedger()[0].stillClose).toBe(false);
	});

	it("names both still-caught tests in its usage line (#2594)", () => {
		expect(run({}).stderr).toContain(
			"--still-caught yes|no (yes: top two rivals still close, or no option above 65%)",
		);
	});

	it("appends a second decision on the same ticket as its own line", () => {
		run();
		const r = run({ ...FIELDS, "--question": "Which log level?" });
		expect(r.status).toBe(0);
		expect(readPosted()).toHaveLength(2);
		expect(readLedger().map((l) => [l.id, l.question])).toEqual([
			["R534-1", "Which cache key shape for the shortlist?"],
			["R534-2", "Which log level?"],
		]);
	});

	it("re-run writes neither a second comment nor a second ledger line", () => {
		run();
		const r = run();
		expect(r.status).toBe(0);
		expect(readPosted()).toHaveLength(1);
		expect(readLedger()).toHaveLength(1);
		expect(r.stdout).toContain("decision R534-1");
	});
});

describe("refusals write nothing", () => {
	it.each(Object.keys(FIELDS))("refuses with %s missing", (flag) => {
		const { [flag]: _gone, ...rest } = FIELDS;
		const r = run(rest);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(flag);
		expect(r.stderr).toContain("usage: node scripts/record-delegated");
		expect(readPosted()).toEqual([]);
		expect(readLedger()).toEqual([]);
	});

	it.each([
		["--question", "two\nlines", "spans more than one line"],
		["--rung-web", "  ", "--rung-web is missing or empty"],
		["--taken-figure", "55", "--taken-figure must be a percentage"],
		["--runner-up-figure", "140%", "--runner-up-figure must be a percentage"],
		["--still-caught", "maybe", "--still-caught must be yes or no"],
	])("refuses %s = %j", (flag, value, says) => {
		const r = run({ ...FIELDS, [flag]: value });
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(says);
		expect(r.stderr).toContain("usage: node scripts/record-delegated");
		expect(readPosted()).toEqual([]);
		expect(readLedger()).toEqual([]);
	});

	it("refuses a non-number ticket", () => {
		const r = run(FIELDS, "abc");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("'abc' is not an issue number");
		expect(r.stderr).toContain("usage: node scripts/record-delegated");
		expect(readPosted()).toEqual([]);
	});
});

describe("a failed write", () => {
	it("a failed post leaves nothing written and says so", () => {
		fs.mkdirSync(path.join(sb.dir, "gh"), { recursive: true });
		fs.writeFileSync(stub("comment-fails"), "");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("Nothing written — re-run");
		expect(readLedger()).toEqual([]);
	});

	it("an unwritable ledger after the comment names the half-done state, and a re-run finishes it", () => {
		fs.mkdirSync(ledger(), { recursive: true });
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("HALF DONE");
		expect(r.stderr).toContain("#534 (https://github.com/acme/widgets");
		expect(r.stderr).toContain("Re-run the same command");
		expect(readPosted()).toHaveLength(1);

		fs.rmSync(ledger(), { recursive: true });
		const appended = "2026-10-18T05:00:00.000Z";
		vi.useFakeTimers({ toFake: ["Date"], now: new Date(appended) });
		const rerun = run();
		vi.useRealTimers();
		expect(rerun.status).toBe(0);
		expect(readPosted()).toHaveLength(1);
		expect(readLedger()).toEqual([expect.objectContaining({ at: appended })]);
	});

	it("a comment posted with no URL printed names the half-done state", () => {
		fs.mkdirSync(path.join(sb.dir, "gh"), { recursive: true });
		fs.writeFileSync(stub("no-url"), "");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("HALF DONE");
		expect(r.stderr).toContain("Re-run the same command");
		expect(readLedger()).toEqual([]);
	});
});

const writeDoc = (rel: string, text = "") => {
	fs.mkdirSync(path.dirname(path.join(sb.repo, rel)), { recursive: true });
	fs.writeFileSync(path.join(sb.repo, rel), text);
};

describe("the paths a decision governs (#7737)", () => {
	const register = () =>
		path.join(sb.repo, ".claude", "rulings", "register.jsonl");
	const readRegister = () =>
		fs.existsSync(register())
			? fs
					.readFileSync(register(), "utf8")
					.split("\n")
					.filter(Boolean)
					.map((l) => JSON.parse(l))
			: [];

	it("refuses a decision with no --governs, naming the flag", () => {
		const { "--governs": _, ...rest } = FIELDS;
		const r = run(rest);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--governs is missing or empty");
		expect(readPosted()).toEqual([]);
	});

	it("keeps a decision governing none in the ledger alone", () => {
		expect(run().status).toBe(0);
		expect(readLedger()[0].governs).toEqual([]);
		expect(readRegister()).toEqual([]);
	});

	it("writes no register entry for the paths it sets, and prints the id to anchor them with", () => {
		writeDoc("docs/guide.md", "## Cache key\n");
		const r = run({ ...FIELDS, "--governs": "docs/guide.md#Cache key" });
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(readPosted()[0].body).toContain("- Id: R534-1\n- Question:");
		expect(readPosted()[0].body).toContain(
			"- Governs: docs/guide.md#Cache key\n",
		);
		expect(readLedger()[0]).toMatchObject({
			id: "R534-1",
			governs: ["docs/guide.md#Cache key"],
		});
		expect(readRegister()).toEqual([]);
		expect(r.stdout).toContain(`\`${["ruling", "R534-1"].join(":")}\``);
	});

	it("keeps a heading holding commas whole beside a second path (health-and-fitness#1191)", () => {
		writeDoc("plan/upper-back.md", "## Rules\n");
		writeDoc(
			"plan/routine.md",
			"## Step 1 (about 19 Dec, in London; Rule 12)\n",
		);
		writeDoc("docs/a.md");
		writeDoc(".claude/rulings/keys.json", "{}");
		const r = run({
			...FIELDS,
			"--governs":
				"plan/upper-back.md#Rules,plan/routine.md#Step 1 (about 19 Dec, in London; Rule 12), docs/a.md,.claude/rulings/keys.json",
		});
		expect(r.status).toBe(0);
		expect(readLedger()[0].governs).toEqual([
			"plan/upper-back.md#Rules",
			"plan/routine.md#Step 1 (about 19 Dec, in London; Rule 12)",
			"docs/a.md",
			".claude/rulings/keys.json",
		]);
	});

	it("records the ids a decision replaces on its comment and ledger row", () => {
		writeDoc("docs/guide.md");
		const r = run({
			...FIELDS,
			"--governs": "docs/guide.md",
			"--supersedes": "R12-3",
		});
		expect(r.status).toBe(0);
		expect(readPosted()[0].body).toContain("- Supersedes: R12-3\n");
		expect(readLedger()[0].supersedes).toEqual(["R12-3"]);
	});

	it("names each id of a --supersedes list it cannot read (#7905)", () => {
		const r = run({ ...FIELDS, "--supersedes": "R1, nope" });
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("nope is not one");
		expect(r.stderr).not.toContain("R1 is not one");
	});

	it("refuses a --supersedes list that names no id", () => {
		const r = run({ ...FIELDS, "--supersedes": " , " });
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"--supersedes names no rulings-register entry id",
		);
	});

	it("refuses --supersedes with --governs none", () => {
		const r = run({ ...FIELDS, "--supersedes": "R1" });
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--supersedes replaces an earlier decision");
	});
});

describe("a governs list split and checked on the work tree (#8377)", () => {
	const governing = (governs: string) =>
		run({ ...FIELDS, "--governs": governs });

	it("keeps a heading's comma piece that names no file in the heading", () => {
		writeDoc("plan/routine.md", "## Doses, 2.5kg\n");
		expect(governing("plan/routine.md#Doses, 2.5kg").status).toBe(0);
		expect(readLedger()[0].governs).toEqual(["plan/routine.md#Doses, 2.5kg"]);
		expect(readPosted()[0].body).toContain(
			"- Governs: ``plan/routine.md#Doses, 2.5kg``\n",
		);
	});

	it("records a heading whose comma piece is the word none (#8441)", () => {
		writeDoc("plan/routine.md", "## All, none\n");
		expect(governing("plan/routine.md#All, none").status).toBe(0);
		expect(readLedger()[0].governs).toEqual(["plan/routine.md#All, none"]);
	});

	it.each(["docs/a.md, none", "docs/a.html#Section, none"])(
		"refuses none beside a path: %s",
		(governs) => {
			writeDoc("docs/a.md");
			writeDoc("docs/a.html");
			const r = governing(governs);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("--governs is none, or the paths");
		},
	);

	it("reads none before a trailing comma as none", () => {
		expect(governing("none,").status).toBe(0);
		expect(readLedger()[0].governs).toEqual([]);
	});

	it("refuses a heading the file does not hold, naming it", () => {
		writeDoc("plan/routine.md", "## Doses\n");
		const r = governing("plan/routine.md#Doses, 2.5kg");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			'plan/routine.md holds no heading "Doses, 2.5kg"',
		);
		expect(readPosted()).toEqual([]);
	});

	it("starts a new element at a piece naming a tracked file", () => {
		writeDoc("docs/x.md", "## Rules\n");
		writeDoc("LICENSE", "MIT\n");
		execFileSync("git", ["add", "LICENSE"], { cwd: sb.repo });
		expect(governing("docs/x.md#Rules,LICENSE").status).toBe(0);
		expect(readLedger()[0].governs).toEqual(["docs/x.md#Rules", "LICENSE"]);
	});

	it("keeps a heading whose comma piece looks like a path", () => {
		writeDoc("plan/routine.md", "## Step 1 (19 Dec, 2026)\n");
		expect(governing("plan/routine.md#Step 1 (19 Dec, 2026)").status).toBe(0);
		expect(readLedger()[0].governs).toEqual([
			"plan/routine.md#Step 1 (19 Dec, 2026)",
		]);
	});

	it("refuses a piece that reads as a file and as the end of a heading the file holds", () => {
		writeDoc("docs/x.md", "## Rules, LICENSE\n");
		writeDoc("LICENSE");
		const r = governing("docs/x.md#Rules, LICENSE");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--governs reads LICENSE two ways");
	});

	it("refuses an element whose file is ignored", () => {
		writeDoc(".gitignore", "out/\n");
		writeDoc("out/a.md");
		const r = governing("out/a.md");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("out/a.md is not a file in the work tree");
	});
});
