// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installCommitMsgHook } from "./lib/commit-msg-testkit.ts";
import { initGitRepo, mkScratchDir } from "./lib/git-fixture.ts";
import { buildEntry, type Row, writeRegister } from "./lib/rulings-testkit.ts";

let dir: string;
let hooks: string;
let home: string;

beforeEach(() => {
	dir = mkScratchDir("rulings-trailer-");
	hooks = mkScratchDir("rulings-trailer-hooks-");
	home = mkScratchDir("rulings-trailer-home-");
	initGitRepo(dir, hooks);
	installCommitMsgHook(hooks);
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
	fs.rmSync(hooks, { recursive: true, force: true });
	fs.rmSync(home, { recursive: true, force: true });
});

const git = (args: string[]) => {
	const r = spawnSync("git", args, {
		cwd: dir,
		encoding: "utf8",
		env: {
			...process.env,
			HOME: home,
			CLAUDE_PROJECT_DIR: dir,
			WFC_PLUGIN_ROOT: path.join(__dirname, ".."),
		},
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

let change = 0;
const commit = (message: string) => {
	change += 1;
	fs.writeFileSync(path.join(dir, "a.md"), `a ${change}\n`);
	git(["add", "a.md"]);
	return git(["commit", "-q", "-m", message]);
};
const head = () => git(["rev-parse", "-q", "--verify", "HEAD"]).out.trim();

describe("the governed-path commit-msg row (#7736)", () => {
	const register = (rows: Row[]) => writeRegister(dir, rows);
	const editDoc = (body: string, message: string) => {
		fs.writeFileSync(path.join(dir, "doc.md"), body);
		git(["add", "doc.md"]);
		return git(["commit", "-q", "-m", message]);
	};
	const Doc = "# Intro\nhello\n# Gate\nEvery video talks.\n";

	it("refuses a commit touching a governed path with no trailer, printing the statement", () => {
		register([
			buildEntry("R1", {
				governs: ["a.md"],
				statement: "Every move's video explains form aloud.",
			}),
		]);
		const before = head();
		const r = commit("Edit a");
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"its message carries no `Rulings:` trailer naming R1",
		);
		expect(r.out).toContain(
			'R1 (binding; governs: a.md) — "Every move\'s video explains form aloud."',
		);
		expect(r.out).toContain("Back-fill incomplete");
		expect(head()).toBe(before);
		const logged = fs
			.readFileSync(path.join(home, ".claude", "ruling-checks.jsonl"), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(logged).toEqual([
			expect.objectContaining({
				check: "trailer",
				ids: ["R1"],
				outcome: "refused",
				repo: path.basename(dir),
			}),
		]);
		expect(Object.keys(logged[0]).sort()).toEqual([
			"at",
			"check",
			"ids",
			"outcome",
			"repo",
			"session",
		]);
	});

	it("lands the commit once its trailer names every governing entry", () => {
		register([buildEntry("R1", { governs: ["a.md"] })]);
		expect(commit("Edit a\n\nRulings: R1\n").status).toBe(0);
	});

	it("refuses a superseded id, naming its successor", () => {
		register([buildEntry("R2", { governs: ["a.md"], supersedes: ["R1"] })]);
		const r = commit("Edit a\n\nRulings: R1, R2\n");
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"R1 was superseded and deleted: name its successor R2",
		);
	});

	it("names an id the tracked delegated ledger holds as a delegated decision (#8360, #8369)", () => {
		register([buildEntry("R1", { governs: ["a.md"] })]);
		const ledger = path.join(dir, ".claude/rulings/delegated.jsonl");
		fs.mkdirSync(path.dirname(ledger), { recursive: true });
		fs.writeFileSync(
			ledger,
			`${JSON.stringify({ id: "R7-2", issue: 7, comment: "https://github.com/acme/widgets/issues/7#issuecomment-1", governs: [] })}\n`,
		);
		const r = commit("Edit a\n\nRulings: R1, R7-2\n");
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"R7-2 is a delegated decision, held by .claude/rulings/delegated.jsonl",
		);
	});

	it("reads a governed heading from the section the change falls in", () => {
		expect(editDoc(Doc, "Add doc").status).toBe(0);
		register([buildEntry("R1", { governs: ["doc.md#Gate"] })]);
		expect(editDoc(Doc.replace("hello", "hi"), "Edit intro").status).toBe(0);
		const r = editDoc(Doc.replace("talks", "is silent"), "Edit gate");
		expect(r.status).toBe(1);
		expect(r.out).toContain("naming R1");
	});

	it("passes every commit while the register holds no entry", () => {
		register([]);
		expect(commit("Edit a")).toEqual({
			status: 0,
			out: "OK: no weakened check staged.\n",
		});
	});
});
