// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { store } from "./lib/arbiter-testkit.ts";
import { readWorktreeEdits, readWorktreeFiling } from "./lib/orphan-filings.js";
import {
	dirty,
	dirtyIn,
	fakeClaude,
	orphanedEditsFixture,
	readFilings,
	run,
	sb,
	worktreeOf,
} from "./lib/orphaned-edits-testkit.ts";
import { worktreeLabel } from "./lib/session-worktrees.js";

orphanedEditsFixture();

describe("a linked worktree's dirt", () => {
	const reaperSees = (wt: string) =>
		readWorktreeFiling(
			path.join(sb.repo, ".git"),
			worktreeLabel(sb.repo, wt),
			readWorktreeEdits(wt) ?? [],
		);

	it("is an orphan under its owning session once that session is no longer listed", async () => {
		const wt = worktreeOf("dead-owner-1", 30);

		const r = await run();

		expect(r.out).toContain("ORPHANED-EDIT (1)");
		expect(r.out).toContain(".claude/worktrees/w1: a.txt — unchanged 30h");
		expect(r.out).toContain(
			"last known writer: session dead-owner-1 (Worker one), whose worktree it is",
		);
		expect(r.out).toContain(`inspect: git -C ${wt} diff HEAD -- a.txt`);
		const [filing] = readFilings();
		expect(filing?.argv.join(" ")).toContain(
			"Orphaned edits: 1 file(s) in .claude/worktrees/w1 (state",
		);
	});

	it("files a session worktree's edit once, and nothing for the snapshot that copies it (#8559)", async () => {
		const wt = worktreeOf("dead-owner-6", 30);
		const snapshot = worktreeOf(
			null,
			30,
			path.join(wt, ".claude", "worktrees", "isolated-4250-0"),
		);
		expect(readWorktreeEdits(snapshot)).toHaveLength(1);

		const data = JSON.parse((await run(["--json"])).stdout);

		expect(data.orphans.map((o: { tree: string }) => o.tree)).toEqual([wt]);
		expect(readFilings().map((f) => f.argv.join(" "))).toEqual([
			expect.stringContaining("1 file(s) in .claude/worktrees/w1 (state"),
		]);
	});

	it("files one issue for all of a dead worktree's files, and once more when any of them changes (#4439)", async () => {
		const wt = worktreeOf("dead-owner-5", 30);
		dirtyIn(wt, "c.txt", 30, "worktree edit\n");

		await run();
		await run();

		expect(readFilings()).toHaveLength(1);
		const [filing] = readFilings();
		expect(filing?.argv.join(" ")).toContain(
			"Orphaned edits: 2 file(s) in .claude/worktrees/w1",
		);
		expect(filing?.body).toContain("| `a.txt` |");
		expect(filing?.body).toContain("| `c.txt` |");

		expect(reaperSees(wt)).toBe("https://github.com/o/r/issues/7");

		dirtyIn(wt, "c.txt", 30, "edited again\n");
		expect(reaperSees(wt)).toBeNull();
		await run();
		await run();

		expect(readFilings()).toHaveLength(2);
		expect(readFilings()[1]?.body).toContain(
			"Supersedes https://github.com/o/r/issues/7",
		);
		expect(reaperSees(wt)).toBe("https://github.com/o/r/issues/7");
	});

	it("waits while another file in the worktree is under 24 hours, then files them together (#4439)", async () => {
		const wt = worktreeOf("dead-owner-9", 30);
		dirtyIn(wt, "c.txt", 1, "fresh\n");

		expect((await run()).out).toContain(
			"not filed yet: 1 other file(s) in its worktree changed within 24h",
		);
		expect(readFilings()).toEqual([]);

		dirtyIn(wt, "c.txt", 30, "fresh\n");
		await run();

		expect(readFilings()).toHaveLength(1);
		expect(readFilings()[0]?.argv.join(" ")).toContain("2 file(s)");
	});

	it("is owned while its session is listed live, though no claim or ledger names it", async () => {
		worktreeOf("live-owner-1", 30);
		fakeClaude("bystander", "live-owner-1");

		expect((await run()).out).not.toContain("ORPHANED-EDIT");
		expect(readFilings()).toEqual([]);
	});

	it("is owned by the ledger at the file's path in its tree where no session owns the worktree (#4397)", async () => {
		const wt = worktreeOf(null, 30);
		fakeClaude("bystander", "ledger-owner");
		fs.mkdirSync(store.paths.writesDir(), { recursive: true });
		fs.writeFileSync(store.paths.ledger("ledger-owner"), `a.txt\t${wt}\n`);

		expect((await run()).out).not.toContain("ORPHANED-EDIT");
	});

	it("is not owned by a live session's ledger at the same path in the main checkout (#4457)", async () => {
		worktreeOf(null, 30);
		fakeClaude("bystander", "main-writer");
		fs.mkdirSync(store.paths.writesDir(), { recursive: true });
		fs.writeFileSync(store.paths.ledger("main-writer"), "a.txt\n");

		expect((await run()).out).toContain("ORPHANED-EDIT");
	});

	it("is judged by the worktree's file, not the main checkout's", async () => {
		worktreeOf("dead-owner-2", 2);
		dirty("a.txt", 30);
		fakeClaude("bystander");

		const r = await run(["--json"]);

		const data = JSON.parse(r.stdout);
		expect(
			data.orphans.map((o: { worktree: string | null }) => o.worktree),
		).toEqual([null]);
		expect(data.young).toBe(1);
	});

	it("is owned by a live session's ledger though the worktree's owner has ended", async () => {
		const wt = worktreeOf("dead-owner-3", 30);
		fakeClaude("bystander", "mover");
		fs.mkdirSync(store.paths.writesDir(), { recursive: true });
		fs.writeFileSync(store.paths.ledger("mover"), `a.txt\t${wt}\n`);

		expect((await run()).out).not.toContain("ORPHANED-EDIT");
		expect(readFilings()).toEqual([]);
	});

	it("judges an old file in an unowned worktree outside the host root by its path there (#4397)", async () => {
		const wt = worktreeOf(null, 30, path.join(sb.dir, "outside-wt"));
		fakeClaude("bystander");

		const data = JSON.parse((await run(["--json"])).stdout);

		expect(data.orphans.map((o: { worktree: string }) => o.worktree)).toEqual([
			wt,
		]);
	});

	it("names a registration whose directory has gone, and judges the rest", async () => {
		const wt = worktreeOf("dead-owner-4", 30);
		fs.rmSync(wt, { recursive: true, force: true });
		dirty("a.txt", 30);

		const data = JSON.parse((await run(["--json"])).stdout);

		expect(data.orphanCount).toBe(1);
		expect(data.unreadWorktrees).toEqual([wt]);
	});
});
