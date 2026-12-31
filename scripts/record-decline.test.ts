// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DECLINES_REL, isOpen, readDeclines } from "./lib/declines.mts";
import { readText } from "./lib/file-read.js";
import { cutWorktree } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { readStopGuardBlock } from "./lib/stop-guard-testkit.ts";

const SCRIPT = path.resolve(__dirname, "record-decline.mts");
const GUARD = path.resolve(__dirname, "guard-uncommitted-work.js");

let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "record-decline-"));
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const FLAGS = [
	"--path",
	"site/suspects.html",
	"--route",
	"code-review",
	"--finding",
	"Overview columns overflow at 1536 px",
	"--disposition",
	"declined",
	"--reason",
	"the widths meet the ruled minimum",
];

const run = (args: string[]) =>
	keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd: dir,
		env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
		encoding: "utf8",
	});

const register = () => path.join(dir, ".claude", "declines", "register.jsonl");
const rows = () => {
	const read = readText(register());
	return read.state === "read"
		? read.data
				.split("\n")
				.filter(Boolean)
				.map((l: string) => JSON.parse(l))
		: [];
};

describe("record-decline.mts", () => {
	it("appends a valid row and prints its id, counting per ticket", () => {
		const first = run(["8393", ...FLAGS]);
		expect(first.status).toBe(0);
		expect(first.stdout.trim()).toBe("D8393-1");
		expect(run(["8393", ...FLAGS, "--path", "rounds/"]).stdout.trim()).toBe(
			"D8393-2",
		);
		expect(run(["12", ...FLAGS]).stdout.trim()).toBe("D12-1");
		const [row, second] = rows();
		expect(row).toMatchObject({
			id: "D8393-1",
			ticket: 8393,
			paths: ["site/suspects.html"],
			route: "code-review",
			disposition: "declined",
			acceptedBy: "",
		});
		expect(second.paths).toEqual(["site/suspects.html", "rounds"]);
	});

	it.each([
		["--reason", "reason: required"],
		["--finding", "finding: required"],
		["--path", "paths: at least one"],
	])("refuses a row missing %s and writes nothing", (flag, fault) => {
		const at = FLAGS.indexOf(flag);
		const args = [...FLAGS.slice(0, at), ...FLAGS.slice(at + 2)];
		const out = run(["8393", ...args]);
		expect(out.status).toBe(2);
		expect(out.stderr).toContain(fault);
		expect(out.stderr).toContain("usage: node");
		expect(rows()).toEqual([]);
	});

	it("refuses a path outside the repo and an unknown disposition", () => {
		const out = run([
			"8393",
			...FLAGS.map((f) => (f === "declined" ? "ignored" : f)),
			"--path",
			"../escape",
		]);
		expect(out.status).toBe(2);
		expect(out.stderr).toContain(
			"disposition: one of declined, left, ticketed",
		);
		expect(out.stderr).toContain("'../escape'");
		expect(rows()).toEqual([]);
	});

	it("refuses a ticket that is not an issue number", () => {
		const out = run(["next", ...FLAGS]);
		expect(out.status).toBe(2);
		expect(out.stderr).toContain("'next' is not an issue number");
		expect(out.stderr).toContain("usage: node");
		expect(rows()).toEqual([]);
	});

	it("refuses a call naming neither a ticket nor --fixed", () => {
		const out = run(FLAGS);
		expect(out.status).toBe(2);
		expect(out.stderr).toContain("a ticket or --fixed is required");
		expect(rows()).toEqual([]);
	});

	it("reads a row a union merge left beside its accepted twin as accepted", () => {
		run(["8393", ...FLAGS]);
		const [open] = rows();
		const lines = [{ ...open, acceptedBy: "R1-1, 2026-12-22" }, open];
		fs.writeFileSync(
			register(),
			lines.map((r) => `${JSON.stringify(r)}\n`).join(""),
		);
		expect(readDeclines(dir)).toEqual([lines[0]]);
	});
});

describe("record-decline.mts --fixed (#8406)", () => {
	const Accepted = "R1-1, 2026-12-22";
	let sha: string;

	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

	const seed = (...lines: object[]) =>
		fs.writeFileSync(
			register(),
			lines.map((l) => `${JSON.stringify(l)}\n`).join(""),
		);

	beforeEach(() => {
		git("init", "-q");
		git(
			...["-c", "user.name=t", "-c", "user.email=t@example.invalid"],
			...["commit", "-q", "--allow-empty", "-m", "fix"],
		);
		sha = git("rev-parse", "HEAD");
		for (const ticket of ["9", "9", "12"]) run([ticket, ...FLAGS]);
	});

	it("closes each named row with the full sha, leaving accepted-by and the rest alone", () => {
		const [first, second, third] = rows();
		const out = run([
			"--fixed",
			`D9-1=${sha.slice(0, 9)}`,
			`--fixed=D12-1=${sha}`,
		]);
		expect(out.stderr).toBe("");
		expect(out.status).toBe(0);
		expect(rows()).toEqual([
			{ ...first, fixedBy: sha },
			second,
			{ ...third, fixedBy: sha },
		]);
		expect(readDeclines(dir).filter(isOpen)).toEqual([second]);
	});

	it.each([
		["an unknown id", () => [`D9-7=${sha}`], "D9-7 is not a row of"],
		["an id on two rows", () => [`D9-2=${sha}`], "D9-2 names 2 different rows"],
		["an accepted row", () => [`D9-3=${sha}`], "D9-3 is accepted already"],
		["a fixed row", () => [`D9-4=${sha}`], "D9-4 is fixed already, by commit"],
		["no sha", () => ["D9-1"], "--fixed takes D<ticket>-<n>=<sha>, not D9-1"],
		["a ref name", () => ["D9-1=HEAD"], "not D9-1=HEAD"],
		["an unknown sha", () => ["D9-1=0123456789"], "0123456789 is not a commit"],
		[
			"a tree's sha",
			() => [`D9-1=${git("rev-parse", "HEAD^{tree}")}`],
			"is not a commit",
		],
		[
			"one id twice",
			() => [`D9-1=${sha}`, `D9-1=${sha}`],
			"D9-1 is given twice",
		],
	])("refuses %s, writing none of the call", (_name, pairs, said) => {
		const [first, second, third] = rows();
		seed(
			first,
			second,
			{ ...second, finding: "another" },
			{ ...second, id: "D9-3", acceptedBy: Accepted },
			{ ...second, id: "D9-4", fixedBy: sha },
			third,
		);
		const before = fs.readFileSync(register(), "utf8");
		const out = run(
			[`D12-1=${sha}`, ...pairs()].flatMap((pair) => ["--fixed", pair]),
		);
		expect(out.status).toBe(2);
		expect(out.stderr).toContain(said);
		expect(fs.readFileSync(register(), "utf8")).toBe(before);
	});

	it.each([
		["a ticket", ["9"]],
		["a row-writing flag", ["--reason", "r"]],
		["a path", ["--path", "site"]],
	])("refuses a mix with %s", (_name, extra) => {
		const before = fs.readFileSync(register(), "utf8");
		const out = run(["--fixed", `D9-1=${sha}`, ...extra]);
		expect(out.status).toBe(2);
		expect(out.stderr).toContain("--fixed goes alone");
		expect(fs.readFileSync(register(), "utf8")).toBe(before);
	});

	it("reads union-merged copies of one row as one closed row", () => {
		const [open] = rows();
		const accepted = { ...open, acceptedBy: Accepted };
		const fixed = { ...open, fixedBy: sha };
		const both = { ...accepted, fixedBy: sha };
		for (const [copies, want] of [
			[[open, fixed], fixed],
			[[fixed, open], fixed],
			[[accepted, fixed], both],
			[[fixed, open, accepted], both],
		]) {
			seed(...copies);
			expect(readDeclines(dir)).toEqual([want]);
		}
	});
});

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
		keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT, ...args], {
			cwd: tree,
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: root,
				CLAUDE_CONFIG_DIR: config,
				...session,
			},
			encoding: "utf8",
		});

	const mine = { CLAUDE_CODE_SESSION_ID: sid };

	const endTurn = () =>
		readStopGuardBlock(GUARD, { dir: root, worktree: tree, sid, config });

	beforeEach(() => {
		root = fs.realpathSync(dir);
		tree = root;
		config = path.join(root, ".git", "claude-home");
		git("init", "-q", "-b", "main");
		expect(record(["9", ...FLAGS], {}).status).toBe(0);
		commitRegister();
	});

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
});
