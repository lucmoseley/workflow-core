// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import {
	buildCommitHookLines,
	describeHookRoutes,
	forked,
	repeatTwice,
} from "./commit-route-testkit.ts";

describeHookRoutes([
	[
		"a clean `git cherry-pick`",
		(r) => {
			forked(r, ["s"]);
			r.act();
			r.git("cherry-pick", "side");
		},
		["prepare-commit-msg cherry-pick", "post-commit cherry-pick"],
	],
	[
		"a cherry-picked range, which sets `sequencer` too",
		(r) => {
			forked(r, ["s", "t"]);
			r.act();
			r.git("cherry-pick", `${r.base}..side`);
		},
		repeatTwice(["prepare-commit-msg cherry-pick", "post-commit cherry-pick"]),
	],
	[
		"`git cherry-pick --continue`",
		(r) => {
			forked(r, ["f"], "f");
			r.stops("cherry-pick", "side");
			fs.writeFileSync(path.join(r.root, "f"), "resolved\n");
			r.git("add", "f");
			r.act();
			r.git("cherry-pick", "--continue");
		},
		[...buildCommitHookLines("cherry-pick").slice(0, 3), "post-commit commit"],
	],
	[
		"a clean single `git revert`, which nothing tells from a commit",
		(r) => {
			r.commit("a", "x");
			r.act();
			r.git("revert", "--no-edit", "HEAD");
		},
		buildCommitHookLines("commit", "prepare-commit-msg").filter(
			(l) => !l.startsWith("commit-msg"),
		),
	],
	[
		"`git revert A B`",
		(r) => {
			r.commit("a", "x");
			r.commit("b", "x");
			r.act();
			r.git("revert", "--no-edit", "HEAD", "HEAD~1");
		},
		repeatTwice([
			"prepare-commit-msg revert-sequence",
			"post-commit revert-sequence",
		]),
	],
	[
		"a `git commit` by hand resolving a stopped `git revert A B`",
		(r) => {
			r.commit("g", "1");
			r.commit("g", "2");
			r.stops("revert", "--no-edit", "HEAD~1", "HEAD");
			fs.writeFileSync(path.join(r.root, "g"), "resolved\n");
			r.git("add", "g");
			r.act();
			r.git("commit", "-qm", "by hand");
		},
		[
			...buildCommitHookLines("revert-continue").slice(0, 3),
			"post-commit commit",
		],
	],
	[
		"an ordinary commit over the `sequencer` that resolving leaves (#3298)",
		(r) => {
			r.commit("g", "1");
			r.commit("g", "2");
			r.stops("revert", "--no-edit", "HEAD~1", "HEAD");
			fs.writeFileSync(path.join(r.root, "g"), "resolved\n");
			r.git("add", "g");
			r.git("commit", "-qm", "by hand");
			r.act();
			r.commit("a", "x");
		},
		buildCommitHookLines("commit"),
	],
	[
		"an ordinary commit after a single cherry-pick over a leftover `sequencer`",
		(r) => {
			forked(r, ["s"]);
			r.commit("g", "1");
			r.commit("g", "2");
			r.stops("revert", "--no-edit", "HEAD~1", "HEAD");
			fs.writeFileSync(path.join(r.root, "g"), "resolved\n");
			r.git("add", "g");
			r.git("commit", "-qm", "by hand");
			r.git("cherry-pick", "side");
			r.act();
			r.commit("a", "x");
		},
		[
			...buildCommitHookLines("revert-sequence").slice(0, 3),
			"post-commit commit",
		],
	],
	[
		"`git revert --continue`",
		(r) => {
			r.commit("g", "1");
			r.commit("g", "2");
			r.stops("revert", "--no-edit", "HEAD~1");
			fs.writeFileSync(path.join(r.root, "g"), "resolved\n");
			r.git("add", "g");
			r.act();
			r.git("revert", "--continue");
		},
		[
			...buildCommitHookLines("revert-continue").slice(0, 3),
			"post-commit commit",
		],
	],
]);
