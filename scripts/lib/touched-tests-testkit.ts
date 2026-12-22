import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll } from "vitest";
import type { ExecFn } from "./dirty-tree.js";
import { defineTemplate, mkScratchDir } from "./git-fixture.ts";
import { selectTouched } from "./touched-tests.js";
import type { TimeBound } from "./touched-time-bound.mts";

export const MERGE_PARENTS_ENV = "WFC_MERGE_PARENTS";

export const git = (dir: string, ...args: string[]) =>
	execFileSync(
		"git",
		["-c", "user.email=t@example.com", "-c", "user.name=t", ...args],
		{ cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
	).trim();

export const dirs: string[] = [];

afterEach(() => {
	while (dirs.length > 0)
		fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});

export const FILES: Record<string, string> = {
	"lib/a.js": "module.exports = 1;\n",
	"lib/setup.js": "globalThis.x = 1;\n",
	"lib/setup.test.ts": 'import "./setup.js";\n',
	"lib/a.test.ts": 'import a from "./a.js";\n',
	"lib/a.extra.test.ts": "export {};\n",
	"lib/a.spec.ts": "export {};\n",
	"lib/h.js": 'module.exports = require("./a.js");\n',
	"lib/chain.test.ts": 'const h = require("./h.js");\n',
	"lib/other.test.ts": "export {};\n",
	"doc.md": "# doc\n",
	"doc.test.ts": "export {};\n",
	"scripts/m/scan.py": "X = 1\n",
	"scripts/m/scan.test.ts": "export {};\n",
	"scripts/m/test_scan.py": "import os, scan as s\n",
	"scripts/m/scan_test.py": "import os\n",
	"scripts/m/wrap.py": "import scan\n",
	"scripts/m/test_wrap.py": "from wrap import X\n",
	"scripts/m/test_other.py": "import os\n",
	"scripts/pkg/__init__.py": "",
	"scripts/pkg/mod.py": "Y = 1\n",
	"scripts/m/test_pkg.py": "from pkg import (mod,\n  other)\n",
	"scripts/m/near.py": "W = 1\n",
	"scripts/m/test_rel.py": "from . import near\n",
	"scripts/m/run.py": "print(1)\n",
	"scripts/m/test_run.py": 'SCRIPT = HERE / "run.py"\n',
	"scripts/m/sub/load.py": "Z = 1\n",
	"scripts/m/test_load.py": 'spec(HERE / "sub" / "load.py")\n',
	"scripts/elsewhere/run.py": "print(2)\n",
	"plan/state.json": "{}\n",
	"scripts/m/test_state.py": 'STATE = Path("plan/state.json")\n',
};

export const EDGES = { "doc.md": ["doc.test.ts"] };

const seeded = defineTemplate({
	files: (dir) => seed(dir, FILES),
	checkerOnly: (dir) => seed(dir, CHECKER_ONLY_FILES),
	withoutChecker: (dir) => {
		const { [COPIES]: _copies, ...withoutChecker } = CHECKER_ONLY_FILES;
		seed(dir, withoutChecker);
	},
});

export function repo(
	variant: "files" | "checkerOnly" | "withoutChecker" = "files",
): string {
	const dir = mkScratchDir("touched-");
	dirs.push(dir);
	return seeded.instantiate(dir, variant);
}

export function seed(dir: string, files: Record<string, string>) {
	for (const [f, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
		fs.writeFileSync(path.join(dir, f), text);
	}
	git(dir, "init", "-q");
	git(dir, "add", ".");
	git(dir, "commit", "-qm", "root");
}

export let shared: string;

beforeAll(() => {
	shared = repo();
	dirs.pop();
});

afterAll(() => fs.rmSync(shared, { recursive: true, force: true }));

export interface Options {
	suite?: "vitest" | "pytest";
	loadEdges?: () => Record<string, string[]>;
	renderEdges?: () => Record<string, string[]>;
	timeBound?: () => TimeBound | null;
	execFn?: ExecFn;
}

export const select = (dir: string, changed: string[], options: Options = {}) =>
	selectTouched(dir, {
		ownWork: { paths: changed, dropped: [], carriesUntracked: true },
		loadEdges: () => EDGES,
		renderEdges: () => EDGES,
		...options,
	});

export const uncollectedIn = (banner: string) => {
	const lines = banner.split("\n");
	const at = lines.findIndex((l) => l.startsWith("NOT COLLECTED"));
	if (at === -1) return [];
	const rest = lines.slice(at + 1);
	const end = rest.findIndex((l) => !l.startsWith("  "));
	return rest.slice(0, end === -1 ? undefined : end).map((l) => l.trim());
};

export const failing = () => {
	throw new Error("render failed");
};

export const GUARD = ".claude/guard-registry-anchors.json";

export const MANIFEST = "docs/test-read-edges.json";

export const SURFACE = "scripts/instruction-surface-anchors.json";

export const GUARD_CHECKERS = [
	"scripts/check-guard-registry-carry-stale.test.ts",
	"scripts/check-guard-registry.test.ts",
	"scripts/lib/registry-anchors-merge.test.ts",
];

export const COPIES = "scripts/lib/generated-rule-copies.test.ts";

export const SURFACE_CHECKER = "scripts/check-instruction-surface.test.ts";

export const BYSTANDER = "scripts/bystander.test.ts";

export const READER = "scripts/reader.test.ts";

export const PY_READER = "scripts/test_anchors.py";

export const CHECKER_ONLY_FILES: Record<string, string> = {
	[GUARD]: "{}\n",
	[MANIFEST]: "{}\n",
	[SURFACE]: "{}\n",
	...Object.fromEntries(
		[...GUARD_CHECKERS, COPIES, SURFACE_CHECKER, BYSTANDER].map((t) => [
			t,
			"export {};\n",
		]),
	),
	"scripts/unit.js": "module.exports = 1;\n",
	[READER]: 'import "./unit.js";\n',
	[PY_READER]: 'ANCHORS = HERE / "instruction-surface-anchors.json"\n',
	"notes.md": "# notes\n",
};

export const CHECKER_ONLY_EDGES = {
	[GUARD]: [...GUARD_CHECKERS, BYSTANDER, READER],
	[MANIFEST]: [COPIES, BYSTANDER],
	[SURFACE]: [SURFACE_CHECKER, COPIES, BYSTANDER, READER],
	"notes.md": [BYSTANDER],
};
