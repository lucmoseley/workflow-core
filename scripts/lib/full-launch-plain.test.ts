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

it("renders over a cold derive cache without writing to the hook's stderr, where a plain render says it derives every test (read-edges-cache.test.ts) (#6797)", () => {
	const stderr = vi.spyOn(process.stderr, "write");
	expect(readFullLaunchPlain(["--full"], dir)).toEqual({ plain: true });
	expect(stderr.mock.calls.map(([chunk]) => String(chunk)).join("")).toBe("");
	expect(
		fs.readdirSync(path.join(dir, ".git", "workflow-core", "read-edges")),
	).toHaveLength(1);
});
