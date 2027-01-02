// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { mkScratchDir } from "./lib/git-fixture.ts";
import { freshenSnapshotTree, renderDrift } from "./lib/manifest-freshen.js";
import { dirs, isolateEach } from "./lib/run-vitest-testkit.ts";
import { EDGES_FILE } from "./lib/test-pass-marker.js";

isolateEach();

describe("the read-edge manifest a snapshot run brings up to date first (#1860)", () => {
	it("snapshots the read-edge extractor among the render code this process loaded (#5579)", () => {
		const home = path.resolve(__dirname, "..");
		const tree = fs.mkdtempSync(path.join(os.tmpdir(), "render-drift-"));
		fs.cpSync(
			path.join(home, "scripts", "lib"),
			path.join(tree, "scripts", "lib"),
			{
				recursive: true,
			},
		);
		expect(renderDrift(tree, home)).toBeNull();
		for (const rel of [
			"scripts/lib/read-edges-render.js",
			"scripts/lib/test-read-edges.js",
			"scripts/lib/read-edges-manifest.mts",
		]) {
			const file = path.join(tree, rel);
			const text = fs.readFileSync(file, "utf8");
			fs.writeFileSync(file, `${text}\n// changed\n`);
			expect(renderDrift(tree, home)).toBe(rel);
			fs.writeFileSync(file, text);
		}
		fs.rmSync(tree, { recursive: true, force: true });
	});

	it("rewrites the snapshot's copy alone, and leaves the working tree's as it was (#8754)", () => {
		const root = mkScratchDir("freshen-snapshot-");
		const home = mkScratchDir("freshen-home-");
		dirs.push(root, home);
		for (const dir of [root, home]) {
			fs.mkdirSync(path.join(dir, "docs"), { recursive: true });
			fs.writeFileSync(path.join(dir, EDGES_FILE), "stale");
		}
		const err: string[] = [];
		const freshen = () =>
			freshenSnapshotTree(root, home, {
				render: () => ({ "docs/a.md": ["a.test.ts"] }),
				err: { write: (t: string) => err.push(t) },
			});
		expect(freshen()).toEqual({ "docs/a.md": ["a.test.ts"] });
		const read = (dir: string) =>
			fs.readFileSync(path.join(dir, EDGES_FILE), "utf8");
		expect(read(root)).toContain('"docs/a.md"');
		expect(read(home)).toBe("stale");
		expect(freshen()).toEqual({ "docs/a.md": ["a.test.ts"] });
		expect(err).toEqual([]);
	});
});
