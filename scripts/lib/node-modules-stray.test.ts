// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	buildToolCall,
	type CoreRun,
	runCore,
	splitCheckout,
} from "./guard-core-testkit.ts";

let dir: string;
let main: string;
let worktree: string;
let shared: string;

beforeAll(() => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "nm-stray-")));
	({ main, worktree } = splitCheckout(dir));
	shared = path.join(dir, "shared-scratch");
	fs.mkdirSync(path.join(shared, "probe"), { recursive: true });
	fs.mkdirSync(path.join(shared, "has", "node_modules"), { recursive: true });
	fs.mkdirSync(path.join(worktree, ".claude", "tmp", "wt"), {
		recursive: true,
	});
	const clone = path.join(worktree, ".claude", "tmp", "clone");
	fs.mkdirSync(clone, { recursive: true });
	execFileSync("git", ["init", "-q", "."], { cwd: clone });
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const refusalOf = (output: CoreRun["output"]) =>
	output?.permissionDecision === "deny"
		? (output.permissionDecisionReason ?? null)
		: null;

const fill = (s: string) =>
	s.replaceAll("@WT@", worktree).replaceAll("@SHARED@", shared);

function run(command: string, cwd = worktree) {
	const { output, logs } = runCore(
		"guard-node-modules-stray",
		buildToolCall("Bash", { command }),
		{ root: main, worktree, cwd },
	);
	return { refusal: refusalOf(output), logs };
}

describe("a node_modules created outside every git work tree (#6628)", () => {
	it.each([
		["ln -s @WT@/node_modules /tmp/node_modules", "/tmp/node_modules"],
		["ln -s @WT@/node_modules /tmp/", "/tmp/node_modules"],
		["mkdir /tmp/x6628/node_modules", "/tmp/x6628/node_modules"],
		["mkdir -p @SHARED@/a/node_modules/b", "@SHARED@/a/node_modules"],
		["cp -r node_modules /tmp/probe6628/", "/tmp/probe6628/node_modules"],
		["mv node_modules @SHARED@/probe", "@SHARED@/probe/node_modules"],
		["npm ci --prefix /tmp/p6628", "/tmp/p6628/node_modules"],
		["npm isntall -C /tmp/c6628", "/tmp/c6628/node_modules"],
		["cd /tmp && ln -s @WT@/node_modules .", "/tmp/node_modules"],
		["cd /tmp && ln -s @WT@/node_modules", "/tmp/node_modules"],
		["ln -st /tmp @WT@/node_modules", "/tmp/node_modules"],
	])("refuses %s, naming %s and the remedy", (spelt, created) => {
		const { refusal } = run(fill(spelt));
		expect(refusal).toContain(fill(created));
		expect(refusal).toContain(`${worktree}/.claude/tmp/<name>/`);
		expect(refusal).toContain(`NODE_PATH=${worktree}/node_modules`);
	});

	it.each([
		["a link in a linked worktree", "ln -s ../x/node_modules node_modules", ""],
		[
			"a throwaway worktree under the tree's scratch dir",
			"ln -s ../../../node_modules node_modules",
			".claude/tmp/wt",
		],
		[
			"a clone under the tree's scratch dir",
			"ln -s @WT@/node_modules .claude/tmp/clone/node_modules",
			"",
		],
		[
			"a write into a node_modules that already exists",
			"echo x > @SHARED@/has/node_modules/a.js",
			"",
		],
		["a read", "ls /tmp/node_modules", ""],
		["a name that only contains the word", "mkdir /tmp/node_modules.bak", ""],
		["an install with no prefix", "npm ci", ""],
	])("allows %s", (_, spelt, sub) => {
		expect(run(fill(spelt), path.join(worktree, sub)).refusal).toBeNull();
	});

	it("allows a target it cannot resolve, and logs it", () => {
		const { refusal, logs } = run('ln -s x "$(mktemp -d)/node_modules"');
		expect(refusal).toBeNull();
		expect(logs.join("\n")).toContain("allowed unchecked");
	});

	it("allows a destination it cannot resolve, and logs it", () => {
		const { refusal, logs } = run(
			fill('ln -s @WT@/node_modules "$(mktemp -d)"'),
		);
		expect(refusal).toBeNull();
		expect(logs.join("\n")).toContain("allowed unchecked");
	});
});
