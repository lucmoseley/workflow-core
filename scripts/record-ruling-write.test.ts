// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { installRulingsTrailerHook } from "./lib/commit-msg-testkit.ts";
import { lastCommitMessage, mkScratchDir } from "./lib/git-fixture.ts";
import {
	buildRuling,
	dir,
	hooks,
	RULING,
	readEntries,
	readKeys,
	readLastCommit,
	run,
	seed,
	stubs,
	writeFile,
} from "./lib/record-ruling-testkit.ts";
import { buildEntry } from "./lib/rulings-testkit.ts";

describe("writing an answered question (#7737)", () => {
	it.each([
		[
			"an accepted option with no --pick",
			RULING.filter((a) => a !== "--pick" && a !== "recommended"),
			"--words accepted-option takes --pick recommended|deliberate",
		],
		[
			"a --pick on his own words",
			RULING.map((a) => (a === "accepted-option" ? "founder-words" : a)),
			"--pick goes only with --words accepted-option",
		],
	])("refuses %s (#8143)", (_name, args, said) => {
		const r = run(args);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(said);
		expect(
			fs.existsSync(path.join(dir, ".claude/rulings/register.jsonl")),
		).toBe(false);
	});

	it("writes one binding entry on an empty register, adding its new key, in one commit citing the ticket", () => {
		writeFile("guides/move.html");
		const r = run([
			...RULING,
			"--keys",
			"form-video",
			"--new-key",
			"form-video=narrated|voiceover",
			"--governs",
			"guides/move.html",
		]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(readEntries()).toEqual([
			expect.objectContaining({
				id: "R12-1",
				wordsKind: "accepted-option",
				pick: "recommended",
				keys: ["form-video"],
				governs: ["guides/move.html"],
			}),
		]);
		expect(readKeys()).toEqual({
			form: ["clip"],
			"form-video": ["narrated", "voiceover"],
		});
		const commit = readLastCommit();
		expect(commit).toContain("Record R12-1 in the rulings register (#12)");
		expect(commit).toContain(".claude/rulings/register.jsonl");
		expect(commit).toContain(".claude/rulings/keys.json");
	});

	it("commits through the rulings commit row where entries govern the register, naming them on its trailer (#7914)", () => {
		seed([
			buildEntry("R1-1", { governs: [".claude/rulings/register.jsonl"] }),
			buildEntry("R1-2", { governs: [".claude/rulings/keys.json"] }),
			buildEntry("R1-3", { governs: ["guides/other.html"] }),
		]);
		installRulingsTrailerHook(hooks);
		const r = run([...RULING, "--governs", ".claude/rulings/register.jsonl"]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(lastCommitMessage(dir)).toMatch(/^Rulings: R1-1, R1-2, R12-1$/m);
	});

	it("gives a session in another worktree, recording against the same ticket from the same register state, the next id (#7823)", () => {
		const other = path.join(mkScratchDir("record-ruling-wt-"), "wt");
		execFileSync("git", ["worktree", "add", "-q", other], { cwd: dir });
		expect(run(RULING, "s1").status).toBe(0);
		const r = run(RULING, "s2", other);
		expect(r.stderr).toBe("");
		expect(readEntries().map((e) => e.id)).toEqual(["R12-1"]);
		expect(readEntries(other).map((e) => e.id)).toEqual(["R12-2"]);
		fs.rmSync(path.dirname(other), { recursive: true, force: true });
	});

	it("mints past the branch's own ids where the machine's mint ledger is missing", () => {
		expect(run(RULING).status).toBe(0);
		fs.rmSync(path.join(dir, ".claude/tmp/markers/rulings-minted.json"));
		expect(run(buildRuling("Every clip carries captions.")).status).toBe(0);
		expect(readEntries().map((e) => e.id)).toEqual(["R12-1", "R12-2"]);
	});

	it("mints past the ticket's posted delegated ids where the machine's mint ledger is missing (#8371)", () => {
		fs.writeFileSync(
			path.join(stubs, "posted.json"),
			JSON.stringify([
				{
					user: { login: "me" },
					body: "**Delegated decision:** x\n- Id: R12-3\n",
				},
			]),
		);
		const r = run(RULING);
		expect(r.stderr).toBe("");
		expect(readEntries().map((e) => e.id)).toEqual(["R12-4"]);
	});

	it("refuses, writing nothing, where the ticket's posted ids cannot be read (#8371)", () => {
		fs.writeFileSync(path.join(stubs, "posted.json"), "{");
		const r = run(RULING);
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("#12's posted ids were not read");
		expect(
			fs.existsSync(path.join(dir, ".claude/rulings/register.jsonl")),
		).toBe(false);
	});

	it("mints above a retired id the register no longer names (#8365)", () => {
		fs.mkdirSync(path.join(dir, ".claude/rulings"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, ".claude/rulings/retired.json"),
			'{\n\t"12": 3\n}\n',
		);
		seed([buildEntry("R12-1")]);
		const r = run(RULING);
		expect(r.stderr).toBe("");
		expect(readEntries().map((e) => e.id)).toEqual(["R12-1", "R12-4"]);
	});

	it("refuses, writing nothing, where the mint ledger cannot be written", () => {
		fs.mkdirSync(path.join(dir, ".claude/tmp/markers/rulings-minted.json"), {
			recursive: true,
		});
		const r = run(RULING);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("no id was reserved");
		expect(
			fs.existsSync(path.join(dir, ".claude/rulings/register.jsonl")),
		).toBe(false);
	});
});
