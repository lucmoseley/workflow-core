// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	CONFIG,
	changeLine2,
	commit,
	expectHeld,
	expectLanded,
	git,
	linkedTree,
	MONEY,
	mutationHoldFixture,
	readLog,
	readRuns,
	repo,
	report,
	SEED,
	switchModuleOff,
	write,
} from "./lib/mutation-hold-testkit.ts";

mutationHoldFixture();

describe("mutation-hold-gate.js — what runs nothing", () => {
	it("runs nothing and requires no tool with the module off", () => {
		switchModuleOff();
		changeLine2();
		report([{ line: 2, status: "Survived" }]);
		fs.rmSync(path.join(repo, "node_modules"), { recursive: true });
		const r = commit([MONEY], { extra: { WFC_MODULES: undefined } });
		expect(r.status).toBe(0);
		expect(r.stderr).toBe("");
		expect(readRuns()).toEqual([]);
	});

	it.each([
		[
			"a staged config that will not read",
			() => {
				write(CONFIG, "{nope");
				return [MONEY, CONFIG];
			},
		],
		[
			"a broken staged config naming the module outside its list",
			() => {
				write(CONFIG, '{"sensitivePaths": [{"name": "mutation",}]}');
				return [MONEY, CONFIG];
			},
		],
	])(
		"reports no fault of its own with the module off, over %s (#2077)",
		(_, arrange) => {
			switchModuleOff();
			changeLine2();
			report([{ line: 2, status: "Survived" }]);
			const r = commit(arrange(), { extra: { WFC_MODULES: undefined } });
			expect(r.status).toBe(0);
			expect(r.stderr).not.toContain("mutation hold");
			expect(readLog()).toBe("");
			expect(readRuns()).toEqual([]);
		},
	);

	it("fails open loudly where a broken staged config lists the module, off at HEAD (#2077)", () => {
		switchModuleOff();
		changeLine2();
		write(CONFIG, '{"modules": ["mutation"],}');
		const r = commit([MONEY, CONFIG], { extra: { WFC_MODULES: undefined } });
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("could not read .claude/workflow-core.json (");
		expect(r.stderr).toContain("this commit is NOT checked");
	});

	it("holds a commit that switches the module off in the same breath", () => {
		write(".claude/workflow-core.json", JSON.stringify({ sensitivePaths: [] }));
		changeLine2();
		report([{ line: 2, status: "Survived" }]);
		expectHeld(
			commit([MONEY, ".claude/workflow-core.json"], {
				extra: { WFC_MODULES: undefined },
			}),
		);
	});

	it("runs nothing on a path no glob declares", () => {
		write("app/page.js", "new\n");
		expectLanded(commit(["app/page.js"]));
		expect(readRuns()).toEqual([]);
	});

	it("runs nothing on a deletion-only commit", () => {
		write(MONEY, SEED.replace("  return 0;\n", ""));
		report([{ line: 3, status: "Survived" }]);
		expectLanded(commit([MONEY]));
		expect(readRuns()).toEqual([]);
	});

	it("runs nothing on a test file or a path Stryker cannot mutate, naming each once (#1911)", () => {
		write("lib/money.test.js", "test\n");
		write("lib/rates.json", '{"a":1}\n');
		git("add", "-N", "lib/money.test.js");
		const r = commit(["lib/money.test.js", "lib/rates.json"]);
		expectLanded(r);
		expect(readRuns()).toEqual([]);
		expect(r.stderr).toContain("skipped: lib/money.test.js, lib/rates.json.");
		expect(r.stderr.split("skipped:")).toHaveLength(2);
	});
});

describe("mutation-hold-gate.js — which commits are held", () => {
	it("holds a session's commit as it holds the founder's terminal", () => {
		changeLine2();
		report([{ line: 2, status: "Survived" }]);
		expectHeld(commit([MONEY], { extra: { CLAUDE_CODE_SESSION_ID: "s1" } }));
	});

	it("holds a commit in a linked worktree", () => {
		const linked = linkedTree("side");
		report([{ line: 2, status: "Survived" }]);
		const r = commit([MONEY], { cwd: linked });
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("(rule:mutation-hold)");
	});

	it.each([
		["a rebase", "rebase-merge/"],
		["a cherry-pick", "CHERRY_PICK_HEAD"],
		["`git am`", "rebase-apply/applying"],
	])("skips a commit made mid-%s, marked by %s", (_, marker) => {
		const at = path.join(repo, ".git", marker);
		if (marker.endsWith("/")) fs.mkdirSync(at);
		else {
			fs.mkdirSync(path.dirname(at), { recursive: true });
			fs.writeFileSync(at, `${git("rev-parse", "HEAD")}\n`);
		}
		changeLine2();
		git("add", MONEY);
		report([{ line: 2, status: "Survived" }]);
		expectLanded(commit([]));
		expect(readRuns()).toEqual([]);
	});

	it("skips a merge commit", () => {
		git("checkout", "-q", "-b", "side");
		write("app/page.js", "side\n");
		git("commit", "-qam", "side");
		const side = git("rev-parse", "HEAD");
		git("checkout", "-q", "main");
		write("app/other.js", "main\n");
		git("add", "app/other.js");
		git("commit", "-qm", "main moves");
		changeLine2();
		git("add", MONEY);
		report([{ line: 2, status: "Survived" }]);
		fs.writeFileSync(path.join(repo, ".git", "MERGE_HEAD"), `${side}\n`);
		expect(commit([]).status).toBe(0);
		expect(git("rev-list", "--count", "--merges", "HEAD")).toBe("1");
		expect(readRuns()).toEqual([]);
	});
});
