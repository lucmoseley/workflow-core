// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFullLaunchPlain } from "./full-launch-plain.js";
import { defineTemplate } from "./git-fixture.ts";
import { buildReadGraphTree } from "./repo-tree-testkit.ts";

const tree = defineTemplate(buildReadGraphTree);

let dir: string;

beforeEach(() => {
	dir = tree.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "full-launch-plain-")),
	);
	vi.stubEnv("WFC_READ_GRAPH_RENDERS", undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	fs.rmSync(dir, { recursive: true, force: true });
});

it("answers a plain --full from the committed graph, deriving nothing over a cold derive cache and writing nothing to the hook's stderr (#6797, #6918)", () => {
	const stderr = vi.spyOn(process.stderr, "write");
	expect(readFullLaunchPlain(["--full"], dir)).toEqual({ plain: true });
	expect(fs.existsSync(path.join(dir, ".git", "workflow-core"))).toBe(false);
	expect(stderr.mock.calls.map(([chunk]) => String(chunk)).join("")).toBe("");
});

it("reports a fault where the committed graph will not parse", () => {
	fs.writeFileSync(path.join(dir, "docs", "test-read-edges.json"), "{");
	expect(readFullLaunchPlain(["--full"], dir)).toHaveProperty("fault");
});

it("answers a --full narrowed by --project as not plain", () => {
	expect(readFullLaunchPlain(["--full", "--project=unit"], dir)).toEqual({
		plain: false,
	});
});
