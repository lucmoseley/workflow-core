// @vitest-environment node

import cp, { type ExecFileSyncOptions } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { expandChanged } from "./lib/changed-selection.js";
import { noop } from "./lib/noop.js";
import { present } from "./lib/present-testkit.ts";
import { isolateEach, repo } from "./lib/run-vitest-testkit.ts";

isolateEach();

describe("the paths vitest's related walk is handed, widened over require (#6638)", () => {
	const probe = "/tmp/wfc-vitest-probe-6638.mts";

	const writer = (dir: string) => (file: string, body: string) => {
		fs.mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
		fs.writeFileSync(path.join(dir, file), body);
	};

	const relatedFor = (
		root: string,
		changed: string[],
		argv: string[] = ["--changed"],
	) => {
		const written: Record<string, string> = {};
		expandChanged(argv, {
			root,
			bin: path.join(root, "node_modules", ".bin", "vitest"),
			execFn: (file: string, args: string[], opts: ExecFileSyncOptions) => {
				if (file !== "git") return "\n";
				if (args[0] === "diff") return `${changed.join("\n")}\n`;
				if (args.includes("--others") && !args.includes("--cached")) return "";
				return cp.execFileSync(file, args, opts);
			},
			fs: {
				readFileSync: (file: string) => fs.readFileSync(file, "utf8"),
				writeFileSync: (file: string, data: string) => {
					written[file] = data;
				},
				unlinkSync: noop,
			},
			probeConfig: probe,
			loadEdges: () => ({}),
			renderEdges: () => ({}),
			err: { write: () => true },
		});
		const related = present(
			present(written[probe]).match(/related: (\[[^\]]*\])/),
		)[1];
		return (JSON.parse(present(related)) as string[]).map((p) =>
			path.relative(root, p),
		);
	};

	it("selects a test that reaches the diff only through a CommonJS require", () => {
		expect(
			relatedFor(path.resolve(import.meta.dirname, ".."), [
				"scripts/lib/shell-parse.js",
			]),
		).toContain("scripts/lib/suite-concurrency.test.ts");
	});

	it("leaves out a vitest config that imports the diff, which would select the whole suite", () => {
		const dir = repo();
		const put = writer(dir);
		put("lib/leaf.js", "module.exports = 1;\n");
		put("lib/mid.js", 'module.exports = require("./leaf.js");\n');
		put("lib/mid.test.ts", 'import "./mid.js";\n');
		put("vitest.config.ts", 'import "./lib/leaf.js";\n');
		cp.execFileSync("git", ["add", "-A"], { cwd: dir });
		const got = relatedFor(dir, ["lib/leaf.js"]);
		expect(got).toEqual(
			expect.arrayContaining(["lib/leaf.js", "lib/mid.js", "lib/mid.test.ts"]),
		);
		expect(got).not.toContain("vitest.config.ts");
	});

	it("widens an adopted path however it is spelt, relative or absolute", () => {
		const dir = repo();
		const put = writer(dir);
		put("lib/leaf.js", "module.exports = 1;\n");
		put("lib/mid.test.ts", 'import "./leaf.js";\n');
		cp.execFileSync("git", ["add", "-A"], { cwd: dir });
		for (const spelt of ["./lib/leaf.js", path.join(dir, "lib/leaf.js")])
			expect(relatedFor(dir, [], ["--adopt", spelt])).toContain(
				"lib/mid.test.ts",
			);
	});

	it("follows no comment or type-only import, which loads nothing and would chain the setup file in", () => {
		const dir = repo();
		const put = writer(dir);
		put("lib/leaf.js", "module.exports = 1;\n");
		put("lib/doc.js", '/** @typedef {import("./leaf.js").T} T */\n');
		put("lib/typed.ts", 'import type { T } from "./leaf.js";\n');
		put("lib/real.ts", 'import "./leaf.js";\n');
		cp.execFileSync("git", ["add", "-A"], { cwd: dir });
		expect(relatedFor(dir, ["lib/leaf.js"]).sort()).toEqual([
			"lib/leaf.js",
			"lib/real.ts",
		]);
	});
});
