// @vitest-environment node
// full-sweep-only: #1886

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { buildTree } from "./plugin-tree.js";
import { readFiles, tmp } from "./plugin-tree-testkit.ts";

const CORE = path.resolve(__dirname, "../..");

describe("the tree rendered from the core", () => {
	it("never ships a live pre-commit-gate-harness test fixture", () => {
		const fixtureName = `__precommit-gate-harness-test-fixture-${process.pid}.js`;
		const fixturePath = path.join(CORE, "scripts", fixtureName);
		fs.writeFileSync(fixturePath, "process.exit(0);\n");
		try {
			const out = path.join(tmp, "out");
			buildTree(CORE, out);
			expect(readFiles(out)).not.toContain(`scripts/${fixtureName}`);
		} finally {
			fs.rmSync(fixturePath, { force: true });
		}
	});

	it("skips the fixture by name rather than touching it, even where it is deleted between listing and reaching it", () => {
		const fixtureName = `__precommit-gate-harness-test-fixture-${process.pid}.js`;
		const fixturePath = path.join(CORE, "scripts", fixtureName);
		const scriptsDir = path.join(CORE, "scripts");
		fs.writeFileSync(fixturePath, "process.exit(0);\n");
		const realReaddirSync = fs.readdirSync.bind(fs);
		const spy = vi
			.spyOn(fs, "readdirSync")
			.mockImplementation((dir: fs.PathLike, opts?: unknown) => {
				const forward = realReaddirSync as unknown as (
					dir: fs.PathLike,
					opts?: unknown,
				) => ReturnType<typeof fs.readdirSync>;
				const listing = forward(dir, opts);
				if (dir === scriptsDir && Array.isArray(listing)) {
					fs.rmSync(fixturePath, { force: true });
				}
				return listing;
			});
		try {
			const out = path.join(tmp, "out");
			expect(() => buildTree(CORE, out)).not.toThrow();
			expect(readFiles(out)).not.toContain(`scripts/${fixtureName}`);
		} finally {
			spy.mockRestore();
			fs.rmSync(fixturePath, { force: true });
		}
	});
});
