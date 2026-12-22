// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { selectTouched } from "./touched-tests.js";
import {
	BYSTANDER,
	buildRepo,
	CHECKER_ONLY_EDGES,
	COPIES,
	dirs,
	EDGES,
	failing,
	GUARD,
	GUARD_CHECKERS,
	MANIFEST,
	type Options,
	PY_READER,
	READER,
	SURFACE,
	SURFACE_CHECKER,
	select,
	uncollectedIn,
} from "./touched-tests-testkit.ts";

let shared: string;

beforeAll(() => {
	shared = buildRepo();
	dirs.pop();
});

afterAll(() => fs.rmSync(shared, { recursive: true, force: true }));

const resolve = (
	changed: string[],
	edges: () => Record<string, string[]> = () => EDGES,
) => select(shared, changed, { loadEdges: edges, renderEdges: edges });

const resolvePy = (
	changed: string[],
	edges: () => Record<string, string[]> = () => EDGES,
) =>
	select(shared, changed, {
		suite: "pytest",
		loadEdges: edges,
		renderEdges: edges,
	});

describe("selectTouched", () => {
	it("selects an edited test", () => {
		const { files, banner } = resolve(["lib/other.test.ts"]);
		expect(files).toEqual(["lib/other.test.ts"]);
		expect(banner).not.toContain("FELL BACK");
		expect(uncollectedIn(banner)).toEqual([]);
	});

	it("selects a direct importer and excludes a transitive one", () => {
		const { files } = resolve(["lib/a.js"]);
		expect(files).toEqual(["lib/a.test.ts"]);
		expect(files).not.toContain("lib/chain.test.ts");
	});

	it("selects a bare side-effect importer", () => {
		expect(resolve(["lib/setup.js"]).files).toEqual(["lib/setup.test.ts"]);
	});

	it("selects the importers of a deleted module", () => {
		const dir = buildRepo();
		fs.rmSync(path.join(dir, "lib/a.js"));
		expect(select(dir, ["lib/a.js"]).files).toEqual(["lib/a.test.ts"]);
	});

	it("selects a direct reader of a document off the manifest", () => {
		expect(resolve(["doc.md"]).files).toEqual(["doc.test.ts"]);
	});

	it("takes readers the tree renders beside the committed manifest", () => {
		const { files } = select(shared, ["doc.md"], {
			loadEdges: () => ({}),
		});
		expect(files).toEqual(["doc.test.ts"]);
	});

	it("falls back to edited tests and same-stem siblings, .spec. ones included, where the manifest will not render, and says so (#3012)", () => {
		const { files, banner } = resolve(["lib/a.js", "doc.test.ts"], failing);
		expect(files).toEqual([
			"doc.test.ts",
			"lib/a.extra.test.ts",
			"lib/a.spec.ts",
			"lib/a.test.ts",
		]);
		expect(banner).toMatch(/FELL BACK.*render failed/);
	});

	it("selects nothing where no test is edited, imports or reads a changed path", () => {
		expect(resolve(["README.md", "lib/gone.js"]).files).toEqual([]);
	});

	it("selects an edited pytest file on pytest's route, and no JS test", () => {
		const { files, banner } = resolvePy([
			"scripts/m/test_other.py",
			"lib/other.test.ts",
		]);
		expect(files).toEqual(["scripts/m/test_other.py"]);
		expect(banner).not.toContain("FELL BACK");
		expect(uncollectedIn(banner)).toEqual([]);
	});

	it("selects a pytest file importing a changed module, and excludes a transitive one", () => {
		const { files } = resolvePy(["scripts/m/scan.py"]);
		expect(files).toEqual(["scripts/m/test_scan.py"]);
		expect(files).not.toContain("scripts/m/test_wrap.py");
	});

	it("selects a pytest file importing a changed submodule from its package", () => {
		expect(resolvePy(["scripts/pkg/mod.py"]).files).toEqual([
			"scripts/m/test_pkg.py",
		]);
	});

	it("selects a pytest file importing a changed module relatively", () => {
		expect(resolvePy(["scripts/m/near.py"]).files).toEqual([
			"scripts/m/test_rel.py",
		]);
	});

	it("selects a pytest file naming a changed script by path, and none for a same-named script elsewhere", () => {
		expect(resolvePy(["scripts/m/run.py"]).files).toEqual([
			"scripts/m/test_run.py",
		]);
		expect(resolvePy(["scripts/m/sub/load.py"]).files).toEqual([
			"scripts/m/test_load.py",
		]);
		expect(resolvePy(["scripts/elsewhere/run.py"]).files).toEqual([]);
	});

	it("selects a pytest file naming a changed file by its path from the repo root (#6060)", () => {
		expect(resolvePy(["plan/state.json"]).files).toEqual([
			"scripts/m/test_state.py",
		]);
	});

	it("keeps pytest's lexical edges where the manifest will not render", () => {
		expect(
			resolvePy(["scripts/pkg/mod.py", "scripts/m/run.py"], failing).files,
		).toEqual(["scripts/m/test_pkg.py", "scripts/m/test_run.py"]);
	});

	it("falls back on pytest's route to test_<stem>.py and <stem>_test.py beside a changed <stem>.py (#3170)", () => {
		const { files, banner } = resolvePy(["scripts/m/scan.py"], failing);
		expect(files).toEqual(["scripts/m/scan_test.py", "scripts/m/test_scan.py"]);
		expect(banner).toMatch(/FELL BACK.*render failed/);
	});

	describe("keeps each route to what its runner collects (#2952)", () => {
		const Py = [
			"tools/test_x.py",
			"scripts/m/x_test.py",
			"scripts/.hidden/test_h.py",
			"scripts/m/test_other.py",
		];
		const pyRepo = (
			config: Record<string, string>,
			execFn?: Options["execFn"],
		) => {
			const dir = buildRepo();
			for (const [f, text] of Object.entries(config))
				fs.writeFileSync(path.join(dir, f), text);
			for (const f of Py) {
				fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
				fs.writeFileSync(path.join(dir, f), "import os\n");
			}
			return select(dir, Py, {
				suite: "pytest",
				...(execFn ? { execFn } : {}),
			});
		};

		it.each([
			[
				"pytest.ini",
				"[pytest]\ntestpaths =\n  scripts\npython_files = test_*.py\n",
			],
			[
				"tox.ini",
				"[tox]\n[pytest]\ntestpaths = scr*\npython_files = test_*.py\n",
			],
			[
				"pyproject.toml",
				'[tool.pytest.ini_options]\ntestpaths = ["scripts"]\npython_files = "test_*.py"\n',
			],
		])(
			"drops a pytest file outside %s's testpaths, python_files or a default norecursedirs",
			(file, text) => {
				const { files, banner } = pyRepo({ [file]: text });
				expect(files).toEqual(["scripts/m/test_other.py"]);
				expect(banner).not.toContain("FELL BACK");
				expect(uncollectedIn(banner)).toEqual([
					"scripts/.hidden/test_h.py",
					"scripts/m/x_test.py",
					"tools/test_x.py",
				]);
			},
		);

		it("throws where a pytest config is present but unreadable, never falling back to the defaults", () => {
			const dir = buildRepo();
			fs.mkdirSync(path.join(dir, "pytest.ini"));
			expect(() =>
				select(dir, ["scripts/m/test_other.py"], { suite: "pytest" }),
			).toThrow(/EISDIR/);
		});

		it("reads pyproject.toml through the python WFC_PYTHON names", () => {
			const fake = "/opt/fake/python3";
			vi.stubEnv("WFC_PYTHON", fake);
			const ran: string[] = [];
			const { files } = pyRepo(
				{ "pyproject.toml": "[tool.pytest.ini_options]\n" },
				(cmd: unknown, args: unknown, opts: unknown) => {
					if (cmd !== fake)
						return execFileSync(
							cmd as string,
							args as string[],
							opts as object,
						);
					ran.push(cmd);
					return '{"testpaths": ["tools"]}';
				},
			);
			expect(ran).toEqual([fake]);
			expect(files).toEqual(["tools/test_x.py"]);
		});

		it("keeps every default-named pytest file where no config sets testpaths", () => {
			expect(pyRepo({}).files).toEqual([
				"scripts/m/test_other.py",
				"scripts/m/x_test.py",
				"tools/test_x.py",
			]);
		});

		const vitestRepo = () => {
			const dir = buildRepo();
			fs.symlinkSync(
				fileURLToPath(new URL("../../node_modules", import.meta.url)),
				path.join(dir, "node_modules"),
			);
			fs.writeFileSync(
				path.join(dir, "vitest.config.ts"),
				'export default { test: { exclude: ["**/node_modules/**", "lib/other.test.ts"] } };\n',
			);
			return dir;
		};

		it("drops a JS test vitest.config.ts excludes", () => {
			const { files, banner } = select(vitestRepo(), [
				"lib/other.test.ts",
				"lib/a.test.ts",
			]);
			expect(files).toEqual(["lib/a.test.ts"]);
			expect(banner).not.toContain("FELL BACK");
			expect(uncollectedIn(banner)).toEqual(["lib/other.test.ts"]);
		});

		it("throws, naming both causes, where the collection cannot be read in the fallback", () => {
			expect(() =>
				select(vitestRepo(), ["lib/a.test.ts"], {
					loadEdges: failing,
					execFn: () => {
						throw new Error("list failed");
					},
				}),
			).toThrow(/list failed.*render failed/);
		});
	});

	it("drops an edited test the disk no longer holds", () => {
		const dir = buildRepo();
		fs.rmSync(path.join(dir, "lib/other.test.ts"));
		expect(select(dir, ["lib/other.test.ts"]).files).toEqual([]);
	});
});

describe("selectTouched's changed paths", () => {
	const edges = () => EDGES;

	it("adds no untracked file of the tree to an own set that carries its own (#2958)", () => {
		const dir = buildRepo();
		fs.writeFileSync(path.join(dir, "scripts/m/test_new.py"), "import os\n");
		const { changed, files } = selectTouched(dir, {
			suite: "pytest",
			ownWork: {
				paths: ["scripts/m/scan.py"],
				dropped: [],
				carriesUntracked: true,
			},
			loadEdges: edges,
			renderEdges: edges,
		});
		expect(changed).toEqual(["scripts/m/scan.py"]);
		expect(files).not.toContain("scripts/m/test_new.py");
	});

	it("adds the tree's untracked files to an own set that does not carry them", () => {
		const dir = buildRepo();
		fs.writeFileSync(path.join(dir, "scripts/m/test_new.py"), "import os\n");
		const { changed } = selectTouched(dir, {
			suite: "pytest",
			ownWork: { paths: ["scripts/m/scan.py"], dropped: [] },
			loadEdges: edges,
			renderEdges: edges,
		});
		expect(changed).toEqual(["scripts/m/scan.py", "scripts/m/test_new.py"]);
	});
});

describe("a checker-only file selects its checker tests alone (#4967)", () => {
	let tree: string;
	beforeAll(() => {
		tree = buildRepo("checkerOnly");
		dirs.pop();
	});
	afterAll(() => fs.rmSync(tree, { recursive: true, force: true }));

	const pick = (changed: string[], options: Options = {}, dir: string = tree) =>
		select(dir, changed, {
			loadEdges: () => CHECKER_ONLY_EDGES,
			renderEdges: () => CHECKER_ONLY_EDGES,
			...options,
		});

	it.each([
		[GUARD, GUARD_CHECKERS, [BYSTANDER, READER]],
		[MANIFEST, [COPIES], [BYSTANDER]],
		[SURFACE, [SURFACE_CHECKER, COPIES], [BYSTANDER, READER]],
	])(
		"%s changed alone selects only its checker tests and returns its other readers as left out",
		(file, checkers, readers) => {
			const { files, leftOut } = pick([file]);
			expect(files).toEqual(checkers);
			expect(leftOut).toEqual(readers);
		},
	);

	it("keeps a reader that also imports another changed path", () => {
		const { files, leftOut } = pick([GUARD, "scripts/unit.js"]);
		expect(files).toEqual([...GUARD_CHECKERS, READER]);
		expect(leftOut).toEqual([BYSTANDER]);
	});

	it("keeps a reader that also reads another changed path off the manifest", () => {
		const { files, leftOut } = pick([GUARD, "notes.md"]);
		expect(files).toEqual([BYSTANDER, ...GUARD_CHECKERS]);
		expect(leftOut).toEqual([READER]);
	});

	it("keeps a reader the session edited", () => {
		const { files, leftOut } = pick([GUARD, BYSTANDER]);
		expect(files).toEqual([BYSTANDER, ...GUARD_CHECKERS]);
		expect(leftOut).toEqual([READER]);
	});

	it("leaves out a reader of two checker-only files changed together, and keeps one's checker that reads the other", () => {
		const { files, leftOut } = pick([MANIFEST, SURFACE]);
		expect(files).toEqual([SURFACE_CHECKER, COPIES]);
		expect(leftOut).toEqual([BYSTANDER, READER]);
	});

	it("selects every reader of a path outside the table, leaving nothing out", () => {
		const { files, leftOut, banner } = pick(["notes.md", "scripts/unit.js"]);
		expect(files).toEqual([BYSTANDER, READER]);
		expect(leftOut).toEqual([]);
		expect(banner).not.toContain("LEFT TO THE LANDER");
	});

	it("selects no pytest file naming a checker-only file in a string literal by that file's change alone", () => {
		const { files, leftOut, banner } = pick([SURFACE], { suite: "pytest" });
		expect(files).toEqual([]);
		expect(leftOut).toEqual([PY_READER]);
		expect(banner).toContain("LEFT TO THE LANDER — 1 test file(s)");
		expect(banner).toMatch(/NO TOUCHED TESTS.*left to the lander/);
	});

	it("keeps that pytest file where the session edited it", () => {
		const { files, leftOut } = pick([SURFACE, PY_READER], {
			suite: "pytest",
		});
		expect(files).toEqual([PY_READER]);
		expect(leftOut).toEqual([]);
	});

	it("cuts nothing in the same-stem-sibling fallback: lexical readers and siblings stay selected", () => {
		const broken = { loadEdges: failing, renderEdges: failing };
		const py = pick([SURFACE], { suite: "pytest", ...broken });
		expect(py.files).toEqual([PY_READER]);
		expect(py.leftOut).toEqual([]);
		expect(py.banner).toContain("FELL BACK");
		expect(py.banner).not.toContain("LEFT TO THE LANDER");
		const js = pick([GUARD, "scripts/unit.js"], broken);
		expect(js.files).toEqual([READER]);
		expect(js.leftOut).toEqual([]);
	});

	it("says in one banner block how many tests were left out, which files would have selected them, and that the lander runs them", () => {
		const { banner } = pick([GUARD, MANIFEST, "scripts/unit.js"]);
		const blocks = banner
			.split("\n")
			.filter((l: string) => l.startsWith("LEFT TO THE LANDER"));
		expect(blocks).toHaveLength(1);
		expect(blocks[0]).toContain("1 test file(s)");
		expect(blocks[0]).toContain(`${GUARD}, ${MANIFEST}`);
		expect(blocks[0]).toMatch(/lander's full suite runs these/);
		expect(banner).toContain("TOUCHED TESTS ONLY");
	});

	it("counts no left-out test the runner does not collect", () => {
		const dir = buildRepo("checkerOnly");
		fs.writeFileSync(
			path.join(dir, "pytest.ini"),
			"[pytest]\npython_files = check_*.py\n",
		);
		const { leftOut, banner } = pick([SURFACE], { suite: "pytest" }, dir);
		expect(leftOut).toEqual([]);
		expect(banner).not.toContain("LEFT TO THE LANDER");
	});

	it("selects a checker-only file's readers as any other's in a tree holding none of its checker tests", () => {
		const { files, leftOut } = pick(
			[MANIFEST],
			{},
			buildRepo("withoutChecker"),
		);
		expect(files).toEqual([BYSTANDER]);
		expect(leftOut).toEqual([]);
	});
});
