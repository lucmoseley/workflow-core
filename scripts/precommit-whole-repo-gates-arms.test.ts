// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROFILES } from "./lib/fault-profiles.js";
import { noop } from "./lib/noop.js";
import { dispatch } from "./lib/precommit-dispatch.js";
import { factsAt } from "./lib/precommit-dispatch-ports.js";
import {
	registerTempCleanup,
	stagedRepo,
} from "./lib/precommit-gate-harness.js";
import { buildRepoPorts } from "./lib/precommit-gate-testkit.ts";
import { PROFILE_GATES } from "./lib/precommit-gates.js";

const temps = registerTempCleanup();

const OUTSIDE = "lib/page.png";

type Gate = (typeof PROFILE_GATES)[number];

async function arms(gate: Gate, root: string): Promise<boolean> {
	let ran = false;
	await dispatch({
		rows: [gate],
		gates: "all",
		ports: buildRepoPorts(root, {
			fact: factsAt(root, noop),
			load: () => () => {
				ran = true;
				return { exit: 0, stdout: "", stderr: "" };
			},
		}),
	});
	return ran;
}

function renamed(from: string, to: string, dirs = temps): string {
	const { root, git } = stagedRepo(
		"whole-repo-gate-",
		dirs,
		{},
		{ [from]: "x\n" },
	);
	git("commit", "-qm", "add");
	fs.mkdirSync(path.join(root, path.dirname(to)), { recursive: true });
	git("mv", "--", from, to);
	return root;
}

const sharedDirs: string[] = [];
let outsideCommit = "";
let outsideRename = "";

beforeAll(() => {
	outsideCommit = stagedRepo(
		"whole-repo-gate-",
		sharedDirs,
		{},
		{ [OUTSIDE]: "x\n" },
	).root;
	outsideRename = renamed(OUTSIDE, "bin/page.png", sharedDirs);
});

afterAll(() => {
	for (const dir of sharedDirs)
		fs.rmSync(dir, { recursive: true, force: true });
});

describe.each(PROFILE_GATES)("the pre-commit $id gate", (gate) => {
	it("names a profile lib/fault-profiles.js actually carries", () => {
		expect(Object.keys(PROFILES)).toContain(gate.id);
	});

	it("hands its checker --against HEAD or --index, and nothing else", () => {
		expect([["--against", "HEAD"], ["--index"]]).toContainEqual(gate.args);
	});

	it("arms on a path in its condition", async () => {
		const { root } = stagedRepo(
			"whole-repo-gate-",
			temps,
			{},
			{ [gate.staged]: "x\n" },
		);
		expect(await arms(gate, root)).toBe(true);
	});

	it("arms on a rename out of its condition (#1483)", async () => {
		const root = renamed(gate.staged, `bin/${path.basename(gate.staged)}`);
		expect(await arms(gate, root)).toBe(true);
	});

	it("does not arm on a rename with neither end in its condition", async () => {
		expect(await arms(gate, outsideRename)).toBe(false);
	});

	it("does not arm on a commit outside its condition", async () => {
		expect(await arms(gate, outsideCommit)).toBe(false);
	});
});
