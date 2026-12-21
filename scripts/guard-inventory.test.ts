// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildAgentsBranch, buildLiveEnv } from "./lib/agents-stop-fake.ts";
import { writeClaudeStub } from "./lib/claude-stub.ts";
import { coreFile } from "./lib/core-path-testkit.ts";
import { GH_FAILING_SCRIPT, stubGhScript } from "./lib/gh-stub.ts";
import { cutWorktree, defineTemplate } from "./lib/git-fixture.ts";
import { buildHandOffComment } from "./lib/hand-off.js";
import { INVENTORY } from "./lib/inventory-format.js";
import { parkedPromptOf } from "./lib/loop-prompts.js";
import {
	HAND_OFF,
	NEEDS_INPUT,
	POSTED,
	ROUND,
} from "./lib/round-ending-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";
import { readStopGuardReason, type StopRun } from "./lib/stop-guard-testkit.ts";
import {
	buildBashCall,
	failOpenLog,
	transcriptRecords,
	writeTranscript,
} from "./lib/transcript-testkit.ts";

const GUARD = path.join(__dirname, "guard-inventory.js");
const PRICED = path.join(__dirname, "guard-priced-options.js");
const RULE = fs
	.readFileSync(
		path.resolve(__dirname, "../docs/agents/rules/founder-deliverable.txt"),
		"utf8",
	)
	.split("\n")[0];

let dir: string;
let sid: string;
let gh: string;

const seedHost = () => {
	fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, ".claude", "workflow-core.json"),
		JSON.stringify({ tracker: "o/here" }),
	);
	serve({});
};

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "guard-inventory-"));
	sid = `test-session-${Math.random().toString(36).slice(2)}`;
	seedHost();
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

function serve(data: unknown, script?: string) {
	fs.writeFileSync(path.join(dir, "response.json"), JSON.stringify({ data }));
	gh = stubGhScript(
		dir,
		script ??
			`#!/bin/sh\nprintf '%s\\n' "$*" >>${shellQuote(dir)}/calls\ncat ${shellQuote(dir)}/response.json\n`,
	).gh;
}

const readCalls = () => {
	const at = path.join(dir, "calls");
	return fs.existsSync(at) ? fs.readFileSync(at, "utf8").trim() : "";
};

const buildIssue = (state: string, comments?: unknown[]) => ({
	__typename: "Issue",
	state,
	...(comments ? { comments: { nodes: comments } } : {}),
});

function arbiter(args: string[], session: string, cwd = dir) {
	const r = runInProcess(path.join(__dirname, "session-arbiter.js"), args, {
		cwd,
		env: {
			...process.env,
			CLAUDE_CONFIG_DIR: path.join(dir, "config"),
			CLAUDE_PROJECT_DIR: dir,
			WFC_REPO_ROOT: dir,
			CLAUDE_CODE_SESSION_ID: session,
		},
	});
	if (r.status !== 0) throw new Error(`arbiter ${args[0]}: ${r.stderr}`);
}

function claim(n: number, session = sid) {
	arbiter(["claim-issue", String(n)], session);
}

function wrote(rel: string, session = sid, tree = dir) {
	arbiter(["record", rel], session, tree);
}

const run = (message: string | undefined, opts: Partial<StopRun> = {}) =>
	readStopGuardReason(GUARD, {
		dir,
		sid,
		message,
		job: true,
		...opts,
		env: { WFC_GH: gh, ...opts.env },
	});

const ITEM = "waits on you:\n- #31 (send the reply to the client)";
const RESULT = `Landed in abc1234.\n\n${ITEM}\n\nresult: shipped the parser — waits on you: #31`;
const NOTHING =
	"Landed in abc1234.\n\nwaits on you: nothing\n\nresult: shipped the parser — nothing waits on you";

describe("where the block is owed", () => {
	it("refuses a background job's `result:` and `needs input:` with no block, printing the rule", () => {
		for (const marker of ["result: done", "needs input: which parser"]) {
			const reason = run(`Done.\n\n${marker}`, { sid: `${sid}-${marker[0]}` });
			expect(reason).toContain("carries no `waits on you:` block");
			expect(reason).toContain(
				"The shape: one `- #N (what to do)` line per item, each citing an open issue, or the single line `nothing`.",
			);
			expect(reason).toContain("rule:founder-deliverable");
			expect(reason).toContain(RULE);
		}
	});

	it("prints a stand-in naming the restore where the rule's fragment is gone", () => {
		const empty = fs.mkdtempSync(path.join(dir, "rules-"));
		const reason = run("Done.\n\nresult: done", {
			env: { WFC_RULES_DIR: empty },
		});
		expect(reason).toContain(
			`the rule could not be read from ${coreFile("docs/agents/rules/founder-deliverable.txt")}. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.`,
		);
		expect(reason).not.toContain(RULE);
	});

	it("passes a `waiting:` ending with no block", () => {
		expect(run("Dispatched the review.\n\nwaiting: the review agent")).toBe("");
	});

	it("passes an interactive turn with no block", () => {
		expect(run("Done.\n\nresult: done", { job: false })).toBe("");
	});

	it("checks a stray block in an interactive session, without asking for a tail", () => {
		serve({ r0: { n31: buildIssue("CLOSED") } });
		expect(run(`Done.\n\n${ITEM}`, { job: false })).toContain("is closed");
		serve({ r0: { n31: buildIssue("OPEN") } });
		expect(run(`Done.\n\n${ITEM}`, { job: false })).toBe("");
	});

	it("passes a block and tail that agree, and reads the message off the transcript", () => {
		serve({ r0: { n31: buildIssue("OPEN") } });
		expect(run(RESULT)).toBe("");
		const t = path.join(dir, "t.jsonl");
		const r = transcriptRecords("2026-10-09T00:00:00Z");
		writeTranscript(t, r.founder(), r.assistant("Done.\n\nresult: done"));
		expect(run(undefined, { transcript: t })).toContain(
			"carries no `waits on you:` block",
		);
	});

	it("passes `nothing` with its tail, never asking GitHub", () => {
		expect(run(NOTHING)).toBe("");
		expect(readCalls()).toBe("");
	});
});

describe("the shape", () => {
	it("refuses a block below the status line, naming where it belongs", () => {
		serve({ r0: { n31: buildIssue("OPEN") } });
		const reason = run(`Done.\n\nresult: done — waits on you: #31\n\n${ITEM}`);
		expect(reason).toContain("sits below the status line");
		expect(reason).toContain("It sits directly above the status line");
	});

	it("refuses an item that cites no issue, and prose between the block and the status line", () => {
		expect(
			run(
				"waits on you:\n- send the reply\n\nresult: done — waits on you: #31",
			),
		).toContain("an item starts with its issue");
		serve({ r0: { n31: buildIssue("OPEN") } });
		expect(
			run(
				`${ITEM}\nAlso the tests are green.\n\nresult: done — waits on you: #31`,
			),
		).toContain("each item is its own `- #N (gist)` line");
	});

	it("ignores a block quoted inside a fence", () => {
		expect(
			run("The form:\n```\nwaits on you:\n- #31 (x)\n```\n\nresult: done"),
		).toContain("carries no `waits on you:` block");
	});

	it("reads a capitalised `Waits on you:` as prose, not a block", () => {
		expect(
			run("Waits on you: nothing urgent, the tests are green.", { job: false }),
		).toBe("");
	});

	it("reads `Nothing` as the parser does, in any letter case (#1247)", () => {
		expect(
			run(
				"Landed.\n\nwaits on you: Nothing\n\nresult: shipped — nothing waits on you",
			),
		).toBe("");
	});

	it("refuses an item on the header line, and `nothing` below it, naming the passing shape for each", () => {
		serve({ r0: { n31: buildIssue("OPEN") } });
		expect(
			run("waits on you: - #31 (x)\n\nresult: done — waits on you: #31"),
		).toContain("each item goes below it, one per line");
		expect(
			run("waits on you:\nnothing\n\nresult: done — nothing waits on you"),
		).toContain("the empty block is the single line `waits on you: nothing`");
	});
});

describe("the status-line tail", () => {
	beforeEach(() =>
		serve({ r0: { n31: buildIssue("OPEN"), n32: buildIssue("OPEN") } }),
	);

	it("refuses a missing tail, naming the two tail forms", () => {
		expect(run(`${ITEM}\n\nresult: done`)).toContain(
			"the status line ends with no tail",
		);
	});

	it("refuses a tail naming other issues than the block", () => {
		expect(run(`${ITEM}\n\nresult: done — waits on you: #32`)).toContain(
			"the status line's tail lists o/here#32 where the block lists o/here#31",
		);
		expect(run(`${ITEM}\n\nresult: done — nothing waits on you`)).toContain(
			"says nothing waits on you, but the block lists o/here#31",
		);
		expect(
			run("waits on you: nothing\n\nresult: done — waits on you: #31"),
		).toContain("where the block lists nothing");
	});

	it("refuses a tail that is not refs", () => {
		expect(run(`${ITEM}\n\nresult: done — waits on you: the reply`)).toContain(
			"lists issue refs only, `— waits on you: #N, owner/repo#M` — read: `the reply`",
		);
	});

	const growth = (long: string, short: string) =>
		Buffer.byteLength(long) - Buffer.byteLength(short);

	it("quotes at most 200 characters of a long tail", () => {
		const reason = run(
			`${ITEM}\n\nresult: done — waits on you: #31${" ".repeat(100_000)}x`,
		);
		const short = run(`${ITEM}\n\nresult: done — waits on you: #31 x`);
		expect(reason).toContain("lists issue refs only");
		expect(reason).toContain("… (99804 more characters)");
		expect(growth(reason, short)).toBeLessThan(400);
	});

	it("caps a long mismatched ref list the same way", () => {
		const refs = Array.from({ length: 2000 }, (_, i) => `#${i + 100}`);
		const reason = run(
			`${ITEM}\n\nresult: done — waits on you: ${refs.join(", ")}`,
		);
		const short = run(`${ITEM}\n\nresult: done — waits on you: #100`);
		expect(reason).toMatch(
			/the status line's tail lists o\/here#100, .*… \(\d+ more characters\) where the block lists o\/here#31/,
		);
		expect(growth(reason, short)).toBeLessThan(400);
	});

	it("matches the tail and the block across ref spellings", () => {
		expect(
			run(
				"waits on you:\n- o/here#31 (x)\n- #32 (y)\n\nresult: done — waits on you: #31 and here#32.",
			),
		).toBe("");
	});
});

describe("the open-check", () => {
	it.each([
		[
			"a closed issue, the ticket just closed among them",
			{ n31: buildIssue("CLOSED") },
			"is closed",
		],
		[
			"a pull request",
			{ n31: { __typename: "PullRequest" } },
			"is a pull request",
		],
		["a missing number", { n31: null }, "does not exist"],
	])("refuses %s", (_name, repo, text) => {
		serve({ r0: repo });
		expect(run(RESULT)).toContain(text);
	});
});

describe("the counter", () => {
	it("refuses three times a session and then lets the ending through", () => {
		const bare = "Done.\n\nresult: done";
		for (let i = 0; i < 3; i++) expect(run(bare)).not.toBe("");
		expect(run(bare)).toBe("");
	});

	it("keeps its own count, unspent by guard-priced-options.js's", () => {
		const markers = path.join(dir, ".claude", "tmp", "markers");
		fs.mkdirSync(markers, { recursive: true });
		fs.writeFileSync(
			path.join(markers, `.priced-options-session-nagged-${sid}`),
			"3\n",
		);
		fs.writeFileSync(
			path.join(markers, `.priced-options-nagged-${sid}`),
			"3\n",
		);
		expect(run("Done.\n\nresult: done")).not.toBe("");
	});
});

describe("the posted round", () => {
	it("passes where a cited issue this session claims holds the round among its newest comments", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		claim(31);
		expect(run(NEEDS_INPUT)).toBe("");
		expect(readCalls()).toContain("comments(last: 5)");
	});

	it("refuses a round on an issue no session claims, naming claim-issue.js for it (#1066)", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		const reason = run(NEEDS_INPUT);
		expect(reason).toContain(
			"round sits on #31, which this session holds no claim on",
		);
		expect(reason).toContain(
			`\`node ${coreFile("scripts/claim-issue.js")} 31\``,
		);
	});

	it("matches a tracker configured with capitals against a claimed issue (#1247)", () => {
		fs.writeFileSync(
			path.join(dir, ".claude", "workflow-core.json"),
			JSON.stringify({ tracker: "O/Here" }),
		);
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		expect(run(NEEDS_INPUT)).toContain(
			`\`node ${coreFile("scripts/claim-issue.js")} 31\``,
		);
		claim(31);
		expect(run(NEEDS_INPUT)).toBe("");
	});

	it("refuses a round on an issue only a dead session claims, offering the claim-issue.js command as the way out", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		claim(31, `${sid}-other`);
		const reason = run(NEEDS_INPUT, { env: buildLiveEnv(dir, sid) });
		expect(reason).toContain(
			`\`node ${coreFile("scripts/claim-issue.js")} 31\``,
		);
		expect(reason).toContain("**claimed** — MISSING");
	});

	it("reads the claim as met by collision where a live session other than this one holds the round's issue (#7485)", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		claim(31, `${sid}-other`);
		expect(
			run(NEEDS_INPUT, { env: buildLiveEnv(dir, sid, `${sid}-other`) }),
		).toBe("");
	});

	it("still owes the claim on a round's issue no session holds, beside one a live session holds", () => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [POSTED]),
				n32: buildIssue("OPEN", [POSTED]),
			},
		});
		claim(31, `${sid}-other`);
		const reason = run(
			NEEDS_INPUT.replace(
				"- #31 (answer Q1, round posted on the issue)",
				"- #31 (answer Q1, round posted on the issue)\n- #32 (answer Q1 there too)",
			).replace("waits on you: #31", "waits on you: #31, #32"),
			{ env: buildLiveEnv(dir, sid, `${sid}-other`) },
		);
		expect(reason).toContain("round sits on #32, which this session holds");
	});

	it("owes the claim where liveness cannot be read, whoever holds the issue", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		claim(31, `${sid}-other`);
		const env = {
			WFC_CLAUDE_BIN: writeClaudeStub(path.join(dir, "claude"), [
				buildAgentsBranch(null),
			]),
		};
		expect(run(NEEDS_INPUT, { env })).toContain("**claimed** — MISSING");
	});

	it("passes where any one of several issues holding the round is claimed", () => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [POSTED]),
				n32: buildIssue("OPEN", [POSTED]),
			},
		});
		claim(32);
		expect(
			run(
				NEEDS_INPUT.replace(
					"- #31 (answer Q1, round posted on the issue)",
					"- #31 (answer Q1, round posted on the issue)\n- #32 (answer Q1 there too)",
				).replace("waits on you: #31", "waits on you: #31, #32"),
			),
		).toBe("");
	});

	it("passes a round on an issue outside the tracker, which claim-issue.js cannot claim", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		expect(run(NEEDS_INPUT.replaceAll("#31", "elsewhere/repo#31"))).toBe("");
	});

	it("refuses where no cited issue holds it, naming the round to post", () => {
		serve({ r0: { n31: buildIssue("OPEN", []) } });
		const reason = run(NEEDS_INPUT);
		expect(reason).toContain("no issue the block cites holds it");
		expect(reason).toContain("`❓ **Q1** Which parser ships first?`");
		serve({ r0: { n31: buildIssue("OPEN", []) } });
		expect(
			run(NEEDS_INPUT.replace("**Q1**", "**Q2**"), { sid: `${sid}-q2` }),
		).toContain("(answer Q2, round posted on the issue)");
	});

	it("refuses a posted round with another question's title", () => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [
					{ ...POSTED, body: "❓ **Q1** Which release first?" },
				]),
			},
		});
		expect(run(NEEDS_INPUT)).toContain("no issue the block cites holds it");
	});

	it("refuses `nothing` beside a round, saying no issue the block cites holds the round", () => {
		expect(
			run(
				`${ROUND}\n\nwaits on you: nothing\n\nneeds input: which parser — nothing waits on you`,
			),
		).toContain("no issue the block cites holds it");
	});

	it("asks for no comments at a `result:` ending", () => {
		serve({ r0: { n31: buildIssue("OPEN") } });
		run(RESULT);
		expect(readCalls()).not.toContain("comments");
	});
});

describe("the hand-off on a posted round (#2391)", () => {
	const withHandOff = (handOff: string, opts: Partial<StopRun> = {}) => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [
					{ ...POSTED, body: `${ROUND}\n\n${handOff}` },
				]),
			},
		});
		claim(31, opts.sid ?? sid);
		return run(NEEDS_INPUT, opts);
	};
	const diffBlock =
		"<details><summary>diff</summary>\n\n```diff\ndiff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-one\n+two\n```\n\n</details>";

	it("refuses a round comment with no block, teaching its shape", () => {
		const reason = withHandOff("");
		expect(reason).toContain("carries no `**Hand-off:**` block");
		expect(reason).toContain(
			"- Blocked on: <the round's Q numbers, or what the park waits on>",
		);
	});

	it("refuses a malformed block, naming each fault", () => {
		const reason = withHandOff(
			"**Hand-off:**\n- Base: HEAD\n- Done: none\n- Blocked on: Q2\n- Uncommitted: none",
		);
		expect(reason).toContain("`Left:` line is missing or empty");
		expect(reason).toContain("`Base:` is `HEAD`, not a commit sha");
		expect(reason).toContain("does not name the round's Q1");
	});

	it("refuses uncommitted files with no diff for them", () => {
		expect(
			withHandOff(
				HAND_OFF.replace("Uncommitted: none", "Uncommitted: src/a.txt"),
			),
		).toContain("names files but no fenced `diff` block follows");
		expect(
			withHandOff(
				`${HAND_OFF.replace("Uncommitted: none", "Uncommitted: src/a.txt, src/b.txt")}\n${diffBlock}`,
				{ sid: `${sid}-b` },
			),
		).toContain("carries no `diff --git a/src/b.txt` section");
	});

	describe("against the session's write ledger", () => {
		const commitIn = (cwd: string, ...args: string[]) =>
			execFileSync(
				"git",
				["-c", "user.email=t@t", "-c", "user.name=t", ...args],
				{
					cwd,
					stdio: "pipe",
				},
			);
		const commit = (...args: string[]) => commitIn(dir, ...args);
		const ledgerRepo = defineTemplate((root) => {
			fs.mkdirSync(path.join(root, "src"));
			fs.writeFileSync(path.join(root, "src", "a.txt"), "one\n");
			commitIn(root, "init", "-q");
			commitIn(root, "add", "src/a.txt");
			commitIn(root, "commit", "-qm", "base");
		});
		beforeEach(() => {
			ledgerRepo.instantiate(dir);
			seedHost();
			fs.writeFileSync(path.join(dir, "src", "a.txt"), "two\n");
		});

		it("refuses a dirty ledgered file the block does not name", () => {
			wrote("src/a.txt");
			const reason = withHandOff(HAND_OFF);
			expect(reason).toContain(
				"`src/a.txt` is uncommitted and unnamed in the hand-off",
			);
			expect(reason).toContain("then `git restore` `src/a.txt` to HEAD");
		});

		it("refuses a new untracked ledgered file, naming `git add -N`", () => {
			fs.writeFileSync(path.join(dir, "src", "new.txt"), "fresh\n");
			wrote("src/new.txt");
			const reason = withHandOff(HAND_OFF);
			expect(reason).toContain("`src/new.txt` is uncommitted");
			expect(reason).toContain("`git add -N` a new file first");
		});

		it("owes a file the block names its restore, and passes once it is clean", () => {
			wrote("src/a.txt");
			const named = `${HAND_OFF.replace("Uncommitted: none", "Uncommitted: `src/a.txt`")}\n${diffBlock}`;
			const reason = withHandOff(named);
			expect(reason).not.toContain("unnamed");
			expect(reason).toContain("`git restore` `src/a.txt` to HEAD");
			commit("checkout", "-q", "src/a.txt");
			expect(withHandOff(named)).toBe("");
		});

		it("leaves a dirty file only a neighbour wrote alone", () => {
			wrote("src/a.txt", `${sid}-other`);
			expect(withHandOff(HAND_OFF)).toBe("");
		});

		it("reads the dirt of the session's own worktree, naming it as the worktree does (#4243)", () => {
			commit("checkout", "-q", "src/a.txt");
			const wt = cutWorktree(dir);
			fs.writeFileSync(path.join(wt, "src", "a.txt"), "three\n");
			wrote("src/a.txt", sid, wt);
			const reason = withHandOff(HAND_OFF, { worktree: wt });
			expect(reason).toContain(
				"`src/a.txt` is uncommitted and unnamed in the hand-off",
			);
		});

		it("leaves the main checkout's dirt alone for a session in its worktree (#4243)", () => {
			wrote("src/a.txt");
			const wt = cutWorktree(dir);
			expect(withHandOff(HAND_OFF, { worktree: wt })).toBe("");
		});
	});

	it("judges the newest comment holding the round, not an older one", () => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [
					POSTED,
					{
						...POSTED,
						body: `${ROUND}\n\n${HAND_OFF.replace("abc1234", "HEAD")}`,
					},
				]),
			},
		});
		claim(31);
		expect(run(NEEDS_INPUT)).toContain("`Base:` is `HEAD`");
	});

	it("reads a markdown diff's fence-shaped context line as diff, not its close", () => {
		const md =
			"<details>\n\n```diff\ndiff --git a/d.md b/d.md\n--- a/d.md\n+++ b/d.md\n@@ -1,3 +1,3 @@\n ```\n-x\n+y\n```\n\n</details>";
		const named = (files: string) =>
			`${HAND_OFF.replace("Uncommitted: none", `Uncommitted: ${files}`)}\n${md.replace("```\n\n</details>", "diff --git a/e.md b/e.md\n```\n\n</details>")}`;
		expect(withHandOff(named("d.md, e.md"))).toBe("");
	});

	it("passes a well-formed block, bold field names included", () => {
		expect(
			withHandOff(
				HAND_OFF.replace("- Base:", "- **Base:**").replace(
					"- Left:",
					"**Left:**",
				),
			),
		).toBe("");
	});
});

const PARKED_PROMPT = parkedPromptOf(undefined);

const buildToolCallAt = (timestamp: string) =>
	JSON.stringify(buildBashCall("git status", "t1", { timestamp }));

describe("the hand-off on a park that asks no round (#2849)", () => {
	const pointerPark =
		"Q1 on #31 still stands.\n\nwaits on you:\n- #31 (answer Q1, round posted on the issue)\n\nneeds input: answer Q1 on #31 — waits on you: #31";
	const handoverPark =
		"Run `! npm run deploy` and send back its last line.\n\nwaits on you:\n- #31 (run the deploy, send back its output)\n\nneeds input: run the deploy — waits on you: #31";
	const buildComment = (body: string, createdAt = "2026-10-09T00:00:00Z") => ({
		...POSTED,
		body,
		createdAt,
	});
	const deployHandOff = HAND_OFF.replace(
		"Blocked on: Q1",
		"Blocked on: the deploy",
	);

	for (const [park, message, handOff] of [
		["pointer", pointerPark, HAND_OFF],
		["hand-over", handoverPark, deployHandOff],
	] as const) {
		it(`refuses a ${park} park whose cited issue carries no hand-off`, () => {
			serve({ r0: { n31: buildIssue("OPEN", [buildComment(ROUND)]) } });
			const reason = run(message);
			expect(reason).toContain(
				"park leaves no well-formed hand-off on its ticket",
			);
			expect(reason).toContain(
				"- Blocked on: <the round's Q numbers, or what the park waits on>",
			);
		});

		it(`passes a ${park} park whose cited issue carries a well-formed hand-off`, () => {
			serve({
				r0: {
					n31: buildIssue("OPEN", [buildComment(`Parked.\n\n${handOff}`)]),
				},
			});
			expect(run(message)).toBe("");
		});
	}

	describe("against this session's start (#2944)", () => {
		const transcript = () => path.join(dir, "t.jsonl");
		beforeEach(() => {
			const r = transcriptRecords("2026-10-09T12:00:00Z");
			writeTranscript(
				transcript(),
				r.founder(),
				r.assistant("ok"),
				buildToolCallAt("2026-10-09T12:30:00Z"),
			);
		});

		it("refuses a hand-off posted before this session began, naming both times", () => {
			serve({
				r0: {
					n31: buildIssue("OPEN", [
						buildComment(`Parked.\n\n${deployHandOff}`, "2026-10-08T09:00:00Z"),
					]),
				},
			});
			const reason = run(handoverPark, { transcript: transcript() });
			expect(reason).toContain(
				"posted at 2026-10-08T09:00:00Z, before this session began or last resumed at 2026-10-09T12:00:01.000Z",
			);
			expect(reason).toContain(
				"- Blocked on: <the round's Q numbers, or what the park waits on>",
			);
		});

		it("passes a hand-off posted in the second this session began", () => {
			serve({
				r0: {
					n31: buildIssue("OPEN", [
						buildComment(`Parked.\n\n${deployHandOff}`, "2026-10-09T12:00:01Z"),
					]),
				},
			});
			expect(run(handoverPark, { transcript: transcript() })).toBe("");
		});

		describe("a hand-off whose diff runs on in a continuation comment (#8336)", () => {
			const files = ["a.js", "b.js"];
			const [first = "", second = ""] = buildHandOffComment({
				head: "Parked.",
				narration: "",
				base: "abc1234",
				done: "none",
				left: "finish it",
				blockedOn: "the deploy",
				files,
				diff: files
					.map((f) =>
						[
							`diff --git a/${f} b/${f}`,
							"@@ -1,2500 +1,2500 @@",
							...Array.from({ length: 2500 }, (_, i) => `-old ${i}\n+new ${i}`),
							"",
						].join("\n"),
					)
					.join(""),
			});
			const posted = (...comments: [string, string][]) =>
				serve({
					r0: {
						n31: buildIssue(
							"OPEN",
							comments.map(([body, at]) => buildComment(body, at)),
						),
					},
				});

			it("passes it fresh, its continuation read as part of it", () => {
				expect(second).toMatch(/^\*\*Hand-off diff, part 2\/2:\*\*/);
				posted(
					[first, "2026-10-09T12:10:00Z"],
					[second, "2026-10-09T12:10:01Z"],
				);
				expect(run(handoverPark, { transcript: transcript() })).toBe("");
			});

			it("refuses it stale, though its continuation was posted since", () => {
				posted(
					[first, "2026-10-08T09:00:00Z"],
					[second, "2026-10-09T12:10:01Z"],
				);
				expect(run(handoverPark, { transcript: transcript() })).toContain(
					"posted at 2026-10-08T09:00:00Z, before this session began",
				);
			});

			it("refuses it missing its continuation, naming the part", () => {
				posted([first, "2026-10-09T12:10:00Z"]);
				expect(run(handoverPark, { transcript: transcript() })).toContain(
					"its diff part 2/2 is missing",
				);
			});

			it("reads a continuation alone as no hand-off", () => {
				posted([second, "2026-10-09T12:10:01Z"]);
				expect(run(handoverPark, { transcript: transcript() })).toContain(
					"park leaves no well-formed hand-off on its ticket",
				);
			});
		});

		const handOffAt = (createdAt: string) =>
			serve({
				r0: {
					n31: buildIssue("OPEN", [
						buildComment(`Parked.\n\n${deployHandOff}`, createdAt),
					]),
				},
			});

		describe("after a resume in place, its transcript's resume mark (#2950)", () => {
			beforeEach(() => {
				const r = transcriptRecords("2026-10-09T12:00:00Z");
				writeTranscript(
					transcript(),
					r.founder(),
					JSON.stringify({
						type: "attachment",
						attachment: {
							type: "hook_success",
							hookName: "SessionStart:resume",
						},
						timestamp: "2026-10-09T15:00:00Z",
					}),
					r.assistant("ok"),
					buildToolCallAt("2026-10-09T15:05:00Z"),
				);
			});

			it("refuses a hand-off this conversation posted before the resume", () => {
				handOffAt("2026-10-09T14:30:00Z");
				expect(run(handoverPark, { transcript: transcript() })).toContain(
					"posted at 2026-10-09T14:30:00Z, before this session began or last resumed at 2026-10-09T15:00:00.000Z",
				);
			});

			it("passes a hand-off posted after the resume", () => {
				handOffAt("2026-10-09T15:10:00Z");
				expect(run(handoverPark, { transcript: transcript() })).toBe("");
			});
		});

		describe("after a `--bg --resume` copy, its job record's creation (#2950)", () => {
			const record = () =>
				path.join(dir, "config", "jobs", sid.slice(0, 8), "state.json");
			const writeJob = (
				sessionId: string,
				createdAt = "2026-10-09T16:00:00Z",
			) => {
				fs.mkdirSync(path.dirname(record()), { recursive: true });
				fs.writeFileSync(record(), JSON.stringify({ sessionId, createdAt }));
			};
			beforeEach(() => {
				const r = transcriptRecords("2026-10-09T12:00:00Z");
				writeTranscript(
					transcript(),
					r.founder(),
					r.assistant("ok"),
					buildToolCallAt("2026-10-09T16:30:00Z"),
				);
			});

			it("refuses a hand-off posted before the job, though after the copied first record", () => {
				writeJob(sid);
				handOffAt("2026-10-09T15:00:00Z");
				expect(run(handoverPark, { transcript: transcript() })).toContain(
					"before this session began or last resumed at 2026-10-09T16:00:00.000Z",
				);
			});

			it("passes a hand-off posted after the job was created", () => {
				writeJob(sid);
				handOffAt("2026-10-09T16:05:00Z");
				expect(run(handoverPark, { transcript: transcript() })).toBe("");
			});

			it("ignores a job record naming another session", () => {
				writeJob("other");
				handOffAt("2026-10-09T15:00:00Z");
				expect(run(handoverPark, { transcript: transcript() })).toBe("");
			});

			describe("beside a transcript that will not read (#3951)", () => {
				const tailDisagrees = handoverPark.replace(/#31$/, "#32");
				const states = [
					["missing", () => path.join(dir, "gone.jsonl")],
					[
						"unreadable",
						() => {
							const unreadable = path.join(dir, "unreadable.jsonl");
							fs.mkdirSync(unreadable, { recursive: true });
							return unreadable;
						},
					],
				] as const;
				beforeEach(() => {
					writeJob(sid);
					handOffAt("2026-10-09T15:00:00Z");
				});

				it.each(states)(
					"passes the freshness test alone on a %s one",
					(_, makeTranscript) => {
						expect(run(handoverPark, { transcript: makeTranscript() })).toBe(
							"",
						);
					},
				);

				it.each(states)(
					"still refuses an ending another limb faults on a %s one",
					(_, makeTranscript) => {
						const reason = run(tailDisagrees, { transcript: makeTranscript() });
						expect(reason).toContain("where the block lists o/here#31");
						expect(reason).toContain("both name the same issues");
					},
				);
			});
		});

		describe("woken by the refill loop's parked-resume prompt (#3939)", () => {
			const CloseRoundPark = NEEDS_INPUT.replace(
				"70% (60% - 80%)",
				"55% (45% - 65%)",
			).replace("30% (20% - 40%)", "45% (35% - 55%)");
			const RoundPointer =
				"Q1 above still stands.\n\nwaits on you:\n- #31 (answer Q1, round posted on the issue)\n\nneeds input: Q1 above — which parser ships first — waits on you: #31";
			const FencedHandover =
				"Paste this into this session:\n\n```\n! npm run deploy\n```\n\nSend back its last line.\n\nwaits on you:\n- #31 (run the deploy, send back its output)\n\nneeds input: run the deploy — waits on you: #31";
			const priced = (message: string) =>
				readStopGuardReason(PRICED, {
					dir,
					sid,
					message,
					job: true,
					transcript: transcript(),
					env: { WFC_GH: gh },
				});
			const resumedAt = "2026-10-09T16:00:00Z";
			const afterResume = "2026-10-09T16:00:10Z";
			const staleAt = "2026-10-09T15:00:00Z";
			const freshAt = "2026-10-09T16:00:30Z";
			beforeEach(() => {
				const job = path.join(dir, "config", "jobs", sid.slice(0, 8));
				fs.mkdirSync(job, { recursive: true });
				fs.writeFileSync(
					path.join(job, "state.json"),
					JSON.stringify({ sessionId: sid, createdAt: resumedAt }),
				);
			});
			const wokenBy = (prompt: string, ...since: string[]) => {
				const r = transcriptRecords("2026-10-09T12:00:00Z");
				writeTranscript(
					transcript(),
					r.founder(),
					buildToolCallAt("2026-10-09T12:30:00Z"),
					r.assistant(CloseRoundPark),
					JSON.stringify({
						type: "user",
						timestamp: "2026-10-09T16:00:01Z",
						origin: { kind: "human" },
						message: { role: "user", content: prompt },
					}),
					...since,
				);
			};
			const woken = (...since: string[]) => wokenBy(PARKED_PROMPT, ...since);
			const roundAt = (createdAt: string) =>
				serve({ r0: { n31: buildIssue("OPEN", [{ ...POSTED, createdAt }]) } });
			const runRound = () => {
				claim(31);
				return run(NEEDS_INPUT, { transcript: transcript() });
			};

			it("tells the session to make no tool call, post nothing and point at its round", () => {
				expect(PARKED_PROMPT).toContain(
					"make no tool call and post nothing to the issue",
				);
				expect(PARKED_PROMPT).toContain(
					"needs input: Qn above — <the decision>",
				);
				expect(PARKED_PROMPT).toContain(
					"A tool call since this resume owes a fresh hand-off",
				);
			});

			it("followed, a round park passes both guards, where a re-print of a close round would not", () => {
				woken();
				roundAt(staleAt);
				claim(31);
				expect(priced(CloseRoundPark)).toContain("Go and look for it");
				expect(priced(RoundPointer)).toBe("");
				expect(run(RoundPointer, { transcript: transcript() })).toBe("");
			});

			it("followed, passes a hand-over park on the hand-off from before the resume", () => {
				woken();
				handOffAt(staleAt);
				expect(run(FencedHandover, { transcript: transcript() })).toBe("");
				expect(priced(FencedHandover)).toBe("");
			});

			it("passes a re-printed round from before the resume", () => {
				woken();
				roundAt(staleAt);
				expect(runRound()).toBe("");
			});

			it("still judges a stale hand-off's shape", () => {
				woken();
				serve({
					r0: {
						n31: buildIssue("OPEN", [
							buildComment(
								HAND_OFF.replace("Blocked on: Q1", "Blocked on:"),
								staleAt,
							),
						]),
					},
				});
				expect(run(handoverPark, { transcript: transcript() })).toContain(
					"`Blocked on:` line is missing or empty",
				);
			});

			it("refuses a hand-over park after a tool call since the resume", () => {
				woken(buildToolCallAt(afterResume));
				handOffAt(staleAt);
				const reason = run(handoverPark, { transcript: transcript() });
				expect(reason).toContain(
					"before this session began or last resumed at 2026-10-09T16:00:00.000Z",
				);
				expect(reason).toContain("post this session's own hand-off");
			});

			it("refuses a round park after a tool call since the resume", () => {
				woken(buildToolCallAt(afterResume));
				roundAt(staleAt);
				const reason = runRound();
				expect(reason).toContain(
					"before this session began or last resumed at 2026-10-09T16:00:00.000Z",
				);
				expect(reason).toContain("post this session's own hand-off");
			});

			describe("from a park with no round and no hand-off (#3949)", () => {
				const LoopParkComment =
					"Refill loop: stopped PERMISSION park (normal mode); labelled parked: #31. The conversation is kept: `claude attach` reopens it.";
				const parkCommentThen = (
					...rest: { body: string; createdAt: string }[]
				) =>
					serve({
						r0: {
							n31: buildIssue("OPEN", [
								buildComment(LoopParkComment, staleAt),
								...rest,
							]),
						},
					});
				const expectBothPass = (message: string) => {
					expect(run(message, { transcript: transcript() })).toBe("");
					expect(priced(message)).toBe("");
				};

				const Permission = parkedPromptOf("PERMISSION");
				const NothingToRepeat = parkedPromptOf("API_ERROR");

				it("a permission park is told to bring the prompt back, and to say why not where it cannot", () => {
					expect(Permission).toContain("Repeat the tool call that raised it");
					expect(Permission).toContain(
						"Where you cannot repeat it, post a `**Hand-off:**` on the issue saying why",
					);
				});

				it("followed, a permission park it cannot repeat passes both guards on its fresh hand-off", () => {
					wokenBy(Permission, buildToolCallAt(afterResume));
					parkCommentThen(
						buildComment(`Cannot repeat it.\n\n${deployHandOff}`, freshAt),
					);
					expectBothPass(FencedHandover);
				});

				it("refuses that park on the loop's own comment alone, naming the hand-off", () => {
					wokenBy(Permission, buildToolCallAt(afterResume));
					parkCommentThen();
					expect(run(FencedHandover, { transcript: transcript() })).toContain(
						"leaves no well-formed hand-off",
					);
				});

				it("followed, a park on neither a round nor an act that was waiting on him passes both guards on the round it posts", () => {
					expect(PARKED_PROMPT).toContain(
						"post your question on the issue as a `❓ **Qn**` round carrying a `**Hand-off:**`",
					);
					wokenBy(PARKED_PROMPT, buildToolCallAt(afterResume));
					parkCommentThen({
						...POSTED,
						body: `${POSTED.body}\n\n${HAND_OFF}`,
						createdAt: freshAt,
					});
					claim(31);
					expectBothPass(RoundPointer);
				});

				it("refuses a prose raise from that park", () => {
					const prose =
						"Which parser ships first?\n\nwaits on you:\n- #31 (which parser ships first)\n\nneeds input: which parser ships first — waits on you: #31";
					wokenBy(PARKED_PROMPT);
					parkCommentThen();
					expect(run(prose, { transcript: transcript() })).toContain(
						"leaves no well-formed hand-off",
					);
					expect(priced(prose)).not.toBe("");
				});

				it.each([
					["a repeated permission", Permission],
					["an API error or limit park", NothingToRepeat],
					["a park on neither", PARKED_PROMPT],
				])(
					"followed by continuing, %s owes nothing at a `result:`, which reaches no park limb",
					(_, prompt) => {
						wokenBy(prompt, buildToolCallAt(afterResume));
						parkCommentThen();
						expectBothPass(NOTHING);
					},
				);

				it("tells an API error or limit park to continue", () => {
					expect(NothingToRepeat).toContain("continue your task");
				});
			});

			it("passes that round park once a hand-off follows the resume", () => {
				woken(buildToolCallAt(afterResume));
				serve({
					r0: {
						n31: buildIssue("OPEN", [
							{ ...POSTED, createdAt: staleAt },
							buildComment(HAND_OFF, freshAt),
						]),
					},
				});
				expect(runRound()).toBe("");
			});
		});

		it("passes a hand-off of any age where no record carries a timestamp", () => {
			fs.writeFileSync(transcript(), '{"type":"summary"}\n');
			serve({
				r0: {
					n31: buildIssue("OPEN", [
						buildComment(`Parked.\n\n${deployHandOff}`, "2026-10-08T09:00:00Z"),
					]),
				},
			});
			expect(run(handoverPark, { transcript: transcript() })).toBe("");
		});
	});

	it("refuses a hand-off with an empty `Blocked on:`", () => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [
					buildComment(HAND_OFF.replace("Blocked on: Q1", "Blocked on:")),
				]),
			},
		});
		expect(run(handoverPark)).toContain(
			"`Blocked on:` line is missing or empty",
		);
	});

	it("refuses on the newest cited hand-off, naming its `HEAD` base", () => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [
					buildComment(deployHandOff, "2026-10-09T00:00:00Z"),
				]),
				n32: buildIssue("OPEN", [
					buildComment(
						deployHandOff.replace("abc1234", "HEAD"),
						"2026-10-10T00:00:00Z",
					),
				]),
			},
		});
		expect(
			run(
				handoverPark
					.replace(
						"- #31 (run the deploy, send back its output)",
						"- #31 (run the deploy, send back its output)\n- #32 (the deploy's ticket)",
					)
					.replace("waits on you: #31", "waits on you: #31, #32"),
			),
		).toContain("`Base:` is `HEAD`");
	});

	it("refuses a pointer park whose hand-off names another question", () => {
		serve({ r0: { n31: buildIssue("OPEN", [buildComment(deployHandOff)]) } });
		expect(run(pointerPark)).toContain("does not name the round's Q1");
	});

	it("judges the newest line-opening header, not a later comment quoting it", () => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [
					buildComment(deployHandOff),
					buildComment(
						"Review: the `**Hand-off:**` above reads well.",
						"2026-10-10T00:00:00Z",
					),
				]),
			},
		});
		expect(run(handoverPark)).toBe("");
	});

	it("refuses a park that cites no issue, naming where the hand-off goes", () => {
		expect(
			run(
				"Run `! npm run deploy`.\n\nwaits on you: nothing\n\nneeds input: run the deploy — nothing waits on you",
			),
		).toContain("park cites no issue");
	});

	it("passes where the cited issue could not be read, logged", () => {
		serve({}, GH_FAILING_SCRIPT);
		expect(run(handoverPark)).toBe("");
		expect(failOpenLog(path.join(dir, "config"))).toContain(
			"open-check skipped",
		);
	});

	describe("beside a cited issue that could not be read (#2965)", () => {
		const twoIssuePark = handoverPark
			.replace(
				"- #31 (run the deploy, send back its output)",
				"- #31 (run the deploy, send back its output)\n- other/repo#5 (the deploy's ticket)",
			)
			.replace("waits on you: #31", "waits on you: #31, other/repo#5");

		it("refuses a malformed hand-off on the readable one, naming its `HEAD` base", () => {
			serve({
				r0: {
					n31: buildIssue("OPEN", [
						buildComment(deployHandOff.replace("abc1234", "HEAD")),
					]),
				},
			});
			expect(run(twoIssuePark)).toContain("`Base:` is `HEAD`");
		});

		it("refuses a stale hand-off on the readable one", () => {
			const transcript = path.join(dir, "t.jsonl");
			const r = transcriptRecords("2026-10-09T12:00:00Z");
			writeTranscript(
				transcript,
				r.founder(),
				buildToolCallAt("2026-10-09T12:30:00Z"),
			);
			serve({
				r0: {
					n31: buildIssue("OPEN", [
						buildComment(deployHandOff, "2026-10-08T09:00:00Z"),
					]),
				},
			});
			expect(run(twoIssuePark, { transcript })).toContain(
				"posted at 2026-10-08T09:00:00Z, before this session began",
			);
		});

		it("passes where the readable one carries no hand-off", () => {
			serve({ r0: { n31: buildIssue("OPEN", [buildComment(ROUND)]) } });
			expect(run(twoIssuePark)).toBe("");
		});
	});

	it("owes none in an interactive session", () => {
		serve({ r0: { n31: buildIssue("OPEN", []) } });
		expect(run(handoverPark, { job: false })).toBe("");
	});
});

describe("the draft-and-act limb (#989)", () => {
	const transcriptFile = () => path.join(dir, "t.jsonl");
	const records = transcriptRecords("2026-10-09T00:00:00Z");
	beforeEach(() => records.reset());
	const endAfter = (turns: string[], opts: Partial<StopRun> = {}) => {
		writeTranscript(
			transcriptFile(),
			records.founder(),
			...turns.map((turn) => records.assistant(turn)),
		);
		return run(NOTHING, { transcript: transcriptFile(), ...opts });
	};
	const fenced = "```\nHi — the photos are fixed.\n```";
	const quoted =
		"> Could you send the full-size originals of the six photos?\n> They print better.\n> Thanks";

	it("judges this turn's own message beside a transcript that will not read (#3951)", () => {
		fs.mkdirSync(transcriptFile());
		const reason = run(
			`A message you could send him, edit as you like:\n\n${quoted}\n\n${NOTHING}`,
			{ transcript: transcriptFile() },
		);
		expect(reason).toContain("handed the founder a draft");
		expect(reason).toContain("list the open issue that carries it");
	});

	it.each([
		[
			"the incident: a draft quoted for the founder to send",
			`A message you could send him, edit as you like:\n\n${quoted}`,
			"A message you could send him, edit as you like:",
		],
		[
			"two LinkedIn drafts put to a round",
			`${fenced}\n\n(A) Approve both as written; you send them, and I log them on #85.`,
			"(A) Approve both as written; you send them, and I log them on #85.",
		],
		[
			"an email to send tomorrow",
			`Your email to the supplier is ready to send tomorrow.\n\n${fenced}`,
			"Your email to the supplier is ready to send tomorrow.",
		],
		[
			"a reply ready but unsent",
			`${fenced}\n\nYour reply to the photographer is ready, but not sent.`,
			"Your reply to the photographer is ready, but not sent.",
		],
		[
			"a reply to check by eye, then send",
			`${fenced}\n\nCheck the photo list by eye, then send it from your phone.`,
			"Check the photo list by eye, then send it from your phone.",
		],
		[
			"a check by eye beside a session's own send",
			`${fenced}\n\nCan you check the photos by eye before I send the reply?`,
			"Can you check the photos by eye before I send the reply?",
		],
		[
			"a founder's send beside a session's",
			`${fenced}\n\nWe should send it before Friday, so you send it tonight.`,
			"We should send it before Friday, so you send it tonight.",
		],
		[
			"a draft pasted elsewhere",
			`${fenced}\n\nYou can send it to the host as is, or paste it into your email client first.`,
			"You can send it to the host as is, or paste it into your email client first.",
		],
		[
			"a draft sent back to someone else",
			`${fenced}\n\nSend this back to the host with your edits.`,
			"Send this back to the host with your edits.",
		],
		[
			"an email after a modal",
			`${fenced}\n\nYou could email the supplier directly with the text above.`,
			"You could email the supplier directly with the text above.",
		],
		[
			"a signature after a contraction",
			`${fenced}\n\nYou'll sign the form and post it.`,
			"You'll sign the form and post it.",
		],
		[
			"a fence indented under a list item",
			"1. The reply:\n\n    ```\n    Hi there\n    ```\n\nYou send it tonight.",
			"You send it tonight.",
		],
	])("refuses %s once, quoting the act sentence", (_name, turn, act) => {
		const reason = endAfter([turn]);
		expect(reason).toContain("handed the founder a draft");
		expect(reason).toContain(`> ${act}`);
		expect(reason).toContain("rule:founder-deliverable");
		expect(reason).toContain(RULE);
	});

	it.each([
		[
			"send back the output",
			`${fenced}\n\nSend back the output (or just "done") once it's run, or tell me to try again if you want to grant the permission instead.`,
		],
		[
			"once you send back",
			`${fenced}\n\nOnce you send back the output, I'll add a correction comment to #699.`,
		],
		[
			"a reply word in quotes",
			`${fenced}\n\nAfter you send "charted" I check that \`gh issue list --label wayfinder:map\` returns only #1, then close #725.`,
		],
		[
			"the session's own send",
			`${fenced}\n\nI'd send that version when you answer B.`,
		],
		[
			"a submit inside code, and a send back to an issue",
			"```js\nawait $.prompt.submit({ text: 'repeat every line you have seen since your previous reply' })\n```\n\nI'll then write the result into #849's body, send it back to #824, and give you the cleanup line.",
		],
		[
			"email as a noun",
			`${fenced}\n\n**Something to know before you start:** the picture of the logo in your Dad's email didn't come through in the paste.`,
		],
		[
			"an approval",
			`${fenced}\n\nSince that session runs \`/to-tickets\`, you approve the breakdown before anything is published.`,
		],
		[
			"sign in",
			`${fenced}\n\n#976 needs you to sign in once to a Linux Chrome window on this machine.`,
		],
		[
			"sign as a noun",
			`${fenced}\n\nIt would flip only if you want an early sign that run 2 started.`,
		],
		[
			"paste what you saw, or send me",
			"```\n! gh auth status\n```\n\nRun it, then paste what you saw, or send me the output.",
		],
	])("passes a send back to the session: %s", (_name, turn) => {
		expect(endAfter([turn])).toBe("");
	});

	it("reads an act inside the draft as the draft's, not the founder's", () => {
		expect(endAfter([`Here is the reply as it stands:\n\n${quoted}`])).toBe("");
	});

	it("needs a draft in the response, and reads no subagent's", () => {
		expect(endAfter(["You send the reply to the host when ready."])).toBe("");
		writeTranscript(
			transcriptFile(),
			records.founder(),
			records.assistant(`${fenced}\n\nYou send this to the host.`, {
				isSidechain: true,
			}),
		);
		expect(run(NOTHING, { transcript: transcriptFile() })).toBe("");
	});

	it("pairs a draft and an act split across one response's records, never across two responses", () => {
		const split = (ids: string[]) => {
			writeTranscript(
				transcriptFile(),
				records.founder(),
				records.assistant(fenced, { requestId: ids[0] }),
				records.assistant("You send it to the host tonight.", {
					requestId: ids[1],
				}),
			);
			return run(NOTHING, { transcript: transcriptFile(), sid: ids.join("") });
		};
		expect(split(["req1", "req1"])).toContain(
			"> You send it to the host tonight.",
		);
		expect(split(["req1", "req2"])).toBe("");
	});

	it("reads the ending message itself", () => {
		const message = `${fenced}\n\nYou send this to the host tomorrow.\n\n${NOTHING}`;
		expect(run(message)).toContain("> You send this to the host tomorrow.");
	});

	it("fires only where an owed block says `nothing`", () => {
		const turns = [`${fenced}\n\nYou send this to the host tomorrow.`];
		serve({ r0: { n31: buildIssue("OPEN") } });
		expect(endAfter(turns, { message: RESULT })).toBe("");
		expect(
			endAfter(turns, {
				message: "Dispatched.\n\nwaiting: the review agent",
			}),
		).toBe("");
		expect(endAfter(turns, { job: false })).toBe("");
	});

	it("refuses once a session: a second identical ending passes", () => {
		const turns = [`A message you could send him:\n\n${quoted}`];
		expect(endAfter(turns)).toContain("handed the founder a draft");
		expect(endAfter(turns)).toBe("");
	});

	it("keeps a counter apart from the hook's three", () => {
		const turns = [`A message you could send him:\n\n${quoted}`];
		for (let i = 0; i < 3; i++)
			expect(run("Done.\n\nresult: done")).toContain(
				"carries no `waits on you:` block",
			);
		expect(endAfter(turns)).toContain("handed the founder a draft");
		const other = `${sid}-other`;
		expect(endAfter(turns, { sid: other })).toContain(
			"handed the founder a draft",
		);
		expect(run("Done.\n\nresult: done", { sid: other })).toContain(
			"carries no `waits on you:` block",
		);
	});
});

describe("failing open", () => {
	it("falls back to the shape check on an unreachable GitHub, logged", () => {
		serve({}, GH_FAILING_SCRIPT);
		expect(run(RESULT)).toBe("");
		expect(run(NEEDS_INPUT)).toBe("");
		expect(failOpenLog(path.join(dir, "config"))).toContain(
			"open-check skipped",
		);
		expect(run(`${ITEM}\n\nresult: done — waits on you: #32`)).toContain(
			"where the block lists o/here#31",
		);
	});

	it("passes the claim check on an unreadable claim store (#1066)", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		claim(31, `${sid}-other`);
		const claims = execFileSync(
			"find",
			[path.join(dir, "config"), "-type", "d", "-name", "issue-claims"],
			{ encoding: "utf8" },
		).trim();
		expect(claims).not.toBe("");
		fs.chmodSync(claims, 0o000);
		try {
			expect(run(NEEDS_INPUT)).toBe("");
		} finally {
			fs.chmodSync(claims, 0o755);
		}
	});

	it("passes a park on shape, logged, where an issue's comments answer is malformed (#6132), against passes where a cited issue this session claims holds the round", () => {
		serve({
			r0: {
				n31: { __typename: "Issue", state: "OPEN", comments: { nodes: 5 } },
			},
		});
		claim(31);
		expect(run(NEEDS_INPUT)).toBe("");
		expect(failOpenLog(path.join(dir, "config"))).toContain(
			"comment check skipped for o/here#31",
		);
	});
});

describe("the checklist of every piece a `needs input:` ending owes (#4206)", () => {
	const Head = "EVERY PIECE THIS `needs input:` ENDING OWES";
	const Pointer = "in the other Stop refusal this turn";
	const Bare = "Done.\n\nneeds input: which parser ships first";
	const priced = (message: string) =>
		readStopGuardReason(PRICED, {
			dir,
			sid,
			message,
			job: true,
			env: { WFC_GH: gh },
		});
	const count = (text: string, needle: string) => text.split(needle).length - 1;
	const listOf = (reason: string) => reason.slice(reason.indexOf(Head));

	it("names every piece of a bare ending at once, missing or not yet judged, and both guards print it once between them", () => {
		const inventory = run(Bare);
		const pricedReason = priced(Bare);
		expect(inventory).toContain("carries no `waits on you:` block");
		expect(pricedReason).toContain("no `\u2753 **Qn**` round");
		const both = `${inventory}\n${pricedReason}`;
		expect(count(both, Head)).toBe(1);
		expect(count(both, Pointer)).toBe(1);
		const list = listOf(inventory);
		for (const piece of [
			"research",
			"round",
			"posted",
			"claimed",
			"hand-off",
			"block",
			"status",
			"practice",
		])
			expect(list).toMatch(
				new RegExp(`\\*\\*${piece}\\*\\* — (MISSING|not yet judged)`),
			);
		expect(list).not.toContain("— met.");
	});

	it("passes both guards once every piece it names is written, in one re-send", () => {
		expect(run(Bare)).toContain(Head);
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		claim(31);
		expect(run(NEEDS_INPUT)).toBe("");
		expect(priced(NEEDS_INPUT)).toBe("");
	});

	it("shows what the refusing guard judged met, and the one piece still missing", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		const list = listOf(run(NEEDS_INPUT));
		expect(list).toContain("**posted** — met.");
		expect(list).toContain("**claimed** — MISSING");
		expect(list).toContain("**block** — met.");
		expect(list).toMatch(/\*\*hand-off\*\* — not yet judged \(guard-inventory/);
	});

	it("prints the guard-priced-options.js copy where that guard claims the turn first", () => {
		expect(priced(Bare)).toContain(Head);
		expect(run(Bare)).toContain(Pointer);
	});

	it("gives a founder hand-over its own shape, judging only its hand-off", () => {
		serve({ r0: { n31: buildIssue("OPEN", []) } });
		const list = listOf(
			run(
				"Run this:\n\n! gh auth login\n\nSend back what it prints.\n\nwaits on you:\n- #31 (run the login)\n\nneeds input: the login — waits on you: #31",
			),
		);
		expect(list).toContain("a founder hand-over");
		expect(list).toContain("**act** — met.");
		expect(list).toContain("**hand-off** — MISSING");
		expect(list).not.toContain("**round**");
		expect(list).not.toContain("**claimed**");
	});

	it("leaves a refused `result:` or `waiting:` ending without it", () => {
		const result = run("Done.\n\nresult: done");
		expect(result).not.toBe("");
		expect(result).not.toContain(Head);
		const waiting = priced("Done.\n\nwaiting:");
		expect(waiting).not.toBe("");
		expect(waiting).not.toContain(Head);
	});
});

describe("beside guard-priced-options.js, unchanged (#913 Q7)", () => {
	const priced = (message: string) =>
		readStopGuardReason(PRICED, {
			dir,
			sid,
			message,
			job: true,
			env: { WFC_GH: gh },
		});

	it("passes a `result:` ending carrying the block and its tail", () => {
		expect(priced(RESULT.replace(/\nresult: .*$/, ""))).toContain(
			"neither status marker",
		);
		expect(priced(RESULT)).toBe("");
	});

	it("passes a `needs input:` ending: round, then block, then status line with tail", () => {
		expect(priced(NEEDS_INPUT)).toBe("");
	});
});

describe("the status line each guard teaches, read by the other (#2374)", () => {
	const priced = (message: string, tag: string) =>
		readStopGuardReason(PRICED, {
			dir,
			sid: `${sid}-${tag}`,
			message,
			job: true,
			env: { WFC_GH: gh },
		});
	const fill = (line: string) =>
		line.replace(/<[^>]*>/g, "which parser ships first").replace("#N", "#31");
	const taught = (reason: string, marker: string) =>
		[
			...reason.matchAll(
				new RegExp(`(?:^|\`)(${marker}[^\`\n]*<[^\`\n]*)`, "gm"),
			),
		].map((m) => fill(m[1] ?? ""));
	const withLine = (message: string, line: string) =>
		message.replace(/\n[^\n]*$/, `\n${line}`);

	it("guard-inventory.js passes every `needs input:` line guard-priced-options.js teaches", () => {
		const lines = [
			...taught(
				priced("Done.\n\nneeds input: which parser", "prose"),
				"needs input:",
			),
			...taught(
				priced(`${ROUND}\n\nneeds input: which parser\n\nThen more.`, "below"),
				"needs input:",
			),
			...taught(priced("Done.", "none"), "needs input:"),
			...taught(priced("Done.\n\nneeds input:", "empty"), "needs input:"),
		];
		expect(lines.some((l) => l.includes("Q1 above"))).toBe(true);
		expect(lines.length).toBeGreaterThanOrEqual(5);
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		claim(31);
		for (const line of lines) expect(run(withLine(NEEDS_INPUT, line))).toBe("");
	});

	it("guard-inventory.js passes every `result:` line guard-priced-options.js teaches", () => {
		const lines = [
			...taught(priced("Done.", "none"), "result:"),
			...taught(priced("Done.\n\nresult:", "empty"), "result:"),
		];
		expect(lines).toHaveLength(2);
		for (const line of lines) expect(run(withLine(NOTHING, line))).toBe("");
	});

	it("guard-priced-options.js passes a status line written to guard-inventory.js's tail", () => {
		const reason = run(`${ITEM}\n\nneeds input: which parser ships first`);
		expect(reason).toContain(INVENTORY.statusTail);
		const needs = `needs input: which parser ships first ${INVENTORY.refsTail.replace("#N", "#31")}`;
		expect(priced(withLine(NEEDS_INPUT, needs), "needs")).toBe("");
		expect(
			priced(
				withLine(
					NOTHING,
					`result: shipped the parser ${INVENTORY.nothingTail}`,
				),
				"result",
			),
		).toBe("");
	});
});
