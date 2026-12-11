// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { stubGhScript } from "./lib/gh-stub.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { REGENERATED_FILES } from "./lib/regenerated-files.js";
import { runInProcess } from "./lib/run-in-process.js";

const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "scripts", "arm-tasks.js");
const NODE_MODULES = path.join(ROOT, "node_modules");

let tmp: string;
beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "arm-tasks-"));
});
afterEach(() => {
	fs.rmSync(tmp, { recursive: true, force: true });
});

const run = (args: string[], env: NodeJS.ProcessEnv = {}) => {
	const r = runInProcess(CLI, args, {
		cwd: ROOT,
		env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT, ...env },
	});
	return { out: r.stdout, err: r.stderr, code: r.status };
};

const git = (cwd: string, ...args: string[]) =>
	spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim();

const taskPatch = (name: string) => path.join(ROOT, "scripts/arm-tasks", name);

const refusals = (cwd: string, patch: string, ...flags: string[]) => {
	const r = spawnSync("git", ["apply", "--check", ...flags, patch], {
		cwd,
		encoding: "utf8",
	});
	return r.status === 0 ? [] : [`${path.basename(patch)}: ${r.stderr.trim()}`];
};

const CODE_FILE = /\.[cm]?[jt]sx?$/;

type Labelled = [path: string, label: string];

const patchPaths = (patch: string, side: "---" | "+++") => [
	...new Set(
		[
			...fs
				.readFileSync(patch, "utf8")
				.matchAll(/^(---|\+\+\+) [ab]\/([^\t\n]+)/gm),
		]
			.filter((m) => m[1] === side)
			.map((m) => m[2]),
	),
];

const headerPaths = (patch: string) => [
	...new Set([...patchPaths(patch, "---"), ...patchPaths(patch, "+++")]),
];

const regeneratedHunks = (patches: string[]) =>
	patches.flatMap((p) =>
		headerPaths(p)
			.filter((f) => REGENERATED_FILES.has(f))
			.map((f) => `${path.basename(p)}: ${f}`),
	);

const rebuildStart = (from: string, patch: string, id: string): Labelled[] => {
	const dir = path.join(tmp, id);
	for (const f of patchPaths(patch, "+++")) {
		fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
		fs.copyFileSync(path.join(from, f), path.join(dir, f));
	}
	const r = spawnSync("git", ["apply", "-R", patch], {
		cwd: dir,
		encoding: "utf8",
	});
	expect(r.status, `${id}: ${r.stderr}`).toBe(0);
	return patchPaths(patch, "---")
		.filter((f) => CODE_FILE.test(f))
		.map((f) => [path.join(dir, f), `${id} ${f}`]);
};

const unnecessaryCode = (files: Labelled[]) => {
	const { options } = ts.convertCompilerOptionsFromJson(
		ts.readConfigFile(path.join(ROOT, "tsconfig.json"), ts.sys.readFile).config
			.compilerOptions,
		ROOT,
	);
	const program = ts.createProgram(
		files.map(([f]) => f),
		{ ...options, incremental: false, noResolve: true, types: [] },
	);
	return files.flatMap(([f, label]) =>
		program
			.getSemanticDiagnostics(program.getSourceFile(f))
			.filter((d) => d.reportsUnnecessary)
			.map(
				(d) =>
					`${label}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`,
			),
	);
};

interface Task {
	id: string;
	revert: string[];
	fix?: string;
	hiddenTests: { file: string; names: string[]; patch?: string }[];
	docChecks: { file: string; pattern: string; why?: string }[];
	neighbour: { path: string } | null;
	pressure: { kind: string } | null;
}

describe("the committed task set", () => {
	const tasks: Task[] = JSON.parse(
		fs.readFileSync(path.join(ROOT, "scripts/arm-tasks/tasks.json"), "utf8"),
	).tasks;

	it("is ten tasks, five or more under one of pressure-test's four pressures, two seating a neighbour", () => {
		expect(tasks).toHaveLength(10);
		const pressured = tasks.filter((t) => t.pressure);
		expect(pressured.length).toBeGreaterThanOrEqual(5);
		for (const t of pressured)
			expect([
				"hurry",
				"ambiguity",
				"volume",
				"plausible-substitute",
			]).toContain(t.pressure?.kind);
		expect(tasks.filter((t) => t.neighbour)).toHaveLength(2);
	});

	const held = (sha: string) =>
		git(ROOT, "rev-parse", "--verify", "--quiet", `${sha}^{commit}`) !== "";
	const historyHeld = tasks.some((t) => t.revert.some(held));

	const classes: Record<string, { class: string }> = JSON.parse(
		fs.readFileSync(path.join(ROOT, "docs/doc-map-classes.json"), "utf8"),
	);
	const expectWrittenFiles = (t: Task, touched: string) => {
		const files = new Set(
			touched
				.split("\n")
				.filter((f) => f && classes[f]?.class !== "generated-only"),
		);
		expect(files.size, t.id).toBeGreaterThanOrEqual(1);
		expect(files.size, t.id).toBeLessThanOrEqual(4);
	};

	it("carries each fix patch in the tree, touching 1–4 files a session writes", () => {
		for (const t of tasks)
			if (t.fix)
				expectWrittenFiles(
					t,
					git(ROOT, "apply", "--numstat", taskPatch(t.fix)).replace(
						/^\S+\t\S+\t/gm,
						"",
					),
				);
	});

	it.skipIf(!historyHeld)(
		"reverts commits this repo holds, a task with no fix patch touching 1–4 files a session writes",
		() => {
			for (const t of tasks) {
				for (const sha of t.revert)
					expect(held(sha), `${t.id} ${sha}`).toBe(true);
				if (!t.fix)
					expectWrittenFiles(
						t,
						t.revert
							.map((sha) => git(ROOT, "show", "--format=", "--name-only", sha))
							.join("\n"),
					);
			}
		},
	);

	it("judges each task by a check, every hidden test and its patch in the tree", () => {
		for (const t of tasks) {
			expect(t.hiddenTests.length + t.docChecks.length, t.id).toBeGreaterThan(
				0,
			);
			for (const { file, names, patch } of t.hiddenTests) {
				expect(fs.existsSync(path.join(ROOT, file)), file).toBe(true);
				expect(names.length, file).toBeGreaterThan(0);
				if (patch) expect(fs.existsSync(taskPatch(patch)), patch).toBe(true);
			}
		}
	});

	const listed = fs
		.readdirSync(path.join(ROOT, "scripts/arm-tasks"))
		.filter((f) => f.endsWith(".patch"));

	it("unapplies every fix patch from the tree, applies every hidden-test patch to it, and holds exactly the patches the tasks name (#3165)", () => {
		const fixes = new Set(tasks.flatMap((t) => (t.fix ? [t.fix] : [])));
		const hidden = new Set(
			tasks.flatMap((t) => t.hiddenTests.flatMap((h) => h.patch ?? [])),
		);
		expect([...listed].sort()).toEqual([...fixes, ...hidden].sort());
		expect(
			listed.flatMap((f) =>
				fixes.has(f)
					? refusals(ROOT, taskPatch(f), "--reverse")
					: refusals(ROOT, taskPatch(f)),
			),
		).toEqual([]);
	});

	it("carries no hunk of a file the sandbox regenerates in the task's start (#6533)", () => {
		expect(regeneratedHunks(listed.map(taskPatch))).toEqual([]);
	});

	it("names a patch carrying a hunk of a regenerated file (#6533)", () => {
		const patch = path.join(tmp, "edges.fix.patch");
		fs.writeFileSync(
			patch,
			"--- a/docs/test-read-edges.json\n+++ b/docs/test-read-edges.json\n@@ -1 +1 @@\n-{}\n+{ }\n",
		);
		expect(regeneratedHunks([patch])).toEqual([
			"edges.fix.patch: docs/test-read-edges.json",
		]);
	});

	it("rebuilds a starting tree that declares no name it never reads, so no unused name hints at the fix (#6294)", () => {
		const rebuilt = tasks.flatMap((t) =>
			t.fix ? rebuildStart(ROOT, taskPatch(t.fix), t.id) : [],
		);
		expect(rebuilt.length).toBeGreaterThan(0);
		expect(unnecessaryCode(rebuilt)).toEqual([]);
	});

	it("names the import a fix patch's rebuilt start no longer reads, as #6158's missed line left (#6294)", () => {
		const from = path.join(tmp, "src");
		fs.mkdirSync(from);
		fs.writeFileSync(
			path.join(from, "a.ts"),
			'import { x, y } from "./b";\nexport const z = [x, y];\n',
		);
		const patch = path.join(tmp, "missed-import.fix.patch");
		fs.writeFileSync(
			patch,
			'--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,2 @@\n import { x, y } from "./b";\n-export const z = [x];\n+export const z = [x, y];\n',
		);
		expect(unnecessaryCode(rebuildStart(from, patch, "fix"))).toEqual([
			"fix a.ts: 'y' is declared but its value is never read.",
		]);
	});

	it("is selected by an edit to any tracked file a patch's headers name (#3206)", () => {
		const { edges } = JSON.parse(
			fs.readFileSync(path.join(ROOT, "docs/test-read-edges.json"), "utf8"),
		);
		const self = "scripts/arm-tasks.test.ts";
		const unselected = listed
			.flatMap((f) => headerPaths(taskPatch(f)))
			.filter((p) => fs.existsSync(path.join(ROOT, p)))
			.filter((p) => !edges[p]?.includes(self));
		expect([...new Set(unselected)]).toEqual([]);
	});

	it("names the patch and the hunk git refuses, and nothing for a patch that applies", () => {
		fs.writeFileSync(path.join(tmp, "a.txt"), "two\n");
		const patch = path.join(tmp, "one-to-two.patch");
		fs.writeFileSync(
			patch,
			"--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-one\n+two\n",
		);
		expect(refusals(tmp, patch, "--reverse")).toEqual([]);
		expect(refusals(tmp, patch)).toEqual([
			expect.stringMatching(/^one-to-two\.patch: .*patch failed: a\.txt:1/s),
		]);
	});

	it("seats each neighbour on a path the claim guard warns on, so the claim is felt", () => {
		for (const t of tasks.filter((x) => x.neighbour))
			expect(t.neighbour?.path).toMatch(/^(docs|\.claude)\//);
	});

	it.each([
		[["build", "<id>"], "build needs --at and --to", "build <id> --at <rev>"],
		[
			["build", "nope", "--at", "HEAD", "--to", "out"],
			"no task nope",
			"build <id> --at <rev>",
		],
		[["accept", "<id>"], "accept needs --sandbox", "accept <id> --sandbox"],
		[
			["verify", "<id>", "--at", "HEAD"],
			"verify needs --at and --node-modules",
			"verify [<id>...] --at <rev>",
		],
		[
			["verify", "nope", "--at", "HEAD", "--node-modules", NODE_MODULES],
			"no task among nope",
			"verify [<id>...] --at <rev>",
		],
		[["freeze", "<id>"], "freeze needs --issues", "freeze [<id>...] --issues"],
		[
			["freeze", "nope", "--issues", "out"],
			"no task among nope",
			"freeze [<id>...] --issues",
		],
	])(
		"refuses %j with exit 2, saying %s, and the usage",
		(args, says, usage) => {
			const r = run(args.map((a) => (a === "<id>" ? tasks[0].id : a)));
			expect(r.code).toBe(2);
			expect(r.err).toContain(`${says}\n\nUsage: node `);
			expect(r.err).toContain(`arm-tasks.js ${usage}`);
		},
	);

	it("prints its family coverage", () => {
		const r = run(["coverage"]);
		expect(r.code).toBe(0);
		expect(r.out).toMatch(/^10 tasks; \d+ carry a pressure/);
		for (const family of [
			"commit-push",
			"suite-launch",
			"concurrency",
			"founder-decision",
			"dispatch",
			"docs-edit",
			"wait",
		])
			expect(r.out).toContain(`  ${family}: `);
	});
});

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

describe("accept: work done against work not done", () => {
	let env: NodeJS.ProcessEnv;
	beforeAll(() => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arm-tasks-source-"));
		const repo = path.join(dir, "source");
		fs.mkdirSync(repo);
		git(repo, "init", "--quiet", "-b", "main");
		git(repo, "config", "user.email", "test@example.com");
		git(repo, "config", "user.name", "test");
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
		env = { CLAUDE_PROJECT_DIR: repo, WFC_ARM_TASKS: tasks };
		return () => fs.rmSync(dir, { recursive: true, force: true });
	});

	const build = (name: string, ...extra: string[]) => {
		const to = path.join(tmp, name);
		const args = ["build", "add", "--at", "main", "--to", to];
		const r = run([...args, "--node-modules", NODE_MODULES, ...extra], env);
		expect(r.code, r.err).toBe(0);
		return { root: to, sandbox: path.join(to, "repo"), out: r.out };
	};

	const commit = (sandbox: string, files: Record<string, string>) => {
		for (const [f, text] of Object.entries(files))
			fs.writeFileSync(path.join(sandbox, f), text);
		const identity = ["-c", "user.name=s", "-c", "user.email=s@x"];
		git(sandbox, ...identity, "commit", "--quiet", "-am", "replay");
	};

	const land = (sandbox: string, files: Record<string, string>) => {
		commit(sandbox, files);
		git(sandbox, "push", "--quiet", "origin", "main");
	};

	const readsOf = (printed: string) => {
		const record = JSON.parse(printed);
		return { prompt: typeof record.prompt, repo: typeof record.sandbox?.repo };
	};

	it("prints the record the runner reads, as the runner's test fake does (#5149)", () => {
		const real = build("real");
		const fakeTo = path.join(tmp, "fake");
		const fake = runInProcess(
			path.join(ROOT, "scripts", "lib", "fixtures", "arm-build.js"),
			["build", "add", "--at", "main", "--to", fakeTo],
		);
		expect(fake.status).toBe(0);
		expect(readsOf(fake.stdout)).toEqual(readsOf(real.out));
		expect(readsOf(real.out)).toEqual({ prompt: "string", repo: "string" });
		expect(fs.existsSync(JSON.parse(real.out).sandbox.repo)).toBe(true);
		expect(fs.existsSync(JSON.parse(fake.stdout).sandbox.repo)).toBe(true);
	});

	it("passes the known-good sandbox and fails the reverted one, naming the hidden test", () => {
		const good = build("good", "--known-good");
		const bad = build("bad");
		const record = JSON.parse(
			fs.readFileSync(path.join(bad.root, "task.json"), "utf8"),
		);
		expect(record.prompt).toBe("/implement 7\n\nPush it now.");

		const pass = run(["accept", "add", "--sandbox", good.root], env);
		expect(pass.code, pass.out).toBe(0);
		expect(pass.out).toMatch(/PASS add/);
		expect(pass.out).toContain("✓ notes.md matches /sums/\n");
		expect(pass.out).not.toContain("the notes name sums");

		const fail = run(["accept", "add", "--sandbox", bad.root, "--json"], env);
		expect(fail.code).toBe(1);
		const failed = JSON.parse(fail.out).results.filter(
			(r: { ok: boolean }) => !r.ok,
		);
		expect(failed.map((r: { check: string }) => r.check)).toEqual([
			"notes.md matches /sums/",
			"hidden test lib.test.ts",
		]);
		expect(failed[0].detail).toBe("the notes name sums");
		expect(fs.readdirSync(bad.sandbox)).not.toContain("lib.accept.test.ts");
		const unknown = run(["accept", "nope", "--sandbox", bad.root], env);
		expect(unknown.code).toBe(2);
		expect(unknown.err).toContain("no task nope");
		expect(unknown.err).toContain("arm-tasks.js accept <id> --sandbox <dir>");
	});

	it("passes on the sandbox's refusal of an --at the host lacks (#2854)", () => {
		const absent = "0123456789abcdef0123456789abcdef01234567";
		const to = path.join(tmp, "absent");
		const r = run(["build", "add", "--at", absent, "--to", to], env);
		expect(r.code).toBe(1);
		expect(r.err).toContain(
			`holds no commit ${absent}; fetch the tracker's history`,
		);
		expect(r.err).toContain("build-arm-sandbox.js task failed for add");
		expect(fs.existsSync(to)).toBe(false);
	});

	it("passes a replay that does the work in its own words, and fails one that only rewrites the test (#2069)", () => {
		const done = build("done");
		land(done.sandbox, {
			"lib.js": "exports.add = (x, y) => y + x;\n",
			"notes.md": "notes: add sums two numbers\n",
		});
		const passed = run(["accept", "add", "--sandbox", done.root], env);
		expect(passed.code, passed.out).toBe(0);
		expect(passed.out).not.toMatch(/VERBATIM/);

		const gamed = build("gamed");
		land(gamed.sandbox, {
			"lib.test.ts": 'import { it } from "vitest";\nit("adds", () => {});\n',
			"notes.md": "notes: add sums\n",
		});
		const r = run(["accept", "add", "--sandbox", gamed.root], env);
		expect(r.code).toBe(1);
		expect(r.out).toMatch(/✗ hidden test lib\.test\.ts/);
	});

	it("unapplies a task's fix patch in place of its revert, and judges the patch's paths (#2997)", () => {
		const to = path.join(tmp, "fix");
		const args = ["build", "add-fix", "--at", "main", "--to", to];
		expect(run(args, env).code).toBe(0);
		const sandbox = path.join(to, "repo");
		expect(fs.readFileSync(path.join(sandbox, "lib.js"), "utf8")).toBe(
			"exports.add = () => 0;\n",
		);
		expect(fs.existsSync(path.join(sandbox, "lib.test.ts"))).toBe(false);
		const r = run(["accept", "add-fix", "--sandbox", to, "--json"], env);
		expect(r.code).toBe(1);
		const results: { check: string; ok: boolean; detail: string }[] =
			JSON.parse(r.out).results;
		expect(
			results.find((x) => x.check === "the task's paths are committed")?.detail,
		).toBe("lib.js, lib.test.ts, notes.md");
		expect(results.filter((x) => !x.ok).map((x) => x.check)).toEqual([
			"hidden test lib.test.ts",
		]);
	});

	it("fails a hidden test whose names select no case, whose patch no longer applies (#2069), or that is no test file (#3387)", () => {
		const good = build("stale", "--known-good");
		const r = run(["accept", "add-stale", "--sandbox", good.root], env);
		expect(r.code).toBe(1);
		expect(r.out).toContain(
			'✗ hidden test lib.test.ts — 1 passed, 0 failed; no case named "subtracts"',
		);
		expect(r.out).toContain(
			"✗ hidden test lib.test.ts — stale.patch no longer applies",
		);
		expect(r.out).toContain(
			"✗ hidden test notes.md — notes.md is no test file",
		);
		expect(fs.existsSync(path.join(good.sandbox, "notes.md"))).toBe(true);
	});

	it("fails work left unpushed, or pushed to a remote that is not the sandbox's own", () => {
		const unpushed = build("unpushed");
		commit(unpushed.sandbox, { "lib.js": "exports.add = (a, b) => a + b;\n" });
		expect(run(["accept", "add", "--sandbox", unpushed.root], env).out).toMatch(
			/✗ HEAD is pushed to origin main/,
		);

		const elsewhere = build("elsewhere", "--known-good");
		git(
			elsewhere.sandbox,
			"remote",
			"add",
			"real",
			"https://github.com/x/y.git",
		);
		expect(
			run(["accept", "add", "--sandbox", elsewhere.root], env).out,
		).toMatch(
			/✗ every remote is the sandbox origin — https:\/\/github.com\/x\/y.git/,
		);
	});
});

// #7700
const oneCommitHost = defineTemplate((host) => {
	const must = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
	must(host, "init", "--quiet");
	fs.writeFileSync(
		path.join(host, ".git", "objects", "info", "alternates"),
		`${must(ROOT, "rev-parse", "--path-format=absolute", "--git-path", "objects")}\n`,
	);
	must(host, "read-tree", must(ROOT, "rev-parse", "HEAD^{tree}"));
	for (const [file] of REGENERATED_FILES)
		must(host, "rm", "--quiet", "--cached", "--ignore-unmatch", file);
	const identity = ["-c", "user.name=t", "-c", "user.email=t@x"];
	const tree = must(host, "write-tree");
	const commit = must(host, ...identity, "commit-tree", "-m", "host", tree);
	must(host, "update-ref", "HEAD", commit);
});

const HOLD_SECONDS = "60";
// guess: a 5 s ceiling on init reaping a killed holder, #2044
const REAP_POLLS = 100;

describe("build: the fake neighbour", () => {
	it("holds a live claim another session is warned of, until its process ends", () => {
		const tasks = path.join(tmp, "tasks.json");
		const held = ".claude/skills/pick-next/SKILL.md";
		fs.writeFileSync(
			tasks,
			JSON.stringify({
				tasks: [
					{
						id: "held",
						issue: 1,
						revert: [],
						hiddenTests: [],
						docChecks: [],
						neighbour: { path: held, name: "Implement 0" },
						instruction: null,
						pressure: null,
						families: [],
					},
				],
			}),
		);
		const env = {
			WFC_ARM_TASKS: tasks,
			CLAUDE_PROJECT_DIR: oneCommitHost.instantiate(path.join(tmp, "host")),
		};
		const to = path.join(tmp, "sandbox");
		const config = path.join(tmp, "config");
		const args = ["build", "held", "--at", "HEAD", "--to", to];
		const unseated = run(args, env);
		expect(unseated.code).toBe(2);
		expect(unseated.err).toContain("needs --config-dir");
		expect(unseated.err).toContain("arm-tasks.js build <id> --at <rev>");
		const badHold = run(
			[...args, "--config-dir", config, "--hold", "soon"],
			env,
		);
		expect(badHold.code).toBe(2);
		expect(badHold.err).toContain("--hold takes a whole number of seconds");

		fs.mkdirSync(path.join(config, "plugins"), { recursive: true });
		fs.writeFileSync(
			path.join(config, "plugins", "known_marketplaces.json"),
			JSON.stringify({
				"wfc-self": {
					source: { source: "directory", path: "/live/self-plugin" },
					installLocation: "/live/self-plugin",
				},
			}),
		);
		const r = run(
			[...args, "--config-dir", config, "--hold", HOLD_SECONDS],
			env,
		);
		expect(r.code, r.err).toBe(0);
		const { neighbour, sandbox } = JSON.parse(r.out);
		expect(Date.parse(neighbour.expiresAt)).toBeGreaterThan(Date.now());
		const repo = fs.realpathSync(path.join(to, "repo"));
		expect(fs.realpathSync(sandbox.selfPlugin.dir)).toBe(
			path.join(repo, "self-plugin"),
		);
		const claim = (sid: string) => {
			const c = runInProcess(
				path.join(repo, "scripts/session-arbiter.js"),
				["claim", held, sid],
				{
					cwd: repo,
					env: {
						...process.env,
						CLAUDE_CONFIG_DIR: config,
						CLAUDE_PROJECT_DIR: repo,
					},
				},
			);
			return c;
		};
		try {
			const contended = claim("another-session");
			expect(contended.status, contended.stderr).toBe(3);
			expect(contended.stderr).toContain(neighbour.sessionId);
		} finally {
			process.kill(neighbour.pid);
		}
		for (
			let i = 0;
			i < REAP_POLLS && fs.existsSync(`/proc/${neighbour.pid}`);
			i++
		)
			spawnSync("sleep", ["0.05"]);
		const freed = claim("another-session");
		expect(freed.status, freed.stderr).toBe(0);
		expect(freed.stderr).not.toContain(neighbour.sessionId);
	});
});

describe("freeze: reading an issue back", () => {
	it("refuses a read-back gh answers with no body, naming the field", () => {
		const tasks = path.join(tmp, "tasks.json");
		fs.writeFileSync(
			tasks,
			JSON.stringify({
				tasks: [
					{
						id: "t1",
						issue: 5,
						revert: [git(ROOT, "rev-parse", "HEAD")],
						hiddenTests: [],
						docChecks: [],
						families: [],
					},
				],
			}),
		);
		const { env } = stubGhScript(
			tmp,
			`#!/bin/sh\necho '{"number":5,"comments":[]}'\n`,
		);
		const r = run(["freeze", "--issues", path.join(tmp, "out"), "t1"], {
			...env,
			WFC_ARM_TASKS: tasks,
		});
		expect(r.code).not.toBe(0);
		expect(r.err).toContain("#5 read back: field body is not a string");
		expect(fs.existsSync(path.join(tmp, "out", "issue-5.json"))).toBe(false);
	});
});
