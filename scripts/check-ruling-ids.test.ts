// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inProcess } from "./lib/check-in-process-testkit.ts";
import {
	defineTemplate,
	initGitRepo,
	mkScratchDir,
} from "./lib/git-fixture.ts";
import { GATES } from "./lib/precommit-gates.js";
import {
	buildDelegatedRow,
	buildEntry,
	writeDelegated,
	writeRegister,
} from "./lib/rulings-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const CHECK = path.join(__dirname, "check-ruling-ids.mts");
const LEDGER = ".claude/rulings/delegated.jsonl";

const repo = defineTemplate((root) => {
	const hooks = path.join(root, ".hooks");
	fs.mkdirSync(hooks);
	fs.writeFileSync(
		path.join(hooks, "pre-commit"),
		`#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(CHECK)}\n`,
		{ mode: 0o755 },
	);
	initGitRepo(root, hooks);
	fs.writeFileSync(path.join(root, ".git", "info", "exclude"), ".hooks/\n");
});

let scratch: string;
let dir: string;

beforeEach(() => {
	scratch = mkScratchDir("ruling-ids-");
	dir = repo.instantiate(path.join(scratch, "repo"));
});
afterEach(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
});

const buildEnv = () => ({ ...process.env, CLAUDE_PROJECT_DIR: dir });
const git = (...args: string[]) => {
	const r = spawnSync("git", args, {
		cwd: dir,
		encoding: "utf8",
		env: buildEnv(),
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const check = () => inProcess(CHECK, [], dir);
const ledger = (...ids: string[]) =>
	writeDelegated(
		dir,
		ids.map((id) => buildDelegatedRow(id)),
	);
const commit = (message: string) => {
	git("add", "-A");
	return git("commit", "-q", "-m", message);
};

describe("check-ruling-ids (#8371)", () => {
	it("refuses an id held twice across the register and the delegated ledger, or by two different rows of either", () => {
		writeRegister(dir, [buildEntry("R7-1")], {});
		expect(commit("Seed").status).toBe(0);
		ledger("R7-1");
		const across = commit("Track a decision");
		expect(across.status).toBe(1);
		expect(across.out).toContain("R7-1 is minted twice");
		writeDelegated(dir, [
			buildDelegatedRow("R7-2"),
			buildDelegatedRow("R7-2", ["R7-1"]),
		]);
		const within = commit("Track a decision");
		expect(within.status).toBe(1);
		expect(within.out).toContain("R7-2 is minted twice");
		expect(within.out).toContain("re-record the later one");
		expect(within.out).toContain("1 ruling ledger fault(s)");
		ledger("R7-2");
		expect(commit("Track a decision").status).toBe(0);
	});

	it("asks for one copy of a row held twice to be deleted, never for a second id (#8663)", () => {
		writeRegister(dir, [buildEntry("R7-1")], {});
		ledger("R7-2", "R7-3", "R7-2");
		const doubled = commit("Merge a decision by hand");
		expect(doubled.status).toBe(1);
		expect(doubled.out).toContain(
			"R7-2's row is held twice, both copies the same: delete one, and keep the id",
		);
		expect(doubled.out).not.toContain("re-record");
		expect(doubled.out).toContain("1 ruling ledger fault(s)");
		ledger("R7-2", "R7-3");
		expect(commit("Merge a decision by hand").status).toBe(0);
	});

	it("refuses the merged tree of two branches that each minted one id, where each passed alone", async () => {
		writeRegister(dir, [buildEntry("R1")], {});
		expect(commit("Seed").status).toBe(0);
		git("checkout", "-q", "-b", "a");
		writeRegister(dir, [buildEntry("R1"), buildEntry("R7-3")], {});
		expect(commit("Record R7-3").status).toBe(0);
		git("checkout", "-q", "-");
		ledger("R7-3");
		expect(commit("Track R7-3").status).toBe(0);
		expect(git("merge", "--no-ff", "--no-commit", "a").status).toBe(0);
		const merged = await check();
		expect(merged.exit).toBe(1);
		expect(`${merged.stdout}${merged.stderr}`).toContain(
			"R7-3 is minted twice",
		);
	});

	it("refuses a row of either ledger that is not a JSON object, naming its file and line (#8467)", () => {
		writeRegister(dir, [buildEntry("R7-1")], {});
		writeDelegated(dir, [buildDelegatedRow("R7-2")]);
		expect(commit("Seed").status).toBe(0);
		writeDelegated(dir, [
			buildDelegatedRow("R7-2"),
			"||||||| 45c7766649",
			buildDelegatedRow("R7-3"),
		]);
		const delegated = commit("Merge a decision");
		expect(delegated.status).toBe(1);
		expect(delegated.out).toContain(`${LEDGER} line 2: not a JSON object`);
		ledger("R7-2", "R7-3");
		writeRegister(dir, [buildEntry("R7-1"), "[]"], {});
		const register = commit("Merge a ruling");
		expect(register.status).toBe(1);
		expect(register.out).toContain(
			".claude/rulings/register.jsonl line 2: not a JSON object",
		);
		writeRegister(dir, [buildEntry("R7-1")], {});
		expect(commit("Merge a decision").status).toBe(0);
	});

	it("runs on the lander's merge gates, and only where a commit stages either file", () => {
		const row = GATES.find((g) => g.id === "ruling-ids");
		expect(["merge", "every"]).toContain(row?.lander);
		const arm = row?.arm;
		const pattern = arm && "pattern" in arm ? arm.pattern : null;
		expect(
			[
				".claude/rulings/register.jsonl",
				LEDGER,
				".claude/rulings/keys.json",
			].map((p) => pattern?.test(p)),
		).toEqual([true, true, false]);
	});
});
