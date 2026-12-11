// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ignoreFailure } from "./caught.js";
import {
	droppedExemptionMarkers,
	grownExemptEntries,
	newOverCapEntries,
	PROSE_CAP_WORDS,
	readSectionBBirths,
} from "./doc-map.js";
import { commitAt, docRepoBuilds } from "./doc-map-testkit.ts";
import { defineKeyedTemplate, defineTemplate } from "./git-fixture.ts";

const docRepo = defineTemplate({ configured: docRepoBuilds.configured });

describe("the new-entry cap's git readers", () => {
	let repo: string;
	const mapPath = "docs/doc-map.md";

	const git = (args: string[]) =>
		execFileSync("git", args, { cwd: repo, encoding: "utf8" });

	const prose = (n: number) =>
		Array.from({ length: n }, (_, i) => `w${i}`).join(" ");

	const doc = (entries: [string, number][]) =>
		[
			"## Section B",
			"",
			...entries.flatMap(([id, n]) => [
				`### ${id} · Figure ${id}`,
				"",
				"- **Owner:** x",
				"",
				prose(n),
				"",
			]),
		].join("\n");

	const daysBack = (days: number) =>
		new Date(Date.now() - days * 24 * 60 * 60 * 1000);

	const commit = (entries: [string, number][], daysAgo: number) =>
		commitAt(repo, mapPath, doc(entries), daysBack(daysAgo));

	const seededMap = defineKeyedTemplate(
		(key: { text: string; daysAgo?: string }) => (at) => {
			docRepo.instantiate(at, "configured");
			commitAt(
				at,
				mapPath,
				key.text,
				key.daysAgo === undefined ? undefined : daysBack(Number(key.daysAgo)),
			);
		},
	);

	const enter = (seeded?: { text: string; daysAgo?: number }) => {
		if (seeded)
			seededMap.instantiate(repo, {
				text: seeded.text,
				daysAgo: seeded.daysAgo?.toString(),
			});
		else docRepo.instantiate(repo, "configured");
	};

	const seed = (entries: [string, number][], daysAgo: number) =>
		enter({ text: doc(entries), daysAgo });

	beforeEach(() => {
		repo = fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-births-"));
	});

	afterEach(() => {
		fs.rmSync(repo, { recursive: true, force: true });
	});

	describe("the HEAD baseline", () => {
		it("reads HEAD's copy, not the working tree's", () => {
			seed([["B1", 10]], 1);
			const staged = doc([
				["B1", 10],
				["B2", 400],
			]);
			fs.writeFileSync(path.join(repo, mapPath), staged);
			expect(newOverCapEntries(repo, staged, mapPath)).toEqual([
				{ id: "B2", words: 400, excess: 100 },
			]);
		});

		it("falls back to the tracked path for a copy git has never seen", () => {
			seed([["B1", 10]], 1);
			const copy = path.join(repo, "scratch-map.md");
			fs.writeFileSync(copy, doc([["B1", 900]]));
			expect(newOverCapEntries(repo, doc([["B1", 900]]), copy)).toEqual([]);
		});
	});

	describe("newOverCapEntries", () => {
		it("is null where HEAD holds no copy, never an empty list", () => {
			enter();
			expect(newOverCapEntries(repo, doc([["B1", 900]]), mapPath)).toBeNull();
		});

		it("names an added entry over the cap, with its excess", () => {
			seed([["B1", 10]], 1);
			const result = newOverCapEntries(
				repo,
				doc([
					["B1", 10],
					["B2", 400],
				]),
				mapPath,
			);
			expect(result).toEqual([{ id: "B2", words: 400, excess: 100 }]);
		});

		it("ignores an entry HEAD already holds, however far over the cap", () => {
			seed([["B1", 900]], 1);
			expect(newOverCapEntries(repo, doc([["B1", 950]]), mapPath)).toEqual([]);
		});

		it("ignores an added entry at the cap exactly", () => {
			seed([["B1", 10]], 1);
			expect(
				newOverCapEntries(
					repo,
					doc([
						["B1", 10],
						["B2", 300],
					]),
					mapPath,
				),
			).toEqual([]);
		});

		it("does not read the other parent's entries as new, mid-merge", () => {
			seed([["B1", 10]], 1);
			git(["checkout", "-qb", "other"]);
			fs.writeFileSync(
				path.join(repo, mapPath),
				doc([
					["B1", 10],
					["B2", 900],
				]),
			);
			git(["add", "--", mapPath]);
			git(["commit", "-qm", "theirs adds a fat B2", "--", mapPath]);
			git(["checkout", "-q", "main"]);
			fs.writeFileSync(path.join(repo, "docs", "other.md"), "ours\n");
			git(["add", "--", "docs/other.md"]);
			git(["commit", "-qm", "ours", "--", "docs/other.md"]);
			git(["merge", "-q", "--no-commit", "--no-ff", "other"]);

			const merged = fs.readFileSync(path.join(repo, mapPath), "utf8");
			expect(newOverCapEntries(repo, merged, mapPath)).toEqual([]);
		});

		it("orders by excess, heaviest first", () => {
			seed([["B1", 10]], 1);
			const result = newOverCapEntries(
				repo,
				doc([
					["B1", 10],
					["B2", 400],
					["B3", 700],
				]),
				mapPath,
			);
			expect(result?.map((e: { id: string }) => e.id)).toEqual(["B3", "B2"]);
		});
	});

	describe("grownExemptEntries / droppedExemptionMarkers", () => {
		const exemptMarker =
			"- **Over cap by ruling (#1911):** every claim here is load-bearing — never cut one to reach 300; read the count from `overCapEntries()`.";
		const markerWords = (exemptMarker.match(/\S+/g) || []).length;

		const markedDoc = (entries: [string, number, boolean][]) =>
			[
				"## Section B",
				"",
				...entries.flatMap(([id, n, marked]) => [
					`### ${id} · Figure ${id}`,
					"",
					"- **Owner:** x",
					"",
					...(marked ? [exemptMarker] : []),
					prose(marked ? n - markerWords : n),
					"",
				]),
			].join("\n");

		const commitMarked = (entries: [string, number, boolean][]) =>
			commitAt(repo, mapPath, markedDoc(entries));

		const seedMarked = (entries: [string, number, boolean][]) =>
			enter({ text: markedDoc(entries) });

		it("is null where HEAD holds no copy, never an empty list", () => {
			enter();
			expect(
				grownExemptEntries(repo, markedDoc([["B1", 400, true]]), mapPath),
			).toBeNull();
		});

		it("names a marked entry that grew, with what it was and by how much", () => {
			seedMarked([["B1", 400, true]]);
			expect(
				grownExemptEntries(repo, markedDoc([["B1", 420, true]]), mapPath),
			).toEqual([
				{ id: "B1", words: 420, was: 400, growth: 20, exemptedAt: 1911 },
			]);
		});

		it("ignores growth in an over-cap entry carrying no marker", () => {
			seedMarked([["B1", 400, false]]);
			expect(
				grownExemptEntries(repo, markedDoc([["B1", 420, false]]), mapPath),
			).toEqual([]);
		});

		it("ignores a marked entry that shrank", () => {
			seedMarked([["B1", 420, true]]);
			expect(
				grownExemptEntries(repo, markedDoc([["B1", 400, true]]), mapPath),
			).toEqual([]);
		});

		it("ignores a marked entry that held steady", () => {
			seedMarked([["B1", 400, true]]);
			expect(
				grownExemptEntries(repo, markedDoc([["B1", 400, true]]), mapPath),
			).toEqual([]);
		});

		it("ignores a marked entry no committed rev holds", () => {
			seedMarked([["B1", 400, true]]);
			expect(
				grownExemptEntries(
					repo,
					markedDoc([
						["B1", 400, true],
						["B2", 500, true],
					]),
					mapPath,
				),
			).toEqual([]);
		});

		it("ignores a marked entry that grew but is still under the cap", () => {
			seedMarked([["B1", 200, true]]);
			expect(
				grownExemptEntries(repo, markedDoc([["B1", 250, true]]), mapPath),
			).toEqual([]);
		});

		it("does not read the other parent's growth as this commit's, mid-merge", () => {
			seedMarked([["B1", 400, true]]);
			git(["checkout", "-qb", "other"]);
			fs.writeFileSync(
				path.join(repo, mapPath),
				markedDoc([["B1", 450, true]]),
			);
			git(["add", "--", mapPath]);
			git(["commit", "-qm", "theirs grows B1", "--", mapPath]);
			git(["checkout", "-q", "main"]);
			fs.writeFileSync(path.join(repo, "docs", "other.md"), "ours\n");
			git(["add", "--", "docs/other.md"]);
			git(["commit", "-qm", "ours", "--", "docs/other.md"]);
			git(["merge", "-q", "--no-commit", "--no-ff", "other"]);

			const merged = fs.readFileSync(path.join(repo, mapPath), "utf8");
			expect(grownExemptEntries(repo, merged, mapPath)).toEqual([]);
		});

		it("reads growth a cherry-pick brings in, never taking its source as baseline", () => {
			seedMarked([["B1", 400, true]]);
			git(["checkout", "-qb", "other"]);
			commitMarked([["B1", 450, true]]);
			const sha = git(["rev-parse", "HEAD"]).trim();
			git(["checkout", "-q", "main"]);
			commitMarked([["B1", 410, true]]);
			ignoreFailure(() => git(["cherry-pick", sha]));
			expect(
				git(["rev-parse", "--verify", "--quiet", "CHERRY_PICK_HEAD"]).trim(),
			).toBe(sha);
			expect(
				grownExemptEntries(repo, markedDoc([["B1", 450, true]]), mapPath),
			).toEqual([
				{ id: "B1", words: 450, was: 410, growth: 40, exemptedAt: 1911 },
			]);
		});

		it("ignores the commit that first marks an unmarked over-cap entry", () => {
			seedMarked([["B1", 400, false]]);
			expect(
				grownExemptEntries(repo, markedDoc([["B1", 400, true]]), mapPath),
			).toEqual([]);
		});

		it("still ignores a first marking that also grew the entry", () => {
			seedMarked([["B1", 400, false]]);
			expect(
				grownExemptEntries(repo, markedDoc([["B1", 450, true]]), mapPath),
			).toEqual([]);
		});

		it("orders by growth, largest first", () => {
			seedMarked([
				["B1", 400, true],
				["B2", 400, true],
			]);
			const result = grownExemptEntries(
				repo,
				markedDoc([
					["B1", 410, true],
					["B2", 450, true],
				]),
				mapPath,
			);
			expect(result?.map((e: { id: string }) => e.id)).toEqual(["B2", "B1"]);
		});

		describe("droppedExemptionMarkers", () => {
			it("is null where HEAD holds no copy, never an empty list", () => {
				enter();
				expect(
					droppedExemptionMarkers(
						repo,
						markedDoc([["B1", 400, false]]),
						mapPath,
					),
				).toBeNull();
			});

			it("names an over-cap entry whose marker went, and the ruling it cited", () => {
				seedMarked([["B1", 400, true]]);
				expect(
					droppedExemptionMarkers(
						repo,
						markedDoc([["B1", 400, false]]),
						mapPath,
					),
				).toEqual([{ id: "B1", words: 400, exemptedAt: 1911 }]);
			});

			it("names it even where the entry did not grow or shrink", () => {
				seedMarked([["B1", 400, true]]);
				expect(
					droppedExemptionMarkers(
						repo,
						markedDoc([["B1", 380, false]]),
						mapPath,
					),
				).toEqual([{ id: "B1", words: 380, exemptedAt: 1911 }]);
			});

			it("ignores an entry drained under the cap in the same commit", () => {
				seedMarked([["B1", 400, true]]);
				expect(
					droppedExemptionMarkers(
						repo,
						markedDoc([["B1", 250, false]]),
						mapPath,
					),
				).toEqual([]);
			});

			it("ignores an over-cap entry no baseline rev marked", () => {
				seedMarked([["B1", 400, false]]);
				expect(
					droppedExemptionMarkers(
						repo,
						markedDoc([["B1", 420, false]]),
						mapPath,
					),
				).toEqual([]);
			});

			it("ignores an entry that still carries its marker", () => {
				seedMarked([["B1", 400, true]]);
				expect(
					droppedExemptionMarkers(
						repo,
						markedDoc([["B1", 420, true]]),
						mapPath,
					),
				).toEqual([]);
			});

			it("reads an indented marker as dropped", () => {
				seedMarked([["B1", 400, true]]);
				const indented = markedDoc([["B1", 400, true]]).replace(
					exemptMarker,
					` ${exemptMarker}`,
				);
				expect(droppedExemptionMarkers(repo, indented, mapPath)).toEqual([
					{ id: "B1", words: 400 - markerWords, exemptedAt: 1911 },
				]);
			});

			it("ignores a marker only the other parent carried, mid-merge", () => {
				seedMarked([["B1", 400, false]]);
				git(["checkout", "-qb", "other"]);
				fs.writeFileSync(
					path.join(repo, mapPath),
					markedDoc([["B1", 400, true]]),
				);
				git(["add", "--", mapPath]);
				git(["commit", "-qm", "theirs marks B1", "--", mapPath]);
				git(["checkout", "-q", "main"]);
				fs.writeFileSync(path.join(repo, "docs", "other.md"), "ours\n");
				git(["add", "--", "docs/other.md"]);
				git(["commit", "-qm", "ours", "--", "docs/other.md"]);
				git(["merge", "-q", "--no-commit", "--no-ff", "other"]);

				expect(
					droppedExemptionMarkers(
						repo,
						markedDoc([["B1", 400, false]]),
						mapPath,
					),
				).toEqual([]);
			});

			it("ignores an entry drained to exactly the cap", () => {
				seedMarked([["B1", 400, true]]);
				expect(
					droppedExemptionMarkers(
						repo,
						markedDoc([["B1", PROSE_CAP_WORDS, false]]),
						mapPath,
					),
				).toEqual([]);
			});

			it("names an entry one word over the cap", () => {
				seedMarked([["B1", 400, true]]);
				expect(
					droppedExemptionMarkers(
						repo,
						markedDoc([["B1", PROSE_CAP_WORDS + 1, false]]),
						mapPath,
					),
				).toEqual([{ id: "B1", words: PROSE_CAP_WORDS + 1, exemptedAt: 1911 }]);
			});

			it("ignores a marked entry the working text no longer holds", () => {
				seedMarked([
					["B1", 400, true],
					["B2", 400, true],
				]);
				expect(
					droppedExemptionMarkers(
						repo,
						markedDoc([["B2", 400, true]]),
						mapPath,
					),
				).toEqual([]);
			});

			it("warns on the drop alone across the drop / grow / re-mark sequence", () => {
				seedMarked([["B1", 400, true]]);
				expect(
					droppedExemptionMarkers(
						repo,
						markedDoc([["B1", 400, false]]),
						mapPath,
					),
				).toHaveLength(1);

				commitMarked([["B1", 400, false]]);
				const grown = markedDoc([["B1", 600, false]]);
				expect(droppedExemptionMarkers(repo, grown, mapPath)).toEqual([]);
				expect(grownExemptEntries(repo, grown, mapPath)).toEqual([]);

				commitMarked([["B1", 600, false]]);
				const reMarked = markedDoc([["B1", 600, true]]);
				expect(droppedExemptionMarkers(repo, reMarked, mapPath)).toEqual([]);
				expect(grownExemptEntries(repo, reMarked, mapPath)).toEqual([]);
			});

			it("orders by size, largest first", () => {
				seedMarked([
					["B1", 400, true],
					["B2", 500, true],
				]);
				const result = droppedExemptionMarkers(
					repo,
					markedDoc([
						["B1", 400, false],
						["B2", 500, false],
					]),
					mapPath,
				);
				expect(result?.map((e: { id: string }) => e.id)).toEqual(["B2", "B1"]);
			});
		});
	});

	describe("readSectionBBirths", () => {
		it("is null outside a git repo", () => {
			const outside = fs.mkdtempSync(path.join(os.tmpdir(), "no-births-"));
			try {
				expect(readSectionBBirths(outside, mapPath)).toBeNull();
			} finally {
				fs.rmSync(outside, { recursive: true, force: true });
			}
		});

		it("measures each entry at its BIRTH commit, not at HEAD", () => {
			seed([["B1", 900]], 3);
			commit([["B1", 20]], 1);

			const result = readSectionBBirths(repo, mapPath);
			expect(result?.born).toEqual([
				{ id: "B1", words: 900, sha: expect.any(String) },
			]);
		});

		it("ignores a birth older than the window", () => {
			seed([["B1", 900]], 30);
			commit(
				[
					["B1", 900],
					["B2", 400],
				],
				1,
			);

			expect(
				readSectionBBirths(repo, mapPath)?.born.map(
					(b: { id: string }) => b.id,
				),
			).toEqual(["B2"]);
		});

		it("does not read a MOVED entry as a birth", () => {
			seed(
				[
					["B1", 10],
					["B2", 400],
				],
				30,
			);
			commit(
				[
					["B2", 400],
					["B1", 10],
				],
				1,
			);

			expect(readSectionBBirths(repo, mapPath)?.born).toEqual([]);
		});

		it("reports the window it measured over", () => {
			seed([["B1", 10]], 1);
			expect(readSectionBBirths(repo, mapPath)?.days).toBe(7);
		});

		it("honours a window the caller narrows", () => {
			seed([["B1", 10]], 5);
			commit(
				[
					["B1", 10],
					["B2", 20],
				],
				1,
			);

			const day2 = readSectionBBirths(repo, mapPath, 2 * 24 * 60 * 60 * 1000);
			expect(day2?.days).toBe(2);
			expect(day2?.born.map((b: { id: string }) => b.id)).toEqual(["B2"]);
		});
	});
});
