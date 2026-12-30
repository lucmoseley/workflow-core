// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	baselineRows,
	check,
	MAP,
	pointer,
	type RestatementEntry,
	repoPerCase,
	track,
	writeMap,
	writeRestatements,
} from "./lib/check-doc-map-testkit.ts";
import { mkScratchDir } from "./lib/git-fixture.ts";

repoPerCase();

describe("check-doc-map", () => {
	describe("Section B restated-in paths", () => {
		const entry = (id: string) => `### ${id} · A figure`;

		it("fails on a restated-in path matching no tracked file, naming entry and path", () => {
			writeMap(baselineRows, entry("B1"));
			writeRestatements({
				B1: { paths: [{ path: "notes/renamed-away.md", locator: "§1" }] },
			});
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain("Section B restated-in path(s)");
			expect(r.out).toContain("B1 → notes/renamed-away.md");
			expect(r.out).toContain("renamed or removed");
		});

		it("passes a restated-in path citing a document by its bare filename", () => {
			writeMap(baselineRows, entry("B1"));
			writeRestatements({
				B1: { paths: [{ path: "notes.md" }, { path: "CLAUDE.md" }] },
			});
			expect(check().status).toBe(0);
		});

		it("does not match a suffix that breaks mid-segment", () => {
			writeMap(baselineRows, entry("B1"));
			writeRestatements({ B1: { paths: [{ path: "otes.md" }] } });
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain("B1 → otes.md");
		});

		it("checks the path and ignores the locator beside it", () => {
			writeMap(baselineRows, entry("B1"));
			writeRestatements({
				B1: {
					paths: [
						{ path: "notes.md", locator: "§2/§4" },
						{ path: "CLAUDE.md", locator: "§Ground truth" },
					],
				},
			});
			expect(check().status).toBe(0);
		});

		it("still fails on a dead path carrying a locator", () => {
			writeMap(baselineRows, entry("B1"));
			writeRestatements({
				B1: { paths: [{ path: "docs/gone.md", locator: "§3" }] },
			});
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain("B1 → docs/gone.md");
		});

		it("is BROKEN where a path still holds its locator, saying the locator belongs in its own field", () => {
			writeMap(baselineRows, entry("B1"));
			writeRestatements({ B1: { paths: [{ path: "notes.md L74" }] } });
			const r = check();
			expect(r.status).toBe(2);
			expect(r.out).toContain("locator belongs in its own field");
		});

		it("resolves a restated-in path to a tracked file outside the mapped scope", () => {
			track("scripts/thing.js");
			writeMap(baselineRows, entry("B1"));
			writeRestatements({ B1: { paths: [{ path: "scripts/thing.js" }] } });
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain("all 3 tracked files");
		});

		it("does not count a restated-in path as reached by a route", () => {
			writeMap(baselineRows, entry("B1"));
			writeRestatements({ B1: { paths: [{ path: "notes.md" }] } });
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain("(3 of 3 in-scope files");
		});

		it("reports a dead restatement in the same run as an uncovered file", () => {
			track("docs/unregistered.md");
			writeMap(baselineRows, entry("B1"));
			writeRestatements({ B1: { paths: [{ path: "docs/gone.md" }] } });
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain("docs/unregistered.md");
			expect(r.out).toContain("B1 → docs/gone.md");
			expect(r.out).toContain("FAIL: 2 doc-map problem(s)");
		});

		it("annotates a dead restatement under GITHUB_ACTIONS", () => {
			writeMap(baselineRows, entry("B1"));
			writeRestatements({ B1: { paths: [{ path: "docs/gone.md" }] } });
			const r = check({ GITHUB_ACTIONS: "true" });
			expect(r.stdout).toContain("::error::");
			expect(r.stdout).toContain("Section B restated-in path(s)");
		});

		describe("line-number locators", () => {
			const cases: [string, RestatementEntry, string][] = [
				[
					"a locator",
					{ paths: [{ path: "notes.md", locator: "L241" }] },
					"B1 — L241 in locator on `notes.md`",
				],
				[
					"a gloss",
					{
						paths: [{ path: "notes.md", gloss: "`notes.md` L12 (the figure)" }],
					},
					"B1 — L12 in gloss on `notes.md`",
				],
				[
					"a note",
					{ paths: [{ path: "notes.md" }], note: "walk L7 too" },
					"B1 — L7 in note",
				],
				[
					"a locator, in the path:line form",
					{ paths: [{ path: "notes.md", locator: "notes.md:241" }] },
					"B1 — notes.md:241 in locator on `notes.md`",
				],
				[
					"a note, in the path:range form",
					{
						paths: [{ path: "notes.md" }],
						note: "see `scripts/collect.py:77-85` first",
					},
					"B1 — scripts/collect.py:77-85 in note",
				],
				[
					"a note, on a bare .mts file (#8660)",
					{ paths: [{ path: "notes.md" }], note: "see collect.mts:77 first" },
					"B1 — collect.mts:77 in note",
				],
				[
					"a gloss, on an extensionless path",
					{
						paths: [
							{ path: "notes.md", gloss: "as `.husky/pre-commit:12` does" },
						],
					},
					"B1 — .husky/pre-commit:12 in gloss on `notes.md`",
				],
			];
			for (const [where, data, line] of cases)
				it(`fails the token in ${where}, naming the entry and token and offering a quoted phrase the file holds instead`, () => {
					writeMap(baselineRows, entry("B1"));
					writeRestatements({ B1: data });
					const r = check();
					expect(r.status).toBe(1);
					expect(r.out).toContain(line);
					expect(r.out).toContain("FAIL: 1 doc-map problem(s)");
					expect(r.out).toContain('"quoted phrase" the file holds');
				});
			it("fails the token in the entry's own prose, naming the entry and the token", () => {
				writeMap(
					baselineRows,
					`${entry("B1")}\n\n- **Owner:** \`notes.md\` §Fermi (L148)`,
				);
				writeRestatements({ B1: { paths: [{ path: "notes.md" }] } });
				const r = check();
				expect(r.status).toBe(1);
				expect(r.out).toContain("B1 — L148 in entry prose");
				const envelope = JSON.parse(check({}, "--json").stdout);
				expect(envelope.lineLocators).toEqual([
					{ entry: "B1", where: "entry prose", token: "L148" },
				]);
			});
			it("fails a path:line citation in the entry's own prose, naming the entry and the citation", () => {
				writeMap(
					baselineRows,
					`${entry("B1")}\n\n- **Owner:** \`docs/notes.md:19\` states it`,
				);
				writeRestatements({ B1: { paths: [{ path: "notes.md" }] } });
				const r = check();
				expect(r.status).toBe(1);
				expect(r.out).toContain("B1 — docs/notes.md:19 in entry prose");
			});
			it("passes a §-section locator, a word that merely starts with L, and a colon that is no citation", () => {
				writeMap(
					baselineRows,
					`${entry("B1")}\n\n- **Owner:** \`notes.md\` §4, the L2-cache line and CL4 both, read at 12:30 as a 3:1 ratio from example.com:443`,
				);
				writeRestatements({
					B1: { paths: [{ path: "notes.md", locator: "§4 (CL4)" }] },
				});
				expect(check().status).toBe(0);
			});
		});

		describe("quoted anchors", () => {
			it("fails a locator phrase the file no longer holds, naming only that phrase and offering to re-quote it", () => {
				track("docs/notes.md", "The blended figure is thirty.\n");
				writeMap(baselineRows, entry("B1"));
				writeRestatements({
					B1: {
						paths: [
							{
								path: "docs/notes.md",
								locator:
									'§1 "blended figure is thirty" and "figure was twenty"',
							},
						],
					},
				});
				const r = check();
				expect(r.status).toBe(1);
				expect(r.out).toContain('B1 → docs/notes.md: "figure was twenty"');
				expect(r.out).toContain("FAIL: 1 doc-map problem(s)");
				expect(r.out).not.toContain('"blended figure is thirty"');
				expect(r.out).toContain("Re-quote the phrase");
				const envelope = JSON.parse(check({}, "--json").stdout);
				expect(envelope.deadAnchors).toEqual([
					{ entry: "B1", path: "docs/notes.md", phrase: "figure was twenty" },
				]);
			});
			it("passes every phrase the file holds, and reads a gloss's quotes as prose", () => {
				track("docs/notes.md", "The blended figure is thirty.\n");
				writeMap(baselineRows, entry("B1"));
				writeRestatements({
					B1: {
						paths: [
							{
								path: "docs/notes.md",
								locator: '"blended figure is thirty"',
								gloss: 'once "twenty"',
							},
						],
					},
				});
				expect(check().status).toBe(0);
			});
			it("leaves a dead path to the dead-restatement fault", () => {
				writeMap(baselineRows, entry("B1"));
				writeRestatements({
					B1: { paths: [{ path: "docs/gone.md", locator: '"anything"' }] },
				});
				const r = check();
				expect(r.out).toContain("B1 → docs/gone.md");
				expect(r.out).not.toContain("DEAD-ANCHOR");
			});
		});

		it("says every restatement path is live when they are", () => {
			writeMap(baselineRows, entry("B1"));
			writeRestatements({ B1: { paths: [{ path: "notes.md" }] } });
			const r = check();
			expect(r.out).toContain("every §B restatement path live");
		});

		describe("the restatement census", () => {
			it("reports paths and covered entries, without failing", () => {
				writeMap(baselineRows, [entry("B1"), entry("B2")].join("\n\n"));
				writeRestatements({
					B1: {
						paths: [{ path: "notes.md", locator: "§1" }, { path: "CLAUDE.md" }],
					},
					B2: { paths: [{ path: "notes.md" }] },
				});
				const r = check();
				expect(r.status).toBe(0);
				expect(r.out).toContain("3 restatement path(s) across 2 of 2 §B");
			});

			it("counts an entry the data file does not key in the denominator only", () => {
				writeMap(baselineRows, [entry("B1"), entry("B2")].join("\n\n"));
				writeRestatements({ B1: { paths: [{ path: "notes.md" }] } });
				const r = check();
				expect(r.status).toBe(0);
				expect(r.out).toContain("1 restatement path(s) across 1 of 2 §B");
			});
		});
	});
});

describe("distinct Section B entry ids", () => {
	it("passes on a map whose entry ids are all distinct, and says how many", () => {
		writeMap(baselineRows, "### B1 · One\n\nx\n\n### B2 · Two\n\ny");
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("2 distinct §B entry ids");
	});

	it("fails on a repeated id, naming it and the heading it first appeared under", () => {
		writeMap(
			baselineRows,
			"### B7 · The original\n\nx\n\n### B7 · The accidental twin\n\ny",
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("1 Section B entry id(s) appear more than once");
		expect(r.out).toContain("B7");
		expect(r.out).toContain("The original");
	});

	it("routes the fix to the allocator rather than to renumbering", () => {
		writeMap(baselineRows, "### B7 · One\n\nx\n\n### B7 · Two\n\ny");
		expect(check().out).toContain("alloc-entry");
	});

	it("counts a triplicate as two duplicates, not one", () => {
		writeMap(
			baselineRows,
			"### B7 · One\n\nx\n\n### B7 · Two\n\ny\n\n### B7 · Three\n\nz",
		);
		expect(check().out).toContain("2 Section B entry id(s)");
	});

	it("reads a heading inside a fenced block as an example, not an entry", () => {
		writeMap(
			baselineRows,
			"### B7 · One\n\n```\n### B7 · a quoted example\n```\n\ny",
		);
		expect(check().status).toBe(0);
	});

	it("does not confuse B10 with B1", () => {
		writeMap(baselineRows, "### B1 · One\n\nx\n\n### B10 · Ten\n\ny");
		expect(check().status).toBe(0);
	});
});

describe("Section B entries inside Section B", () => {
	const entry = (id: string) => `### ${id} · A figure`;

	const withSectionC = (inB: string[], belowC: string[]) =>
		[
			...inB.map(entry),
			"## Section C — question routes",
			"### C1 · A question?",
			"- **Read:** `notes.md`",
			...belowC.map(entry),
		].join("\n\n");

	it("passes when every entry sits above Section C", () => {
		writeMap(baselineRows, withSectionC(["B1", "B2", "B3"], []));
		expect(check().status).toBe(0);
	});

	it("names the stray id and its line when one sits below Section C", () => {
		writeMap(baselineRows, withSectionC(["B1", "B2"], ["B3"]));
		const r = check();
		expect(r.out).toContain(
			"1 Section B entry heading(s) sit outside Section B",
		);
		expect(r.out).toMatch(/\n {2}B3 — line \d+, outside Section B/);
		expect(r.out).not.toContain("B1 —");
	});

	it("refuses the commit and counts the stray in the summary tally", () => {
		writeMap(baselineRows, withSectionC(["B1", "B2"], ["B3"]));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("FAIL: 1 doc-map problem(s)");
	});

	it("names every stray, not just the first", () => {
		writeMap(baselineRows, withSectionC(["B1"], ["B2", "B3"]));
		expect(check().out).toContain("2 Section B entry heading(s)");
	});

	it("catches an entry below a section further down than Section C", () => {
		writeMap(
			baselineRows,
			[withSectionC(["B1"], []), "## Capture and placement", entry("B2")].join(
				"\n\n",
			),
		);
		expect(check().out).toContain("B2 — line");
	});

	it("spells the mover from the plugin and the map the host's own, though the plugin ships one too (#5598)", () => {
		const plugin = mkScratchDir("plugin-");
		for (const f of ["scripts/move-stray-doc-map-entries.js", MAP]) {
			fs.mkdirSync(path.join(plugin, path.dirname(f)), { recursive: true });
			fs.writeFileSync(path.join(plugin, f), "x\n");
		}
		writeMap(baselineRows, withSectionC(["B1"], ["B2"]));
		expect(check({ WFC_SCRIPT_ROOT: plugin }).out).toContain(
			`  node ${plugin}/scripts/move-stray-doc-map-entries.js docs/doc-map.md`,
		);
	});

	it("routes the fix to relocation, never a rewrite", () => {
		writeMap(baselineRows, withSectionC(["B1"], ["B2"]));
		const r = check();
		expect(r.out).toContain("in id order, block intact");
		expect(r.out).toContain("relocation, never a rewrite");
	});

	it("ignores an entry heading inside a fenced block below Section C", () => {
		writeMap(
			baselineRows,
			[withSectionC(["B1"], []), "```", entry("B99"), "```"].join("\n\n"),
		);
		expect(check().out).not.toContain("outside Section B");
	});

	it("carries the STRAY-ENTRY tag and its ids in --json", () => {
		writeMap(baselineRows, withSectionC(["B1"], ["B2"]));
		const findings = JSON.parse(check({}, "--json").stdout).findings as {
			tag: string;
			ids?: string[];
			key?: string;
		}[];
		const stray = findings.find((f) => f.tag === "STRAY-ENTRY");
		expect(stray?.ids?.length).toBe(1);
		expect(stray?.ids?.[0]).toContain("B2 — line");
		expect(stray?.key).toBe("STRAY-ENTRY\tB2 — line #, outside Section B");
	});
});

describe("the `Settled at` bullet", () => {
	const entry = (id: string, bullet = "") =>
		[`### ${id} · A figure`, bullet].filter(Boolean).join("\n\n");

	it("fails on an entry carrying no `Settled at` bullet, naming the id", () => {
		writeMap(baselineRows, entry("B1"), { rawEntries: true });
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("1 Section B entr(ies) carry no `Settled at`");
		expect(r.out).toContain("B1");
	});

	it("passes on `**Settled at #<n>**`", () => {
		writeMap(
			baselineRows,
			entry("B1", `${pointer(1)}\n- **Settled at #942**, 23 August 2026.`),
			{
				rawEntries: true,
			},
		);
		expect(check().status).toBe(0);
	});

	it("passes on the `none` form, where nothing decided the figure", () => {
		writeMap(
			baselineRows,
			entry(
				"B1",
				`${pointer(1)}\n- **Settled at:** none — inherited from the brand sheet.`,
			),
			{ rawEntries: true },
		);
		expect(check().status).toBe(0);
	});

	it("names every entry lacking it, not just the first", () => {
		writeMap(baselineRows, [entry("B1"), entry("B2")].join("\n\n"), {
			rawEntries: true,
		});
		expect(check().out).toContain("2 Section B entr(ies)");
	});

	it("routes the fix to the two accepted spellings", () => {
		writeMap(baselineRows, entry("B1"), { rawEntries: true });
		const r = check();
		expect(r.out).toContain("**Settled at #<n>**");
		expect(r.out).toContain("**Settled at:** none");
	});

	it("carries the SETTLED-AT-MISSING tag and its ids in --json", () => {
		writeMap(baselineRows, [entry("B1"), entry("B2")].join("\n\n"), {
			rawEntries: true,
		});
		const findings = JSON.parse(check({}, "--json").stdout).findings as {
			tag: string;
			ids?: string[];
		}[];
		const missing = findings.find((f) => f.tag === "SETTLED-AT-MISSING");
		expect(missing?.ids).toEqual(["B1", "B2"]);
	});
});
