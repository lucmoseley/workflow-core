// @vitest-environment node
// #7504

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildDropEvidence } from "./lib/drop-evidence.js";
import { writeFaultyGit } from "./lib/git-fault-fake.ts";
import { defineTemplate, type TemplateHandle } from "./lib/git-fixture.ts";
import {
	ANCHORS,
	buildOwnClaimsEnv,
	commitInto,
	dropOwnDigests,
	hooksWiring,
	perCaseRoots,
	readAnchors,
	region,
	reviewIn as reviewTwoDigest,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";
import { parseGateRefusal } from "./lib/lander-git.js";
import { runInProcess } from "./lib/run-in-process.js";

const { mint } = perCaseRoots("guard-registry-carry-");

const reviewIn = (...args: Parameters<typeof reviewTwoDigest>) => {
	const out = reviewTwoDigest(...args);
	dropOwnDigests(args[0]);
	return out;
};

const GUARD = "scripts/guard-pair.sh";
const REMEDY = Array.from({ length: 100 }, (_, i) => `remedy ${i}`);
const LIB_A = "scripts/lib/a.sh";
const LIB_B = "scripts/lib/b.sh";
const ADDED = "scripts/guard-solo.sh";
const lines = (...ls: string[]) => `${ls.join("\n")}\n`;
const LIB_A_BODY = ["a1() { :; }", "", "", "", "", "", "a2() { :; }"];

const buildEnv = (root: string) => ({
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
				reviewIn(r, [], {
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
			`node ${JSON.stringify(path.join(__dirname, "merge-registry-anchors.js"))} %O %A %B`,
		);
	},
	{ outsideRepo: true },
);

const repoFrom = (template: TemplateHandle) =>
	repoAt(template.instantiate(mint("repo-")));

const mergeRepo = () => repoFrom(base);

type Repo = ReturnType<typeof repoAt>;

const stateOf = (reach: (repo: Repo) => void, from: TemplateHandle = base) =>
	defineTemplate((dir) => reach(repoAt(from.instantiate(dir))));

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
		if (!stale) reviewIn(root, [GUARD], buildOwnClaimsEnv(root));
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

const sideAddsGuard = ({ root, git }: Repo, libA?: string) => {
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
	reviewIn(root, [GUARD, ADDED], buildOwnClaimsEnv(root));
	git("add", "-A");
	git("commit", "-qm", "side adds a guard");
	git("checkout", "-q", "main");
};

type Change = Repo["change"];

const FIRST_LINE_CHANGED = lines("a1() { exit 1; }", ...LIB_A_BODY.slice(1));
const LAST_LINE_CHANGED = lines(...LIB_A_BODY.slice(0, -1), "a2() { exit 1; }");

const changeMainFirstLine = (change: Change) =>
	change("main", { [LIB_A]: FIRST_LINE_CHANGED });

const changeSideSameLine = (change: Change) => {
	const [, ...rest] = LIB_A_BODY;
	change("side", { [LIB_A]: lines("a1() { exit 2; }", ...rest) });
};

const bothChangeLine = (change: Change) => {
	changeMainFirstLine(change);
	changeSideSameLine(change);
};

const firstLineChangedOnMain = stateOf(({ change }) =>
	changeMainFirstLine(change),
);

const hunksChanged = stateOf(({ change }) => {
	change("side", { [LIB_A]: LAST_LINE_CHANGED });
}, firstLineChangedOnMain);

const mainChangedA = stateOf(({ change }) =>
	change("main", { [LIB_A]: lines("a() { exit 1; }") }),
);

const hunksChangedBesideAConflict = stateOf(({ change }) => {
	change("main", {
		[LIB_A]: FIRST_LINE_CHANGED,
		"other.txt": lines("main"),
	});
	change("side", {
		[LIB_A]: LAST_LINE_CHANGED,
		"other.txt": lines("side"),
	});
});

const mergeBesideAConflict = (repo: Repo) => {
	const merged = repo.tryGit("merge", "--no-ff", "--no-commit", "side");
	expect(merged.status).not.toBe(0);
	expect(repo.git("diff", "--name-only", "--diff-filter=U").trim()).toBe(
		"other.txt",
	);
	fs.writeFileSync(path.join(repo.root, "other.txt"), lines("both"));
	repo.git("add", "other.txt");
};

const resolveByHand = ({ root, git, tryGit }: Repo) => {
	const [, ...rest] = LIB_A_BODY;
	const merged = tryGit("merge", "--no-ff", "--no-commit", "side");
	expect(merged.status).not.toBe(0);
	expect(git("diff", "--name-only", "--diff-filter=U").trim()).toBe(LIB_A);
	fs.writeFileSync(path.join(root, LIB_A), lines("a1() { exit 3; }", ...rest));
	git("add", LIB_A);
};

const MERGE_TREE_OF_HEAD = [
	"merge-tree",
	"--write-tree",
	"--no-messages",
	"--name-only",
	"-z",
	"HEAD",
];

describe("a merge carries a row whose sides changed different files of its closure (#4514), or one file git merged cleanly (#6784)", () => {
	const eachSideChanged = stateOf(
		({ change }) => change("side", { [LIB_B]: lines("b() { exit 1; }") }),
		mainChangedA,
	);
	const sideChangedOnStaleMain = stateOf(({ change }) => {
		change("main", { [LIB_B]: lines("b() { exit 1; }") }, { stale: true });
		change("side", { [LIB_A]: lines("a() { exit 1; }") });
	});

	it("commits the merge with the row fresh, no --review run, where each side changed a different library", () => {
		const { root, git, tryGit, hooks, fresh } = repoFrom(eachSideChanged);
		const before = readAnchors(root)[GUARD];
		hooks();

		git("merge", "--no-ff", "--no-commit", "side");
		const r = tryGit("commit", "--no-edit");

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain(`carried ${GUARD} across the merge`);
		expect(git("log", "-1", "--format=%P").trim().split(" ")).toHaveLength(2);
		const committed = JSON.parse(git("show", `HEAD:${ANCHORS}`));
		expect(committed[GUARD]).not.toBe(before);
		expect(git("status", "--porcelain")).toBe("");
		expect(fresh()).toBe(true);
	});

	it("refuses a plain `git merge` at pre-merge-commit, whose tree is already written, and `git commit --no-edit` finishes it carried", () => {
		const { git, tryGit, hooks, fresh } = repoFrom(eachSideChanged);
		hooks();

		const merged = tryGit("merge", "--no-ff", "--no-edit", "side");
		expect(merged.status).not.toBe(0);
		expect(merged.stderr).toContain(`carries ${GUARD} across the merge`);
		expect(merged.stderr).toContain("git commit --no-edit");

		const r = tryGit("commit", "--no-edit");
		expect(r.status, r.stderr).toBe(0);
		expect(git("log", "-1", "--format=%P").trim().split(" ")).toHaveLength(2);
		expect(fresh()).toBe(true);
	});

	it("stages nothing under a hook whose index git has already read, as prepare-commit-msg's under --no-verify, and still refuses", () => {
		const { root, git } = repoFrom(eachSideChanged);
		git("merge", "--no-ff", "--no-commit", "side");
		const staged = git("show", `:${ANCHORS}`);

		const r = run(root, ["--against", "HEAD"], {
			env: { ...buildEnv(root), WFC_INDEX_FROZEN: "1" },
		});

		expect(r.code).toBe(1);
		expect(r.report).toContain(`carries ${GUARD} across the merge`);
		expect(r.report).toContain("git commit --no-edit");
		expect(git("show", `:${ANCHORS}`)).toBe(staged);
	});

	it("archives only the index on a second gate over an unchanged HEAD and merged-in head, every other side read from the baseline cache", () => {
		const { root, git, isolateCache } = repoFrom(eachSideChanged);
		isolateCache();
		git("merge", "--no-ff", "--no-commit", "side");
		const gate = (trace: string) =>
			run(root, ["--against", "HEAD"], {
				env: { ...buildEnv(root), WFC_INDEX_FROZEN: "1", GIT_TRACE: trace },
			});
		const archives = (trace: string) =>
			fs
				.readFileSync(trace, "utf8")
				.split("\n")
				.filter((l) => l.includes("git archive")).length;
		const [cold, warm] = ["cold", "warm"].map((n) =>
			path.join(root, ".git", `trace-${n}`),
		);

		const first = gate(cold);
		const second = gate(warm);

		expect(first.code).toBe(1);
		expect(second.code).toBe(1);
		expect(second.json).toEqual(first.json);
		expect(archives(cold)).toBe(3);
		expect(archives(warm)).toBe(1);
	});

	it("commits the merge with the row fresh, no --review run, where both sides changed different hunks of one library and git merged it cleanly (#6784)", () => {
		const { root, git, tryGit, hooks, fresh } = repoFrom(hunksChanged);
		const before = readAnchors(root)[GUARD];
		hooks();

		git("merge", "--no-ff", "--no-commit", "side");
		const r = tryGit("commit", "--no-edit");

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain(
			`carried ${GUARD} across the merge, anchored ${readAnchors(root)[GUARD]}: git merged ${LIB_A}, which both sides changed, cleanly`,
		);
		expect(JSON.parse(git("show", `HEAD:${ANCHORS}`))[GUARD]).not.toBe(before);
		expect(git("status", "--porcelain")).toBe("");
		expect(fresh()).toBe(true);
	});

	it("carries the row where git merged its library cleanly, though a file outside its closure conflicted and was resolved by hand (#6784)", () => {
		const repo = repoFrom(hunksChangedBesideAConflict);
		repo.hooks();

		mergeBesideAConflict(repo);
		const r = repo.tryGit("commit", "--no-edit");

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain(`carried ${GUARD} across the merge`);
		expect(repo.fresh()).toBe(true);
	});

	it("refuses a merge where both sides changed one library and git conflicted on it, resolved by hand, naming the row and the file, in lines the queue lander's fix ticket keeps (#4800)", () => {
		const repo = repoFrom(firstLineChangedOnMain);
		const { root, git, tryGit, change, hooks } = repo;
		changeSideSameLine(change);
		const before = readAnchors(root)[GUARD];
		hooks();

		resolveByHand(repo);
		const r = tryGit("commit", "--no-edit");

		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(
			`not carried ${GUARD} — both sides changed ${LIB_A}`,
		);
		expect(r.stderr).toContain(`STALE-PROSE  ${GUARD}`);
		expect(JSON.parse(git("show", `:${ANCHORS}`))[GUARD]).toBe(before);
		const kept = parseGateRefusal([r.stderr, ...REMEDY].join("\n"));
		expect(kept).not.toMatch(/^remedy 0$/m);
		expect(kept).toContain(
			`not carried ${GUARD} — both sides changed ${LIB_A}`,
		);
		expect(kept).toMatch(/\nThe fault\(s\) below are NOT in .+:\n {2}\S.+\n/);
		expect(kept).toMatch(/\nFAIL: /);
		expect(
			buildDropEvidence({
				sha: "a".repeat(40),
				onto: "f".repeat(40),
				cause: { kind: "refused", name: "side", reason: kept },
			}),
		).toContain(`land --review ${"f".repeat(40)} ${GUARD}`);
	});

	it("refuses a merge where git merged one library both sides changed cleanly, but the merge edited it further, naming the row and the file", () => {
		const { root, git, tryGit, hooks } = repoFrom(hunksChanged);
		hooks();

		git("merge", "--no-ff", "--no-commit", "side");
		fs.appendFileSync(path.join(root, LIB_A), "edited() { :; }\n");
		git("add", LIB_A);
		const r = tryGit("commit", "--no-edit");

		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(
			`not carried ${GUARD} — both sides changed ${LIB_A}`,
		);
	});

	it.each([
		[
			"does not parse",
			{ script: "echo garbled\nexit 0" },
			"git ls-files --stage printed an unparsed line: garbled",
		],
		[
			"cannot be listed",
			{ script: "echo broken >&2\nexit 128" },
			"git ls-files failed (broken)",
		],
	])(
		"refuses a merge whose index entry for a library both sides changed %s, naming the failure — the pair of 'commits the merge with the row fresh … git merged it cleanly (#6784)' (#7131)",
		(_, action, failure) => {
			const { root, git } = repoFrom(hunksChanged);
			git("merge", "--no-ff", "--no-commit", "side");
			const faulty = writeFaultyGit(
				{ words: ["ls-files", "-s", "-z", "--", LIB_A] },
				action,
				{ under: path.join(root, ".git") },
			);

			const r = run(root, ["--against", "HEAD"], {
				env: { ...buildEnv(root), WFC_GIT: faulty.git },
			});

			expect(r.code).toBe(1);
			expect(faulty.hits()).toBe(1);
			expect(r.report).toContain(
				`not carried ${GUARD} — the index entry of ${LIB_A} went unread: ${failure}`,
			);
		},
	);

	it("refuses a merge whose clean-merge read of a library both sides changed fails, naming the failure — the pair of 'commits the merge with the row fresh … git merged it cleanly (#6784)' (#7287)", () => {
		const { root, git } = repoFrom(hunksChanged);
		git("merge", "--no-ff", "--no-commit", "side");
		const faulty = writeFaultyGit(
			{ words: MERGE_TREE_OF_HEAD },
			{ script: "echo broken >&2\nexit 128" },
			{ under: path.join(root, ".git") },
		);

		const r = run(root, ["--against", "HEAD"], {
			env: { ...buildEnv(root), WFC_GIT: faulty.git },
		});

		expect(r.code).toBe(1);
		expect(faulty.hits()).toBe(1);
		expect(r.report).toContain(
			`not carried ${GUARD} — git's clean merge of ${LIB_A} went unread: git merge-tree failed (broken)`,
		);
	});

	it("refuses an octopus merge with no row carried, in a line the queue lander's fix ticket keeps", () => {
		const { git, tryGit, change, hooks } = mergeRepo();
		git("branch", "third");
		change("main", { [LIB_A]: lines("a() { exit 1; }") });
		change("side", { [LIB_B]: lines("b() { exit 1; }") }, { stale: true });
		change("third", { "third.txt": lines("third") }, { stale: true });
		hooks();

		git("merge", "--no-ff", "--no-commit", "side", "third");
		const r = tryGit("commit", "--no-edit");

		expect(r.status).not.toBe(0);
		const why =
			"no row carried across this merge: a merge of 2 heads carries none";
		expect(r.stderr).toContain(why);
		expect(parseGateRefusal([r.stderr, ...REMEDY].join("\n"))).toContain(why);
	});

	it("never carries a row whose library the merge commit itself changes, matching neither parent", () => {
		const { root, git, tryGit, hooks } = repoFrom(eachSideChanged);
		hooks();

		git("merge", "--no-ff", "--no-commit", "side");
		fs.writeFileSync(path.join(root, LIB_B), lines("b() { exit 3; }"));
		git("add", LIB_B);
		const r = tryGit("commit", "--no-edit");

		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(
			`not carried ${GUARD} — the merge itself changed ${LIB_B}`,
		);
	});

	it("never carries a row the merged-in side left stale", () => {
		const { root, git, tryGit, change, hooks } = repoFrom(mainChangedA);
		change("side", { [LIB_B]: lines("b() { exit 1; }") }, { stale: true });
		const before = readAnchors(root)[GUARD];
		hooks();

		git("merge", "--no-ff", "--no-commit", "side");
		const r = tryGit("commit", "--no-edit");

		expect(r.status).not.toBe(0);
		expect(r.stderr).toMatch(
			new RegExp(`not carried ${GUARD} — it is not fresh on [0-9a-f]{40}`),
		);
		expect(JSON.parse(git("show", `:${ANCHORS}`))[GUARD]).toBe(before);
	});

	it("passes a merge of main into a branch, carrying nothing, where main already holds the row stale (#4582)", () => {
		const { git, tryGit, hooks } = repoFrom(sideChangedOnStaleMain);
		hooks();
		git("checkout", "-q", "side");

		git("merge", "--no-ff", "--no-commit", "main");
		const merged = JSON.parse(git("show", `:${ANCHORS}`))[GUARD];
		const r = tryGit("commit", "--no-edit");

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toMatch(/already in HEAD or [0-9a-f]{40}/);
		expect(r.stderr).not.toContain(`carried ${GUARD}`);
		expect(JSON.parse(git("show", `HEAD:${ANCHORS}`))[GUARD]).toBe(merged);
	});

	it("passes a plain `git merge` of main at pre-merge-commit where main already holds the row stale (#4582)", () => {
		const { git, tryGit, hooks } = repoFrom(sideChangedOnStaleMain);
		hooks();
		git("checkout", "-q", "side");

		const r = tryGit("merge", "--no-ff", "--no-edit", "main");

		expect(r.status, r.stderr).toBe(0);
		expect(git("log", "-1", "--format=%P").trim().split(" ")).toHaveLength(2);
	});

	it("never carries a row HEAD left stale", () => {
		const { root, git, change } = mergeRepo();
		change("main", { [LIB_A]: lines("a() { exit 1; }") }, { stale: true });
		change("side", { [LIB_B]: lines("b() { exit 1; }") });
		const theirs = JSON.parse(git("show", `side:${ANCHORS}`))[GUARD];

		git("merge", "--no-ff", "--no-commit", "side");
		const r = run(root, ["--against", "HEAD"], { env: buildEnv(root) });

		expect(r.code).toBe(0);
		expect(r.json).toHaveProperty("carried", []);
		expect(r.report).not.toContain(`carried ${GUARD}`);
		expect(JSON.parse(git("show", `:${ANCHORS}`))[GUARD]).toBe(theirs);
	});

	it("carries a row HEAD holds none of, a guard the merged-in side added, where only HEAD changed its library (#4801)", () => {
		const repo = repoFrom(firstLineChangedOnMain);
		const { root, git } = repo;
		sideAddsGuard(repo);

		git("merge", "--no-ff", "--no-commit", "side");
		const r = run(root, ["--against", "HEAD"], { env: buildEnv(root) });

		expect(r.code, r.report).toBe(0);
		expect(r.json).toHaveProperty("carried", [ADDED]);
		expect(run(root).json.warnings.map((w) => w.guard)).not.toContain(ADDED);
	});

	it("never carries a row the merged-in side added where both sides changed its library and the merge resolved it by hand, naming the file (#4801)", () => {
		const repo = repoFrom(firstLineChangedOnMain);
		const { root } = repo;
		const [, ...rest] = LIB_A_BODY;
		sideAddsGuard(repo, lines("a1() { exit 2; }", ...rest));

		resolveByHand(repo);
		const r = run(root, ["--against", "HEAD"], { env: buildEnv(root) });

		expect(r.code).toBe(1);
		expect(r.report).toContain(
			`not carried ${ADDED} — both sides changed ${LIB_A}`,
		);
		expect(r.json).toHaveProperty("carried", []);
	});
});

describe("a criss-cross merge with two merge bases is judged against ort's virtual base (#7274)", () => {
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
	const crissCrossed = stateOf(crissCross);

	it("carries the row where each side changed a different library since the virtual base, though both heads hold a change to one of them past the bases", () => {
		const repo = repoFrom(crissCrossed);
		repo.change("main", { [LIB_A]: lines("a() { exit 1; }") });
		repo.change("side", { [LIB_B]: lines("b() { exit 2; }") });
		repo.hooks();

		repo.git("merge", "--no-ff", "--no-commit", "side");
		const r = repo.tryGit("commit", "--no-edit");

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain(`carried ${GUARD} across the merge`);
		expect(r.stderr).not.toContain("merge bases");
		expect(repo.git("status", "--porcelain")).toBe("");
		expect(repo.fresh()).toBe(true);
	});

	it("still refuses where both sides changed one library and the merge resolved it by hand", () => {
		const repo = repoFrom(crissCrossed);
		bothChangeLine(repo.change);
		repo.hooks();

		resolveByHand(repo);
		const r = repo.tryGit("commit", "--no-edit");

		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(
			`not carried ${GUARD} — both sides changed ${LIB_A}`,
		);
	});

	it("refuses where HEAD reverted a library to one merge base's copy and the side changed it again, both changes only against the virtual base", () => {
		const repo = repoFrom(crissCrossed);
		repo.change("main", { [LIB_B]: lines("b() { :; }") });
		repo.change("side", { [LIB_B]: lines("b() { exit 2; }") });
		repo.hooks();

		const merged = repo.tryGit("merge", "--no-ff", "--no-commit", "side");
		expect(merged.status).not.toBe(0);
		repo.git("checkout", "--theirs", "--", LIB_B);
		repo.git("add", LIB_B);
		const r = repo.tryGit("commit", "--no-edit");

		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(
			`not carried ${GUARD} — both sides changed ${LIB_B}`,
		);
	});
});

describe("a merge drops an orphaned row the merged-in side deleted and HEAD re-anchored (#6684)", () => {
	const sideDeletesGuard = ({ root, git }: Repo) => {
		git("checkout", "-q", "side");
		fs.rmSync(path.join(root, GUARD));
		fs.writeFileSync(path.join(root, "CLAUDE.md"), region());
		fs.writeFileSync(path.join(root, SELF_PLUGIN_HOOKS), hooksWiring());
		reviewIn(root, [GUARD], buildOwnClaimsEnv(root));
		git("add", "-A");
		git("commit", "-qm", "side deletes the guard");
		git("checkout", "-q", "main");
	};
	const sideDeletedMainChanged = stateOf(sideDeletesGuard, mainChangedA);

	it("commits the merge with the row gone, where the anchors driver kept HEAD's re-anchor", () => {
		const { root, git, tryGit, hooks } = repoFrom(sideDeletedMainChanged);
		hooks();

		git("merge", "--no-ff", "--no-commit", "side");
		expect(readAnchors(root)).toHaveProperty([GUARD]);
		const r = tryGit("commit", "--no-edit");

		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain(`dropped ${GUARD}'s row in the merge`);
		expect(JSON.parse(git("show", `HEAD:${ANCHORS}`))).not.toHaveProperty([
			GUARD,
		]);
		expect(git("status", "--porcelain")).toBe("");
	});

	it("refuses a plain `git merge` at pre-merge-commit, and `git commit --no-edit` finishes it with the row dropped", () => {
		const { git, tryGit, hooks } = repoFrom(sideDeletedMainChanged);
		hooks();

		const merged = tryGit("merge", "--no-ff", "--no-edit", "side");
		expect(merged.status).not.toBe(0);
		expect(merged.stderr).toContain(`drops ${GUARD}'s row in the merge`);
		expect(merged.stderr).toContain("git commit --no-edit");

		const r = tryGit("commit", "--no-edit");
		expect(r.status, r.stderr).toBe(0);
		expect(JSON.parse(git("show", `HEAD:${ANCHORS}`))).not.toHaveProperty([
			GUARD,
		]);
	});

	it("keeps refusing an orphaned row both parents hold, its pair", () => {
		const { root, git } = repoFrom(mainChangedA);
		git("checkout", "-q", "side");
		fs.rmSync(path.join(root, GUARD));
		fs.writeFileSync(path.join(root, "CLAUDE.md"), region());
		fs.writeFileSync(path.join(root, SELF_PLUGIN_HOOKS), hooksWiring());
		git("add", "-A");
		git("commit", "-qm", "side deletes the guard, keeping its row");
		git("checkout", "-q", "main");

		git("merge", "--no-ff", "--no-commit", "side");
		const r = run(root, ["--against", "HEAD"], { env: buildEnv(root) });

		expect(r.code).toBe(1);
		expect(r.json).toHaveProperty("dropped", []);
		expect(r.report).toContain(`ORPHAN-ANCHOR  ${GUARD}`);
	});

	it("never drops the row of a guard one side added, which the merge base holds none of", () => {
		const repo = mergeRepo();
		const { root, git } = repo;
		sideAddsGuard(repo);

		git("merge", "--no-ff", "--no-commit", "side");
		const claude = fs.readFileSync(path.join(root, "CLAUDE.md"), "utf8");
		fs.writeFileSync(
			path.join(root, "CLAUDE.md"),
			claude.slice(0, claude.lastIndexOf("## Conventions")),
		);
		git("add", "CLAUDE.md");
		const r = run(root, ["--against", "HEAD"], { env: buildEnv(root) });

		expect(r.code).toBe(1);
		expect(r.json).toHaveProperty("dropped", []);
		expect(r.report).toContain(`ORPHAN-ANCHOR  ${ADDED}`);
	});
});

describe("a named --review inside a merge of two changes to one library (#6504)", () => {
	const bothChanged = () => {
		const repo = repoFrom(hunksChanged);
		repo.git("merge", "--no-ff", "--no-commit", "side");
		return repo;
	};
	const review = (root: string) =>
		runInProcess(
			path.join(root, "scripts", "check-guard-registry.js"),
			["--review", GUARD],
			{ cwd: root, env: buildEnv(root) },
		);

	it("anchors the row with no claim, the library staged as git's clean merge wrote it", () => {
		const { root, git, tryGit, hooks, fresh } = bothChanged();
		hooks();

		const r = review(root);
		git("add", ANCHORS);
		const committed = tryGit("commit", "--no-edit");

		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain("1 path(s) re-anchored");
		expect(committed.status, committed.stderr).toBe(0);
		expect(fresh()).toBe(true);
	});

	it("anchors the row with no claim where a file outside its closure conflicted, the library staged as git merged it cleanly", () => {
		const repo = repoFrom(hunksChangedBesideAConflict);
		mergeBesideAConflict(repo);

		const r = review(repo.root);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain("1 path(s) re-anchored");
	});

	it("still refuses a library edited past the merge's bytes, which no committed tree holds", () => {
		const { root } = bothChanged();
		fs.appendFileSync(path.join(root, LIB_A), "edited() { :; }\n");
		execFileSync("git", ["add", LIB_A], { cwd: root });

		const r = review(root);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain(`not anchored ${GUARD} — ${LIB_A} is dirty`);
		expect(r.stdout).toContain("0 path(s) re-anchored");
		expect(r.stdout).toContain(`claim ${LIB_A} if yours`);
	});

	it("anchors nothing where git's clean merge of the library goes unread, naming the failure — the pair of 'anchors the row with no claim, the library staged as git's clean merge wrote it' (#7287)", () => {
		const { root } = bothChanged();
		const faulty = writeFaultyGit(
			{ words: MERGE_TREE_OF_HEAD },
			{ script: "echo broken >&2\nexit 128" },
			{ under: path.join(root, ".git") },
		);

		const r = runInProcess(
			path.join(root, "scripts", "check-guard-registry.js"),
			["--review", GUARD],
			{ cwd: root, env: { ...buildEnv(root), WFC_GIT: faulty.git } },
		);

		expect(r.status).toBe(1);
		expect(faulty.hits()).toBe(1);
		expect(r.stdout).toContain(
			"not anchored — git would not say which digest inputs are dirty (git merge-tree failed (broken))",
		);
	});
});
