import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { payloadsOf, replaySettled } from "./census-replay.mts";
import { NO_CEILING } from "./git-ceiling.js";
import { identityRepoTemplate } from "./git-fixture.ts";
import { gitIn, writeIn } from "./repo-tree-testkit.ts";

export let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "census-replay-test-"));
	identityRepoTemplate(dir);
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

export const commit = (file: string, body: string) => {
	writeIn(dir, file, body);
	gitIn(dir, "add", "-A");
	gitIn(dir, "commit", "-q", "-m", file);
};

export const buildEchoing = (name: string, script: string, extra = {}) => ({
	name,
	argv: ["node", "-e", script],
	stdin: "",
	...extra,
});

export const shaOf = (rev: string) => gitIn(dir, "rev-parse", rev).trim();

export const named = (moved: Record<string, { name: string }[]>) =>
	Object.fromEntries(
		Object.entries(moved).map(([rel, at]) => [rel, at.map((m) => m.name)]),
	);

export const settle = (payloads: unknown[], anchor = shaOf("HEAD^")) =>
	replaySettled(
		dir,
		{ sha: shaOf("HEAD"), rev: "HEAD" },
		{
			"scripts/guard.js": {
				anchor,
				payloads: payloadsOf("scripts/guard.js", payloads),
			},
		},
		{ ceiling: NO_CEILING },
	).moved;

export const replay = (payloads: unknown[], anchor = shaOf("HEAD^")) =>
	named(settle(payloads, anchor));
