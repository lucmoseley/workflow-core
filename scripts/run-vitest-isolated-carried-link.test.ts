// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	createIsolated,
	openKept,
	removeIsolated,
} from "./lib/isolated-worktree.js";
import { withThrowawayTree } from "./lib/lander-git.js";
import { present } from "./lib/present-testkit.ts";
import { gitIn, gitTrimmedIn } from "./lib/repo-tree-testkit.ts";
import {
	isolatedDir,
	isolateEach,
	repoWithDeps,
	sink,
} from "./lib/run-vitest-testkit.ts";
import { endOfRunTreeIdentity } from "./lib/tree-drift.js";

isolateEach();

const absent = (dir: string) => path.join(dir, "gone");

function elsewhere(dir: string) {
	const other = path.join(dir, "..", "other-store");
	fs.mkdirSync(other, { recursive: true });
	return other;
}

function buildTreeCarrying(dir: string, target: string, extra?: string) {
	const blobFile = path.join(dir, "..", "link-target");
	fs.writeFileSync(blobFile, target);
	const blob = gitTrimmedIn(dir, "hash-object", "-w", blobFile);
	const entry = `120000,${blob},node_modules`;
	gitIn(dir, "update-index", "--add", "--cacheinfo", entry);
	if (extra) {
		fs.writeFileSync(path.join(dir, extra), "extra\n");
		gitIn(dir, "add", extra);
	}
	const tree = gitTrimmedIn(dir, "write-tree");
	gitIn(dir, "rm", "-q", "--cached", "node_modules");
	return tree;
}

const storeVitestBin = (dir: string) =>
	path.join(dir, "node_modules", ".bin", "vitest");

function expectLinked(dir: string, snapshot: string, tree: string) {
	expect(fs.realpathSync(path.join(snapshot, "node_modules"))).toBe(
		fs.realpathSync(path.join(dir, "node_modules")),
	);
	expect(gitTrimmedIn(snapshot, "diff", "--name-only")).toBe("");
	expect(endOfRunTreeIdentity(snapshot)).toBe(tree);
}

describe("a snapshot of a tree that carries a node_modules link (#8742)", () => {
	it.each([
		[
			"the launching checkout's store",
			(dir: string) => path.join(dir, "node_modules"),
		],
		["nothing", absent],
		["another store", elsewhere],
	])(
		"links the launching checkout's store where the carried link names %s, with no unstaged change",
		(_name, targetOf) => {
			const dir = repoWithDeps();
			const tree = buildTreeCarrying(dir, targetOf(dir));

			const made = isolatedDir(createIsolated(dir, { pid: 4280, tree }));
			expectLinked(dir, made, tree);
			removeIsolated(dir, made, { err: sink() });

			const kept = present(openKept(dir, { owner: 4281, tree, err: sink() }));
			expectLinked(dir, kept.dir, tree);
			kept.release();
			removeIsolated(dir, kept.dir, { err: sink() });
			expect(fs.existsSync(storeVitestBin(dir))).toBe(true);
		},
	);

	it("moves a kept slot on to a second such tree", () => {
		const dir = repoWithDeps();
		const first = buildTreeCarrying(dir, absent(dir));
		const second = buildTreeCarrying(dir, elsewhere(dir), "b.txt");
		const err = sink();
		const one = present(openKept(dir, { owner: 4282, tree: first, err }));
		one.release();
		for (const tree of [second, second, first]) {
			const next = present(openKept(dir, { owner: 4282, tree, err }));
			expect(next.dir).toBe(one.dir);
			expectLinked(dir, next.dir, tree);
			next.release();
		}
		expect(err.text).toEqual([]);
		expect(fs.existsSync(storeVitestBin(dir))).toBe(true);
	});

	it("is merged over by a lander with the link committed as the branch had it", () => {
		const dir = repoWithDeps();
		const target = absent(dir);
		const commit = (tree: string, ...parents: string[]) =>
			gitTrimmedIn(dir, "commit-tree", tree, ...parents, "-m", "c");
		const base = commit(buildTreeCarrying(dir, target));
		const tip = commit(buildTreeCarrying(dir, target, "a.txt"), "-p", base);
		const member = commit(buildTreeCarrying(dir, target, "b.txt"), "-p", base);
		const committed = withThrowawayTree(
			dir,
			tip,
			{ program: "queue-lander", use: "merge" },
			(_tree, inTree) => {
				inTree(["merge", "-q", "--no-ff", "-m", "batch", member]);
				return inTree(["cat-file", "-p", "HEAD:node_modules"]);
			},
		);
		expect(committed).toBe(target);
		expect(fs.existsSync(storeVitestBin(dir))).toBe(true);
	});

	it("replaces a link the merge tree holds but git does not track", () => {
		const dir = repoWithDeps();
		const hooks = path.join(dir, "..", "linking-hooks");
		fs.mkdirSync(hooks);
		fs.writeFileSync(
			path.join(hooks, "post-checkout"),
			"#!/bin/sh\nln -s gone node_modules\n",
			{ mode: 0o755 },
		);
		gitIn(dir, "config", "core.hooksPath", hooks);
		const linked = withThrowawayTree(
			dir,
			gitTrimmedIn(dir, "rev-parse", "HEAD"),
			{ program: "queue-lander", use: "merge" },
			(tree) => fs.realpathSync(path.join(tree, "node_modules")),
		);
		expect(linked).toBe(fs.realpathSync(path.join(dir, "node_modules")));
	});
});
