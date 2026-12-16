// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	baselineRows,
	check,
	git,
	MAP,
	repoPerCase,
	words,
	writeMap,
} from "./lib/check-doc-map-testkit.ts";

repoPerCase();

describe("the stale over-cap marker", () => {
	const buildMarkerText = (n: number) =>
		`- **Over cap by ruling (#${n}):** every claim here is load-bearing — never cut one to reach 300; read the count from \`overCapEntries()\`.`;
	const markerWords = (n: number) =>
		(buildMarkerText(n).match(/\S+/g) || []).length;

	const entry = (id: string, n: number, markerTicket: number | null) => {
		const marker = markerTicket === null ? null : buildMarkerText(markerTicket);
		const bodyWords =
			n - (markerTicket === null ? 0 : markerWords(markerTicket));
		return [
			`### ${id} · Figure ${id}`,
			"",
			words(bodyWords),
			...(marker === null ? [] : [marker]),
		].join("\n");
	};

	it("passes on a marked entry that is still over cap", () => {
		writeMap(baselineRows, entry("B1", 400, 1911));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("no stale over-cap marker");
	});

	it("passes on an entry with no marker, over cap or not", () => {
		writeMap(baselineRows, entry("B1", 400, null));
		const r = check();
		expect(r.status).toBe(0);
	});

	it("fails on a marked entry that has fallen at the cap, naming the id and the ticket", () => {
		writeMap(baselineRows, entry("B1", 300, 1911));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"1 §B entr(ies) carry an over-cap marker but are no longer over cap",
		);
		expect(r.out).toContain("B1 — 300 prose words, marked exempt by #1911");
		expect(r.out).toContain("FAIL: 1 doc-map problem(s)");
	});

	it("fails on a marked entry well under the cap", () => {
		writeMap(baselineRows, entry("B1", 10, 1911));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"1 §B entr(ies) carry an over-cap marker but are no longer over cap",
		);
	});

	it("still FAILs under --map-dirty, which softens every other assertion, and names the entry, its word count and its exemption marker", () => {
		writeMap(baselineRows, entry("B1", 300, 1911));
		const r = check({}, MAP, "--map-dirty");
		expect(r.status).toBe(1);
		expect(r.out).toContain("B1 — 300 prose words, marked exempt by #1911");
	});

	it("routes the fix to dropping the marker bullet", () => {
		writeMap(baselineRows, entry("B1", 300, 1911));
		const r = check();
		expect(r.out).toContain("Drop the `Over cap by ruling (#n)` bullet");
	});

	it("carries the STALE-OVER-CAP-MARKER tag and its items in --json", () => {
		writeMap(baselineRows, entry("B1", 300, 1911));
		const r = check({}, "--json");
		const finding = JSON.parse(r.stdout).findings.find(
			(f: { tag: string }) => f.tag === "STALE-OVER-CAP-MARKER",
		);
		expect(finding.entries).toEqual([
			{ id: "B1", words: 300, exemptedAt: 1911 },
		]);
	});
});

describe("the malformed over-cap marker", () => {
	const entry = (id: string, line: string | null, n = 10) =>
		[
			`### ${id} · Figure ${id}`,
			"",
			words(n),
			...(line === null ? [] : [line]),
		].join("\n");

	const nearMiss =
		"- **Over cap by ruling (#1911)**: every claim here is load-bearing.";
	const valid =
		"- **Over cap by ruling (#1911):** every claim here is load-bearing.";

	it("warns on a near miss, naming the entry and quoting the line", () => {
		writeMap(baselineRows, entry("B1", nearMiss));
		const r = check();
		expect(r.out).toContain(
			"1 §B line(s) look like an over-cap marker but do not parse as one:",
		);
		expect(r.out).toContain(`B1 — ${nearMiss}`);
	});

	it("exits 0 on a near miss and leaves the doc-map count alone", () => {
		writeMap(baselineRows, entry("B1", nearMiss));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN: 0 doc-map problem(s)");
	});

	it("stays silent on the marker's own correct spelling", () => {
		writeMap(baselineRows, entry("B1", valid, 400));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("look like an over-cap marker");
	});

	it("stays silent on an entry mentioning nothing of the sort", () => {
		writeMap(baselineRows, entry("B1", null));
		const r = check();
		expect(r.out).not.toContain("look like an over-cap marker");
	});

	it("routes the fix to the marker's exact spelling", () => {
		writeMap(baselineRows, entry("B1", nearMiss));
		const r = check();
		expect(r.out).toContain(
			"Respell the bullet exactly `- **Over cap by ruling (#n):**`",
		);
	});

	it("carries the MALFORMED-OVER-CAP-MARKER tag and its items in --json", () => {
		writeMap(baselineRows, entry("B1", nearMiss));
		const r = check({}, "--json");
		const finding = JSON.parse(r.stdout).findings.find(
			(f: { tag: string }) => f.tag === "MALFORMED-OVER-CAP-MARKER",
		);
		expect(finding.lines).toEqual([{ id: "B1", line: nearMiss }]);
		expect(finding.severity).toBe("WARN");
	});
});

describe("growth in an over-cap-by-ruling entry", () => {
	const buildMarkerText = (n: number) =>
		`- **Over cap by ruling (#${n}):** every claim here is load-bearing — never cut one to reach 300; read the count from \`overCapEntries()\`.`;
	const markerWords = (n: number) =>
		(buildMarkerText(n).match(/\S+/g) || []).length;

	const entry = (id: string, n: number, markerTicket: number | null) => {
		const marker = markerTicket === null ? null : buildMarkerText(markerTicket);
		const bodyWords =
			n - (markerTicket === null ? 0 : markerWords(markerTicket));
		return [
			`### ${id} · Figure ${id}`,
			"",
			words(bodyWords),
			...(marker === null ? [] : [marker]),
		].join("\n");
	};

	const base = (sectionB: string) => {
		writeMap(baselineRows, sectionB);
		git("commit", "-qm", "base");
	};

	it("WARNs on a marked entry that grew, naming what it was and by how much", () => {
		base(entry("B1", 400, 1911));
		writeMap(baselineRows, entry("B1", 420, 1911));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"1 §B entr(ies) marked over cap by ruling grew in this commit",
		);
		expect(r.out).toContain(
			"B1 — 400 → 420 prose words, +20, marked exempt by #1911",
		);
	});

	it("passes silently where the marked entry held steady", () => {
		base(entry("B1", 400, 1911));
		writeMap(baselineRows, entry("B1", 400, 1911));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("marked over cap by ruling grew");
	});

	it("says nothing about growth in an over-cap entry carrying no marker", () => {
		base(entry("B1", 400, null));
		writeMap(baselineRows, entry("B1", 420, null));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("marked over cap by ruling grew");
	});

	it("still WARNs under --map-dirty, naming the entry, its word growth and its exemption", () => {
		base(entry("B1", 400, 1911));
		writeMap(baselineRows, entry("B1", 420, 1911));
		const r = check({}, MAP, "--map-dirty");
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"B1 — 400 → 420 prose words, +20, marked exempt by #1911",
		);
	});

	it("routes the fix to paying for the addition inside the same entry", () => {
		base(entry("B1", 400, 1911));
		writeMap(baselineRows, entry("B1", 420, 1911));
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("Pay for the addition inside the same entry");
		expect(r.out).toContain(
			"Never cut a claim to get there (mantahostels#1911, mantahostels#1935)",
		);
	});

	it("keeps the grown entries out of the --json data envelope", () => {
		base(entry("B1", 400, 1911));
		writeMap(baselineRows, entry("B1", 420, 1911));
		const parsed = JSON.parse(check({}, "--json").stdout);
		expect(
			parsed.findings.some(
				(f: { tag: string }) => f.tag === "OVER-CAP-ENTRY-GREW",
			),
		).toBe(true);
		expect(JSON.stringify(parsed.data ?? {})).not.toContain("growth");
		expect(parsed.count ?? 0).toBe(0);
	});

	it("carries the OVER-CAP-ENTRY-GREW tag and its items in --json", () => {
		base(entry("B1", 400, 1911));
		writeMap(baselineRows, entry("B1", 420, 1911));
		const r = check({}, "--json");
		const finding = JSON.parse(r.stdout).findings.find(
			(f: { tag: string }) => f.tag === "OVER-CAP-ENTRY-GREW",
		);
		expect(finding.entries).toEqual([
			{ id: "B1", words: 420, was: 400, growth: 20, exemptedAt: 1911 },
		]);
	});

	describe("a dropped over-cap-by-ruling marker", () => {
		it("WARNs on an over-cap entry whose marker went, naming the ruling", () => {
			base(entry("B1", 400, 1911));
			writeMap(baselineRows, entry("B1", 400, null));
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				"1 over-cap §B entr(ies) lost the marker the baseline carried",
			);
			expect(r.out).toContain(
				"B1 — 400 prose words, marked exempt by #1911 until this commit",
			);
		});

		it("says nothing where the entry was drained under the cap too", () => {
			base(entry("B1", 400, 1911));
			writeMap(baselineRows, entry("B1", 250, null));
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).not.toContain("lost the marker the baseline carried");
		});

		it("says nothing where the marker is still there", () => {
			base(entry("B1", 400, 1911));
			writeMap(baselineRows, entry("B1", 420, 1911));
			const r = check();
			expect(r.out).not.toContain("lost the marker the baseline carried");
		});

		it("still WARNs under --map-dirty, naming the entry and the exemption this commit drops", () => {
			base(entry("B1", 400, 1911));
			writeMap(baselineRows, entry("B1", 400, null));
			const r = check({}, MAP, "--map-dirty");
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				"B1 — 400 prose words, marked exempt by #1911 until this commit",
			);
		});

		it("routes an accident to putting the bullet back, and names the deliberate case", () => {
			base(entry("B1", 400, 1911));
			writeMap(baselineRows, entry("B1", 400, null));
			const r = check();
			expect(r.out).toContain("Deleted by accident?");
			expect(r.out).toContain("Un-marked on purpose, the ruling revisited?");
		});

		it("keeps the dropped entries out of the --json data envelope", () => {
			base(entry("B1", 400, 1911));
			writeMap(baselineRows, entry("B1", 400, null));
			const parsed = JSON.parse(check({}, "--json").stdout);
			expect(
				parsed.findings.some(
					(f: { tag: string }) => f.tag === "OVER-CAP-MARKER-DROPPED",
				),
			).toBe(true);
			expect(JSON.stringify(parsed.data ?? {})).not.toContain(
				"OVER-CAP-MARKER-DROPPED",
			);
			expect(parsed.count ?? 0).toBe(0);
		});

		it("carries the OVER-CAP-MARKER-DROPPED tag and its items in --json", () => {
			base(entry("B1", 400, 1911));
			writeMap(baselineRows, entry("B1", 400, null));
			const r = check({}, "--json");
			const finding = JSON.parse(r.stdout).findings.find(
				(f: { tag: string }) => f.tag === "OVER-CAP-MARKER-DROPPED",
			);
			expect(finding.entries).toEqual([
				{ id: "B1", words: 400, exemptedAt: 1911 },
			]);
			expect(finding.severity).toBe("WARN");
		});
	});
});
