// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFailingOnly } from "./failing-only.mts";
import { launchEnv, readLaunch } from "./suite-handoff.js";
import { markerFrom, record, recordFailure } from "./test-pass-marker.js";

const SHA = "a".repeat(40);
const NAME = "counts (a) run $1";
const PATTERN = "(?:counts \\(a\\) run \\$1)$";
const BOTH = ["scripts/a.test.ts", "scripts/b.test.ts"];

let tree: string;
beforeEach(() => {
	tree = fs.mkdtempSync(path.join(os.tmpdir(), "failing-only-"));
	fs.mkdirSync(path.join(tree, "scripts"));
	for (const f of BOTH) fs.writeFileSync(path.join(tree, f), "");
});
afterEach(() => fs.rmSync(tree, { recursive: true, force: true }));

const buildScope = (over: Record<string, unknown> = {}) => ({
	modulesRun: 2,
	modulesTotal: 2,
	tests: 40,
	passed: 39,
	skipped: 0,
	failed: 1,
	failures: [
		{
			file: `${tree}/.claude/worktrees/isolated-9/scripts/b.test.ts`,
			tests: [NAME],
		},
	],
	...over,
});

const seedRed = (over: Record<string, unknown> = {}) =>
	recordFailure(
		{
			sha: SHA,
			at: "2026-12-14T10:00:00.000Z",
			sessionId: "s1",
			argv: [...BOTH, "--queue"],
			scope: buildScope(),
			...over,
		},
		{ root: tree },
	);

const read = (
	typed: string[],
	over: { lander?: boolean; session?: string } = {},
) =>
	readFailingOnly(typed, {
		session: "s1",
		lander: false,
		root: tree,
		treeRoot: tree,
		...over,
	});

describe("readFailingOnly (#7974)", () => {
	it("narrows a repeat of the session's red run to its failing file and an end-anchored, escaped name", () => {
		seedRed();
		const got = read(["--queue", "scripts/b.test.ts", "scripts/a.test.ts"]);
		expect(got?.argv).toEqual(["--queue", "scripts/b.test.ts", "-t", PATTERN]);
		expect(new RegExp(PATTERN).test(`suite ${NAME}`)).toBe(true);
		expect(got?.note).toContain("--all-selected");
	});

	it("narrows again on repeating a narrowed red, read through the launch record and marker", () => {
		const launch = readLaunch(
			launchEnv({ argv: ["scripts/b.test.ts", "-t", "x"], narrowedFrom: [] }),
		);
		const marker = markerFrom(null, { head: SHA, files: {} }, null, {
			scope: buildScope(),
			sessionId: "s1",
			argv: launch.argv,
			narrowedFrom: launch.narrowedFrom,
		});
		recordFailure(marker, { root: tree });
		expect(read([])?.argv).toEqual(["scripts/b.test.ts", "-t", PATTERN]);
	});

	it.each([
		["a different selection", ["scripts/a.test.ts"]],
		["a name filter of its own", [...BOTH, "-t", "x"]],
		["the opt-out", [...BOTH, "--all-selected"]],
		["a non-file selection word", [...BOTH, "scripts/lib"]],
		["a full run", [...BOTH, "--full=coverage"]],
	])("runs as typed on %s", (_why, typed) => {
		seedRed({ argv: BOTH });
		expect(read(typed)).toBeNull();
	});

	it("runs as typed after a red that was a full run", () => {
		seedRed({ argv: [...BOTH, "--full=coverage"] });
		expect(read(BOTH)).toBeNull();
	});

	it.each([
		["module errors", buildScope({ errors: 1 })],
		[
			"an unnamed test",
			buildScope({
				failures: [{ file: "scripts/b.test.ts", tests: ["(unnamed test)"] }],
			}),
		],
		[
			"a file outside the tree",
			buildScope({
				failures: [{ file: "/elsewhere/b.test.ts", tests: ["t"] }],
			}),
		],
		[
			"a file since deleted",
			buildScope({
				failures: [{ file: "scripts/gone.test.ts", tests: ["t"] }],
			}),
		],
	])("runs as typed after a red with %s", (_why, redScope) => {
		seedRed({ scope: redScope });
		expect(read(BOTH)).toBeNull();
	});

	it("runs as typed for the lander, another session, and once a later run of the session passed", () => {
		seedRed();
		expect(read(BOTH, { lander: true })).toBeNull();
		expect(read(BOTH, { session: "s2" })).toBeNull();
		record(
			{ sha: SHA, at: "2026-12-14T10:05:00.000Z", sessionId: "s1" },
			{ root: tree },
		);
		expect(read(BOTH)).toBeNull();
	});
});
