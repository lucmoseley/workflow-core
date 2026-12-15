// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { freshSandbox } from "./lib/arbiter-testkit.ts";
import { installGhStubServer } from "./lib/gh-stub.ts";
import { setCutOver } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "record-delegated-decision.js");

const sb = freshSandbox((s) => {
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

const COMMENT = `**Delegated decision:**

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
		expect(readLedger().map((l) => l.question)).toEqual([
			"Which cache key shape for the shortlist?",
			"Which log level?",
		]);
	});

	it("re-run writes neither a second comment nor a second ledger line", () => {
		run();
		const r = run();
		expect(r.status).toBe(0);
		expect(readPosted()).toHaveLength(1);
		expect(readLedger()).toHaveLength(1);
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
	const gitIn = (...args: string[]) =>
		spawnSync("git", args, { cwd: sb.repo, encoding: "utf8" });
	const initRepo = () => {
		gitIn("init", "-q");
		gitIn("config", "user.email", "t@t");
		gitIn("config", "user.name", "t");
		gitIn("add", ".");
		gitIn("commit", "-qm", "init");
		setCutOver(sb.repo, false);
	};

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

	it("writes a delegated evidence entry, with no keys, for the paths it sets, and commits it", () => {
		initRepo();
		const r = run({ ...FIELDS, "--governs": "docs/guide.md#Cache key" });
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(readPosted()[0].body).toContain(
			"- Governs: docs/guide.md#Cache key\n",
		);
		expect(readRegister()).toEqual([
			expect.objectContaining({
				id: "R534-1",
				kind: "delegated",
				class: "evidence",
				statement: "(A) key on repo and issue",
				source: "https://github.com/acme/widgets/issues/534#issuecomment-1",
				governs: ["docs/guide.md#Cache key"],
				keys: [],
				status: "in-force",
			}),
		]);
		expect(gitIn("log", "-1", "--format=%s").stdout.trim()).toBe(
			"Record R534-1 in the rulings register (#534)",
		);
		const again = run({ ...FIELDS, "--governs": "docs/guide.md#Cache key" });
		expect(again.status).toBe(0);
		expect(readRegister()).toHaveLength(1);
	});

	it("refuses a governing decision in a cut-over main checkout before posting anything — paired with 'writes a delegated evidence entry, with no keys, for the paths it sets, and commits it' (#7865 (the register written where its commit is refused))", () => {
		initRepo();
		setCutOver(sb.repo, true);
		const r = run({ ...FIELDS, "--governs": "docs/guide.md#Cache key" });
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("which takes no commits");
		expect(r.stderr).toContain("session-checkout.js cut");
		expect(readPosted()).toEqual([]);
		expect(readLedger()).toEqual([]);
		expect(readRegister()).toEqual([]);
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
		expect(r.stderr).toContain("--supersedes departs from a register entry");
	});
});
