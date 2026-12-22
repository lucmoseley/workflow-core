// @vitest-environment node

import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openKept, sweepIsolated } from "./lib/isolated-worktree.js";
import { keptSpawn } from "./lib/kept-spawn.js";
import { gitIn, gitTrimmedIn } from "./lib/repo-tree-testkit.ts";
import { dirtyCheckout, runSeeing } from "./lib/run-vitest-snapshot-testkit.ts";
import { isolateEach, repoWithDeps, sink } from "./lib/run-vitest-testkit.ts";

isolateEach();

const OWNER = 7967;
const LINUX_PID_MAX_CEILING = 2 ** 22;
const DEAD = LINUX_PID_MAX_CEILING + 1;

const holders: ChildProcess[] = [];
afterEach(() => {
	for (const h of holders.splice(0)) h.kill();
});

function liveWrapper(runner = "run-vitest.js") {
	const child = keptSpawn("concurrent").spawn(
		process.execPath,
		["-e", "setTimeout(() => {}, 60000)", runner],
		{ stdio: "ignore" },
	);
	holders.push(child);
	return child.pid as number;
}

function committedRepo() {
	const dir = repoWithDeps();
	fs.writeFileSync(path.join(dir, "a.txt"), "a1\n");
	fs.writeFileSync(path.join(dir, "b.txt"), "b1\n");
	fs.writeFileSync(path.join(dir, "d.txt"), "d1\n");
	gitIn(dir, "add", "a.txt", "b.txt", "d.txt");
	gitIn(dir, "commit", "-q", "-m", "three files");
	return dir;
}

function treeWith(dir: string, files: Record<string, string>) {
	for (const [f, text] of Object.entries(files))
		fs.writeFileSync(path.join(dir, f), text);
	gitIn(dir, "add", "-A", ...Object.keys(files));
	const tree = gitTrimmedIn(dir, "write-tree");
	gitIn(dir, "reset", "-q", "--hard");
	return tree;
}

const keptAt = (dir: string, slot: number) =>
	path.join(dir, ".claude", "worktrees", `isolated-${OWNER}-${slot}`);

const holdSlot = (dir: string, slot: number, pid: number) => {
	fs.mkdirSync(path.dirname(keptAt(dir, slot)), { recursive: true });
	fs.writeFileSync(`${keptAt(dir, slot)}.lock`, String(pid));
};

const open = (dir: string, tree: string, err = sink()) =>
	openKept(dir, { owner: OWNER, tree, err });

const read = (dir: string, f: string) =>
	fs.existsSync(path.join(dir, f))
		? fs.readFileSync(path.join(dir, f), "utf8")
		: null;

describe("a session's kept snapshot worktree (#7967)", () => {
	it("is moved to the next launch tree, dropping what the last run left in it", () => {
		const dir = committedRepo();
		const first = treeWith(dir, { "a.txt": "a2\n" });
		const second = treeWith(dir, { "b.txt": "b2\n", "c.txt": "c\n" });
		const kept = keptAt(dir, 0);

		const one = open(dir, first);
		expect(one?.dir).toBe(kept);
		expect(read(kept, "a.txt")).toBe("a2\n");
		fs.writeFileSync(path.join(kept, "b.txt"), "scribbled\n");
		fs.rmSync(path.join(kept, "d.txt"));
		fs.writeFileSync(path.join(kept, "junk.txt"), "left over\n");
		fs.writeFileSync(path.join(kept, "staged.txt"), "staged\n");
		gitIn(kept, "add", "staged.txt");
		fs.appendFileSync(path.join(kept, ".gitignore"), "ignored.txt\n");
		fs.writeFileSync(path.join(kept, "ignored.txt"), "ignored\n");
		one?.release();

		const two = open(dir, second);
		expect(two?.dir).toBe(kept);
		expect(read(kept, "a.txt")).toBe("a1\n");
		expect(read(kept, "b.txt")).toBe("b2\n");
		expect(read(kept, "c.txt")).toBe("c\n");
		expect(read(kept, "d.txt")).toBe("d1\n");
		for (const gone of ["junk.txt", "staged.txt", "ignored.txt", ".gitignore"])
			expect(read(kept, gone)).toBe(null);
		expect(fs.lstatSync(path.join(kept, "node_modules")).isSymbolicLink()).toBe(
			true,
		);
		expect(gitTrimmedIn(kept, "rev-parse", "HEAD")).toBe(
			gitTrimmedIn(dir, "rev-parse", "HEAD"),
		);
		two?.release();
	});

	it("is built afresh, saying so, where a run left git mid-operation in it", () => {
		const dir = committedRepo();
		const tree = gitTrimmedIn(dir, "write-tree");
		open(dir, tree)?.release();
		const gitDir = gitTrimmedIn(
			keptAt(dir, 0),
			"rev-parse",
			"--absolute-git-dir",
		);
		fs.writeFileSync(path.join(gitDir, "MERGE_HEAD"), "0".repeat(40));
		const err = sink();

		const again = open(dir, tree, err);

		expect(again?.dir).toBe(keptAt(dir, 0));
		expect(err.text.join("")).toContain("carries git's MERGE_HEAD");
		expect(fs.existsSync(path.join(gitDir, "MERGE_HEAD"))).toBe(false);
		again?.release();
	});

	it("is built afresh, saying why, where it will not move to the launch tree", () => {
		const dir = committedRepo();
		const tree = gitTrimmedIn(dir, "write-tree");
		open(dir, tree)?.release();
		const err = sink();

		const again = open(dir, "0".repeat(40), err);

		expect(again).toBe(null);
		expect(err.text.join("")).toContain("building it afresh");
		expect(open(dir, tree)?.dir).toBe(keptAt(dir, 0));
	});

	it("gives a concurrent call of the session the next slot, and none past the last", () => {
		const dir = committedRepo();
		const tree = gitTrimmedIn(dir, "write-tree");
		holdSlot(dir, 0, liveWrapper());

		const next = open(dir, tree);
		expect(next?.dir).toBe(keptAt(dir, 1));
		next?.release();

		holdSlot(dir, 1, liveWrapper("queue-run.js"));
		expect(open(dir, tree)).toBe(null);
	});

	it("takes over a slot whose holder died without releasing it", () => {
		const dir = committedRepo();
		const tree = gitTrimmedIn(dir, "write-tree");
		holdSlot(dir, 0, DEAD);

		const next = open(dir, tree);

		expect(next?.dir).toBe(keptAt(dir, 0));
		next?.release();
		expect(fs.existsSync(`${keptAt(dir, 0)}.lock`)).toBe(false);
	});

	it("is swept once its session is gone and no run holds it, with its lock", async () => {
		const dir = committedRepo();
		const tree = gitTrimmedIn(dir, "write-tree");
		open(dir, tree)?.release();
		holdSlot(dir, 0, liveWrapper());
		holdSlot(dir, 1, DEAD);
		const sessionGone = (pid: number) => pid !== OWNER;

		const sessionAlive = sweepIsolated(dir, { err: sink(), alive: () => true });
		const heldByRun = sweepIsolated(dir, { err: sink(), alive: sessionGone });
		await Promise.all(
			holders.splice(0).map(
				(h) =>
					new Promise((exited) => {
						h.once("exit", exited);
						h.kill();
					}),
			),
		);
		const unheld = sweepIsolated(dir, { err: sink(), alive: sessionGone });

		expect(sessionAlive).toEqual([]);
		expect(heldByRun).toEqual([]);
		expect(unheld).toEqual([`isolated-${OWNER}-0`]);
		expect(fs.readdirSync(path.join(dir, ".claude", "worktrees"))).toEqual([]);
	});

	it("serves the snapshot route, which leaves it standing and unheld after the run", async () => {
		const dir = dirtyCheckout();
		const run = () =>
			runSeeing(dir, [], {
				pid: 5491,
				sessionId: "mine",
				snapshotOwner: OWNER,
			});

		const first = await run();
		const second = await run();

		expect([first.code, second.code]).toEqual([0, 0]);
		expect(first.seen.cwd).toBe(keptAt(dir, 0));
		expect(second.seen.cwd).toBe(keptAt(dir, 0));
		expect(second.seen.read("mine.txt")).toBe("mine\n");
		expect(fs.existsSync(keptAt(dir, 0))).toBe(true);
		expect(fs.existsSync(`${keptAt(dir, 0)}.lock`)).toBe(false);
	});
});
