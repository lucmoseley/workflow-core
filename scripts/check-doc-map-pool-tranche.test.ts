// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	baselineRows,
	check,
	git,
	MAP,
	poolTranche,
	repo,
	repoPerCase,
	shedBullet,
	shedLedger,
	track,
	writeMap,
} from "./lib/check-doc-map-testkit.ts";
import { writeFaultyGit } from "./lib/git-fault-fake.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

repoPerCase();

describe("the pool-tranche trigger verdict", () => {
	const { base, growPool, verdict } = poolTranche;

	it("passes a pool-byte tranche whose new entry carries a verdict", () => {
		base(shedLedger(shedBullet(8)));
		growPool(50);
		writeMap(baselineRows, shedLedger(shedBullet(9, verdict), shedBullet(8)));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"§5's newest ledger entry answers step 2 for this commit's 50 B",
		);
	});

	it("fails a pool-byte tranche whose new entry carries no verdict", () => {
		base(shedLedger(shedBullet(8)));
		growPool(50);
		writeMap(baselineRows, shedLedger(shedBullet(9), shedBullet(8)));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("this commit adds 50 B to the always-loaded pool");
		expect(r.out).toContain(
			"#9 — the newest ledger entry carries no `**Trigger:**` verdict",
		);
		expect(r.out).toContain("FAIL: 1 doc-map problem(s)");
	});

	it("fails a pool-byte commit that writes no entry of its own, naming the entry HEAD already held", () => {
		base(shedLedger(shedBullet(8, verdict)));
		growPool(50);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"#8 — the ledger's newest entry is the one HEAD already held",
		);
	});

	it("passes a second tranche under one issue that labels its entry apart", () => {
		base(shedLedger(shedBullet(8, verdict)));
		growPool(50);
		writeMap(
			baselineRows,
			shedLedger(
				`  - **#8 review**, 20 August 2026 — **+50 B**.${verdict}`,
				shedBullet(8, verdict),
			),
		);
		expect(check().status).toBe(0);
	});

	it("fails a pool-byte commit that only edits a figure in HEAD's newest entry", () => {
		base(shedLedger(shedBullet(8, verdict)));
		growPool(50);
		writeMap(
			baselineRows,
			shedLedger(shedBullet(8, verdict).replace("−10 B", "−12 B")),
		);
		expect(check().out).toContain(
			"#8 — the ledger's newest entry is the one HEAD already held",
		);
	});

	it("fails a verdict under the word floor, naming the count", () => {
		base(shedLedger(shedBullet(8)));
		growPool(50);
		writeMap(
			baselineRows,
			shedLedger(shedBullet(9, " **Trigger:** none"), shedBullet(8)),
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"its `**Trigger:**` verdict is 1 word(s); 3 is the floor",
		);
	});

	it("says nothing when the commit does not grow the pool", () => {
		base(shedLedger(shedBullet(8)));
		writeMap(baselineRows, shedLedger(shedBullet(9), shedBullet(8)));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("LEDGER-TRIGGER-VERDICT");
		expect(r.out).not.toContain("answers step 2");
	});

	it("says nothing when the commit shrinks the pool", () => {
		base(shedLedger(shedBullet(8)));
		track("CLAUDE.md", "p\n");
		writeMap(baselineRows, shedLedger(shedBullet(9), shedBullet(8)));
		expect(check().status).toBe(0);
	});

	it("still FAILs under --map-dirty, which softens every other assertion, and says the entry carries no Trigger verdict", () => {
		base(shedLedger(shedBullet(8)));
		growPool(50);
		writeMap(baselineRows, shedLedger(shedBullet(9), shedBullet(8)));
		const r = check({}, MAP, "--map-dirty");
		expect(r.status).toBe(1);
		expect(r.out).toContain("carries no `**Trigger:**` verdict");
	});

	it("does not push the newest entry over assertion 15's cap", () => {
		base(shedLedger(shedBullet(8)));
		growPool(50);
		writeMap(
			baselineRows,
			shedLedger(shedBullet(9, `${verdict} ${"y".repeat(900)}`), shedBullet(8)),
		);
		expect(check().status).toBe(0);
	});

	it("is BROKEN where git will not read a pool file, never a skipped verdict", () => {
		base(shedLedger(shedBullet(8)));
		writeMap(baselineRows, shedLedger(shedBullet(8)));
		const faulty = writeFaultyGit(
			{ words: ["cat-file", "--batch"] },
			{ exit: 128 },
			{ under: repo },
		);
		const r = check({ WFC_GIT: faulty.git });
		expect(faulty.hits()).toBeGreaterThan(0);
		expect(r.status).toBe(2);
		expect(r.out).toContain(
			"git cat-file failed while fetching the pool's files",
		);
		expect(r.out).not.toContain("trigger verdict was not checked");
	});

	it("is BROKEN where git will not locate an absent MERGE_HEAD, never a HEAD-alone baseline (#3184)", () => {
		base(shedLedger(shedBullet(8)));
		writeMap(baselineRows, shedLedger(shedBullet(8)));
		const faulty = writeFaultyGit(
			{ argPrefix: "--git-path" },
			{ exit: 128 },
			{ under: repo },
		);
		const r = check({ WFC_GIT: faulty.git });
		expect(faulty.hits()).toBeGreaterThan(0);
		expect(r.status).toBe(2);
		expect(r.out).toContain("git would not locate MERGE_HEAD");
		expect(r.out).toContain("git rev-parse --git-path MERGE_HEAD");
		expect(r.out).not.toContain("trigger verdict was not checked");
	});

	it("is BROKEN where git will not locate a present MERGE_HEAD", () => {
		base(shedLedger(shedBullet(8)));
		fs.writeFileSync(
			path.join(repo, ".git/MERGE_HEAD"),
			`${git("rev-parse", "HEAD").trim()}\n`,
		);
		writeMap(baselineRows, shedLedger(shedBullet(8)));
		const faulty = writeFaultyGit(
			{ argPrefix: "--git-path" },
			{ exit: 128 },
			{ under: repo },
		);
		const r = check({ WFC_GIT: faulty.git });
		expect(faulty.hits()).toBeGreaterThan(0);
		expect(r.status).toBe(2);
		expect(r.out).toContain("git would not locate MERGE_HEAD");
		expect(r.out).toContain("git rev-parse --git-path MERGE_HEAD");
	});

	it("passes an absent MERGE_HEAD silently", () => {
		base(shedLedger(shedBullet(8)));
		writeMap(baselineRows, shedLedger(shedBullet(9), shedBullet(8)));
		expect(fs.existsSync(path.join(repo, ".git/MERGE_HEAD"))).toBe(false);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("MERGE_HEAD");
		expect(r.out).not.toContain("trigger verdict was not checked");
	});

	it("throws BROKEN on a corrupt index, never reading it as an empty pool", () => {
		base(shedLedger(shedBullet(8)));
		const bad = path.join(repo, "bad.idx");
		fs.writeFileSync(bad, "garbage-not-an-index");
		const probe = keptSpawn("boundary").spawnSync(
			"node",
			[
				"-e",
				"const {stagedPoolDelta}=require(process.argv[1]);" +
					'try{stagedPoolDelta(["HEAD"]);console.log("returned")}' +
					"catch(e){console.log(require(process.argv[2]).outcomeOf(e))}",
				path.resolve(__dirname, "lib/always-loaded-pool.js"),
				path.resolve(__dirname, "lib/outcome-error.js"),
			],
			{
				cwd: repo,
				encoding: "utf8",
				env: { ...process.env, GIT_INDEX_FILE: bad },
			},
		);
		expect(probe.stdout.trim()).toBe("BROKEN");
	});
});
