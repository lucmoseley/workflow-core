// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildHostPorts } from "./commit-form-host.js";
import {
	CLOSES,
	git,
	handed,
	handedText,
	judge,
	logged,
	readDenyReason,
	shared,
	verdict,
	worktree,
	writes,
} from "./commit-form-testkit.ts";
import { mkDirOutsideRepo, mkScratchDir } from "./git-fixture.ts";
import { MODULES } from "./workflow-core-config.js";

const MODULES_ON = { WFC_MODULES: "roadmap,governance" };

describe("the §Gotchas rules are scoped by what the commit names (mantahostels#1805)", () => {
	const idsIn = (command: string, env: Record<string, string> = MODULES_ON) =>
		handed(judge(command, shared, "test", env)).sort();

	const withPaths = (...paths: string[]) => {
		for (const rel of paths) {
			fs.mkdirSync(path.dirname(path.join(shared, rel)), { recursive: true });
			fs.writeFileSync(path.join(shared, rel), "x\n");
		}
		git(shared, "add", ...paths);
		git(shared, "commit", "-qm", "fixture");
	};

	it.each([
		[
			"a mapped-scope path is handed the doc-map rule",
			["docs/x.md"],
			"doc-map-precommit",
			true,
		],
		[
			"a root GLOSSARY.md is handed the doc-map rule",
			["GLOSSARY.md"],
			"doc-map-precommit",
			true,
		],
		[
			"a commit touching no docs/ path is not",
			["app/x.ts"],
			"doc-map-precommit",
			false,
		],
		[
			"either roadmap file alone is handed the digest rule",
			["docs/roadmap-digest.md"],
			"digest-version-drift",
			true,
		],
		[
			"a docs/ commit naming neither roadmap file is not",
			["docs/x.md"],
			"digest-version-drift",
			false,
		],
		[
			"a guard is handed the registry rule",
			["scripts/x.sh"],
			"guard-registry-gate",
			true,
		],
		[
			"a commit reaching no region and no guard is not",
			["app/x.ts"],
			"guard-registry-gate",
			false,
		],
		[
			"a file Biome parses is handed the staged-gate rule",
			["app/x.ts"],
			"biome-staged-gate",
			true,
		],
		[
			"a commit of nothing Biome reads is not",
			["docs/x.md"],
			"biome-staged-gate",
			false,
		],
		[
			"a docs/ commit is handed the superseded rule",
			["docs/x.md"],
			"superseded-values-gate",
			true,
		],
		[
			"a commit outside docs/ is not",
			["app/x.ts"],
			"superseded-values-gate",
			false,
		],
		[
			"a docs/ commit is handed the machinery rule",
			["docs/x.md"],
			"machinery-superseded",
			true,
		],
		[
			"a commit outside docs/ is not handed the machinery rule",
			["app/x.ts"],
			"machinery-superseded",
			false,
		],
	])("%s", (_name, paths, id, expected) => {
		const got = idsIn(`git commit -m "x" -- ${(paths as string[]).join(" ")}`);
		expect(got.includes(id as string)).toBe(expected);
		expect(got).toContain("commit-pathspec");
	});

	it.each([
		'flock /l -c "true\ngit commit -m x -- docs/x.md"',
		'flock /l -c "true; git commit -m x -- docs/x.md"',
	])("%s is handed the path-gated rule its bare form is (#4978)", (command) => {
		expect(idsIn(command)).toEqual(idsIn('git commit -m "x" -- docs/x.md'));
		expect(idsIn(command)).toContain("doc-map-precommit");
	});

	it.each([
		["digest-version-drift", "roadmap", "docs/roadmap-digest.md"],
		["doc-map-precommit", "governance", "docs/x.md"],
		["superseded-values-gate", "governance", "docs/x.md"],
	])("%s is handed only where %s is on", (id, module, file) => {
		const cmd = `git commit -m "x" -- ${file}`;
		expect(idsIn(cmd, { WFC_MODULES: module })).toContain(id);
		const others = MODULES.filter((m) => m !== module).join(",");
		expect(idsIn(cmd, { WFC_MODULES: others })).not.toContain(id);
	});

	it.each([
		[
			"docs/x.md",
			"doc-map-precommit",
			"#390",
			"the ticket that put it in pre-commit",
		],
		[
			"docs/x.md",
			"doc-map-precommit",
			"SKIPs, PRINTING NOTHING",
			"the mid-merge trap",
		],
		[
			"docs/roadmap-digest.md",
			"digest-version-drift",
			"COMMIT `docs/reference-roadmap.html` AND",
			"the headline imperative",
		],
		[
			"docs/roadmap-digest.md",
			"digest-version-drift",
			"check-digest-version.js",
			"the checker that fails",
		],
		[
			"docs/roadmap-digest.md",
			"digest-version-drift",
			"#910",
			"land's range run",
		],
		[
			"scripts/x.sh",
			"guard-registry-gate",
			"THIS COMMIT REACHES THE GUARD REGISTRY",
			"the headline imperative",
		],
		[
			"scripts/x.sh",
			"guard-registry-gate",
			"--review",
			"the command that clears the WARN",
		],
		[
			"scripts/x.sh",
			"guard-registry-gate",
			"carries one that lies",
			"what it FAILs on",
		],
		[
			"app/x.ts",
			"biome-staged-gate",
			"ON THE PATHS YOUR TICKET",
			"the headline imperative",
		],
		["app/x.ts", "biome-staged-gate", "#179", "the ticket that measured it"],
		[
			"app/x.ts",
			"biome-staged-gate",
			"biome migrate --write",
			"the one route it misses",
		],
		[
			"docs/x.md",
			"machinery-superseded",
			"percent spelling AND the\ndecimal",
			"both spellings, which is the whole obligation",
		],
		[
			"docs/x.md",
			"superseded-values-gate",
			"A SUPERSEDED FIGURE LEFT LIVE",
			"the headline imperative",
		],
		[
			"docs/x.md",
			"superseded-values-gate",
			"still stated as current",
			"the operative middle limb",
		],
		[
			"docs/x.md",
			"superseded-values-gate",
			"#1474",
			"the pointer assertion that fires first",
		],
	])("%s keeps %s's %s — %s", (file, _id, clause) => {
		expect(
			handedText(
				judge(`git commit -m "x" -- ${file}`, shared, "test", MODULES_ON),
			),
		).toContain(clause);
	});

	it.each([
		["git add -N docs/x.md", "intent-to-add is not committing"],
		["git add docs/x.md", "nor is staging"],
	])("%s is handed the act and push rules alone — %s", (command) => {
		const got = idsIn(command);
		expect(got).toEqual([
			"commit-message",
			"commit-pathspec",
			"commit-show-diff",
			"push-cadence",
		]);
	});

	const commitPathsDocs = [
		"commit-show-diff",
		"commit-message",
		"doc-map-precommit",
		"guard-registry-gate",
		"superseded-values-gate",
		"machinery-superseded",
		"push-cadence",
	].sort();

	it("a commit-paths.js call naming a docs/ path is handed the gate rules a git commit of it is (#2147)", () => {
		expect(idsIn('node scripts/commit-paths.js -m "x" -- docs/x.md')).toEqual(
			commitPathsDocs,
		);
		expect(idsIn('git commit -m "x" -- docs/x.md')).toEqual(
			[...commitPathsDocs, "commit-pathspec"].sort(),
		);
	});

	it("a commit-paths.js call a heredoc-fed shell runs is handed the gate rules (#6689)", () => {
		expect(
			idsIn(
				'bash <<OUT\nnode scripts/commit-paths.js -m "x" -- docs/x.md\nOUT',
			),
		).toEqual(commitPathsDocs);
	});

	it("a commit-paths.js call naming no gated path is handed the act and push rules alone (#2147)", () => {
		expect(idsIn('node scripts/commit-paths.js -m "--" -- a.md')).toEqual([
			"commit-message",
			"commit-show-diff",
			"push-cadence",
		]);
	});

	it("records a commit-paths.js call run where no repo root resolves", () => {
		const opaque = mkDirOutsideRepo("not-a-repo-");
		try {
			expect(
				idsIn(
					`cd ${opaque} && node scripts/commit-paths.js -m "x" -- docs/x.md`,
				),
			).toEqual(["commit-message", "commit-show-diff", "push-cadence"]);
		} finally {
			fs.rmSync(opaque, { recursive: true, force: true });
		}
		expect(logged()).toMatch(
			/the repo root did not resolve in .* — the scoped §Gotchas rules were not selected/,
		);
	});

	it("records nothing for a commit-paths.js call in the shared tree", () => {
		idsIn('node scripts/commit-paths.js -m "x" -- docs/x.md');
		expect(logged()).toBe("");
	});

	it("records a commit-paths.js call whose directory it cannot resolve", () => {
		expect(
			idsIn('cd "$(pwd)" && node scripts/commit-paths.js -m "x" -- docs/x.md'),
		).toEqual(["commit-message", "commit-show-diff", "push-cadence"]);
		expect(logged()).toMatch(
			/a commit-paths\.js call's directory is unknown — the scoped §Gotchas rules were not selected/,
		);
	});

	it("records a --patch file it cannot read", () => {
		idsIn('node scripts/commit-paths.js -m "x" --patch absent.patch');
		expect(logged()).toMatch(
			/could not read the --patch file of a commit-paths\.js call in .* — the scoped §Gotchas rules did not see its files/,
		);
	});

	it("a commit-paths.js --patch call is scoped off the files its patch names (#2147)", () => {
		writes();
		withPaths("docs/p.md");
		fs.writeFileSync(path.join(shared, "docs/p.md"), "x\ny\n");
		const patch = path.join(shared, "own.patch");
		fs.writeFileSync(patch, git(shared, "diff", "HEAD", "--", "docs/p.md"));
		try {
			expect(
				idsIn('node scripts/commit-paths.js -m "x" --patch own.patch'),
			).toEqual(commitPathsDocs);
		} finally {
			fs.rmSync(patch);
			git(shared, "checkout", "--", "docs/p.md");
		}
	});

	it("hands every path-scoped id on the widest commit, the push rule last", () => {
		const command =
			'git commit -m "x" -- docs/roadmap-digest.md scripts/y.sh app/y.ts';
		expect(
			handed(judge(command, shared, "test", { WFC_MODULES: "roadmap" })),
		).toEqual([
			"commit-pathspec",
			"commit-show-diff",
			"commit-message",
			"digest-version-drift",
			"guard-registry-gate",
			"biome-staged-gate",
			"machinery-superseded",
			"push-cadence",
		]);
	});

	it.each([
		["closes #12", true, "the spelling the fragment names"],
		["Closes #12", true, "capitalised"],
		["CLOSES #12", true, "shouted"],
		["close #12", true, "the bare stem"],
		["closed #12", true, "the past tense"],
		["fixes #12", true, "the `fix` family, which the fragment does not spell"],
		["fix #12", true, "its stem"],
		["fixed #12", true, "its past tense"],
		["resolves #12", true, "the `resolve` family"],
		["resolve #12", true, "its stem"],
		["resolved #12", true, "its past tense"],
		["Closes: #12", true, "the trailer spelling, with a colon"],
		["Closes  #12", true, "spaced"],
		["refs #12", false, "the sanctioned form"],
		["see #12", false, "a bare citation"],
		["encloses #12", false, "a word merely ENDING in a keyword"],
		["closes the gap", false, "the keyword with no issue number after it"],
		["closes 12", false, "a number with no `#`"],
		["closes owner/repo#12", true, "the cross-repo reference"],
		[
			"closes https://github.com/owner/repo/issues/12",
			true,
			"the issue URL, which carries no `#` at all",
		],
		[
			"fixes#12",
			true,
			"glued, which GitHub does not honour (#2660) — a deliberate overmatch",
		],
		[
			"closes hostels#12",
			false,
			"a bare repo name with no owner, which GitHub does not honour either",
		],
		[
			"closes https://github.com/owner/repo/pull/12",
			false,
			"a pull-request URL, which is not the issue-closing form",
		],
	])(
		"a message reading %s is refused, quoting what matched: %s (%s)",
		(message, expected, _why) => {
			const command = `git commit -m "${message}" -- a.md`;
			if (!expected) {
				expect(verdict(command)).not.toBe("deny");
				return;
			}
			const reason = readDenyReason(command);
			expect(reason).toContain(CLOSES);
			expect(reason).toContain(`What matched: \`${message}\``);
		},
	);

	it("reads a keyword in the SECOND -m, git joining them into one message", () => {
		const reason = readDenyReason(
			'git commit -m "tidy the injector" -m "Closes #2592" -- a.md',
		);
		expect(reason).toContain("What matched: `Closes #2592`");
	});

	it("reads a keyword in the FIRST -m, a second one after it", () => {
		const reason = readDenyReason(
			'git commit -m "Closes #2592" -m "tidy the injector" -- a.md',
		);
		expect(reason).toContain("What matched: `Closes #2592`");
	});

	it("reads the rule under the root the entry resolved (#3142)", () => {
		const root = mkScratchDir("closes-root-");
		const declared = mkScratchDir("closes-elsewhere-");
		const own = path.join(root, "docs", "agents", "rules");
		fs.mkdirSync(own, { recursive: true });
		fs.writeFileSync(path.join(own, "commit-closes-keyword.txt"), "own rule");
		vi.stubEnv("CLAUDE_PROJECT_DIR", declared);
		vi.stubEnv("WFC_RULES_DIR", undefined);
		try {
			const ports = buildHostPorts({ root }) as {
				closingRefusal: (match: string) => string;
			};
			expect(ports.closingRefusal("Closes #1")).toContain("own rule");
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
			fs.rmSync(declared, { recursive: true, force: true });
		}
	});

	it("does not read a message passed by file, which is the rule's stated blind spot", () => {
		expect(verdict("git commit -F /tmp/msg.txt -- a.md")).not.toBe("deny");
	});

	it("is refused in a linked worktree and mid-merge alike", () => {
		writes();
		expect(verdict('git commit -m "Closes #12"', worktree)).toBe("deny");
		git(worktree, "checkout", "-q", "-b", "wt-closes");
		fs.writeFileSync(path.join(worktree, "a.md"), "other\n");
		git(worktree, "commit", "-qm", "other", "--", "a.md");
		git(worktree, "checkout", "-q", "side");
		fs.writeFileSync(path.join(worktree, "a.md"), "side\n");
		git(worktree, "commit", "-qm", "side", "--", "a.md");
		expect(() => git(worktree, "merge", "wt-closes")).toThrow();
		expect(verdict('git commit -m "Closes #12"', worktree)).toBe("deny");
	});

	it("states what to write instead, and that the amend is not the escape", () => {
		const reason = readDenyReason('git commit -m "Closes #12" -- a.md');
		expect(reason).toContain("Write `Refs #n` instead");
		expect(reason).toContain("`git commit --amend` is denied (#4384)");
	});
});
