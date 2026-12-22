// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { store } from "./lib/arbiter-testkit.ts";
import { buildPrintedAnswer, stubGhRoutes } from "./lib/gh-stub.ts";
import { markersDir } from "./lib/marker-root.js";
import {
	ARBITER,
	buildArbiterEnv,
	claimIssue,
	isIssueHeld,
	readGhCalls,
	run,
	SCRIPT,
	SID,
	sb,
	setUpParkStub,
	stubGh,
} from "./lib/park-blocked-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

setUpParkStub();

describe("invocation", () => {
	it("is executable", () => {
		expect(fs.statSync(SCRIPT).mode & 0o111).toBeTruthy();
	});
});

describe("usage", () => {
	it("refuses with no arguments", () => {
		const r = run([]);
		expect(r.code).toBe(2);
	});

	it("refuses a non-numeric issue", () => {
		const r = run(["abc", "takes:wayfinder", "why"]);
		expect(r.code).toBe(2);
	});

	it("refuses an unrecognised label", () => {
		const r = run(["17", "takes:triage", "why"]);
		expect(r.code).toBe(2);
	});

	it("refuses with no reason", () => {
		const r = run(["17", "takes:wayfinder"]);
		expect(r.code).toBe(2);
	});
});

describe("parking", () => {
	it("relabels takes:wayfinder, replacing the existing takes: label, comments and releases the claim", () => {
		claimIssue(9);
		stubGh({ labels: ["takes:implement"] });
		const r = run(["9", "takes:wayfinder", "waiting on the founder"]);
		expect(r.code).toBe(0);
		const edit = readGhCalls().find((c) => c.startsWith("issue edit"));
		expect(edit).toContain("--add-label takes:wayfinder");
		expect(edit).toContain("--remove-label takes:implement");
		const comment = readGhCalls().find((c) => c.startsWith("issue comment"));
		expect(comment).toContain("waiting on the founder");
		expect(isIssueHeld(9)).toBe(false);
	});

	it("releases the claim on an unfinished kind:ticket, which release-issue alone refuses (#4535)", () => {
		fs.mkdirSync(path.join(sb.repo, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(sb.repo, ".claude", "workflow-core.json"),
			JSON.stringify({ contract: 1, founder: "T", tracker: "acme/app" }),
		);
		claimIssue(9);
		fs.writeFileSync(path.join(sb.repo, "slice.md"), "one\n");
		const git = (...args: string[]) =>
			spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
				cwd: sb.repo,
				encoding: "utf8",
			}).stdout.trim();
		git("add", "-A");
		git("commit", "-qm", "Do slice one (Refs #9)");
		store.recordCommit(git("rev-parse", "HEAD"), SID);
		const unitDir = path.join(sb.dir, "unit");
		fs.mkdirSync(unitDir, { recursive: true });
		const gh = stubGhRoutes(unitDir, {
			"*/issues/9": {
				kind: "issue",
				value: {
					number: 9,
					state: "open",
					labels: [{ name: "kind:ticket" }],
					body: "## Acceptance criteria\n\n- [ ] unmet\n",
				},
			},
			"repo view*": { kind: "repoView", value: { nameWithOwner: "acme/app" } },
			"issue view * --json labels *": buildPrintedAnswer("takes:implement\n"),
			"issue comment *": buildPrintedAnswer(),
			"issue edit *": buildPrintedAnswer(),
		}).gh;
		const bare = runInProcess(ARBITER, ["release-issue", "9"], {
			cwd: sb.repo,
			env: { ...buildArbiterEnv(), WFC_GH: gh },
			stdin: "",
		});
		expect(bare.status).toBe(2);
		expect(isIssueHeld(9)).toBe(true);
		const r = run(["9", "takes:wayfinder", "waiting on the founder"], {
			WFC_GH: gh,
		});
		expect(r.code).toBe(0);
		expect(isIssueHeld(9)).toBe(false);
	});

	it("leaves the .parked-blocked record the ceiling guard reads", () => {
		const r = run(["9", "takes:wayfinder", "why"]);
		expect(r.code).toBe(0);
		const record = path.join(markersDir(sb.repo), `.parked-blocked-${SID}`);
		expect(JSON.parse(fs.readFileSync(record, "utf8"))).toMatchObject({
			outcome: "blocked",
			issue: 9,
			label: "takes:wayfinder",
		});
	});

	it("prints the wait-for-your-own-work step after parking the ticket (#1179 Q1 (A))", () => {
		const r = run(["9", "takes:wayfinder", "why"]);
		expect(r.code).toBe(0);
		expect(r.stdout).toContain("wait for your own background work to report");
		expect(r.stdout).toContain("start no new work");
		expect(r.stdout).toContain("result: only when nothing is");
	});

	it("adds waiting:external alongside the existing takes: label, never removing it", () => {
		claimIssue(9);
		stubGh({ labels: ["takes:implement"], edges: [{ state: "open" }] });
		const r = run(["9", "waiting:external", "blocked on a vendor"]);
		expect(r.code).toBe(0);
		const edit = readGhCalls().find((c) => c.startsWith("issue edit"));
		expect(edit).toContain("--add-label waiting:external");
		expect(edit).not.toContain("--remove-label");
	});

	it("needs no issue claim precondition — a call with none still runs", () => {
		const r = run(["9", "takes:wayfinder", "why"]);
		expect(r.code).toBe(0);
	});

	it("refuses takes:human outright, before any gh call, offering takes:wayfinder or keep instead (#140)", () => {
		claimIssue(9);
		stubGh({ labels: ["takes:implement"] });
		const r = run(["9", "takes:human", "waiting on the founder"]);
		expect(r.code).toBe(2);
		expect(r.stderr).toContain("takes:wayfinder");
		expect(r.stderr).toContain("pass keep");
		expect(readGhCalls()).toEqual([]);
	});

	const errand =
		"**Outside Claude Code:** pay the invoice\n**Close when:** it is paid";

	it("keep leaves a filed errand's labels alone, comments and releases the claim", () => {
		claimIssue(9);
		stubGh({ labels: ["takes:human"], body: errand });
		const r = run(["9", "keep", "waiting on the founder"]);
		expect(r.code).toBe(0);
		expect(readGhCalls().some((c) => c.startsWith("issue edit"))).toBe(false);
		const comment = readGhCalls().find((c) => c.startsWith("issue comment"));
		expect(comment).toContain("waiting on the founder");
		expect(isIssueHeld(9)).toBe(false);
	});

	it("keep refuses a takes:human body with no Outside line, naming the fix", () => {
		claimIssue(9);
		stubGh({ labels: ["takes:human"], body: "**Close when:** done" });
		const r = run(["9", "keep", "why"]);
		expect(r.code).toBe(3);
		expect(r.stderr).toContain("**Outside Claude Code:**");
		expect(r.stderr).toContain("issue-body.js append 9");
		expect(readGhCalls().some((c) => /^issue (edit|comment)/.test(c))).toBe(
			false,
		);
		expect(isIssueHeld(9)).toBe(true);
	});

	it("keep refuses an issue not labelled takes:human, naming the label it carries and editing nothing", () => {
		claimIssue(9);
		stubGh({ labels: ["takes:implement"], body: errand });
		const r = run(["9", "keep", "why"]);
		expect(r.code).toBe(3);
		expect(r.stderr).toContain("takes:implement");
		expect(readGhCalls().some((c) => /^issue (edit|comment)/.test(c))).toBe(
			false,
		);
	});

	it("keep refuses an empty Outside line", () => {
		claimIssue(9);
		stubGh({
			labels: ["takes:human"],
			body: "**Outside Claude Code:**\n**Close when:** done",
		});
		const r = run(["9", "keep", "why"]);
		expect(r.code).toBe(3);
		expect(r.stderr).toContain("names no act outside Claude Code");
	});

	it("keep refuses takes:human doubled with another takes: label, on one line", () => {
		claimIssue(9);
		stubGh({ labels: ["takes:human", "takes:implement"], body: errand });
		const r = run(["9", "keep", "why"]);
		expect(r.code).toBe(3);
		expect(r.stderr).toContain("carries takes:human, takes:implement.");
		expect(readGhCalls().some((c) => /^issue (edit|comment)/.test(c))).toBe(
			false,
		);
	});

	it("keep refuses where the labels cannot be read, writing nothing", () => {
		claimIssue(9);
		stubGh({ labelsFail: true, body: errand });
		const r = run(["9", "keep", "why"]);
		expect(r.code).toBe(3);
		expect(r.stderr).toContain("could not read #9's labels");
		expect(readGhCalls().some((c) => /^issue (edit|comment)/.test(c))).toBe(
			false,
		);
	});
});

describe("no session id", () => {
	it("refuses outright, before any gh or arbiter call, naming the empty CLAUDE_CODE_SESSION_ID and leaving the claim held", () => {
		claimIssue(17);
		const r = run(["17", "takes:wayfinder", "why"], {
			CLAUDE_CODE_SESSION_ID: "",
		});
		expect(r.code).toBe(3);
		expect(r.stderr).toContain("CLAUDE_CODE_SESSION_ID is empty");
		expect(readGhCalls()).toEqual([]);
		expect(isIssueHeld(17)).toBe(true);
	});
});
