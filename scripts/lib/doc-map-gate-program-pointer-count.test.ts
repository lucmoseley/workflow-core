// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildTemplatedRepo,
	DOC_MAP_FILES,
	realCheckerNames,
	runGate,
	temps,
} from "./doc-map-gate-program-testkit.ts";
import { emptyDataFile } from "./doc-map-testkit.ts";
import { writeCheckerDelegates } from "./precommit-gate-testkit.ts";

describe("a pointer count disagreeing with its sidecar", () => {
	const mapText = [
		"# Doc map",
		"",
		"v1.0 · 26 August 2026",
		"",
		"## Section A — authority register",
		"",
		"| Path | Role | Authority |",
		"| --- | --- | --- |",
		"| `docs/doc-map.md` | the map | `stable` |",
		"| `docs/notes.md` | a doc | `stable` |",
		"| `docs/doc-map-restatements.json` | a sidecar | `generated-only` |",
		"| `docs/doc-map-superseded.json` | a sidecar | `generated-only` |",
		"| `docs/doc-map-retired-vocabulary.json` | a sidecar | `generated-only` |",
		"| `docs/doc-map-restatement-allowlist.json` | a sidecar | `generated-only` |",
		"| `docs/doc-map-high-water.json` | a sidecar | `source-of-truth` |",
		"| `docs/doc-map-classes.json` | the class sidecar | `source-of-truth` |",
		"",
		"## Section B — figure registry",
		"",
		"### B1 · A figure",
		"",
		"- **Restated in:** <n> paths, in `docs/doc-map-restatements.json`.",
		"- **Settled at #1**",
		"",
	].join("\n");

	function realCheckerRepo(
		stated: number,
		seedPaths = 1,
		stagedPaths = seedPaths,
	): string {
		const { root, git } = buildTemplatedRepo("doc-map-pointer-", temps);
		writeCheckerDelegates(root, realCheckerNames());
		fs.mkdirSync(path.join(root, "docs"), { recursive: true });
		fs.writeFileSync(
			path.join(root, "docs", "doc-map.md"),
			mapText.replace("<n> paths", `${stated} path${stated === 1 ? "" : "s"}`),
		);
		fs.writeFileSync(path.join(root, "docs", "notes.md"), "x\n");
		const restatements = (n: number) =>
			JSON.stringify({
				B1: {
					paths: ["docs/notes.md", "docs/doc-map.md"]
						.slice(0, n)
						.map((rel) => ({ path: rel })),
				},
			});
		fs.writeFileSync(
			path.join(root, "docs", "doc-map-restatements.json"),
			restatements(seedPaths),
		);
		for (const name of DOC_MAP_FILES)
			if (!fs.existsSync(path.join(root, "docs", name)))
				fs.writeFileSync(path.join(root, "docs", name), emptyDataFile(name));
		fs.writeFileSync(
			path.join(root, "docs", "doc-map-classes.json"),
			JSON.stringify(
				Object.fromEntries(
					[
						"docs/doc-map.md",
						"docs/notes.md",
						...DOC_MAP_FILES.filter((n) => n.endsWith(".json")).map(
							(n) => `docs/${n}`,
						),
						"docs/doc-map-classes.json",
					].map((p) => [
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
				),
			),
		);
		fs.writeFileSync(path.join(root, "seed.txt"), "seed\n");
		git("add", "--", "seed.txt", "scripts", "docs");
		git("commit", "-qm", "seed");
		fs.writeFileSync(path.join(root, "docs", "notes.md"), "y\n");
		git("add", "--", "docs/notes.md");
		if (stagedPaths !== seedPaths) {
			fs.writeFileSync(
				path.join(root, "docs", "doc-map-restatements.json"),
				restatements(stagedPaths),
			);
			git("add", "--", "docs/doc-map-restatements.json");
		}
		return root;
	}

	it("lets the commit through when the pointer and its key agree", async () => {
		const repo = realCheckerRepo(1);
		const { code, output } = await runGate(repo);
		expect(code, output).toBe(0);
		expect(output).not.toContain("pointer says");
	});

	it("refuses a commit that deletes a registration key, naming the file left with no register entry", async () => {
		const repo = realCheckerRepo(1);
		const old = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
		execFileSync(
			"git",
			["commit", "-q", "--amend", "--no-edit", "--date", old],
			{
				cwd: repo,
				env: { ...process.env, GIT_COMMITTER_DATE: old },
			},
		);

		const sidecar = path.join(repo, "docs", "doc-map-classes.json");
		const register = JSON.parse(fs.readFileSync(sidecar, "utf8"));
		delete register["docs/notes.md"];
		fs.writeFileSync(sidecar, JSON.stringify(register));
		fs.writeFileSync(
			path.join(repo, "docs", "doc-map.md"),
			fs
				.readFileSync(path.join(repo, "docs", "doc-map.md"), "utf8")
				.replace("| `docs/notes.md` | a doc | `stable` |\n", ""),
		);
		execFileSync(
			"git",
			["add", "--", "docs/doc-map-classes.json", "docs/doc-map.md"],
			{
				cwd: repo,
			},
		);

		const { code, output } = await runGate(repo);
		expect(code, output).not.toBe(0);
		expect(output).toContain("docs/notes.md");
		expect(output).toContain("no doc-map register entry");
	});

	it("refuses the commit and prints the fix", async () => {
		const { code, output } = await runGate(realCheckerRepo(2, 2, 1));
		expect(code, output).not.toBe(0);
		expect(output).toContain(
			"B1 — pointer says 2 path(s), the sidecar holds 1",
		);
		expect(output).toContain(
			"- **Restated in:** <n> paths, in `docs/doc-map-restatements.json`.",
		);
		expect(output).toContain(
			"- **Restated in:** none — <one clause saying why>.",
		);
		expect(output).toContain(
			"- **Supersedes:** see `docs/doc-map-superseded.json`.",
		);
	});
});
