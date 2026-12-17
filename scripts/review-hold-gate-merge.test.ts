// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	expectHeld,
	GATE,
	git,
	hold,
	holdRepoPerCase,
	hookedGit,
	hooks,
	leaveArtefacts,
	PLAIN,
	PRICE,
	quietEnv,
	refusedIn,
	repo,
	SECRET,
	SID,
	scratch,
	WRITE_MARKER,
	write,
} from "./lib/review-hold-gate-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";

holdRepoPerCase();

describe("review-hold-gate.js — a merge's landed bytes pass, anything added is held (#4383)", () => {
	let wt: string;
	const inWt = (args: string[], env: Record<string, string> = {}) =>
		hookedGit(args, { cwd: wt, projectDir: repo, env });
	const wtCount = () => git("-C", wt, "rev-list", "--count", "HEAD");
	const holdInWt = (env: Record<string, string> = {}) =>
		hold([], { cwd: wt, projectDir: repo, env });
	const stageInWt = (rel: string, text: string) => {
		write(rel, text, wt);
		git("-C", wt, "add", "--", rel);
	};

	const diverge = (landed: string[], own: string[], push = true) => {
		git("worktree", "add", "-q", "--detach", wt, "HEAD");
		for (const p of landed) write(p, "theirs\n");
		git("add", "-A");
		git("commit", "-qm", "landed");
		if (push) git("update-ref", "refs/remotes/origin/landing", "main");
		for (const p of own) write(p, "mine\n", wt);
		if (own.length > 0) {
			git("-C", wt, "add", "-A");
			git("-C", wt, "commit", "-qm", "mine");
		}
	};

	beforeEach(() => {
		wt = path.join(scratch, "wt");
		fs.writeFileSync(
			path.join(hooks, "pre-merge-commit"),
			`#!/bin/sh\nexec node ${shellQuote(GATE)}\n`,
			{ mode: 0o755 },
		);
	});

	const heldMerge = () => {
		diverge([PLAIN], [PRICE]);
		inWt(["merge", "--no-commit", "origin/landing"]);
		stageInWt(SECRET, "reviewed\n");
		leaveArtefacts(path.join(wt, ".claude", "tmp"));
	};
	const writeMarkerInWt = (paths: string) =>
		runInProcess(
			WRITE_MARKER,
			[
				"--base",
				"HEAD",
				"--findings",
				"0",
				"--tier",
				"escalated",
				"--areas",
				"secrets",
				"--paths",
				paths,
			],
			{
				cwd: wt,
				env: {
					...quietEnv(),
					CLAUDE_CODE_SESSION_ID: SID,
					CLAUDE_PROJECT_DIR: repo,
				},
			},
		);

	it("passes a land's clean merge bringing a neighbour's glob change, with no marker", () => {
		diverge([SECRET], [PLAIN]);
		const r = inWt(["merge", "--no-edit", "origin/landing"]);
		expect(r.stderr).not.toContain("review-hold");
		expect(r.status).toBe(0);
		expect(git("-C", wt, "show", `HEAD:${SECRET}`)).toBe("theirs");
	});

	it.each([
		["the merged-in side's", "theirs\n"],
		["this worktree's own", "mine\n"],
	])("passes a glob conflict resolved to %s bytes", (_, text) => {
		diverge([SECRET], [SECRET]);
		inWt(["merge", "--no-edit", "origin/landing"]);
		stageInWt(SECRET, text);
		const r = holdInWt();
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it("holds a glob conflict resolved with new bytes, naming the path", () => {
		diverge([SECRET], [SECRET]);
		inWt(["merge", "--no-edit", "origin/landing"]);
		stageInWt(SECRET, "SNEAK\n");
		expectHeld(holdInWt(), { offSides: SECRET, fault: "there is no marker" });
	});

	it("holds a glob both sides changed, git combining them cleanly, until the marker names it (#4426)", () => {
		write(SECRET, "line 1\nline 2\nline 3\nline 4\nline 5\n");
		git("commit", "-qam", "five lines");
		git("worktree", "add", "-q", "--detach", wt, "HEAD");
		write(SECRET, "line 1 theirs\nline 2\nline 3\nline 4\nline 5\n");
		git("commit", "-qam", "landed");
		git("update-ref", "refs/remotes/origin/landing", "main");
		stageInWt(SECRET, "line 1\nline 2\nline 3\nline 4\nline 5 mine\n");
		git("-C", wt, "commit", "-qm", "mine");
		const before = wtCount();
		refusedIn(inWt(["merge", "--no-edit", "origin/landing"]), wt, before);
		leaveArtefacts(path.join(wt, ".claude", "tmp"));
		expect(writeMarkerInWt(SECRET).stderr).toBe("");
		const r = inWt(["commit", "--no-edit"]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it("holds a clean merge carrying new bytes on a glob neither side wrote", () => {
		diverge([PLAIN], [PRICE]);
		expect(inWt(["merge", "--no-commit", "origin/landing"]).status).toBe(0);
		stageInWt(SECRET, "SNEAK\n");
		expectHeld(holdInWt(), { offSides: SECRET, fault: "there is no marker" });
	});

	it("clears a held merge on the marker review-hold.txt says to write, paths= naming the held path alone (#4426)", () => {
		heldMerge();
		expect(writeMarkerInWt(SECRET).stderr).toBe("");
		const r = holdInWt();
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it("holds a merge whose marker's paths= names only a landed path, not the held one", () => {
		heldMerge();
		expect(writeMarkerInWt(PLAIN).stderr).toBe("");
		expectHeld(holdInWt(), {
			offSides: SECRET,
			fault: `its paths= does not name ${SECRET}`,
		});
	});

	it("holds a merge whole where its side is on no remote-tracking ref", () => {
		diverge([SECRET], [PLAIN], false);
		const before = wtCount();
		refusedIn(inWt(["merge", "--no-edit", "main"]), wt, before);
	});

	it("holds a plain commit whose GIT_REFLOG_ACTION names a merge of its own bytes", () => {
		git("worktree", "add", "-q", "--detach", wt, "HEAD");
		stageInWt(SECRET, "SNEAK\n");
		const forged = git("-C", wt, "stash", "create");
		expectHeld(holdInWt({ GIT_REFLOG_ACTION: `merge ${forged}` }), {
			offSides: SECRET,
			fault: "there is no marker",
		});
	});

	it("holds a pull's merge whole, git naming no side it reads", () => {
		diverge([SECRET], [PLAIN]);
		const before = wtCount();
		const r = inWt(["merge", "--no-edit", "origin/landing"], {
			GIT_REFLOG_ACTION: "pull origin landing",
		});
		refusedIn(r, wt, before);
	});
});
