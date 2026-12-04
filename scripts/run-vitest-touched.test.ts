// @vitest-environment node

import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { defineTemplate, mkDirOutsideRepo } from "./lib/git-fixture.ts";
import {
	dirs,
	FULL_FLAG,
	isolateEach,
	qdir,
	readJsonl,
} from "./lib/run-vitest-testkit.ts";
import {
	launch,
	touchedRepo,
	touchedTemplate,
} from "./lib/run-vitest-touched-testkit.ts";
import { readLaunch } from "./lib/suite-handoff.js";
import { WHOLE_SLOT_BOUND } from "./lib/whole-slot-bound-fixture.ts";

isolateEach();

const BOUND_READERS = Array.from(
	{ length: WHOLE_SLOT_BOUND },
	(_, i) => `lib/r${String(i).padStart(3, "0")}.test.ts`,
);

const boundTemplate = defineTemplate((dir) => {
	touchedTemplate.instantiate(dir);
	for (const f of BOUND_READERS)
		fs.writeFileSync(path.join(dir, f), 'import a from "./a.js";\n');
	for (const args of [
		["add", "."],
		["commit", "-qm", "readers"],
	])
		cp.execFileSync("git", args, {
			cwd: dir,
			stdio: "ignore",
		});
});

describe("the bare run takes only the touched tests (#2930)", () => {
	it("hands a selection over the bound's 120 files to the run's record with boundedFrom and every file left out, its planned count 120 (#5878)", async () => {
		const dir = mkDirOutsideRepo("runvitest-");
		dirs.push(dir);
		boundTemplate.instantiate(dir);
		fs.appendFileSync(path.join(dir, "lib/a.js"), "// edit\n");
		const { out, spawned } = await launch(dir);
		expect(spawned).toHaveLength(1);
		expect(out).toContain(
			"this work selects 122 test files, over the touched run's bound of 120",
		);
		expect(readLaunch(spawned[0].env)).toMatchObject({
			touched: true,
			resolvedFiles: 120,
			boundedFrom: 122,
			leftOut: BOUND_READERS.slice(-2),
		});
	});

	it("launches exactly the resolved files, no transitive importer, and never widens on a dependency root", async () => {
		const dir = touchedRepo();
		fs.appendFileSync(path.join(dir, "lib/a.js"), "// edit\n");
		fs.writeFileSync(path.join(dir, "package.json"), '{ "name": "y" }\n');
		const { code, out, spawned } = await launch(dir);
		expect(code).toBe(0);
		expect(spawned).toHaveLength(1);
		const { args, env } = spawned[0];
		expect(args).toEqual([
			"run",
			"--maxWorkers=1",
			"--passWithNoTests",
			"lib/a.test.ts",
		]);
		expect(readLaunch(env)).toMatchObject({
			touched: true,
			admissible: false,
			full: null,
		});
		expect(out).toContain("TOUCHED TESTS ONLY");
		expect(out).not.toContain("ESCALATED");
	});

	it.each([
		[["lib/a.test.ts", "lib/chain.test.ts"], ["--maxWorkers=2"]],
		[Array.from({ length: 5 }, (_, i) => `lib/t${i}.test.ts`), []],
		[["-t", "foo"], []],
		[["--maxWorkers=1", "lib/a.test.ts", "lib/chain.test.ts"], []],
	])("a run of %j adds the workers flag %j (#2935)", async (argv, flag) => {
		const dir = touchedRepo();
		fs.appendFileSync(path.join(dir, "lib/a.test.ts"), "// edit\n");
		const { spawned } = await launch(dir, () => ({}), argv);
		expect(spawned).toHaveLength(1);
		const added = spawned[0].args.slice(1, 1 + flag.length);
		expect(added).toEqual(flag);
		expect(
			spawned[0].args.filter((w) => w.startsWith("--maxWorkers")),
		).toHaveLength(
			argv.some((w) => w.startsWith("--maxWorkers")) ? 1 : flag.length,
		);
	});

	it("logs a queued touched run's exit under its kind (#2935)", async () => {
		const dir = touchedRepo();
		fs.appendFileSync(path.join(dir, "lib/a.js"), "// edit\n");
		const queueLog = path.join(qdir(), "exits.jsonl");
		const { spawned } = await launch(dir, () => ({}), ["--queue"], {
			gate: () => null,
			queueDir: qdir(),
			queueLog,
		});
		expect(spawned).toHaveLength(1);
		expect(readJsonl(queueLog)).toMatchObject([
			{ reason: "opened", kind: "touched", slotFree: true },
		]);
	});

	it("carries no whole slot for a 200-file named run (#2935)", async () => {
		const dir = touchedRepo();
		const named = Array.from({ length: 200 }, (_, i) => `lib/t${i}.test.ts`);
		const { spawned } = await launch(dir, () => ({}), named);
		expect(readLaunch(spawned[0].env)).toMatchObject({
			resolvedFiles: 200,
			wholeSlot: false,
		});
	});

	it("falls back to same-stem siblings, said, keeping direct importers, where the read graph will not render", async () => {
		const dir = touchedRepo();
		fs.appendFileSync(path.join(dir, "lib/h.js"), "// edit\n");
		const { spawned, out } = await launch(dir, () => {
			throw new Error("render failed");
		});
		expect(spawned).toHaveLength(1);
		expect(spawned[0]?.args.at(-1)).toBe("lib/chain.test.ts");
		expect(out).toContain("FELL BACK TO SAME-STEM SIBLINGS");
		expect(out).not.toContain("ESCALATED");
	});

	describe("with a checker-only file in the session's diff (#4967)", () => {
		const Anchors = "scripts/instruction-surface-anchors.json";
		const Checker = "scripts/check-instruction-surface.test.ts";
		const Reader = "lib/reader.test.ts";
		const buildEdges = () => ({ [Anchors]: [Checker, Reader] });
		const anchorsTemplate = defineTemplate((dir) => {
			touchedTemplate.instantiate(dir);
			fs.mkdirSync(path.join(dir, "scripts"));
			for (const f of [Anchors, Checker, Reader])
				fs.writeFileSync(path.join(dir, f), "export {};\n");
			const git = (...args: string[]) =>
				cp.execFileSync("git", args, {
					cwd: dir,
					stdio: "ignore",
				});
			git("add", ".");
			git("commit", "-qm", "anchors");
		});
		function regenerated() {
			const dir = mkDirOutsideRepo("runvitest-");
			dirs.push(dir);
			anchorsTemplate.instantiate(dir);
			fs.appendFileSync(path.join(dir, Anchors), "// regenerated\n");
			return dir;
		}

		it("launches its checker test alone, says what was left to the lander and hands the list to the run's record", async () => {
			const { out, spawned } = await launch(regenerated(), buildEdges);
			expect(spawned).toHaveLength(1);
			expect(spawned[0].args.slice(-2)).toEqual(["--passWithNoTests", Checker]);
			expect(out).toContain("LEFT TO THE LANDER — 1 test file(s)");
			expect(readLaunch(spawned[0].env)).toMatchObject({
				touched: true,
				leftOut: [Reader],
			});
		});

		it("lists the reader left out on the ledger line of a run whose only selected test vitest does not collect", async () => {
			const dir = regenerated();
			fs.writeFileSync(path.join(dir, "vitest.config.ts"), "export {};\n");
			const { execFileSync } = cp;
			const { code, out, spawned } = await launch(dir, buildEdges, [], {
				execFn: (cmd: string, args: string[], opts: object) =>
					args[0] === "list" ? `${Reader}\n` : execFileSync(cmd, args, opts),
			});
			expect(code).toBe(0);
			expect(spawned).toEqual([]);
			expect(out).toContain("LEFT TO THE LANDER — 1 test file(s)");
			const ledger = path.join(dir, ".claude/tmp/markers/.test-runs.jsonl");
			expect(readJsonl(ledger).at(-1)).toMatchObject({
				kind: "touched",
				resolvedFiles: 0,
				leftOut: [Reader],
			});
		});

		it("carries an empty left-out list on a touched run that left nothing out", async () => {
			const dir = touchedRepo();
			fs.appendFileSync(path.join(dir, "lib/a.js"), "// edit\n");
			const { out, spawned } = await launch(dir);
			expect(out).not.toContain("LEFT TO THE LANDER");
			expect(readLaunch(spawned[0].env).leftOut).toEqual([]);
			expect(readLaunch(spawned[0].env).boundedFrom).toBeNull();
		});

		it("leaves a run naming its files as typed: the reader runs by name", async () => {
			const { out, spawned } = await launch(regenerated(), buildEdges, [
				Reader,
			]);
			expect(spawned).toHaveLength(1);
			expect(spawned[0].args.at(-1)).toBe(Reader);
			expect(spawned[0].args).not.toContain(Checker);
			expect(out).not.toContain("LEFT TO THE LANDER");
			expect(readLaunch(spawned[0].env).leftOut).toBeNull();
		});

		it("leaves the whole suite whole: `--full` hands vitest no file", async () => {
			const { out, spawned } = await launch(regenerated(), buildEdges, [
				`${FULL_FLAG}=other`,
			]);
			expect(spawned).toHaveLength(1);
			expect(spawned[0].args).not.toContain(Checker);
			expect(spawned[0].args).not.toContain(Reader);
			expect(out).not.toContain("LEFT TO THE LANDER");
			expect(readLaunch(spawned[0].env).leftOut).toBeNull();
		});
	});

	it("runs nothing and exits 0 on an empty selection, naming the lander", async () => {
		const dir = touchedRepo();
		fs.writeFileSync(path.join(dir, "notes.md"), "untested\n");
		const { code, out, spawned } = await launch(dir);
		expect(code).toBe(0);
		expect(spawned).toEqual([]);
		expect(out).toContain("NO TOUCHED TESTS");
		expect(out).toContain("The lander runs the full suite");
		const ledger = path.join(dir, ".claude/tmp/markers/.test-runs.jsonl");
		expect(readJsonl(ledger).at(-1)).toMatchObject({
			kind: "touched",
			resolvedFiles: 0,
			touchedBase: "merge-base",
		});
	});
});
