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
		"a rebase replaying two commits",
		(r) => {
			forked(r, ["s", "t"]);
			r.git("checkout", "-q", "side");
			r.act();
			r.git("rebase", "-q", r.base);
		},
		repeatTwice(["prepare-commit-msg rebase", "post-commit rebase"]),
	],
	[
		"`git rebase --continue`",
		(r) => {
			forked(r, ["f"], "f");
			r.git("checkout", "-q", "side");
			r.stops("rebase", "-q", r.base);
			fs.writeFileSync(path.join(r.root, "f"), "resolved\n");
			r.git("add", "f");
			r.act();
			r.git("rebase", "--continue");
		},
		["prepare-commit-msg rebase", "post-commit rebase"],
	],
	[
		"a `git commit` by hand in the middle of a rebase",
		(r) => {
			forked(r, ["f"], "f");
			r.git("checkout", "-q", "side");
			r.stops("rebase", "-q", r.base);
			fs.writeFileSync(path.join(r.root, "f"), "resolved\n");
			r.git("add", "f");
			r.act();
			r.git("commit", "-qm", "by hand");
		},
		buildCommitHookLines("rebase"),
	],
	[
		"`git rebase --apply`",
		(r) => {
			forked(r, ["s"]);
			r.git("checkout", "-q", "side");
			r.act();
			r.git("rebase", "-q", "--apply", r.base);
		},
		[
			"applypatch-msg rebase-apply",
			"pre-applypatch rebase-apply",
			"post-applypatch rebase-apply",
		],
	],
	[
		"`git am`",
		(r) => {
			forked(r, ["s"]);
			const dir = path.join(r.root, ".git", "patches");
			r.git("format-patch", "-q", "-1", "side", "-o", dir);
			r.act();
			r.git("am", "-q", ...fs.readdirSync(dir).map((f) => path.join(dir, f)));
		},
		["applypatch-msg am", "pre-applypatch am", "post-applypatch am"],
	],
	[
		"a commit by hand mid-bisect",
		(r) => {
			r.commit("a", "x");
			r.commit("b", "x");
			r.git("bisect", "start", "HEAD", "HEAD~2");
			r.act();
			r.commit("z", "x");
		},
		buildCommitHookLines("bisect"),
	],
]);
