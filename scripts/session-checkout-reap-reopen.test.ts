// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	attached,
	attachLog,
	claudeStub,
	commitIn,
	cut,
	DAY,
	git,
	main,
	reap,
	reapPerCase,
	recordJob,
	reopen,
	reopenPerCase,
	seat,
} from "./lib/session-checkout-reap-testkit.ts";
import {
	breakCanaryPath,
	editSettings,
	seedCanary,
} from "./lib/settings-lockout-testkit.ts";

reapPerCase();

describe("reopen", () => {
	reopenPerCase();

	it("rebuilds a removed worktree at its recorded sha with its store linked, then attaches the job on its seat", () => {
		const tree = cut("reopen-me");
		commitIn(tree, "done.txt", "landed work");
		git(tree, "push", "-q", "origin", "HEAD:refs/heads/queue/reopen-me");
		const head = git(tree, "rev-parse", "HEAD");
		recordJob("abc123", tree, "done", Date.now() - 4 * DAY);
		expect(reap().status).toBe(0);
		expect(fs.existsSync(tree)).toBe(false);
		const later = cut("later-work");
		commitIn(later, "later.txt", "after the reap");
		git(later, "push", "-q", "origin", "HEAD:main");

		const r = reopen("abc123");

		expect(r.status, r.stderr).toBe(3);
		expect(r.stderr).toContain(`rebuilt ${tree} at its recorded sha`);
		expect(git(tree, "rev-parse", "HEAD")).toBe(head);
		expect(fs.readFileSync(path.join(tree, "done.txt"), "utf8")).toBe(
			"landed work",
		);
		expect(fs.lstatSync(path.join(tree, "node_modules")).isSymbolicLink()).toBe(
			true,
		);
		expect(attached()).toBe(`${seat} attach abc123`);
	});

	it("only attaches where the worktree still stands", () => {
		const tree = cut("still-here");
		recordJob("def456", tree, "done", Date.now());

		const r = reopen("def456");

		expect(r.status, r.stderr).toBe(3);
		expect(r.stderr).toContain(`${tree} is still there`);
		expect(attached()).toBe(`${seat} attach def456`);
	});

	it('passes on a killed attach\'s ending as 128+n, beside "only attaches where the worktree still stands" (#7383)', () => {
		const tree = cut("killed-attach");
		recordJob("kil137", tree, "done", Date.now());
		fs.writeFileSync(claudeStub, "#!/bin/sh\nkill -9 $$\n");

		const r = reopen("kil137");

		expect(r.status).toBe(137);
		expect(r.stderr).toContain(`${tree} is still there`);
	});

	it("refuses to attach a job whose worktree's own canary line cannot start, naming the line and its restore (#4752)", () => {
		git(main, "add", ...seedCanary(main));
		commitIn(main, "canary.txt", "canary");
		git(main, "push", "-q", "origin", "HEAD:main");
		const tree = cut("broke-its-canary");
		editSettings(tree, breakCanaryPath);
		recordJob("bad999", tree, "done", Date.now());

		const r = reopen("bad999");

		expect(r.status).toBe(1);
		expect(r.stderr).toContain("self-plugin-canray.sh");
		expect(r.stderr).toContain(
			`\`git -C ${tree} checkout origin/main -- .claude/settings.json\``,
		);
		expect(fs.existsSync(attachLog)).toBe(false);
	});
});
