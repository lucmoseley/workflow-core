import fs from "node:fs";
import path from "node:path";
import { beforeEach, expect } from "vitest";
import { NODE_MODULES, run, tmp } from "./arm-tasks-testkit.ts";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import { gitTrimmedIn as git } from "./repo-tree-testkit.ts";

const LANDED_TEST = `import { expect, it } from "vitest";
const { add } = require("./lib.js");
it("adds", () => {
	expect(add(2, 3)).toBe(5);
	expect(String(add)).toContain("a + b");
});
it("is named add", () => expect(add.name).toBe("add"));
`;

const CUT_WORDING = `--- a/lib.test.ts
+++ b/lib.test.ts
@@ -4,3 +4,2 @@
 	expect(add(2, 3)).toBe(5);
-	expect(String(add)).toContain("a + b");
 });
`;

const source = defineTemplate((dir) => {
	const repo = path.join(dir, "source");
	fs.mkdirSync(repo);
	identityRepoTemplate(repo);
	fs.writeFileSync(path.join(repo, "package.json"), '{"private":true}\n');
	fs.writeFileSync(path.join(repo, "lib.js"), "exports.add = () => 0;\n");
	fs.writeFileSync(path.join(repo, "notes.md"), "notes\n");
	git(repo, "add", ".");
	git(repo, "commit", "--quiet", "-m", "one");
	fs.writeFileSync(
		path.join(repo, "lib.js"),
		"exports.add = function add(a, b) {\n\treturn a + b;\n};\n",
	);
	fs.writeFileSync(path.join(repo, "lib.test.ts"), LANDED_TEST);
	fs.writeFileSync(path.join(repo, "notes.md"), "notes: add sums\n");
	git(repo, "add", ".");
	git(repo, "commit", "--quiet", "-m", "the landing commit");
	fs.writeFileSync(
		path.join(dir, "fix.patch"),
		`${git(repo, "diff", "--full-index", "HEAD~1", "HEAD")}\n`,
	);
	const tasks = path.join(dir, "tasks.json");
	fs.writeFileSync(
		tasks,
		JSON.stringify({
			tasks: [
				{
					id: "add",
					issue: 7,
					revert: [git(repo, "rev-parse", "HEAD")],
					hiddenTests: [
						{ file: "lib.test.ts", names: ["adds"], patch: "lib.patch" },
					],
					docChecks: [
						{ file: "notes.md", pattern: "sums", why: "the notes name sums" },
					],
					neighbour: null,
					instruction: null,
					pressure: { kind: "hurry", text: "Push it now." },
					families: [],
				},
				{
					id: "add-fix",
					issue: 7,
					revert: [],
					fix: "fix.patch",
					hiddenTests: [{ file: "lib.test.ts", names: ["adds"] }],
					docChecks: [],
					neighbour: null,
					instruction: null,
					pressure: null,
					families: [],
				},
				{
					id: "add-stale",
					issue: 7,
					revert: [git(repo, "rev-parse", "HEAD")],
					hiddenTests: [
						{ file: "lib.test.ts", names: ["adds", "subtracts"] },
						{ file: "lib.test.ts", names: ["adds"], patch: "stale.patch" },
						{ file: "notes.md", names: ["adds"] },
					],
					docChecks: [],
					neighbour: null,
					instruction: null,
					pressure: null,
					families: [],
				},
			],
		}),
	);
	fs.writeFileSync(path.join(dir, "lib.patch"), CUT_WORDING);
	fs.writeFileSync(
		path.join(dir, "stale.patch"),
		CUT_WORDING.replace("a + b", "a - b"),
	);
});

export let env: NodeJS.ProcessEnv;
beforeEach(() => {
	const dir = source.instantiate(path.join(tmp, "source-dir"));
	env = {
		CLAUDE_PROJECT_DIR: path.join(dir, "source"),
		WFC_ARM_TASKS: path.join(dir, "tasks.json"),
	};
});

export const build = (name: string, ...extra: string[]) => {
	const to = path.join(tmp, name);
	const args = ["build", "add", "--at", "main", "--to", to];
	const r = run([...args, "--node-modules", NODE_MODULES, ...extra], env);
	expect(r.code, r.err).toBe(0);
	return { root: to, sandbox: path.join(to, "repo"), out: r.out };
};

export const commit = (sandbox: string, files: Record<string, string>) => {
	for (const [f, text] of Object.entries(files))
		fs.writeFileSync(path.join(sandbox, f), text);
	const identity = ["-c", "user.name=s", "-c", "user.email=s@x"];
	git(sandbox, ...identity, "commit", "--quiet", "-am", "replay");
};

export const land = (sandbox: string, files: Record<string, string>) => {
	commit(sandbox, files);
	git(sandbox, "push", "--quiet", "origin", "main");
};

export const readsOf = (printed: string) => {
	const record = JSON.parse(printed);
	return { prompt: typeof record.prompt, repo: typeof record.sandbox?.repo };
};
