// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { defineTemplate, mkScratchDir } from "./git-fixture.ts";
import type { TouchedBase } from "./test-pass-marker.js";
import { selectTouched } from "./touched-tests.js";
import {
	BYSTANDER,
	CHECKER_ONLY_EDGES,
	CHECKER_ONLY_FILES,
	dirs,
	EDGES,
	FILES,
	failing,
	GUARD,
	GUARD_CHECKERS,
	git,
	MANIFEST,
	MERGE_PARENTS_ENV,
	type Options,
	READER,
	seed,
	select,
	uncollectedIn,
} from "./touched-tests-testkit.ts";
import type { TimeBound } from "./touched-time-bound.mts";

describe("the base a touched selection takes (#5320)", () => {
	const commit = (dir: string, file: string, message: string) => {
		fs.appendFileSync(path.join(dir, file), "// more\n");
		git(dir, "add", file);
		git(dir, "commit", "-qm", message);
	};
	const branch =
		(
			paths: string[],
			files: Record<string, string> = FILES,
			own = ["lib/a.js", "doc.md"],
			edit = "// staged\n",
		) =>
		(dir: string) => {
			seed(dir, files);
			git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
			for (const f of own) commit(dir, f, `own ${f}`);
			for (const f of paths) {
				fs.appendFileSync(path.join(dir, f), edit);
				git(dir, "add", f);
			}
		};
	const fixture = defineTemplate({
		staged: branch(["lib/setup.js"]),
		clean: branch([]),
		stagedUnit: branch(["lib/a.js"]),
		uncollected: branch(
			["scripts/m/test_scan.py"],
			{ ...FILES, "pytest.ini": "[pytest]\npython_files = check_*.py\n" },
			undefined,
			"# staged\n",
		),
		checkerOnly: branch([GUARD], CHECKER_ONLY_FILES, ["scripts/unit.js"], "\n"),
	});
	const copy = (variant: string) => {
		const dir = mkScratchDir("touched-");
		dirs.push(dir);
		fixture.instantiate(dir, variant);
		return dir;
	};
	const at = (dir: string, from: TouchedBase, options = {}) =>
		selectTouched(dir, {
			from,
			ownWork: null,
			loadEdges: () => EDGES,
			renderEdges: () => EDGES,
			...options,
		});

	it("selects under `head` only what the staged paths reach, and under `merge-base` what all three commits' paths reach", () => {
		const dir = copy("staged");
		expect(at(dir, "head").files).toEqual(["lib/setup.test.ts"]);
		expect(at(dir, "merge-base").files).toEqual([
			"doc.test.ts",
			"lib/a.test.ts",
			"lib/setup.test.ts",
		]);
	});

	it("names the commit's changes over HEAD's short sha under `head`, and says the earlier commits answered for themselves", () => {
		const dir = copy("staged");
		const head = git(dir, "rev-parse", "HEAD");
		const { base, banner } = at(dir, "head");
		expect(base).toBe(head);
		expect(banner).toContain(
			`TOUCHED TESTS ONLY — 1 test file(s) this commit's changes over HEAD ${head.slice(0, 12)} edited`,
		);
		expect(banner).toContain(
			"The branch's earlier commits answered for themselves at their own commits, and the lander runs the full suite (#2930, #5320).",
		);
		expect(banner).not.toContain("your own work");
	});

	it("keeps the merge-base wording under `merge-base`", () => {
		const dir = copy("staged");
		const { base, banner } = at(dir, "merge-base");
		expect(banner).toContain(
			`TOUCHED TESTS ONLY — 3 test file(s) your own work since ${base.slice(0, 12)} edited, or that directly import or read a file it changed. The lander runs the full suite (#2930).`,
		);
	});

	it("takes an untracked file under `head`", () => {
		const dir = copy("clean");
		fs.writeFileSync(path.join(dir, "lib/new.test.ts"), "export {};\n");
		expect(at(dir, "head").files).toEqual(["lib/new.test.ts"]);
	});

	it("gives the no-touched-tests line worded for the commit where nothing changed over HEAD", () => {
		const dir = copy("clean");
		const head = git(dir, "rev-parse", "HEAD");
		const { files, banner } = at(dir, "head");
		expect(files).toEqual([]);
		expect(banner).toContain(
			`NO TOUCHED TESTS — no test file is edited, imports or reads a file this commit's changes over HEAD ${head.slice(0, 12)} changed, so nothing ran.`,
		);
	});

	it("keeps the checker-only rule under `head`: a staged checker-only file selects its checkers alone (#4967)", () => {
		const { files, leftOut } = selectTouched(copy("checkerOnly"), {
			from: "head",
			loadEdges: () => CHECKER_ONLY_EDGES,
			renderEdges: () => CHECKER_ONLY_EDGES,
		});
		expect(files).toEqual(GUARD_CHECKERS);
		expect(leftOut).toEqual([BYSTANDER, READER]);
	});

	it("keeps the collection filter under `head`: a staged test the runner does not collect is named, not run (#2952)", () => {
		const { files, banner } = at(copy("uncollected"), "head", {
			suite: "pytest",
		});
		expect(files).toEqual([]);
		expect(uncollectedIn(banner)).toEqual(["scripts/m/test_scan.py"]);
		expect(banner).toContain("every test file this commit's changes over HEAD");
	});

	it("falls back to the staged paths' same-stem siblings alone under `head`", () => {
		const { files, banner } = at(copy("stagedUnit"), "head", {
			loadEdges: failing,
			renderEdges: failing,
		});
		expect(files).toEqual([
			"lib/a.extra.test.ts",
			"lib/a.spec.ts",
			"lib/a.test.ts",
		]);
		expect(banner).toContain("FELL BACK");
	});
});

describe("a touched selection over 120 collected files is bounded (#5878)", () => {
	const pad = (i: number) => String(i).padStart(3, "0");
	const plainTest = (i: number) => `t/r${pad(i)}.test.ts`;
	const bigImporterTest = (i: number) => `f/s${pad(i)}.test.ts`;
	const bigImporterPyTest = (i: number) => `py/test_p${pad(i)}.py`;
	const span = (n: number, from = 0, name = plainTest) =>
		Array.from({ length: n }, (_, i) => name(from + i));
	const Sibling = "z/unit.test.ts";
	const PySibling = "py/test_pbig.py";
	const Checker = "scripts/lib/generated-rule-copies.test.ts";
	const ByChecker = "x/bystander.test.ts";
	const BoundFiles: Record<string, string> = {
		"hub.md": "# hub\n",
		"hub2.md": "# hub2\n",
		"narrow.md": "# narrow\n",
		"z/unit.js": "module.exports = 1;\n",
		[Sibling]: "export {};\n",
		"lib/big.js": "module.exports = 1;\n",
		"py/pbig.py": "B = 1\n",
		[PySibling]: "import pbig\n",
		[MANIFEST]: "{}\n",
		[Checker]: "export {};\n",
		[ByChecker]: "export {};\n",
		...Object.fromEntries(span(130).map((t) => [t, "export {};\n"])),
		...Object.fromEntries(
			span(130, 0, bigImporterTest).map((t) => [
				t,
				'import "../lib/big.js";\n',
			]),
		),
		...Object.fromEntries(
			span(130, 0, bigImporterPyTest).map((t) => [t, "import pbig\n"]),
		),
	};
	const fixture = defineTemplate((dir) => seed(dir, BoundFiles));
	let tree: string;
	beforeAll(() => {
		tree = mkScratchDir("touched-bound-");
		fixture.instantiate(tree);
	});
	afterAll(() => fs.rmSync(tree, { recursive: true, force: true }));

	const pick = (
		changed: string[],
		edges: Record<string, string[]>,
		options: Options = {},
	) =>
		select(tree, changed, {
			loadEdges: () => edges,
			renderEdges: () => edges,
			...options,
		});
	const boundLine = (banner: string) =>
		banner
			.split("\n")
			.filter((l) => l.startsWith("LEFT TO THE LANDER — this work selects"));

	it("runs a selection of exactly 120 unchanged, leaving nothing out", () => {
		const r = pick(["hub.md"], { "hub.md": span(120) });
		expect(r.files).toEqual(span(120));
		expect(r.leftOut).toEqual([]);
		expect(r.boundedFrom).toBeNull();
		expect(r.banner).not.toContain("LEFT TO THE LANDER");
	});

	it("keeps 120 of 121, leaves 1 to the lander, returns the pre-bound count and names all three counts in the banner", () => {
		const r = pick(["hub.md"], { "hub.md": span(121) });
		expect(r.files).toEqual(span(120));
		expect(r.leftOut).toEqual([plainTest(120)]);
		expect(r.boundedFrom).toBe(121);
		expect(boundLine(r.banner)).toEqual([
			"LEFT TO THE LANDER — this work selects 121 test files, over the touched run's bound of 120; the 120 nearest the change run, and the lander's full suite runs the other 1 (#5878):",
		]);
		expect(r.banner).toContain(`\n  ${plainTest(120)}\n`);
		expect(r.banner).toContain("TOUCHED TESTS ONLY — 120 test file(s)");
	});

	const buildMeasured = (files: number): TimeBound => ({
		files,
		secondsPerFile: 7.5,
		samples: 40,
		load1: 22,
		cores: 8,
		budgetS: 504,
		ceilingS: 840,
	});

	it("bounds the run at the files a measured time a file fits in the ceiling's budget, under 120, and names the measurement (#7864)", () => {
		const r = pick(
			["hub.md"],
			{ "hub.md": span(106) },
			{
				timeBound: () => buildMeasured(67),
			},
		);
		expect(r.files).toEqual(span(67));
		expect(r.leftOut).toEqual(span(39, 67));
		expect(r.boundedFrom).toBe(106);
		expect(boundLine(r.banner)).toEqual([
			"LEFT TO THE LANDER — this work selects 106 test files, over the 67 a touched run fits in 504 s, 60% of the 840 s suite ceiling, at 7.5 s a file: the p90 of 40 recent touched runs' time a file, scaled to load1 22.0 on 8 cores (#7864); the 67 nearest the change run, and the lander's full suite runs the other 39 (#5878):",
		]);
	});

	it("keeps the 120 bound where the measured time would admit more, or nothing is measured (#7864)", () => {
		for (const timeBound of [() => buildMeasured(400), () => null]) {
			const r = pick(["hub.md"], { "hub.md": span(121) }, { timeBound });
			expect(r.files).toEqual(span(120));
			expect(boundLine(r.banner)[0]).toContain(
				"over the touched run's bound of 120;",
			);
		}
	});

	it("runs every selected file, over either bound, where unbounded", () => {
		for (const timeBound of [() => null, () => buildMeasured(67)]) {
			const r = pick(
				["hub.md"],
				{ "hub.md": span(121) },
				{ timeBound, unbounded: true },
			);
			expect(r.files).toEqual(span(121));
			expect(r.leftOut).toEqual([]);
			expect(r.banner).not.toContain("LEFT TO THE LANDER");
		}
	});

	it("caps edited tests at the measured bound where they alone exceed it (#7864, #5995)", () => {
		const edited = span(5, 100);
		const r = pick(
			["hub.md", ...edited],
			{ "hub.md": span(106) },
			{
				timeBound: () => buildMeasured(3),
			},
		);
		expect(r.files).toHaveLength(3);
		expect(r.files.every((f) => edited.includes(f))).toBe(true);
		expect(boundLine(r.banner)[0]).toContain(
			", and 5 of them are tests it edited, so only the 3 of those nearest",
		);
	});

	it("gives the same files for the same tree and diff whatever order the changed paths and their readers arrive in", () => {
		const r = pick(["hub.md", "narrow.md"], {
			"hub.md": span(130),
			"narrow.md": [plainTest(129), plainTest(64)],
		});
		expect(
			pick(["narrow.md", "hub.md"], {
				"narrow.md": [plainTest(64), plainTest(129)],
				"hub.md": span(130).reverse(),
			}).files,
		).toEqual(r.files);
		expect(r.files).toEqual([...span(119), plainTest(129)]);
	});

	it("keeps a test the session edited, under the bound, where ranking would drop it", () => {
		const r = pick(["hub.md", plainTest(129)], { "hub.md": span(130) });
		expect(r.files).toEqual([...span(119), plainTest(129)]);
		expect(r.leftOut).toEqual(span(10, 119));
	});

	it("caps the edited tests at 120 where they alone exceed it, ranked as the rest are, leaving every other selected file out, worded for that case (#5995)", () => {
		const r = pick(["hub.md", "narrow.md", ...span(125)], {
			"hub.md": span(130),
			"narrow.md": [plainTest(124)],
		});
		expect(r.files).toEqual([...span(119), plainTest(124)]);
		expect(r.leftOut).toEqual([...span(5, 119), ...span(5, 125)]);
		expect(r.boundedFrom).toBe(130);
		expect(boundLine(r.banner)).toEqual([
			"LEFT TO THE LANDER — this work selects 130 test files, over the touched run's bound of 120, and 125 of them are tests it edited, so only the 120 of those nearest the change run and the lander's full suite runs the other 10 (#5878, #5995):",
		]);
	});

	it("ranks an edited same-stem sibling first among edited tests over the bound (#5995)", () => {
		const r = pick(["hub.md", "z/unit.js", Sibling, ...span(125)], {
			"hub.md": [...span(130), Sibling],
		});
		expect(r.files).toEqual([...span(119), Sibling]);
		expect(r.leftOut).toEqual(span(11, 119));
	});

	it("ranks a changed path's same-stem sibling above a test that only reads a changed path", () => {
		const r = pick(["hub.md", "z/unit.js"], {
			"hub.md": [...span(121), Sibling],
		});
		expect(r.files).toContain(Sibling);
		expect(r.leftOut).toEqual([plainTest(119), plainTest(120)]);
	});

	it("ranks a narrowly read path's reader above a hub's", () => {
		const r = pick(["hub.md", "narrow.md"], {
			"hub.md": span(130),
			"narrow.md": [plainTest(129)],
		});
		expect(r.files).toContain(plainTest(129));
		expect(r.leftOut).toEqual(span(10, 119));
	});

	it("breaks a specificity tie by the count of changed paths selecting a file, then by path", () => {
		const r = pick(["hub.md", "hub2.md"], {
			"hub.md": span(124),
			"hub2.md": span(124, 6),
		});
		expect(r.files).toEqual([...span(2), ...span(118, 6)]);
		expect(r.leftOut).toEqual([...span(4, 2), ...span(6, 124)]);
	});

	it("reports a checker-row cut and the bound as two lines, and unions both in leftOut", () => {
		const r = pick([MANIFEST, "hub.md"], {
			[MANIFEST]: [Checker, ByChecker],
			"hub.md": span(130),
		});
		expect(r.files).toEqual([Checker, ...span(119)]);
		expect(r.leftOut).toEqual([...span(11, 119), ByChecker]);
		expect(r.banner).toContain(
			`LEFT TO THE LANDER — 1 test file(s) that only ${MANIFEST} would select.`,
		);
		expect(boundLine(r.banner)).toHaveLength(1);
		expect(boundLine(r.banner)[0]).toContain("runs the other 11 (#5878)");
	});

	it("bounds the same-stem-sibling fallback", () => {
		const r = pick(
			["lib/big.js"],
			{},
			{ loadEdges: failing, renderEdges: failing },
		);
		expect(r.banner).toContain("FELL BACK");
		expect(r.files).toEqual(span(120, 0, bigImporterTest));
		expect(r.leftOut).toEqual(span(10, 120, bigImporterTest));
		expect(r.boundedFrom).toBe(130);
	});

	it("bounds and ranks a bare `npm run test:py` the same way, keeping its sibling-named test", () => {
		const r = pick(["py/pbig.py"], {}, { suite: "pytest" });
		expect(r.files).toEqual([...span(119, 0, bigImporterPyTest), PySibling]);
		expect(r.leftOut).toEqual(span(11, 119, bigImporterPyTest));
		expect(r.boundedFrom).toBe(131);
		expect(boundLine(r.banner)).toHaveLength(1);
	});

	describe("under `head` (#5320) and a merge's own content (#5334)", () => {
		let staged: string;
		beforeAll(() => {
			staged = mkScratchDir("touched-bound-");
			fixture.instantiate(staged);
			fs.appendFileSync(path.join(staged, "hub.md"), "more\n");
			git(staged, "add", "hub.md");
		});
		afterAll(() => fs.rmSync(staged, { recursive: true, force: true }));
		const at = (env: NodeJS.ProcessEnv) =>
			selectTouched(staged, {
				from: "head",
				env,
				loadEdges: () => ({ "hub.md": span(130) }),
				renderEdges: () => ({ "hub.md": span(130) }),
			});

		it("bounds the commit's changes over HEAD", () => {
			const { [MERGE_PARENTS_ENV]: _parents, ...env } = process.env;
			const r = at(env);
			expect(r.files).toEqual(span(120));
			expect(r.boundedFrom).toBe(130);
		});

		it("bounds a merge's own content", () => {
			const r = at({ [MERGE_PARENTS_ENV]: git(staged, "rev-parse", "HEAD") });
			expect(r.banner).toContain("this merge's own content");
			expect(r.files).toEqual(span(120));
			expect(r.leftOut).toEqual(span(10, 120));
		});
	});
});
