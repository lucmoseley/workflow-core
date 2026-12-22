// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	commitRoute,
	inRouteSet,
	isReplayRoute,
	routeAbort,
	routeName,
	scanRefusal,
} from "./commit-route.js";
import {
	buildCommitHookLines,
	describeHookRoutes,
	forked,
} from "./commit-route-testkit.ts";
import {
	buildTempRepo,
	registerTempCleanup,
} from "./precommit-gate-harness.js";

const temps = registerTempCleanup(afterEach);

describeHookRoutes([
	[
		"an ordinary commit",
		(r) => {
			r.act();
			r.commit("a", "x");
		},
		buildCommitHookLines("commit"),
	],
	[
		"`git commit --no-verify`",
		(r) => {
			fs.writeFileSync(path.join(r.root, "a"), "x\n");
			r.git("add", "a");
			r.act();
			r.git("commit", "-q", "--no-verify", "-m", "a");
		},
		["prepare-commit-msg commit", "post-commit commit"],
	],
	[
		"a clean `git merge`, before and after MERGE_HEAD exists",
		(r) => {
			forked(r, ["s"]);
			r.act();
			r.git("merge", "-q", "--no-edit", "side");
		},
		[
			"pre-merge-commit merge",
			"pre-merge-commit>pre-commit merge",
			"prepare-commit-msg merge",
			"commit-msg merge",
		],
	],
	[
		"`git pull`'s merge, whose reflog action is not `merge`",
		(r) => {
			forked(r, ["s"]);
			r.act();
			r.git("pull", "-q", "--no-rebase", "--no-edit", ".", "side");
		},
		[
			"pre-merge-commit merge",
			"pre-merge-commit>pre-commit merge",
			"prepare-commit-msg merge",
			"commit-msg merge",
		],
	],
	[
		"`git merge --no-verify`",
		(r) => {
			forked(r, ["s"]);
			r.act();
			r.git("merge", "-q", "--no-verify", "--no-edit", "side");
		},
		["prepare-commit-msg merge"],
	],
	[
		"the `git commit` resolving a conflicted merge",
		(r) => {
			forked(r, ["f"], "f");
			r.stops("merge", "-q", "--no-edit", "side");
			fs.writeFileSync(path.join(r.root, "f"), "resolved\n");
			r.git("add", "f");
			r.act();
			r.git("commit", "-q", "--no-edit");
		},
		[...buildCommitHookLines("merge").slice(0, 3), "post-commit commit"],
	],
]);

function gitDir(markers: string[]): string {
	const { root } = buildTempRepo("commit-route-dir-", temps);
	const dir = path.join(root, ".git");
	for (const m of markers) {
		const abs = path.join(dir, m);
		if (m.endsWith("/")) fs.mkdirSync(abs, { recursive: true });
		else {
			fs.mkdirSync(path.dirname(abs), { recursive: true });
			fs.writeFileSync(abs, "x\n");
		}
	}
	return dir;
}

function laid(markers: string[]): string {
	const { root } = buildTempRepo("commit-route-js-", temps);
	const git = (...a: string[]) =>
		execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();
	fs.writeFileSync(path.join(root, "f"), "1\n");
	git("add", "f");
	git("commit", "-qm", "one");
	fs.writeFileSync(path.join(root, "f"), "2\n");
	git("commit", "-qam", "two");
	const dir = git("rev-parse", "--absolute-git-dir");
	for (const m of markers) {
		if (m.startsWith("reflog=")) {
			fs.appendFileSync(
				path.join(dir, "logs", "HEAD"),
				`a b t <t> 0 +0000\t${m.slice("reflog=".length)}: x\n`,
			);
			continue;
		}
		const [rel, rev] = m.split("=");
		const file = path.join(dir, rel);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		let body = "x";
		if (rev === "other") body = "0".repeat(40);
		else if (rev !== undefined) body = git("rev-parse", rev);
		fs.writeFileSync(file, `${body}\n`);
	}
	return dir;
}

describe("commitRoute on a git directory laid by hand", () => {
	const route = (hook: string, markers: string[], GitReflogAction = "") =>
		commitRoute(hook, gitDir(markers), {
			env: { GIT_REFLOG_ACTION: GitReflogAction },
		});

	it.each([
		[
			"rebase-merge before CHERRY_PICK_HEAD",
			["rebase-merge/", "CHERRY_PICK_HEAD"],
			"rebase",
		],
		[
			"`rebasing` as the apply backend",
			["rebase-apply/rebasing"],
			"rebase-apply",
		],
		["`applying` as `git am`", ["rebase-apply/applying"], "am"],
		[
			"CHERRY_PICK_HEAD before sequencer",
			["CHERRY_PICK_HEAD", "sequencer/"],
			"cherry-pick",
		],
		[
			"REVERT_HEAD before sequencer",
			["REVERT_HEAD", "sequencer/"],
			"revert-continue",
		],
		[
			"MERGE_HEAD before a leftover sequencer",
			["sequencer/", "MERGE_HEAD"],
			"merge",
		],
		[
			"a sequencer with no abort-safety as a leftover",
			["sequencer/"],
			"commit",
		],
		[
			"a sequencer whose abort-safety git cannot match as a leftover",
			["sequencer/abort-safety"],
			"commit",
		],
		["MERGE_HEAD before BISECT_LOG", ["MERGE_HEAD", "BISECT_LOG"], "merge"],
		[
			"AUTO_MERGE and MERGE_MSG as a commit",
			["AUTO_MERGE", "MERGE_MSG"],
			"commit",
		],
	])("reads %s", (_name, markers, expected) => {
		expect(route("prepare-commit-msg", markers)).toBe(expected);
	});

	it("names `git am --abort` for prepare-commit-msg's `rebase-apply/applying`", () => {
		expect(
			routeAbort(route("prepare-commit-msg", ["rebase-apply/applying"])),
		).toBe("git am --abort");
	});

	it("reads GIT_REFLOG_ACTION as a merge at pre-commit alone", () => {
		for (const action of ["merge side", "pull . side"])
			expect(route("pre-commit", [], action)).toBe("merge");
		expect(route("prepare-commit-msg", [], "merge side")).toBe("commit");
		expect(route("pre-commit", [], "rebase (reword)")).toBe("commit");
	});

	it("reads pre-merge-commit as a merge whatever $GIT_DIR holds", () => {
		expect(route("pre-merge-commit", ["CHERRY_PICK_HEAD"])).toBe("merge");
	});

	it("reads an empty git dir, a git that would not answer, as no marker", () => {
		expect(commitRoute("commit-msg", "", { env: {} })).toBe("commit");
		expect(commitRoute("pre-commit", "", { env: {} })).toBe("commit");
		expect(commitRoute("pre-applypatch", "", { env: {} })).toBe("am");
	});

	it("throws naming a hook it has no row for, so a caller refuses", () => {
		expect(() => commitRoute("pre-push", gitDir([]))).toThrow(
			"no marker table for the hook 'pre-push'",
		);
	});

	it.each([
		["prepare-commit-msg", ["sequencer/abort-safety=HEAD"], "revert-sequence"],
		["prepare-commit-msg", ["sequencer/abort-safety=other"], "commit"],
		[
			"prepare-commit-msg",
			["CHERRY_PICK_HEAD", "sequencer/abort-safety=HEAD"],
			"cherry-pick",
		],
		[
			"prepare-commit-msg",
			["MERGE_HEAD", "sequencer/abort-safety=HEAD"],
			"merge",
		],
		[
			"post-commit",
			["sequencer/abort-safety=HEAD^", "reflog=revert"],
			"revert-sequence",
		],
		[
			"post-commit",
			["sequencer/abort-safety=HEAD^", "reflog=cherry-pick"],
			"revert-sequence",
		],
		[
			"post-commit",
			["sequencer/abort-safety=HEAD^", "reflog=commit"],
			"commit",
		],
		["post-commit", ["sequencer/abort-safety=HEAD"], "commit"],
	])("reads %s over %j as %s", (hook, markers, expected) => {
		expect(commitRoute(hook, laid(markers), { env: {} })).toBe(expected);
	});
});

describe("isReplayRoute", () => {
	it.each([
		["rebase", true],
		["rebase-apply", true],
		["am", true],
		["cherry-pick", true],
		["revert-sequence", false],
		["revert-continue", false],
		["merge", false],
		["bisect", false],
		["commit", false],
	])("answers %s with %s", (route, replays) => {
		expect(isReplayRoute(route)).toBe(replays);
		expect(inRouteSet("replay", route)).toBe(replays);
	});
});

describe("routeAbort, routeName and the post-commit stand-down set", () => {
	it.each([
		["rebase", "git rebase --abort", "git rebase", true],
		["rebase-apply", "git rebase --abort", "git rebase --apply", true],
		["am", "git am --abort", "git am", true],
		["cherry-pick", "git cherry-pick --abort", "git cherry-pick", true],
		["revert-sequence", "git revert --abort", "git revert", true],
		["revert-continue", "git revert --abort", "git revert", true],
		["merge", "git merge --abort", "git merge", false],
		["bisect", "", "commit", true],
		["commit", "", "commit", false],
	])(
		"%s clears with `%s`, reads as `%s`, and stands post-commit down: %s",
		(route, abort, name, standsDown) => {
			expect(routeAbort(route)).toBe(abort);
			expect(routeName(route)).toBe(name);
			expect(inRouteSet("post-commit-stand-down", route)).toBe(standsDown);
		},
	);

	it("reads a name that is no route set as the one route it spells", () => {
		expect(inRouteSet("merge", "merge")).toBe(true);
		expect(inRouteSet("merge", "commit")).toBe(false);
		expect(inRouteSet("replay", "cherry-pick")).toBe(true);
		expect(inRouteSet("replay", "merge")).toBe(false);
	});
});

describe("scanRefusal", () => {
	it.each([
		["pre-applypatch", "am", "git am", "git am --abort"],
		[
			"pre-applypatch",
			"rebase-apply",
			"git rebase --apply",
			"git rebase --abort",
		],
		[
			"prepare-commit-msg",
			"cherry-pick",
			"git cherry-pick",
			"git cherry-pick --abort",
		],
		["prepare-commit-msg", "rebase", "git rebase", "git rebase --abort"],
	])(
		"refuses for %s on a %s, naming %s and `%s`",
		(hook, route, name, abort) => {
			expect(scanRefusal(hook, route)).toBe(
				`${hook}: the secrets scan did not pass on this ${name} (mantahostels#1706).\n` +
					"  Its own output is above — a finding, or gitleaks itself is missing.\n" +
					`  The ${name} is left IN PROGRESS. Clear it with:  ${abort}\n`,
			);
		},
	);
});
