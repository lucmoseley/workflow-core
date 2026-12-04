import cp from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { main } from "../run-vitest.js";
import { defineTemplate, mkDirOutsideRepo } from "./git-fixture.ts";
import { dirs, fakeChild, repoTemplate } from "./run-vitest-testkit.ts";

export const touchedTemplate = defineTemplate((dir) => {
	repoTemplate.instantiate(dir);
	const files: Record<string, string> = {
		"lib/a.js": "module.exports = 1;\n",
		"lib/a.test.ts": 'import a from "./a.js";\n',
		"lib/h.js": 'module.exports = require("./a.js");\n',
		"lib/chain.test.ts": 'const h = require("./h.js");\n',
		"package.json": '{ "name": "x" }\n',
	};
	for (const [f, text] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
		fs.writeFileSync(path.join(dir, f), text);
	}
	const git = (...args: string[]) =>
		cp.execFileSync("git", args, {
			cwd: dir,
			stdio: "ignore",
		});
	git("add", ".");
	git("commit", "-qm", "units");
});

export function touchedRepo() {
	const dir = mkDirOutsideRepo("runvitest-");
	dirs.push(dir);
	return touchedTemplate.instantiate(dir);
}

export const launch = async (
	dir: string,
	edges: () => Record<string, string[]> = () => ({}),
	argv: string[] = [],
	extra: Record<string, unknown> = {},
) => {
	const out = {
		text: "",
		write: (s: string) => {
			out.text += s;
		},
	};
	const spawned: { args: string[]; env: Record<string, string> }[] = [];
	const code = await main(argv, {
		root: dir,
		loadEdges: edges,
		renderEdges: edges,
		out,
		err: { write: () => true },
		spawnFn: (
			_bin: string,
			args: string[],
			opts: { env: Record<string, string> },
		) => {
			spawned.push({ args, env: opts.env });
			return fakeChild({ code: 0 });
		},
		...extra,
	});
	return { code, out: out.text, spawned };
};

export const boundReaders = Array.from(
	{ length: 121 },
	(_, i) => `lib/r${String(i).padStart(3, "0")}.test.ts`,
);
export const boundTemplate = defineTemplate((dir) => {
	touchedTemplate.instantiate(dir);
	for (const f of boundReaders)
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
