// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commitAll } from "./lib/arbiter-testkit.ts";
import {
	dirtyIn,
	landOnOrigin,
	loggedGit,
	orphanedEditsFixture,
	readFilings,
	run,
	sb,
	worktreeOf,
} from "./lib/orphaned-edits-testkit.ts";

orphanedEditsFixture();

describe("a linked worktree's dirt", () => {
	const bodyOf = () => readFilings().map((f) => f.body);

	function baseA(content: string) {
		fs.writeFileSync(path.join(sb.repo, "a.txt"), content);
		commitAll(sb, "base");
	}

	it("names removing the worktree where every change in it is already on origin/main (#4439)", async () => {
		landOnOrigin({ "a.txt": "worktree edit\n" });
		const wt = worktreeOf("dead-owner-6", 30);

		const r = await run();

		const [body] = bodyOf();
		expect(body).toContain("| `a.txt` | 30h |");
		expect(body).toContain("| yes, byte for byte |");
		expect(body).toContain("holds nothing unlanded");
		expect(body).toContain(`scripts/remove-orphaned-worktree.js ${wt}`);
		expect(body).not.toContain("git worktree remove");
		expect(body).not.toContain("session-checkout.js land");
		expect(r.out).toContain("on origin/main: yes, byte for byte");
	});

	it("reads a change landed and since superseded as landed by its lines (#4439)", async () => {
		landOnOrigin({ "a.txt": "worktree edit\nlater line\n" });
		worktreeOf("dead-owner-7", 30);

		await run();

		const [body] = bodyOf();
		expect(body).toContain("| yes, its change in place |");
		expect(body).toContain("holds nothing unlanded");
	});

	it("keeps the land route where a change is not on origin/main (#4439)", async () => {
		landOnOrigin({ "c.txt": "other\n" });
		const wt = worktreeOf("dead-owner-8", 30);

		await run();

		const [body] = bodyOf();
		expect(body).toContain("| no |");
		expect(body).toContain("session-checkout.js land");
		expect(body).toContain(`git -C ${wt} diff HEAD`);
	});

	it("keeps the land route where an untracked file in the worktree would go with it (#4439)", async () => {
		landOnOrigin({ "a.txt": "worktree edit\n" });
		const wt = worktreeOf("dead-owner-10", 30);
		fs.writeFileSync(path.join(wt, "new.txt"), "never added\n");

		await run();

		const [body] = bodyOf();
		expect(body).toContain("| yes, byte for byte |");
		expect(body).toContain("1 other path(s) in it, untracked");
		expect(body).toContain("session-checkout.js land");
	});

	it("reads a change landed and since reworked as landed, by the version that made it (#4439)", async () => {
		landOnOrigin({ "a.txt": "seed\nX\nY\n" }, { "a.txt": "seed\nY\n" });
		const wt = worktreeOf("dead-owner-11", 30);
		dirtyIn(wt, "a.txt", 30, "seed\nX\n");

		await run();

		expect(bodyOf()[0]).toContain("| yes, its change in place |");
	});

	it("does not read a line added twice as landed where landing added it once (#4439)", async () => {
		landOnOrigin({ "a.txt": "seed\nX\n", "c.txt": "moved\n" });
		const wt = worktreeOf("dead-owner-12", 30);
		dirtyIn(wt, "a.txt", 30, "seed\nX\nX\n");

		await run();

		expect(bodyOf()[0]).toContain("| no |");
	});

	it("reads rows appended at the end as landed where main holds them among other sessions' rows (#8655)", async () => {
		landOnOrigin({ "a.txt": "seed\nrow-a\nrow-b\nrow-c\nrow-d\n" });
		const wt = worktreeOf("dead-owner-17", 30);
		dirtyIn(wt, "a.txt", 30, "seed\nrow-b\nrow-c\n");

		const r = await run();

		expect(r.status).toBe(0);
		const [body] = bodyOf();
		expect(body).toContain("| yes, every line it appends |");
		expect(body).toContain("holds nothing unlanded");
		expect(body).toContain(`scripts/remove-orphaned-worktree.js ${wt}`);
	});

	it.each([
		["one appended row main lacks", "seed\nrow-b\nrow-x\n"],
		["a row appended twice that main holds once", "seed\nrow-b\nrow-b\n"],
		["held rows appended under a changed line", "changed\nrow-b\n"],
	])("does not read %s as landed (#8655)", async (_, content) => {
		landOnOrigin({ "a.txt": "seed\nrow-a\nrow-b\nrow-c\n" });
		const wt = worktreeOf("dead-owner-18", 30);
		dirtyIn(wt, "a.txt", 30, content);

		const r = await run();

		expect(r.status).toBe(0);
		const [body] = bodyOf();
		expect(body).toContain("| no |");
		expect(body).not.toContain("holds nothing unlanded");
	});

	it("does not read held rows as landed over a staged row main lacks (#8655)", async () => {
		landOnOrigin({ "a.txt": "seed\nrow-a\nrow-b\nrow-c\n" });
		const wt = worktreeOf("dead-owner-19", 30);
		fs.writeFileSync(path.join(wt, "a.txt"), "seed\nrow-x\n");
		spawnSync("git", ["add", "a.txt"], { cwd: wt });
		dirtyIn(wt, "a.txt", 30, "seed\nrow-b\n");

		const r = await run();

		expect(r.status).toBe(0);
		const [body] = bodyOf();
		expect(body).toContain("| no |");
		expect(body).not.toContain("holds nothing unlanded");
	});

	it("does not read lines added out of place as landed where main holds them elsewhere (#4903)", async () => {
		baseA("function a() {\n  return 1;\n}\n");
		landOnOrigin({
			"a.txt":
				"function a() {\n  return 1;\n}\nfunction b() {\n  return 1;\n}\n",
		});
		const wt = worktreeOf("dead-owner-14", 30);
		dirtyIn(
			wt,
			"a.txt",
			30,
			"function a() {\n  return 1;\n  return 1;\n}\n}\n",
		);

		await run();

		const [body] = bodyOf();
		expect(body).toContain("| no |");
		expect(body).not.toContain("holds nothing unlanded");
		expect(body).toContain("Read the diff, then land it");
	});

	it("does not read a change as landed where main rewrote the lines around it (#4903)", async () => {
		baseA("H\nA\nB\nC\nD\nE\nT\n");
		landOnOrigin({ "a.txt": "H\nX\nY\nZ\nNEW\nW\nT\n" });
		const wt = worktreeOf("dead-owner-16", 30);
		dirtyIn(wt, "a.txt", 30, "H\nA\nNEW\nB\nC\nD\nE\nT\n");

		await run();

		const [body] = bodyOf();
		expect(body).toContain("| no |");
		expect(body).not.toContain("holds nothing unlanded");
	});

	it("reads a change landed in place beside an unrelated landed change (#4903)", async () => {
		baseA("function a() {\n  return 1;\n}\n");
		landOnOrigin({
			"a.txt":
				"function a() {\n  log();\n  return 1;\n}\nfunction b() {\n  return 2;\n}\n",
		});
		const wt = worktreeOf("dead-owner-15", 30);
		dirtyIn(wt, "a.txt", 30, "function a() {\n  log();\n  return 1;\n}\n");

		await run();

		const [body] = bodyOf();
		expect(body).toContain("| yes, its change in place |");
		expect(body).toContain(`scripts/remove-orphaned-worktree.js ${wt}`);
	});

	it("reads every file's landed versions in a worktree through one cat-file batch (#4542)", async () => {
		landOnOrigin({
			"a.txt": "worktree edit\nlater line\n",
			"c.txt": "c edit\nmore\n",
		});
		const wt = worktreeOf("dead-owner-13", 30);
		dirtyIn(wt, "c.txt", 30, "c edit\n");
		const git = loggedGit();

		await run([], false, git.env);

		expect(bodyOf()[0]).toContain("| `a.txt` | 30h | ");
		expect(bodyOf()[0]?.match(/\| yes, its change in place \|/g)).toHaveLength(
			2,
		);
		expect(git.landedReads().filter((c) => c.startsWith("cat-file"))).toEqual([
			"cat-file --batch",
		]);
	});

	it("reads no landed history for a worktree already filed (#4542)", async () => {
		landOnOrigin({ "a.txt": "worktree edit\nlater line\n" });
		worktreeOf("dead-owner-14", 30);
		const git = loggedGit();
		await run([], false, git.env);
		expect(readFilings()).toHaveLength(1);
		git.reset();

		const r = await run([], false, git.env);

		expect(r.out).toContain("triage:  already filed");
		expect(r.out).toContain("on origin/main: unread");
		expect(git.landedReads()).toEqual([]);
		expect((await run([], false, git.env, false)).out).toContain(
			"triage:  already filed",
		);
		expect(git.landedReads()).toEqual([]);
	});
});
