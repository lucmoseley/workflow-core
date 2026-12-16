// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	baselineRows,
	check,
	commit,
	git,
	MAP,
	poolTranche,
	repo,
	repoPerCase,
	row,
	shedBullet,
	shedLedger,
	track,
	write,
	writeMap,
} from "./lib/check-doc-map-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

repoPerCase();

describe("the pool-tranche trigger verdict", () => {
	const { base, growPool, verdict } = poolTranche;

	it("reads an unstaged pool file on disk as 0 index bytes", () => {
		base(shedLedger(shedBullet(8)));
		write("docs/working-contract.md", `${"c".repeat(60)}\n`);
		const probe = keptSpawn("boundary").spawnSync(
			"node",
			[
				"-e",
				"const {stagedPoolDelta}=require(process.argv[1]);" +
					'console.log(JSON.stringify(stagedPoolDelta(["HEAD"])));',
				path.resolve(__dirname, "lib/always-loaded-pool.js"),
			],
			{ cwd: repo, encoding: "utf8" },
		);
		expect(probe.stdout.trim()).toBe("0");
	});

	const createPoolFile = () => {
		track("docs/working-contract.md", `${"c".repeat(60)}\n`);
		return [...baselineRows, row("docs/working-contract.md")];
	};

	it("charges the whole file to the commit that creates a pool file", () => {
		base(shedLedger(shedBullet(8)));
		const rows = createPoolFile();
		writeMap(rows, shedLedger(shedBullet(9), shedBullet(8)));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("this commit adds 61 B to the always-loaded pool");
		expect(r.out).toContain(
			"#9 — the newest ledger entry carries no `**Trigger:**` verdict",
		);
		expect(r.out).toContain("FAIL: 1 doc-map problem(s)");
	});

	it("passes a creating commit whose new entry carries a verdict", () => {
		base(shedLedger(shedBullet(8)));
		const rows = createPoolFile();
		writeMap(rows, shedLedger(shedBullet(9, verdict), shedBullet(8)));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"§5's newest ledger entry answers step 2 for this commit's 61 B",
		);
	});

	const conflictedPick = (tail: string) => {
		base(shedLedger(shedBullet(8, verdict)));
		git("checkout", "-qb", "picked");
		const rows = createPoolFile();
		writeMap(rows, shedLedger(shedBullet(9, tail), shedBullet(8, verdict)));
		git("add", "--", MAP);
		commit("the picked tranche");
		const sha = git("rev-parse", "HEAD").trim();
		git("checkout", "-q", "-");
		growPool(100);
		writeMap(
			baselineRows,
			shedLedger(shedBullet(10, verdict), shedBullet(8, verdict)),
		);
		git("add", "--", MAP);
		commit("the target branch's newer tranche");
		expect(() => git("cherry-pick", sha)).toThrow();
		expect(git("rev-parse", "CHERRY_PICK_HEAD").trim()).toBe(sha);
		writeMap(
			rows,
			shedLedger(
				shedBullet(9, tail),
				shedBullet(10, verdict),
				shedBullet(8, verdict),
			),
		);
		git("add", "--", MAP);
	};

	it("passes a conflicted cherry-pick whose picked entry carries a verdict", () => {
		conflictedPick(verdict);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"§5's newest ledger entry answers step 2 for this commit's 61 B",
		);
	});

	it("fails a conflicted cherry-pick whose picked entry carries no verdict", () => {
		conflictedPick("");
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"#9 — the newest ledger entry carries no `**Trigger:**` verdict",
		);
	});

	it("counts every MERGE_HEAD line as a committed side", () => {
		base(shedLedger(shedBullet(8)));
		git("checkout", "-qb", "first-side");
		track("docs/other.md");
		commit("the first side, no tranche");
		const first = git("rev-parse", "HEAD").trim();
		git("checkout", "-q", "-");
		git("checkout", "-qb", "second-side");
		growPool(50);
		writeMap(baselineRows, shedLedger(shedBullet(9), shedBullet(8)));
		git("add", "--", MAP);
		commit("the second side's tranche");
		const second = git("rev-parse", "HEAD").trim();
		git("checkout", "-q", "-");
		growPool(50);
		writeMap(baselineRows, shedLedger(shedBullet(9), shedBullet(8)));
		fs.writeFileSync(
			path.join(repo, ".git/MERGE_HEAD"),
			`${first}\n${second}\n`,
		);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("LEDGER-TRIGGER-VERDICT");
	});

	it("charges a merge nothing for pool bytes the other parent already paid for", () => {
		base(shedLedger(shedBullet(8)));
		git("checkout", "-qb", "paid-side");
		growPool(50);
		writeMap(baselineRows, shedLedger(shedBullet(9, verdict), shedBullet(8)));
		git("add", "--", MAP);
		commit("the other side's tranche, verdict paid");
		git("checkout", "-q", "-");
		track("docs/other.md");
		commit("this side, no tranche");
		git("merge", "--no-commit", "--no-ff", "paid-side");
		expect(git("rev-parse", "MERGE_HEAD").trim()).not.toBe(
			git("rev-parse", "HEAD").trim(),
		);
		writeMap(baselineRows, shedLedger(shedBullet(9), shedBullet(8)));
		git("add", "--", MAP);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("LEDGER-TRIGGER-VERDICT");
	});

	it("is BROKEN where a MERGE_HEAD line names no commit", () => {
		base(shedLedger(shedBullet(8)));
		const head = git("rev-parse", "HEAD").trim();
		writeMap(baselineRows, shedLedger(shedBullet(8)));
		fs.writeFileSync(
			path.join(repo, ".git/MERGE_HEAD"),
			`${head}\n${"0".repeat(40)}\n`,
		);
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain(`MERGE_HEAD names ${"0".repeat(40)}`);
	});

	it("is BROKEN where MERGE_HEAD's first line names no commit", () => {
		base(shedLedger(shedBullet(8)));
		writeMap(baselineRows, shedLedger(shedBullet(8)));
		fs.writeFileSync(path.join(repo, ".git/MERGE_HEAD"), `${"0".repeat(40)}\n`);
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain(`MERGE_HEAD names ${"0".repeat(40)}`);
	});

	it("is BROKEN where MERGE_HEAD will not read, never a HEAD-alone baseline (#3184)", () => {
		base(shedLedger(shedBullet(8)));
		writeMap(baselineRows, shedLedger(shedBullet(8)));
		fs.mkdirSync(path.join(repo, ".git/MERGE_HEAD"));
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("could not read MERGE_HEAD");
	});

	it("says the verdict went unchecked where no committed rev resolves", () => {
		writeMap(baselineRows, shedLedger(shedBullet(9)));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"No committed rev resolves, so whether this commit adds",
		);
		expect(r.out).toContain("the §5 trigger verdict was not checked");
	});

	it("names the missing ledger stem before any committed rev is read", () => {
		writeMap(baselineRows);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("carries no `Sheds paid, most recent first:` line");
		expect(r.out).not.toContain("No committed rev resolves");
	});

	it("says the verdict went unchecked where the map carries no ledger stem", () => {
		base("");
		growPool(50);
		writeMap(baselineRows);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("carries no `Sheds paid, most recent first:` line");
		expect(r.out).toContain("the §5 trigger verdict was not checked");
	});

	it("routes the fix to both shapes step 2 admits", () => {
		base(shedLedger(shedBullet(8)));
		growPool(50);
		writeMap(baselineRows, shedLedger(shedBullet(9), shedBullet(8)));
		const r = check();
		expect(r.out).toContain("**Trigger:** none nameable —");
		expect(r.out).toContain("the gate is that step 2 was answered");
	});

	it("carries the LEDGER-TRIGGER-VERDICT tag and its items in --json", () => {
		base(shedLedger(shedBullet(8)));
		growPool(50);
		writeMap(baselineRows, shedLedger(shedBullet(9), shedBullet(8)));
		const r = check({}, "--json");
		const finding = JSON.parse(r.stdout).findings.find(
			(f: { tag: string }) => f.tag === "LEDGER-TRIGGER-VERDICT",
		);
		expect(finding.entries).toEqual([
			{
				label: "#9",
				fault: "the newest ledger entry carries no `**Trigger:**` verdict",
			},
		]);
	});
});
