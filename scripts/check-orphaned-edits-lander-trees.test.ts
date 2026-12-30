// @vitest-environment node

import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dirtyIn,
	orphanedEditsFixture,
	readFilings,
	run,
	sb,
	worktreeOf,
} from "./lib/orphaned-edits-testkit.ts";

orphanedEditsFixture();

// `worktreeOf` leaves an unstaged edit; staging it against ORIG_HEAD is what a
// machine merge leaves.
const landerTree = (name: string) =>
	worktreeOf(null, 30, path.join(sb.dir, name));

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
		cwd,
	});

describe("a queue lander's throwaway worktree (#8646)", () => {
	it("files nothing where it holds only a machine merge, and still files a session worktree's edit", async () => {
		const tree = landerTree("queue-lander-merge-2kGNML");
		git(tree, "commit", "-qam", "merged");
		git(tree, "reset", "-q", "--soft", "HEAD^");
		dirtyIn(tree, "a.txt", 30, "worktree edit\n");
		const session = worktreeOf("dead-owner-1", 30);

		const data = JSON.parse((await run(["--json"])).stdout);

		expect(data.orphans.map((o: { tree: string }) => o.tree)).toEqual([
			session,
		]);
		expect(readFilings()).toHaveLength(1);
	});

	it("files a dead one holding an edit no merge made", async () => {
		const tree = landerTree("queue-lander-merge-999999999-1-00000000-abc123");

		const data = JSON.parse((await run(["--json"])).stdout);

		expect(data.orphans.map((o: { tree: string }) => o.tree)).toEqual([tree]);
	});
});
