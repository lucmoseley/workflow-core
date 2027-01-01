// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { DECLINES_REL } from "./lib/declines.mts";
import { cutWorktree, defineTemplate } from "./lib/git-fixture.ts";
import {
	declineDirFixture,
	dir,
	FLAGS,
	run,
} from "./lib/record-decline-testkit.ts";
import { readStopGuardBlock } from "./lib/stop-guard-testkit.ts";

const GUARD = path.resolve(__dirname, "guard-uncommitted-work.js");

declineDirFixture();

describe("record-decline.mts and the turn-end guard (#8720)", () => {
	const sid = "8720-session";
	let root: string;
	let tree: string;
	let config: string;

	const git = (...args: string[]) =>
		execFileSync(
			"git",
			["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
			{ cwd: tree, encoding: "utf8" },
		).trim();

	const commitRegister = () => {
		git("add", DECLINES_REL);
		git("commit", "-q", "-m", "rows", "--", DECLINES_REL);
	};

	const record = (args: string[], session: Record<string, string>) =>
		run(args, tree, {
			CLAUDE_PROJECT_DIR: root,
			CLAUDE_CONFIG_DIR: config,
			...session,
		});

	const mine = { CLAUDE_CODE_SESSION_ID: sid };

	const endTurn = () =>
		readStopGuardBlock(GUARD, { dir: root, worktree: tree, sid, config });

	const unrecorded = defineTemplate((at) => {
		tree = at;
		git("init", "-q", "-b", "main");
		git("commit", "-q", "--allow-empty", "-m", "base");
	});

	const seeded = defineTemplate((at) => {
		tree = at;
		git("init", "-q", "-b", "main");
		expect(run(["9", ...FLAGS], at).status).toBe(0);
		commitRegister();
	});

	const open = (template: typeof seeded) => {
		template.instantiate(dir);
		root = fs.realpathSync(dir);
		tree = root;
		config = path.join(root, ".git", "claude-home");
	};

	beforeEach(() => open(seeded));

	const wrote: [string, () => string[]][] = [
		["a recorded row", () => ["9", ...FLAGS]],
		["a --fixed close", () => ["--fixed", `D9-1=${git("rev-parse", "HEAD")}`]],
	];

	it.each(wrote)("%s left uncommitted is named", (_name, args) => {
		expect(endTurn()).toBeNull();
		const out = record(args(), mine);
		expect(out.stderr).toBe("");
		expect(out.status).toBe(0);
		expect(git("status", "--porcelain")).toBe(`M ${DECLINES_REL}`);
		expect(endTurn()?.reason).toContain(
			`uncommitted in ${tree}: ${DECLINES_REL}.`,
		);
		commitRegister();
		expect(endTurn()).toBeNull();
	});

	it.each(wrote)("%s in a worktree is named there", (_name, args) => {
		tree = cutWorktree(root);
		expect(record(args(), mine).status).toBe(0);
		expect(endTurn()?.reason).toContain(
			`uncommitted in ${tree}: ${DECLINES_REL}.`,
		);
	});

	it.each(wrote)("%s with no session id is still written", (_name, args) => {
		const out = record(args(), {});
		expect(out.stderr).toBe("");
		expect(out.status).toBe(0);
		expect(git("status", "--porcelain")).toBe(`M ${DECLINES_REL}`);
		expect(fs.existsSync(config)).toBe(false);
	});

	it.each(wrote)("%s the store cannot credit is said", (_name, args) => {
		fs.writeFileSync(config, "");
		const out = record(args(), mine);
		expect(out.status).toBe(0);
		expect(out.stdout).toMatch(/^D9-[12]\n$/);
		expect(git("status", "--porcelain")).toBe(`M ${DECLINES_REL}`);
		expect(out.stderr).toContain(
			`${DECLINES_REL} was written but not recorded`,
		);
		expect(out.stderr).toContain("Commit it before the turn ends");
	});

	describe("in a repository git does not yet track the register in", () => {
		beforeEach(() => {
			fs.rmSync(dir, { recursive: true });
			open(unrecorded);
		});

		it.each([
			["the main checkout", () => root],
			["a worktree", () => cutWorktree(root)],
		])("a first row left uncommitted in %s is named", (_name, at) => {
			tree = at();
			const out = record(["9", ...FLAGS], mine);
			expect(out.stderr).toBe("");
			expect(out.stdout).toBe("D9-1\n");
			expect(git("diff", "--cached", "--name-only")).toBe("");
			expect(endTurn()?.reason).toContain(
				`uncommitted in ${tree}: ${DECLINES_REL}.`,
			);
			git("commit", "-q", "-m", "rows", "--", DECLINES_REL);
			expect(endTurn()).toBeNull();
		});

		it("a first row the repository ignores is left alone", () => {
			fs.writeFileSync(path.join(root, ".gitignore"), ".claude/\n");
			const out = record(["9", ...FLAGS], mine);
			expect(out.stderr).toBe("");
			expect(out.stdout).toBe("D9-1\n");
			expect(git("ls-files")).toBe("");
			expect(endTurn()).toBeNull();
		});

		it("a first row git will not mark is said", () => {
			fs.writeFileSync(path.join(root, ".git", "index.lock"), "");
			const out = record(["9", ...FLAGS], mine);
			expect(out.status).toBe(0);
			expect(out.stdout).toBe("D9-1\n");
			expect(out.stderr).toContain("index.lock");
			expect(out.stderr).toContain("Commit it before the turn ends");
		});
	});
});
