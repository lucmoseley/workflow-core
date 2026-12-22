import fs from "node:fs";
import path from "node:path";
import { defineTemplate, mkScratchDir } from "./git-fixture.ts";
import { selectTouched } from "./touched-tests.js";
import { dirs, EDGES, FILES, git, seed } from "./touched-tests-testkit.ts";

export const writeIn = (dir: string, file: string, text: string) =>
	fs.writeFileSync(path.join(dir, file), text);

const writeAll = (dir: string, edits: Record<string, string>) => {
	for (const [f, t] of Object.entries(edits)) writeIn(dir, f, t);
};

const commitAll = (dir: string, message: string) => {
	git(dir, "add", "-A");
	git(dir, "commit", "-qm", message);
};

const BRANCH_A = { "lib/a.js": "ONE\ntwo\nthree\nfour\nfive\n" };

const MAIN_A = { "lib/a.js": "one\ntwo\nthree\nfour\nFIVE\n" };

const buildMerge =
	(
		branchEdits: Record<string, string>,
		mainEdits: Record<string, string>,
		premerge = false,
	) =>
	(dir: string) => {
		seed(dir, { ...FILES, "lib/a.js": "one\ntwo\nthree\nfour\nfive\n" });
		git(dir, "branch", "-M", "br");
		git(dir, "branch", "main");
		writeAll(dir, branchEdits);
		commitAll(dir, "branch");
		git(dir, "checkout", "-q", "main");
		writeAll(dir, { "doc.md": "# doc, main's\n", ...mainEdits });
		commitAll(dir, "main");
		git(dir, "checkout", "-q", "br");
		try {
			git(dir, "merge", "--no-commit", "--no-ff", "main");
		} catch {
			for (const f of Object.keys(mainEdits)) writeIn(dir, f, "resolved\n");
			git(dir, "add", "-A");
		}
		if (premerge) fs.rmSync(path.join(dir, ".git", "MERGE_HEAD"));
	};

const MERGES = defineTemplate({
	disjoint: buildMerge(BRANCH_A, { "lib/setup.js": "main\n" }),
	both: buildMerge(BRANCH_A, MAIN_A),
	conflicted: buildMerge(
		{ ...BRANCH_A, "lib/setup.js": "branch\n" },
		{ "lib/setup.js": "main\n" },
	),
	premerge: buildMerge(BRANCH_A, MAIN_A, true),
	pytest: buildMerge(
		{ ...BRANCH_A, "scripts/m/scan.py": "X = 2\n" },
		{ "scripts/m/scan.py": "X = 3\n" },
	),
});

export const copyMerge = (variant: string) => {
	const dir = mkScratchDir("touched-");
	dirs.push(dir);
	MERGES.instantiate(dir, variant);
	return { dir, main: git(dir, "rev-parse", "main") };
};

export const selectMerge = (dir: string, env: NodeJS.ProcessEnv = {}) =>
	selectTouched(dir, {
		from: "head",
		env,
		loadEdges: () => EDGES,
		renderEdges: () => EDGES,
	});

export const buildGithead = ({ main }: { main: string }) => ({
	[`GITHEAD_${main}`]: "main",
});
