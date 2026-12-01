// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate } from "./lib/git-fixture";
import { readStopGuardBlock } from "./lib/stop-guard-testkit";

const require_ = createRequire(__filename);
const { MAX_BLOCKS } = require_("./lib/hook-block.js");
const { recordRed } = require_("./lib/after-commit-notice-host.mts");

const GUARD = path.join(__dirname, "guard-typecheck-owed.js");
const SID = "11111111-2222-3333-4444-555555555555";
const OTHER = "99999999-2222-3333-4444-555555555555";

const mainRepo = defineTemplate((dir) => {
	execFileSync("git", ["init", "-q", "-b", "main", dir]);
});

let root: string;

const run = () =>
	readStopGuardBlock(GUARD, { dir: root, sid: SID, message: "result: done." });

const red = (sid = SID) =>
	recordRed(root, sid, {
		command: "npm run typecheck",
		output: "a.ts(1,1): error TS1",
	});

beforeEach(() => {
	root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tc-owed-")));
	mainRepo.instantiate(root);
});

afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

describe("guard-typecheck-owed", () => {
	it("takes a RED try still unheard, once", () => {
		red();
		const reason = run()?.reason;
		expect(reason).toContain("a.ts(1,1): error TS1");
		expect(reason).toContain("this block discarded it");
		expect(run()).toBeNull();
	});

	it("never takes a neighbour's RED try", () => {
		red(OTHER);
		expect(run()).toBeNull();
	});

	it("is silent with no record", () => {
		expect(run()).toBeNull();
	});

	it("stops blocking at the cap", () => {
		for (let i = 0; i < MAX_BLOCKS; i++) {
			red();
			expect(run()).not.toBeNull();
		}
		red();
		expect(run()).toBeNull();
	});
});
