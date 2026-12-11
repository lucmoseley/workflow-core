// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	commitAll,
	core,
	freshSandbox,
	gitRepo,
	readListedClaims,
	store,
} from "./arbiter-testkit.ts";
import { cutWorktree } from "./git-fixture.ts";
import { runCore } from "./guard-core-testkit.ts";
import { admittedCores } from "./guard-dispatch.js";

const ROUND =
	"Some context.\n\n❓ **Q1** Which way?\n(A) This\nConfidence: 70% (60% - 80%). why\n";
const RECORDERS = ["record-issue-claims", "record-acts", "place-new-issue"];

const sb = freshSandbox();

beforeEach(() => {
	gitRepo(sb);
	execFileSync(
		"git",
		["remote", "add", "origin", "https://github.com/owner/repo.git"],
		{ cwd: sb.repo },
	);
});

const buildCall = (command: string, top: Record<string, unknown> = {}) => ({
	session_id: "s1",
	hook_event_name: "PostToolUse",
	tool_name: "Bash",
	tool_input: { command },
	tool_response: { stdout: "", stderr: "" },
	...top,
});

const fire = (
	name: string,
	command: string,
	{
		top = {},
		env = {},
		worktree,
	}: {
		top?: Record<string, unknown>;
		env?: Record<string, string>;
		worktree?: string;
	} = {},
) =>
	runCore(name, buildCall(command, top), {
		root: sb.repo,
		env,
		worktree,
		event: "PostToolUse",
	});

const SPELLINGS = [
	["a double-quoted head", (rest: string) => `bash -c '"gh" ${rest}'`],
	["a single-quoted head", (rest: string) => `bash -c "'gh' ${rest}"`],
	["a split head", (rest: string) => `bash -c 'g""h ${rest}'`],
] as const;

const claims = () =>
	readListedClaims()
		.map((c) => `${c.issue} ${c.sessionId}`)
		.sort();
const readActs = (session = "s1") => store.readActsBy(session, [sb.repo]).acts;

describe("the dispatch reaches each gh recorder (#6684)", () => {
	it.each([
		["a bare head", "gh issue edit 5 --add-assignee @me"],
		["a double-quoted head", `bash -c '"gh" issue edit 5 --add-assignee @me'`],
		["a single-quoted head", `bash -c "'gh' issue edit 5 --add-assignee @me"`],
		["a split head", `bash -c 'g""h issue edit 5 --add-assignee @me'`],
	])("admits all three on %s", (_, command) => {
		const names = admittedCores("PostToolUse", buildCall(command)).map(
			(c) => c.name,
		);
		expect(names).toEqual(expect.arrayContaining(RECORDERS));
	});

	it("passes over a call that runs no gh", () => {
		const names = admittedCores("PostToolUse", buildCall("ls -la")).map(
			(c) => c.name,
		);
		for (const name of RECORDERS) expect(names).not.toContain(name);
	});
});

describe("record-issue-claims", () => {
	it.each(SPELLINGS)(
		"claims, then releases, through %s inside bash -c",
		(_, spell) => {
			expect(
				fire("record-issue-claims", spell("issue edit 646 --add-assignee @me")),
			).toEqual({ output: null, logs: [] });
			expect(claims()).toEqual(["646 s1"]);
			fire("record-issue-claims", spell("issue close 646"));
			expect(claims()).toEqual([]);
		},
	);

	it("releases the session's claim on a close", () => {
		fire("record-issue-claims", "gh issue edit 646 --add-assignee @me");
		fire("record-issue-claims", "gh issue close 646");
		expect(claims()).toEqual([]);
	});

	it("falls back to CLAUDE_CODE_SESSION_ID where the payload names no session", () => {
		fire("record-issue-claims", "gh issue edit 646 --add-assignee @me", {
			top: { session_id: undefined },
			env: { CLAUDE_CODE_SESSION_ID: "sess-env" },
		});
		expect(claims()).toEqual(["646 sess-env"]);
	});

	it("claims nothing for an issue of a repo other than the checkout's origin", () => {
		fire(
			"record-issue-claims",
			"gh issue edit https://github.com/someone/elsewhere/issues/12 --add-assignee @me",
		);
		expect(claims()).toEqual([]);
	});

	it("claims nothing where the arbiter cannot write the claim, which it logs", () => {
		const dir = core.paths.issueClaimsDir();
		fs.mkdirSync(path.dirname(dir), { recursive: true });
		fs.writeFileSync(dir, "");
		expect(
			fire("record-issue-claims", "gh issue edit 646 --add-assignee @me")
				.output,
		).toBeNull();
		expect(fs.readFileSync(sb.errorLog(), "utf8")).toContain("claim-issue 646");
	});
});

describe("record-acts", () => {
	it.each(SPELLINGS)(
		"writes a close made through %s inside bash -c, naming the origin's repo",
		(_, spell) => {
			expect(fire("record-acts", spell("issue close 12")).output).toBeNull();
			expect(readActs()).toEqual(["close owner/repo#12"]);
		},
	);

	it("reads gh's already-closed line from the call's own output", () => {
		fire("record-acts", "gh issue close 12", {
			top: {
				tool_response: {
					stdout: "",
					stderr: "! Issue owner/repo#12 (Some title) is already closed\n",
				},
			},
		});
		expect(readActs()).toEqual([]);
	});

	it("reads a --body-file in the payload's linked worktree, recording into the main checkout's store (#4271)", () => {
		fs.writeFileSync(path.join(sb.repo, "seed"), "");
		commitAll(sb);
		const wt = cutWorktree(sb.repo);
		fs.writeFileSync(path.join(wt, "c.md"), ROUND);
		fire("record-acts", "gh issue comment 5 --body-file c.md", {
			worktree: wt,
		});
		expect(readActs()).toEqual(["round owner/repo#5"]);
	});
});
