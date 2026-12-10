// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	buildHostPorts,
	recordOrReturn,
	recordRed,
	takeRed,
} from "./after-commit-notice-host.mts";
import { defineTemplate } from "./git-fixture.ts";
import { runCore, splitCheckout } from "./guard-core-testkit.ts";
import { noop } from "./noop.js";

const SID = "11111111-2222-3333-4444-555555555555";
const OTHER = "99999999-2222-3333-4444-555555555555";
const COMMAND = "npm run typecheck";

let root: string;

const recordNotice = (at: string, sid: string, text: string) =>
	recordOrReturn(at, { CLAUDE_CODE_SESSION_ID: sid }, text);

const bash = (sid: string, extra: object = {}) => {
	const r = runCore(
		"guard-after-commit",
		{
			session_id: sid,
			tool_name: "Bash",
			tool_input: { command: "ls" },
			...extra,
		},
		{ root, event: "PostToolUse" },
	);
	return r.output?.additionalContext ?? "";
};

const unbornMain = defineTemplate((dir) => {
	execFileSync("git", ["init", "-q", "-b", "main", dir]);
});

beforeEach(() => {
	root = unbornMain.instantiate(
		fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tc-red-"))),
	);
});

afterEach(() => {
	vi.restoreAllMocks();
	fs.rmSync(root, { recursive: true, force: true });
});

describe("guard-after-commit", () => {
	it("hands over the command and output once", () => {
		recordRed(root, SID, { command: COMMAND, output: "a.ts: error TS1" });
		const said = bash(SID);
		expect(said).toContain("after-commit type-check ran RED at");
		expect(said).toContain(COMMAND);
		expect(said).toContain("a.ts: error TS1");
		expect(bash(SID)).toBe("");
	});

	it("says nothing with no record", () => {
		expect(bash(SID)).toBe("");
	});

	it("never hands over a neighbour's record", () => {
		recordRed(root, OTHER, { command: COMMAND, output: "e" });
		expect(bash(SID)).toBe("");
		expect(bash(OTHER)).toContain("ran RED");
	});

	it("leaves the record for the main thread on a subagent's answer", () => {
		recordRed(root, SID, { command: COMMAND, output: "e" });
		expect(bash(SID, { agent_id: "abc" })).toBe("");
		expect(bash(SID)).toContain("ran RED");
	});

	it("says where it cut a long output", () => {
		recordRed(root, SID, { command: COMMAND, output: "x".repeat(5000) });
		const said = bash(SID);
		expect(said).toContain("cut here");
		expect(said).not.toContain("x".repeat(2001));
	});

	it("reads a commit in a linked worktree's record from the main checkout", () => {
		execFileSync("git", [
			"-C",
			root,
			"-c",
			"user.email=t@t",
			"-c",
			"user.name=t",
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			"init",
		]);
		const tree = path.join(root, "wt");
		execFileSync("git", ["-C", root, "worktree", "add", "-q", tree]);
		recordRed(tree, SID, { command: COMMAND, output: "e" });
		expect(bash(SID)).toContain("ran RED");
	});
});

describe("a Bash answer to a session in its own worktree (#4242)", () => {
	it("takes the record from the main checkout's store, once", () => {
		const at = splitCheckout(path.join(root, "split"));
		recordRed(at.main, SID, { command: COMMAND, output: "e" });
		const fromWorktree = () =>
			runCore(
				"guard-after-commit",
				{ session_id: SID, tool_name: "Bash", tool_input: { command: "ls" } },
				{ root: at.main, worktree: at.worktree, event: "PostToolUse" },
			).output?.additionalContext ?? "";
		expect(fromWorktree()).toContain("ran RED");
		expect(takeRed(at.main, SID, noop)).toBeNull();
		expect(fromWorktree()).toBe("");
	});
});

describe("after-commit notices", () => {
	it("hands over every notice recorded for the session, in order, once", () => {
		recordNotice(root, SID, "first notice");
		recordNotice(root, SID, "second notice");
		const said = bash(SID);
		expect(said.indexOf("first notice")).toBeGreaterThanOrEqual(0);
		expect(said.indexOf("second notice")).toBeGreaterThan(
			said.indexOf("first notice"),
		);
		expect(bash(SID)).toBe("");
	});

	it("hands a RED try over with the notices", () => {
		recordNotice(root, SID, "a fault notice");
		recordRed(root, SID, { command: COMMAND, output: "a.ts: error TS1" });
		const said = bash(SID);
		expect(said).toContain("a fault notice");
		expect(said).toContain("ran RED");
	});

	it("never hands over a neighbour's notice", () => {
		recordNotice(root, OTHER, "theirs");
		expect(bash(SID)).toBe("");
		expect(bash(OTHER)).toContain("theirs");
	});

	it("leaves the notices for the main thread on a subagent's answer", () => {
		recordNotice(root, SID, "mine");
		expect(bash(SID, { agent_id: "abc" })).toBe("");
		expect(bash(SID)).toContain("mine");
	});

	it("leaves a notice still being written to its writer, and hands it over once written (#6337)", () => {
		const takeNotices = buildHostPorts({ root, log: noop }).takeNotices;
		const rename = fs.renameSync;
		const mid: string[][] = [];
		vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
			if (String(from).endsWith(".tmp") && !String(to).includes(".taken-"))
				mid.push(takeNotices(SID));
			rename(from, to);
		});
		expect(recordNotice(root, SID, "replaced by a newer run")).toBe("");
		expect(mid).toEqual([[]]);
		vi.restoreAllMocks();
		expect(takeNotices(SID)).toEqual(["replaced by a newer run"]);
	});

	it("cuts a long notice and says so", () => {
		recordNotice(root, SID, "y".repeat(20_000));
		const [said] = buildHostPorts({ root, log: noop }).takeNotices(SID);
		expect(said).toContain("cut here");
		expect(said?.length).toBeLessThan(9000);
	});
});

describe("the store", () => {
	it("keeps the newer of two tries", () => {
		recordRed(root, SID, { command: COMMAND, output: "old" });
		recordRed(root, SID, { command: COMMAND, output: "new" });
		expect(takeRed(root, SID, noop)?.output).toBe("new");
	});

	it("drops a record it cannot read, and leaves nothing behind", () => {
		recordRed(root, SID, { command: COMMAND, output: "e" });
		const dir = path.join(root, ".claude", "tmp", "markers");
		const file = path.join(dir, `.typecheck-red-${SID}`);
		fs.writeFileSync(file, "{");
		const logged: string[] = [];
		expect(takeRed(root, SID, (s: string) => logged.push(s))).toBeNull();
		expect(logged.join()).toContain("a RED record went unread");
		expect(fs.readdirSync(dir)).toEqual([]);
	});

	it("returns null outside a repository", () => {
		const bare = fs.mkdtempSync(path.join(os.tmpdir(), "tc-red-bare-"));
		expect(takeRed(bare, SID, noop)).toBeNull();
		expect(buildHostPorts({ root: bare, log: noop }).takeNotices(SID)).toEqual(
			[],
		);
		fs.rmSync(bare, { recursive: true, force: true });
	});
});
