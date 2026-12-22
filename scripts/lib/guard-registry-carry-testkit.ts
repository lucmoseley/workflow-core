// #7504

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect } from "vitest";
import { defineTemplate, type TemplateHandle } from "./git-fixture.ts";
import {
	ANCHORS,
	buildOwnClaimsEnv,
	commitInto,
	dropOwnDigests,
	hooksWiring,
	perCaseRoots,
	region,
	reviewIn as reviewTwoDigest,
	run,
	SELF_PLUGIN_HOOKS,
} from "./guard-registry-testkit.ts";

const { mint } = perCaseRoots("guard-registry-carry-");

export const reviewDroppingOwnDigests = (
	...args: Parameters<typeof reviewTwoDigest>
) => {
	const out = reviewTwoDigest(...args);
	dropOwnDigests(args[0]);
	return out;
};

export const GUARD = "scripts/guard-pair.sh";
// guess: well past lander-git.js's REFUSAL_TAIL_LINES of 40, #4800
export const REMEDY = Array.from({ length: 100 }, (_, i) => `remedy ${i}`);
export const LIB_A = "scripts/lib/a.sh";
export const LIB_B = "scripts/lib/b.sh";
export const ADDED = "scripts/guard-solo.sh";
export const lines = (...ls: string[]) => `${ls.join("\n")}\n`;
export const LIB_A_BODY = ["a1() { :; }", "", "", "", "", "", "a2() { :; }"];

export const buildEnv = (root: string) => ({
	...process.env,
	CLAUDE_PROJECT_DIR: root,
	WFC_RULES_DIR: "",
	WFC_RULES_FALLBACK_DIR: "",
	CLAUDE_CODE_SESSION_ID: "self-session",
	WFC_ANCHOR_LOCKS: "[]",
});

let sharedCache = "";
beforeAll(() => {
	sharedCache = fs.mkdtempSync(path.join(os.tmpdir(), "carry-baseline-cache-"));
});
afterAll(() => fs.rmSync(sharedCache, { recursive: true, force: true }));

const base = defineTemplate(
	(root) => {
		commitInto(
			root,
			{
				claude: region(
					"- Pairs hold. **Enforced** (#4514): `scripts/guard-pair.sh` denies it.",
				),
				files: {
					[GUARD]: lines(
						"#!/bin/sh",
						'source "$(dirname "$0")/lib/a.sh"',
						'source "$(dirname "$0")/lib/b.sh"',
						"exit 2",
					),
					[LIB_A]: lines(...LIB_A_BODY),
					[LIB_B]: lines("b() { :; }"),
					[SELF_PLUGIN_HOOKS]: hooksWiring(GUARD),
				},
			},
			(r) =>
				reviewDroppingOwnDigests(r, [], {
					CLAUDE_CODE_SESSION_ID: "self-session",
					WFC_ANCHOR_LOCKS: "[]",
				}),
		);
		const { git } = repoAt(root);
		git("branch", "-M", "main");
		git("branch", "side");
		fs.writeFileSync(
			path.join(root, ".git", "info", "attributes"),
			`${ANCHORS} merge=registry-anchors\n`,
		);
		git(
			"config",
			"merge.registry-anchors.driver",
			`node ${JSON.stringify(path.join(__dirname, "..", "merge-registry-anchors.js"))} %O %A %B`,
		);
	},
	{ outsideRepo: true },
);

export const repoFrom = (template: TemplateHandle) =>
	repoAt(template.instantiate(mint("repo-")));

export const mergeRepo = () => repoFrom(base);

export type Repo = ReturnType<typeof repoAt>;

export const stateOf = (
	reach: (repo: Repo) => void,
	from: TemplateHandle = base,
) => defineTemplate((dir) => reach(repoAt(from.instantiate(dir))));

const baselineCacheOf = (root: string) =>
	path.join(root, ".git", "workflow-core", "baseline-cache");

function linkSharedCache(root: string) {
	const cache = baselineCacheOf(root);
	if (fs.existsSync(cache)) return;
	fs.mkdirSync(path.dirname(cache), { recursive: true });
	fs.symlinkSync(sharedCache, cache);
}

function repoAt(root: string) {
	linkSharedCache(root);
	const isolateCache = () => {
		const cache = baselineCacheOf(root);
		fs.rmSync(cache, { recursive: true, force: true });
		fs.mkdirSync(cache);
	};
	const git = (...args: string[]) =>
		execFileSync("git", args, {
			cwd: root,
			encoding: "utf8",
			env: buildEnv(root),
		});
	const tryGit = (...args: string[]) =>
		spawnSync("git", args, {
			cwd: root,
			encoding: "utf8",
			env: buildEnv(root),
		});
	const change = (
		branch: string,
		files: Record<string, string>,
		{ stale = false } = {},
	) => {
		git("checkout", "-q", branch);
		for (const [rel, body] of Object.entries(files))
			fs.writeFileSync(path.join(root, rel), body);
		if (!stale)
			reviewDroppingOwnDigests(root, [GUARD], buildOwnClaimsEnv(root));
		git("add", "-A");
		git("commit", "-qm", `${branch} change`);
		git("checkout", "-q", "main");
	};
	const hooks = () => {
		const dir = path.join(root, ".git", "hooks");
		const gate =
			"#!/bin/sh\nexec node scripts/check-guard-registry.js --against HEAD\n";
		for (const h of ["pre-commit", "pre-merge-commit"])
			fs.writeFileSync(path.join(dir, h), gate, { mode: 0o755 });
	};
	const fresh = () =>
		!run(root).json.warnings.some(
			(w) => w.guard === GUARD && w.kind === "STALE-PROSE",
		);
	return { root, git, tryGit, change, hooks, fresh, isolateCache };
}

export const sideAddsGuard = ({ root, git }: Repo, libA?: string) => {
	git("checkout", "-q", "side");
	fs.writeFileSync(
		path.join(root, ADDED),
		lines("#!/bin/sh", 'source "$(dirname "$0")/lib/a.sh"', "exit 2"),
	);
	if (libA !== undefined) fs.writeFileSync(path.join(root, LIB_A), libA);
	fs.appendFileSync(
		path.join(root, "CLAUDE.md"),
		region(
			"- Solos hold. **Enforced** (#4514): `scripts/guard-solo.sh` denies it.",
		),
	);
	fs.writeFileSync(
		path.join(root, SELF_PLUGIN_HOOKS),
		hooksWiring(GUARD, ADDED),
	);
	git("add", "-A");
	reviewDroppingOwnDigests(root, [GUARD, ADDED], buildOwnClaimsEnv(root));
	git("add", "-A");
	git("commit", "-qm", "side adds a guard");
	git("checkout", "-q", "main");
};

type Change = Repo["change"];

const FIRST_LINE_CHANGED = lines("a1() { exit 1; }", ...LIB_A_BODY.slice(1));
const LAST_LINE_CHANGED = lines(...LIB_A_BODY.slice(0, -1), "a2() { exit 1; }");

const changeMainFirstLine = (change: Change) =>
	change("main", { [LIB_A]: FIRST_LINE_CHANGED });

export const changeSideSameLine = (change: Change) => {
	const [, ...rest] = LIB_A_BODY;
	change("side", { [LIB_A]: lines("a1() { exit 2; }", ...rest) });
};

export const bothChangeLine = (change: Change) => {
	changeMainFirstLine(change);
	changeSideSameLine(change);
};

export const firstLineChangedOnMain = stateOf(({ change }) =>
	changeMainFirstLine(change),
);

export const hunksChanged = stateOf(({ change }) => {
	change("side", { [LIB_A]: LAST_LINE_CHANGED });
}, firstLineChangedOnMain);

export const mainChangedA = stateOf(({ change }) =>
	change("main", { [LIB_A]: lines("a() { exit 1; }") }),
);

export const hunksChangedBesideAConflict = stateOf(({ change }) => {
	change("main", {
		[LIB_A]: FIRST_LINE_CHANGED,
		"other.txt": lines("main"),
	});
	change("side", {
		[LIB_A]: LAST_LINE_CHANGED,
		"other.txt": lines("side"),
	});
});

export const mergeBesideAConflict = (repo: Repo) => {
	const merged = repo.tryGit("merge", "--no-ff", "--no-commit", "side");
	expect(merged.status).not.toBe(0);
	expect(repo.git("diff", "--name-only", "--diff-filter=U").trim()).toBe(
		"other.txt",
	);
	fs.writeFileSync(path.join(repo.root, "other.txt"), lines("both"));
	repo.git("add", "other.txt");
};

export const resolveByHand = ({ root, git, tryGit }: Repo) => {
	const [, ...rest] = LIB_A_BODY;
	const merged = tryGit("merge", "--no-ff", "--no-commit", "side");
	expect(merged.status).not.toBe(0);
	expect(git("diff", "--name-only", "--diff-filter=U").trim()).toBe(LIB_A);
	fs.writeFileSync(path.join(root, LIB_A), lines("a1() { exit 3; }", ...rest));
	git("add", LIB_A);
};

export const MERGE_TREE_OF_HEAD = [
	"merge-tree",
	"--write-tree",
	"--no-messages",
	"--name-only",
	"-z",
	"HEAD",
];

export const eachSideChanged = stateOf(
	({ change }) => change("side", { [LIB_B]: lines("b() { exit 1; }") }),
	mainChangedA,
);

export const sideChangedOnStaleMain = stateOf(({ change }) => {
	change("main", { [LIB_B]: lines("b() { exit 1; }") }, { stale: true });
	change("side", { [LIB_A]: lines("a() { exit 1; }") });
});

const crissCross = (repo: Repo) => {
	const { git, change } = repo;
	change("main", { [LIB_B]: lines("b() { exit 1; }") });
	const a1 = git("rev-parse", "main").trim();
	change("side", { "s.txt": lines("side") }, { stale: true });
	git("merge", "--no-ff", "-qm", "main takes side", "side");
	git("checkout", "-q", "side");
	git("merge", "--no-ff", "-qm", "side takes main", a1);
	git("checkout", "-q", "main");
	expect(
		git("merge-base", "--all", "main", "side").trim().split("\n"),
	).toHaveLength(2);
};
export const crissCrossed = stateOf(crissCross);
