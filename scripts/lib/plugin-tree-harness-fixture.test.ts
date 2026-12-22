// @vitest-environment node
// full-sweep-only: #1886

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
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
});
