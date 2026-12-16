// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ADMISSIONS,
	admissionsFor,
	baselineRows,
	check,
	git,
	MAP,
	repo,
	repoPerCase,
	words,
	write,
	writeAdmissions,
	writeMap,
} from "./lib/check-doc-map-testkit.ts";

repoPerCase();

describe("the new-entry prose cap", () => {
	const entry = (id: string, n: number) =>
		`### ${id} · Figure ${id}\n\n${words(n)}`;

	const base = (sectionB: string) => {
		writeMap(baselineRows, sectionB);
		git("commit", "-qm", "base");
	};

	it("passes when a new entry is at the cap", () => {
		base(entry("B1", 10));
		writeMap(baselineRows, `${entry("B1", 10)}\n\n${entry("B2", 300)}`);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"no entry new since HEAD over the 300-word prose cap",
		);
	});

	it("fails on a new entry over the cap, naming the id and the excess", () => {
		base(entry("B1", 10));
		writeMap(baselineRows, `${entry("B1", 10)}\n\n${entry("B2", 400)}`);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"1 §B entr(ies) new since HEAD exceed the 300-word prose cap",
		);
		expect(r.out).toContain("B2 — 400 prose words, 100 over the 300-word cap");
		expect(r.out).toContain("FAIL: 1 doc-map problem(s)");
	});

	it("does not fail on an EDIT to an existing over-cap entry", () => {
		base(entry("B1", 400));
		writeMap(baselineRows, `${entry("B1", 400)}\n\ncorrected`);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("NEW-ENTRY-OVER-CAP");
	});

	it("does not fail on an edit that GROWS an existing over-cap entry", () => {
		base(entry("B1", 400));
		writeMap(baselineRows, entry("B1", 900));
		expect(check().status).toBe(0);
	});

	it("still FAILs under --map-dirty, which softens every other assertion, and names the entry and its word count", () => {
		base(entry("B1", 10));
		writeMap(baselineRows, `${entry("B1", 10)}\n\n${entry("B2", 400)}`);
		const r = check({}, MAP, "--map-dirty");
		expect(r.status).toBe(1);
		expect(r.out).toContain("B2 — 400 prose words");
	});

	it("routes the fix to cutting prose, never the skeleton bullets", () => {
		base(entry("B1", 10));
		writeMap(baselineRows, `${entry("B1", 10)}\n\n${entry("B2", 400)}`);
		const r = check();
		expect(r.out).toContain("Cut PROSE from the entry");
		expect(r.out).toContain("the skeleton bullets are uncapped");
		expect(r.out).toContain("duty to record a settled load-bearing fact");
	});

	it("says the cap went unchecked where HEAD holds no copy of the map", () => {
		writeMap(baselineRows, entry("B1", 400));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("the 300-word new-entry prose cap was not checked");
	});

	it("still fails a new over-cap entry that carries an over-cap marker", () => {
		base(entry("B1", 10));
		const marked = `${entry("B2", 400)}\n- **Over cap by ruling (#1911):** every claim here is load-bearing — never cut one to reach 300; read the count from \`overCapEntries()\`.`;
		writeMap(baselineRows, `${entry("B1", 10)}\n\n${marked}`);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("B2 —");
		expect(r.out).toContain("no ruling can predate the entry it exempts");
	});

	it("carries the NEW-ENTRY-OVER-CAP tag and its items in --json", () => {
		base(entry("B1", 10));
		writeMap(baselineRows, `${entry("B1", 10)}\n\n${entry("B2", 400)}`);
		const r = check({}, "--json");
		const finding = JSON.parse(r.stdout).findings.find(
			(f: { tag: string }) => f.tag === "NEW-ENTRY-OVER-CAP",
		);
		expect(finding.entries).toEqual([{ id: "B2", words: 400, excess: 100 }]);
	});
});

describe("the admission record", () => {
	const entry = (id: string) =>
		`### ${id} · Figure ${id}\n\nprose\n- **Settled at #42**, 6 September 2026.`;
	const admission = {
		settledAt: 42,
		confirmed: "Accept recommendation",
		commentUrl: "https://github.com/owner/repo/issues/42#issuecomment-7",
	};

	const base = (sectionB: string) => {
		writeMap(baselineRows, sectionB);
		git("commit", "-qm", "base");
	};

	const admit = (admittedRow: unknown) => {
		base(entry("B1"));
		writeMap(baselineRows, `${entry("B1")}\n\n${entry("B2")}`);
		const data: Record<string, unknown> = { ...admissionsFor(entry("B1")) };
		if (admittedRow !== undefined) data.B2 = admittedRow;
		writeAdmissions(data);
		return check();
	};

	it("passes when the new entry carries a conforming row", () => {
		const r = admit(admission);
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("UNRECORDED-ADMISSION");
	});

	it("fails when the new entry has no row at all, naming the entry and the admissions sidecar", () => {
		const r = admit(undefined);
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"1 §B entr(ies) new since HEAD carry no conforming row in doc-map-admissions.json",
		);
		expect(r.out).toContain("B2 — no row in the admissions sidecar");
		expect(r.out).toContain("FAIL: 1 doc-map problem(s)");
	});

	it("fails a row whose settledAt is not a positive integer, naming the entry", () => {
		const r = admit({ ...admission, settledAt: "42" });
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"B2 — `settledAt` is not a positive integer issue number",
		);
	});

	it("fails a row whose confirmed is empty, naming the entry", () => {
		const r = admit({ ...admission, confirmed: "   " });
		expect(r.status).toBe(1);
		expect(r.out).toContain("B2 — `confirmed` is empty or not a string");
	});

	it("fails a commentUrl that is not an issue-comment permalink, naming the entry", () => {
		const r = admit({
			...admission,
			commentUrl: "https://github.com/owner/repo/issues/42",
		});
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"B2 — `commentUrl` is not a GitHub issue-comment permalink",
		);
	});

	it("fails a commentUrl whose issue disagrees with settledAt, naming the entry and both issue numbers", () => {
		const r = admit({
			...admission,
			commentUrl: "https://github.com/owner/repo/issues/43#issuecomment-7",
		});
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"B2 — `commentUrl` points at issue #43, but `settledAt` names #42",
		);
	});

	it("fails a row that is not an object, naming the entry", () => {
		const r = admit("confirmed");
		expect(r.status).toBe(1);
		expect(r.out).toContain("B2 — its row is not an object");
	});

	it("fails a settledAt that is an integer but not positive, naming the entry", () => {
		const r = admit({ ...admission, settledAt: 0 });
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"B2 — `settledAt` is not a positive integer issue number",
		);
	});

	it("fails a settledAt the entry's own `Settled at` bullet does not name", () => {
		base(entry("B1"));
		writeMap(
			baselineRows,
			`${entry("B1")}\n\n### B2 · Figure B2\n\nprose\n- **Settled at #99**, 6 September 2026.`,
			{ rawEntries: true },
		);
		writeAdmissions({ ...admissionsFor(entry("B1")), B2: admission });
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"B2 — `settledAt` names #42, but the entry's own `Settled at` bullet names #99",
		);
	});

	it("passes a cap-split row, which carries no confirmation at all", () => {
		const r = admit({ capSplit: true, from: "B1", settledAt: 42 });
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("UNRECORDED-ADMISSION");
	});

	it("fails a cap-split row that names no id it came from", () => {
		const r = admit({ capSplit: true, settledAt: 42 });
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"B2 — `capSplit` is set but `from` names no `B<n>` the split came from",
		);
	});

	it("names the absent sidecar rather than sending you to write a row twice", () => {
		base(entry("B1"));
		writeMap(baselineRows, `${entry("B1")}\n\n${entry("B2")}`);
		fs.rmSync(path.join(repo, ADMISSIONS));
		expect(check().out).toContain("the sidecar went unstaged");
	});

	it("does not fail on an EDIT to an existing entry with no row", () => {
		base(entry("B1"));
		writeMap(baselineRows, `${entry("B1")}\n\ncorrected`);
		writeAdmissions({});
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("UNRECORDED-ADMISSION");
	});

	it("still FAILs under --map-dirty, which softens every other assertion, and names the entry with no admissions row", () => {
		base(entry("B1"));
		writeMap(baselineRows, `${entry("B1")}\n\n${entry("B2")}`);
		writeAdmissions(admissionsFor(entry("B1")));
		const r = check({}, MAP, "--map-dirty");
		expect(r.status).toBe(1);
		expect(r.out).toContain("B2 — no row in the admissions sidecar");
	});

	it("fails, rather than BROKENs, where the sidecar is absent, naming the entry with no row", () => {
		base(entry("B1"));
		writeMap(baselineRows, `${entry("B1")}\n\n${entry("B2")}`);
		fs.rmSync(path.join(repo, ADMISSIONS));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("B2 — no row in the admissions sidecar");
		expect(r.out).not.toContain("admissions data file unreadable");
	});

	it("BROKENs on a sidecar that will not parse", () => {
		base(entry("B1"));
		writeMap(baselineRows, `${entry("B1")}\n\n${entry("B2")}`);
		write(ADMISSIONS, "{ not json");
		expect(check().out).toContain("admissions data file unreadable");
	});

	it("says the record went unchecked where HEAD holds no copy of the map", () => {
		writeMap(baselineRows, entry("B1"));
		writeAdmissions({});
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("the admission record was not checked");
	});

	it("routes the fix to posting the comment FIRST", () => {
		const r = admit(undefined);
		expect(r.out).toContain("POST THAT COMMENT FIRST");
		expect(r.out).toContain("his words stay in the comment");
		expect(r.out).toContain("it cannot prove the founder spoke");
	});

	it("carries the UNRECORDED-ADMISSION tag and its items in --json", () => {
		base(entry("B1"));
		writeMap(baselineRows, `${entry("B1")}\n\n${entry("B2")}`);
		writeAdmissions(admissionsFor(entry("B1")));
		const r = check({}, "--json");
		const finding = JSON.parse(r.stdout).findings.find(
			(f: { tag: string }) => f.tag === "UNRECORDED-ADMISSION",
		);
		expect(finding.entries).toEqual([
			{ id: "B2", why: "no row in the admissions sidecar" },
		]);
	});
});
