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
	repo,
	repoPerCase,
	shedBullet,
	shedLedger,
	writeMap,
} from "./lib/check-doc-map-testkit.ts";

repoPerCase();

describe("the shed-ledger entry cap", () => {
	const bullet = (issue: number, bytes: number) => {
		const head = `  - **#${issue}**, 20 August 2026 — `;
		return head + "x".repeat(Math.max(0, bytes - Buffer.byteLength(head)));
	};

	const ledger = (...bullets: string[]) =>
		["- **Sheds paid, most recent first:**", ...bullets].join("\n");

	it("passes when every entry but the newest is at the cap", () => {
		writeMap(baselineRows, ledger(bullet(9, 4000), bullet(8, 440)));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"every shed-ledger entry but the newest at or under 440 B",
		);
	});

	it("fails a compacted entry over the cap, naming its issue and excess", () => {
		writeMap(baselineRows, ledger(bullet(9, 4000), bullet(8, 441)));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("1 shed-ledger entr(ies) exceed the 440 B cap");
		expect(r.out).toContain("#8 — 441 B, 1 over the 440 B cap");
		expect(r.out).toContain("FAIL: 1 doc-map problem(s)");
	});

	it("exempts the newest entry however long it is", () => {
		writeMap(baselineRows, ledger(bullet(9, 9000)));
		expect(check().status).toBe(0);
	});

	it("ignores bullets that are not nested under the stem", () => {
		writeMap(
			baselineRows,
			[
				ledger(bullet(9, 4000), bullet(8, 300)),
				"- **Rejected, with the residual reason:**",
				`  - ${"y".repeat(900)}`,
			].join("\n"),
		);
		expect(check().status).toBe(0);
	});

	it("still FAILs under --map-dirty, which softens every other assertion, and names the ledger entry and its size", () => {
		writeMap(baselineRows, ledger(bullet(9, 4000), bullet(8, 800)));
		const r = check({}, MAP, "--map-dirty");
		expect(r.status).toBe(1);
		expect(r.out).toContain("#8 — 800 B");
	});

	it("says the cap went unchecked where the map carries no stem line", () => {
		writeMap(baselineRows);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("the 440 B shed-ledger entry cap was not checked");
		expect(r.out).not.toContain("every shed-ledger entry but the newest");
	});

	it("charges an entry's sub-bullets and continuation lines to that entry", () => {
		writeMap(
			baselineRows,
			ledger(
				bullet(9, 4000),
				bullet(8, 300),
				`    - ${"y".repeat(150)}`,
				`    a continuation line, ${"z".repeat(100)}`,
			),
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("#8 — 581 B, 141 over the 440 B cap");
	});

	it("exempts the newest entry's sub-bullets along with it", () => {
		writeMap(
			baselineRows,
			ledger(bullet(9, 4000), `    - ${"y".repeat(900)}`, bullet(8, 300)),
		);
		expect(check().status).toBe(0);
	});

	it("routes the fix to the five things a compacted entry keeps", () => {
		writeMap(baselineRows, ledger(bullet(9, 4000), bullet(8, 900)));
		const r = check();
		expect(r.out).toContain("Only the NEWEST entry is written in full");
		expect(r.out).toContain("what it did in one clause");
		expect(r.out).toContain("its named residual");
		expect(r.out).toContain(
			"its verdict is a sixth element beside the residual",
		);
		expect(r.out).toContain("never inside it");
		expect(r.out).toContain("recoverable from the tranche's own issue");
	});

	it("carries the LEDGER-ENTRY-OVER-CAP tag and its items in --json", () => {
		writeMap(baselineRows, ledger(bullet(9, 4000), bullet(8, 500)));
		const r = check({}, "--json");
		const finding = JSON.parse(r.stdout).findings.find(
			(f: { tag: string }) => f.tag === "LEDGER-ENTRY-OVER-CAP",
		);
		expect(finding.entries).toEqual([{ label: "#8", bytes: 500, excess: 60 }]);
	});
});

describe("the compaction verdict", () => {
	const prediction = " **Prediction:** the guard fires within the tranche.";

	const base = (sectionB: string) => {
		writeMap(baselineRows, sectionB);
		commit("base");
	};

	it("passes a compaction that carries the verdict it owes", () => {
		base(shedLedger(shedBullet(8, prediction)));
		writeMap(
			baselineRows,
			shedLedger(
				shedBullet(9),
				shedBullet(
					8,
					" **Verdict: held** — the guard fired 12 times since 20 Aug.",
				),
			),
		);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("§5's verdict is not there to find");
	});

	it("fails a compaction whose verdict is absent, naming the ledger entry", () => {
		base(shedLedger(shedBullet(8, prediction)));
		writeMap(baselineRows, shedLedger(shedBullet(9), shedBullet(8)));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"#8 — it carried a prediction and its compacted form carries no " +
				"`**Verdict` verdict of its own",
		);
		expect(r.out).toContain("FAIL: 1 doc-map problem(s)");
	});

	it("fails a verdict folded into the named residual, reading it as no Verdict of its own", () => {
		base(shedLedger(shedBullet(8, prediction)));
		writeMap(
			baselineRows,
			shedLedger(
				shedBullet(9),
				shedBullet(
					8,
					" **Residual:** held — the guard fired 12 times since 20 Aug.",
				),
			),
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("carries no `**Verdict` verdict of its own");
	});

	const labelled = (label: string, tail = "") =>
		`  - **${label}**, 20 August 2026 — **+10 B**: an addition.${tail}`;

	it("passes a labelled tranche's compaction whose verdict names its issue", () => {
		base(shedLedger(labelled("#8 review", prediction), shedBullet(8)));
		writeMap(
			baselineRows,
			shedLedger(
				shedBullet(9),
				labelled("#8 review", " **Verdict on #8:** held, it fired twice."),
				shedBullet(8),
			),
		);
		expect(check().status).toBe(0);
	});

	it("fails a compaction relabelled as it was compacted, carrying no verdict", () => {
		base(shedLedger(labelled("#8 review", prediction), shedBullet(7)));
		writeMap(
			baselineRows,
			shedLedger(shedBullet(9), labelled("#8 follow-up"), shedBullet(7)),
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("carries no `**Verdict` verdict of its own");
	});

	it("fails a verdict under the word floor, naming the count", () => {
		base(shedLedger(shedBullet(8, prediction)));
		writeMap(
			baselineRows,
			shedLedger(shedBullet(9), shedBullet(8, " **Verdict:** held")),
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"its `**Verdict` verdict is 1 word(s); 3 is the floor",
		);
	});

	it("passes a compaction of an entry that carried no prediction", () => {
		base(shedLedger(shedBullet(8)));
		writeMap(baselineRows, shedLedger(shedBullet(9), shedBullet(8)));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("§5's verdict is not there to find");
	});

	it("says nothing where the newest entry is the one HEAD already held", () => {
		base(shedLedger(shedBullet(8, prediction)));
		writeMap(
			baselineRows,
			shedLedger(shedBullet(8, prediction), shedBullet(7)),
		);
		expect(check().status).toBe(0);
	});

	it("says nothing where the displaced entry has left the ledger", () => {
		base(shedLedger(shedBullet(8, prediction)));
		writeMap(baselineRows, shedLedger(shedBullet(9)));
		expect(check().status).toBe(0);
	});

	it("still FAILs under --map-dirty, which softens every other assertion, and says the compaction carries no Verdict of its own", () => {
		base(shedLedger(shedBullet(8, prediction)));
		writeMap(baselineRows, shedLedger(shedBullet(9), shedBullet(8)));
		const r = check({}, MAP, "--map-dirty");
		expect(r.status).toBe(1);
		expect(r.out).toContain("carries no `**Verdict` verdict of its own");
	});

	it("fails a verdict naming another entry's issue", () => {
		base(shedLedger(shedBullet(8, prediction)));
		writeMap(
			baselineRows,
			shedLedger(
				shedBullet(9),
				shedBullet(8, " **Verdict on #7:** held — #7's guard fired 12 times."),
			),
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("carries no `**Verdict` verdict of its own");
	});

	it("passes a verdict naming this entry's own issue", () => {
		base(shedLedger(shedBullet(8, prediction)));
		writeMap(
			baselineRows,
			shedLedger(
				shedBullet(9),
				shedBullet(8, " **Verdict on #8:** held — the guard fired 12 times."),
			),
		);
		expect(check().status).toBe(0);
	});

	it("does not count a following element's words toward the floor", () => {
		base(shedLedger(shedBullet(8, prediction)));
		writeMap(
			baselineRows,
			shedLedger(
				shedBullet(9),
				shedBullet(
					8,
					" **Verdict:** **Residual:** the shed is refused, do not re-propose.",
				),
			),
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("verdict is 0 word(s); 3 is the floor");
	});

	it("judges HEAD alone, so a merge parent's compaction is not refused", () => {
		base(shedLedger(shedBullet(8, prediction)));
		const otherParent = git("rev-parse", "HEAD").trim();
		writeMap(baselineRows, shedLedger(shedBullet(9), shedBullet(8)));
		git("add", "--", MAP);
		commit("the other branch's own compaction, already committed");
		fs.writeFileSync(path.join(repo, ".git/MERGE_HEAD"), `${otherParent}\n`);
		expect(check().status).toBe(0);
	});

	it("carries the LEDGER-COMPACTION-VERDICT tag and its items in --json", () => {
		base(shedLedger(shedBullet(8, prediction)));
		writeMap(baselineRows, shedLedger(shedBullet(9), shedBullet(8)));
		const r = check({}, "--json");
		const finding = JSON.parse(r.stdout).findings.find(
			(f: { tag: string }) => f.tag === "LEDGER-COMPACTION-VERDICT",
		);
		expect(finding.entries).toEqual([
			{
				label: "#8",
				fault:
					"it carried a prediction and its compacted form carries no " +
					"`**Verdict` verdict of its own",
			},
		]);
	});
});
