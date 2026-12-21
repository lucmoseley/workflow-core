// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { initGitRepo, mkScratchDir } from "./lib/git-fixture.ts";
import { GATES } from "./lib/precommit-gates.js";
import { buildEntry, writeRegister } from "./lib/rulings-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const CHECK = path.join(__dirname, "check-ruling-ids.mts");
const LEDGER = ".claude/rulings/delegated.jsonl";

let dir: string;
let hooks: string;

beforeEach(() => {
	dir = mkScratchDir("ruling-ids-");
	hooks = mkScratchDir("ruling-ids-hooks-");
	initGitRepo(dir, hooks);
	fs.writeFileSync(
		path.join(hooks, "pre-commit"),
		`#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(CHECK)}\n`,
		{ mode: 0o755 },
	);
});
afterEach(() => {
	for (const d of [dir, hooks]) fs.rmSync(d, { recursive: true, force: true });
});

const git = (...args: string[]) => {
	const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const check = () => {
	const r = spawnSync(process.execPath, [CHECK], {
		cwd: dir,
		encoding: "utf8",
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};
const ledgerRow = (id: string) =>
	JSON.stringify({
		id,
		issue: 7,
		comment: `https://github.com/acme/widgets/issues/7#issuecomment-${id}`,
		governs: ["a.js"],
	});
const ledger = (...ids: string[]) => {
	fs.mkdirSync(path.join(dir, ".claude/rulings"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, LEDGER),
		`${ids.map(ledgerRow).join("\n")}\n`,
	);
};
const commit = (message: string) => {
	git("add", "-A");
	return git("commit", "-q", "-m", message);
};

describe("check-ruling-ids (#8371)", () => {
	it("refuses an id held twice across the register and the delegated ledger, or twice in either", () => {
		writeRegister(dir, [buildEntry("R7-1")], {});
		expect(commit("Seed").status).toBe(0);
		ledger("R7-1");
		const across = commit("Track a decision");
		expect(across.status).toBe(1);
		expect(across.out).toContain("R7-1 is minted twice");
		ledger("R7-2", "R7-2");
		expect(commit("Track a decision").out).toContain("R7-2 is minted twice");
		ledger("R7-2");
		expect(commit("Track a decision").status).toBe(0);
	});

	it("refuses the merged tree of two branches that each minted one id, where each passed alone", () => {
		writeRegister(dir, [buildEntry("R1")], {});
		expect(commit("Seed").status).toBe(0);
		git("checkout", "-q", "-b", "a");
		writeRegister(dir, [buildEntry("R1"), buildEntry("R7-3")], {});
		expect(commit("Record R7-3").status).toBe(0);
		git("checkout", "-q", "-");
		ledger("R7-3");
		expect(commit("Track R7-3").status).toBe(0);
		expect(git("merge", "--no-ff", "--no-commit", "a").status).toBe(0);
		const merged = check();
		expect(merged.status).toBe(1);
		expect(merged.out).toContain("R7-3 is minted twice");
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
