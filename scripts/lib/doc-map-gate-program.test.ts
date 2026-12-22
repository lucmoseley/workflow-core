// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ignoreFailure } from "./caught.js";
import { coreFile } from "./core-path-testkit.ts";
import { REGISTER_HEADER, renderSectionA } from "./doc-map.js";
import {
	buildFixture,
	buildSeededRepo,
	buildTemplatedRepo,
	CALL_LOG,
	DOC_MAP_FILES,
	realCheckerNames,
	runGate,
	runProgram,
	STUB_MARKER,
	temps,
} from "./doc-map-gate-program-testkit.ts";
import { emptyDataFile } from "./doc-map-testkit.ts";
import { writeCheckerDelegates } from "./precommit-gate-testkit.ts";
import { shellQuote } from "./sh-quote.mts";

describe("the index the checker is handed, extracted by real git", () => {
	it("hands the checker the INDEX's map, not the worktree's", () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 1,
		});
		fs.writeFileSync(
			path.join(repo, "docs", "doc-map.md"),
			"dirty worktree map\n",
		);

		const { output } = runProgram(repo);
		expect(output).toContain("committed doc-map.md");
		expect(output).not.toContain("dirty worktree map");
	});

	it("judges a dirty map and sidecar by their committed pair", () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 1,
		});
		for (const name of ["doc-map.md", "doc-map-high-water.json"])
			fs.writeFileSync(path.join(repo, "docs", name), "half-written\n");

		const { output } = runProgram(repo);
		expect(output).toContain("committed doc-map.md");
		expect(output).toContain("committed doc-map-high-water.json");
		expect(output).not.toContain("half-written");
	});

	it("hands the checker the commit's whole docs/, and no --map-dirty for a clean map", () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 1,
		});

		const { output } = runProgram(repo);
		const listed = /DIR:(\S*)/.exec(output)?.[1];
		expect(listed?.split(",").sort()).toEqual(
			[...DOC_MAP_FILES, "research"].sort(),
		);
		expect(output).not.toContain("--map-dirty");
	});

	it("reaches the checker when a data file is missing from the index", () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 1,
			docMapFiles: DOC_MAP_FILES.filter((n) => n !== "doc-map-high-water.json"),
		});

		const { code, output } = runProgram(repo);
		expect(output).toContain(STUB_MARKER);
		expect(output).not.toContain("skipped the doc-map check");
		expect(code, output).not.toBe(0);
	});

	it("hands the checker the staged map, flagged dirty, when only the map is staged", () => {
		const repo = buildFixture({
			staged: { "docs/doc-map.md": "edited doc-map\n" },
			checkerExit: 1,
		});

		const { output } = runProgram(repo);
		expect(output).toContain(STUB_MARKER);
		expect(output).toContain(`DIR:${DOC_MAP_FILES.slice().sort().join(",")}`);
		expect(output).toContain("edited doc-map");
		expect(output).toContain("--map-dirty");
	});

	it("runs the baseline under HEAD's index and the staged side under this one", () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 1,
		});

		runProgram(repo);
		const calls = fs
			.readFileSync(path.join(repo, CALL_LOG), "utf8")
			.trim()
			.split("\n");
		expect(calls).toHaveLength(3);
		expect(calls[0].startsWith("- ")).toBe(true);
		expect(calls[1].startsWith("- ")).toBe(true);
		expect(calls[2]).toMatch(/^\S+\/index /);
	});
});

describe("a pathspec commit's index isolation", () => {
	it("hides a neighbour's intent-to-add file from the hook", () => {
		const { root, git } = buildTemplatedRepo("index-isolation-", temps);
		git("config", "core.hooksPath", ".githooks");
		fs.writeFileSync(path.join(root, "base.txt"), "x\n");
		git("add", "--", "base.txt");
		git("commit", "-qm", "base");

		fs.mkdirSync(path.join(root, ".githooks"));
		const hook = path.join(root, ".githooks", "pre-commit");
		fs.writeFileSync(hook, "#!/bin/sh\ngit ls-files > ls-files.out\n");
		fs.chmodSync(hook, 0o755);

		fs.writeFileSync(path.join(root, "neighbour.md"), "n\n");
		git("add", "-N", "--", "neighbour.md");
		fs.writeFileSync(path.join(root, "mine.md"), "m\n");
		git("add", "-N", "--", "mine.md");

		git("commit", "-qm", "mine", "--", "mine.md");

		const seen = fs
			.readFileSync(path.join(root, "ls-files.out"), "utf8")
			.split("\n")
			.filter(Boolean);
		expect(seen).toContain("mine.md");
		expect(seen).not.toContain("neighbour.md");
	});
});

describe("a conflicted index and the pre-commit hook", () => {
	function conflictedRepo(): { root: string; ran: () => boolean } {
		const { root, git } = buildTemplatedRepo("conflicted-index-", temps);
		git("config", "core.hooksPath", ".githooks");
		fs.writeFileSync(path.join(root, "f.txt"), "a\n");
		git("add", "--", "f.txt");
		git("commit", "-qm", "base");

		git("checkout", "-q", "-b", "other");
		fs.writeFileSync(path.join(root, "f.txt"), "b\n");
		git("commit", "-qm", "other", "--", "f.txt");
		git("checkout", "-q", "-");
		fs.writeFileSync(path.join(root, "f.txt"), "c\n");
		git("commit", "-qm", "mine", "--", "f.txt");

		fs.mkdirSync(path.join(root, ".githooks"));
		const hook = path.join(root, ".githooks", "pre-commit");
		fs.writeFileSync(
			hook,
			`#!/bin/sh\necho ${shellQuote(STUB_MARKER)} > hook.out\n`,
		);
		fs.chmodSync(hook, 0o755);

		ignoreFailure(() => git("merge", "other"));

		expect(
			execFileSync("git", ["ls-files", "-u"], { cwd: root }).length,
		).toBeGreaterThan(0);
		return { root, ran: () => fs.existsSync(path.join(root, "hook.out")) };
	}

	it("refuses the commit before the hook runs", () => {
		const { root, ran } = conflictedRepo();
		let status: number | undefined;
		let stderr = "";
		try {
			execFileSync("git", ["commit", "-qm", "resolve"], {
				cwd: root,
				stdio: ["ignore", "pipe", "pipe"],
			});
		} catch (e) {
			const err = e as { status?: number; stderr?: Buffer };
			status = err.status;
			stderr = String(err.stderr ?? "");
		}
		expect(status).toBe(128);
		expect(stderr).toContain("unmerged");
		expect(ran()).toBe(false);
	});

	it("runs the hook once the resolution is staged", () => {
		const { root, ran } = conflictedRepo();
		fs.writeFileSync(path.join(root, "f.txt"), "resolved\n");
		execFileSync("git", ["add", "--", "f.txt"], { cwd: root });

		expect(execFileSync("git", ["ls-files", "-u"], { cwd: root }).length).toBe(
			0,
		);
		execFileSync("git", ["commit", "-qm", "resolve"], { cwd: root });
		expect(ran()).toBe(true);
	});
});

describe("a hand-edited Section A row", () => {
	// guess, lucmoseley/mantahostels#1852
	const slowGateMs = 20_000;

	const skeleton = [
		"# Doc map",
		"",
		"v1.0 · 26 August 2026",
		"",
		"## Section A — document register",
		"",
		"### Docs",
		"",
		REGISTER_HEADER,
		"|---|---|---|---|---|",
		"",
		"## Section B — figure registry",
		"",
		"### B1 · A figure",
		"",
		"- **Restated in:** 1 path, in `docs/doc-map-restatements.json`.",
		"- **Settled at #1**",
		"",
	].join("\n");

	const registeredPaths = [
		"docs/doc-map.md",
		"docs/notes.md",
		...DOC_MAP_FILES.filter((n) => n !== "doc-map.md").map((n) => `docs/${n}`),
	];

	const sidecar = Object.fromEntries(
		registeredPaths.map((p) => [
			p,
			{
				section: "Docs",
				class: "source-of-truth",
				classQualifier: null,
				role: null,
				route: null,
				consumes: null,
			},
		]),
	);

	function renderAgreeingRepo(): string {
		const { root, git } = buildTemplatedRepo("doc-map-render-", temps);
		writeCheckerDelegates(root, realCheckerNames());
		fs.mkdirSync(path.join(root, "docs"), { recursive: true });
		fs.writeFileSync(path.join(root, "docs", "notes.md"), "x\n");
		for (const name of DOC_MAP_FILES)
			if (name.endsWith(".json"))
				fs.writeFileSync(path.join(root, "docs", name), emptyDataFile(name));
		fs.writeFileSync(
			path.join(root, "docs", "doc-map-restatements.json"),
			JSON.stringify({ B1: { paths: [{ path: "docs/notes.md" }] } }),
		);
		fs.writeFileSync(
			path.join(root, "docs", "doc-map-classes.json"),
			JSON.stringify(sidecar),
		);
		fs.writeFileSync(
			path.join(root, "docs", "doc-map.md"),
			renderSectionA(skeleton, sidecar),
		);
		fs.writeFileSync(path.join(root, "seed.txt"), "seed\n");
		git("add", "--", "seed.txt", "scripts", "docs");
		git("commit", "-qm", "seed");
		return root;
	}

	const stage = (root: string, edit: (text: string) => string) => {
		const map = path.join(root, "docs", "doc-map.md");
		fs.writeFileSync(map, edit(fs.readFileSync(map, "utf8")));
		fs.writeFileSync(path.join(root, "docs", "notes.md"), "y\n");
		execFileSync("git", ["add", "--", "docs/doc-map.md", "docs/notes.md"], {
			cwd: root,
		});
	};

	it(
		"lets a commit through while §A matches the sidecar",
		async () => {
			const root = renderAgreeingRepo();
			const seeded = fs.readFileSync(
				path.join(root, "docs", "doc-map.md"),
				"utf8",
			);
			expect(seeded).toContain(REGISTER_HEADER);
			expect(seeded).toContain("| `docs/notes.md` |");

			stage(root, (t) => t);
			const { code, output } = await runGate(root);
			expect(code, output).toBe(0);
			expect(output).not.toContain("does not match what the generator renders");
		},
		slowGateMs,
	);

	it(
		"refuses the commit, naming the row and the regeneration command",
		async () => {
			const root = renderAgreeingRepo();
			stage(root, (t) =>
				t.replace(
					/^\| `docs\/notes\.md` .*$/m,
					"| `docs/notes.md` | hand-written prose | `source-of-truth` | Direct | — |",
				),
			);
			const { code, output } = await runGate(root);
			expect(code, output).not.toBe(0);
			expect(output).toContain("§A does not match what the generator renders");
			expect(output).toContain("docs/notes.md — row differs");
			expect(output).toContain(
				`node ${coreFile("scripts/generate-doc-map-section-a.js")}`,
			);
			expect(output).toContain("are NOT in HEAD — this commit adds them");
		},
		slowGateMs,
	);
});

describe("the copied fixture is isolated from its template (mantahostels#2079)", () => {
	it("a commit made in one copy leaves a fresh copy untouched", () => {
		const { root, git } = buildTemplatedRepo("doc-map-gate-isolation-", temps);
		fs.writeFileSync(path.join(root, "only-here.txt"), "x\n");
		git("add", "--", "only-here.txt");
		git("commit", "-qm", "only in this copy");
		expect(git("log", "--oneline").toString()).toContain("only in this copy");

		const { root: fresh, git: freshGit } = buildTemplatedRepo(
			"doc-map-gate-isolation-",
			temps,
		);
		fs.writeFileSync(path.join(fresh, "unrelated.txt"), "y\n");
		freshGit("add", "--", "unrelated.txt");
		freshGit("commit", "-qm", "unrelated");
		expect(freshGit("log", "--oneline").toString()).not.toContain(
			"only in this copy",
		);
		expect(fs.existsSync(path.join(fresh, "only-here.txt"))).toBe(false);
	});

	it("a commit made in one seeded copy leaves a fresh seeded copy untouched", () => {
		const { root, git } = buildSeededRepo(temps);
		fs.writeFileSync(path.join(root, "only-here.txt"), "x\n");
		git("add", "--", "only-here.txt");
		git("commit", "-qm", "only in this copy");
		const log = git("log", "--oneline").toString();
		expect(log).toContain("only in this copy");
		expect(log).toContain("seed");

		const { root: fresh, git: freshGit } = buildSeededRepo(temps);
		const freshLog = freshGit("log", "--oneline").toString();
		expect(freshLog).toContain("seed");
		expect(freshLog).not.toContain("only in this copy");
		expect(fs.existsSync(path.join(fresh, "only-here.txt"))).toBe(false);
	});
});
