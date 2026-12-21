// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { NODE_MODULES, ROOT, run, tmp } from "./lib/arm-tasks-testkit.ts";
import { stubGhScript } from "./lib/gh-stub.ts";
import { REGENERATED_FILES } from "./lib/regenerated-files.js";
import { gitTrimmedIn as git } from "./lib/repo-tree-testkit.ts";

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
		spawnSync("git", ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`], {
			cwd: ROOT,
		}).status === 0;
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
