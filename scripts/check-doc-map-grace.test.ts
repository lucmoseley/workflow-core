// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ignoreFailure } from "./lib/caught.js";
import {
	baselineRows,
	check,
	classesFor,
	commit,
	git,
	graceTemplate,
	MAP,
	mapDoc,
	repo,
	repoPerCase,
	row,
	track,
	useGrace,
	write,
	writeClasses,
	writeHighWater,
	writeMap,
	writeRestatements,
} from "./lib/check-doc-map-testkit.ts";
import { mkScratchDir } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

repoPerCase();

describe("check-doc-map", () => {
	describe("the pairing grace window", () => {
		it("warns, not fails, on an uncovered file introduced minutes ago, naming the file, its age and the grace left", () => {
			useGrace("fresh-uncovered-file");
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain("WARN");
			expect(r.out).toContain(
				"tracked file(s) in scope have no doc-map register entry yet, within the",
			);
			expect(r.out).toContain("docs/fresh.md");
			expect(r.out).toMatch(/introduced \dm ago/);
			expect(r.out).toContain("grace left");
			expect(r.out).toContain("doc-map-classes.json#A:docs/fresh.md");
		});

		it("fails on the same shape of file once its introducing commit is 8h old, naming the file with no mention of a grace window", () => {
			useGrace("stale-uncovered-file");
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain(
				"1 tracked file(s) in scope have no doc-map register entry:",
			);
			expect(r.out).toContain("docs/fresh.md");
			expect(r.out).not.toContain("grace window");
		});

		it("warns, not fails, on a dead entry whose row was written minutes ago, naming the file, the row age and the grace left", () => {
			useGrace("fresh-dead-row");
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain("WARN");
			expect(r.out).toContain(
				"doc-map register entr(ies) match no tracked file yet, within the",
			);
			expect(r.out).toContain("docs/ghost.md");
			expect(r.out).toMatch(/row written \dm ago/);
			expect(r.out).toContain("grace left");
		});

		it("fails on the same shape of row once it is 8h old, naming the file with no mention of a grace window", () => {
			useGrace("stale-dead-row");
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain(
				"1 doc-map register entr(ies) match no tracked file:",
			);
			expect(r.out).toContain("docs/ghost.md");
			expect(r.out).not.toContain("grace window");
		});

		it("still warns on a present-but-untracked entry regardless of age", () => {
			useGrace("stale-present-untracked");
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				"register entr(ies) name a file present on disk but not yet tracked",
			);
			expect(r.out).not.toContain("match no tracked file");
		});

		it("fails immediately on a genuine delete: an old file, removed, whose old row still names it", () => {
			useGrace("stale-genuine-delete");
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain("register entr(ies) match no tracked file:");
			expect(r.out).toContain("docs/removed.md");
			expect(r.out).toContain("renamed or removed");
		});

		it("carries an in-grace UNCOVERED item at warn severity under its existing key", () => {
			useGrace("fresh-uncovered-file");
			const r = check({}, "--json");
			expect(r.status).toBe(0);
			const envelope = JSON.parse(r.stdout);
			const byTag = Object.fromEntries(
				envelope.findings.map((f: { tag: string }) => [f.tag, f]),
			);
			expect(byTag["UNCOVERED-GRACE"].severity).toBe("WARN");
			expect(byTag["UNCOVERED-GRACE"].files).toEqual(["docs/fresh.md"]);
			expect(byTag.UNCOVERED).toBeUndefined();
		});

		it("does not let an in-grace item leak into the direction gate's diffed set", () => {
			writeMap(baselineRows);
			track("docs/old-uncovered.md");
			commit("add old-uncovered.md", 24 * 10);
			const baseline = check({}, "--json").stdout;
			expect(JSON.parse(baseline).outcome).toBe("FAIL");

			track("docs/fresh.md");
			commit("add fresh.md too", 0);
			const staged = check({}, "--json").stdout;
			expect(JSON.parse(staged).outcome).toBe("FAIL");

			const dir = fs.mkdtempSync(path.join(os.tmpdir(), "new-faults-"));
			try {
				const stagedFile = path.join(dir, "staged.json");
				const baselineFile = path.join(dir, "baseline.json");
				fs.writeFileSync(stagedFile, staged);
				fs.writeFileSync(baselineFile, baseline);
				const nf = runInProcess(
					path.resolve(__dirname, "checker-new-faults.js"),
					["doc-map", stagedFile, baselineFile],
				);
				expect(nf.status).toBe(0);
				expect(nf.stdout ?? "").not.toContain("docs/old-uncovered.md");
				expect(nf.stdout ?? "").not.toContain("docs/fresh.md");
			} finally {
				fs.rmSync(dir, { recursive: true, force: true });
			}
		});

		it("still refuses a genuinely new out-of-grace file alongside an unrelated in-grace one, naming only the out-of-grace file", () => {
			writeMap(baselineRows);
			commit("seed", 24 * 10);
			const baseline = check({}, "--json").stdout;
			expect(JSON.parse(baseline).outcome).toBe("OK");

			track("docs/old-and-new.md");
			commit("add old-and-new.md", 24 * 10);
			track("docs/fresh.md");
			commit("add fresh.md too", 0);
			const staged = check({}, "--json").stdout;
			expect(JSON.parse(staged).outcome).toBe("FAIL");

			const dir = fs.mkdtempSync(path.join(os.tmpdir(), "new-faults-"));
			try {
				const stagedFile = path.join(dir, "staged.json");
				const baselineFile = path.join(dir, "baseline.json");
				fs.writeFileSync(stagedFile, staged);
				fs.writeFileSync(baselineFile, baseline);
				const nf = runInProcess(
					path.resolve(__dirname, "checker-new-faults.js"),
					["doc-map", stagedFile, baselineFile],
				);
				expect(nf.status).toBe(1);
				expect(nf.stdout ?? "").toContain("docs/old-and-new.md");
				expect(nf.stdout ?? "").not.toContain("docs/fresh.md");
				expect(nf.stdout ?? "").not.toContain("UNCOVERED-GRACE");
			} finally {
				fs.rmSync(dir, { recursive: true, force: true });
			}
		});

		it("passes clean with no commits in the repo at all — no fault means no dating call", () => {
			writeMap(baselineRows);
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain("OK: doc map covers all 3 tracked files");
		});
	});
});

describe("the copied fixture is isolated from its template (mantahostels#1907, mantahostels#2068, mantahostels#2072)", () => {
	it("a commit made in one grace variant's copy leaves a fresh copy of it untouched", () => {
		useGrace("fresh-uncovered-file");
		track("docs/only-in-this-copy.md");
		commit("only in this grace copy");
		expect(git("log", "--oneline")).toContain("only in this grace copy");

		const fresh = mkScratchDir("doc-map-grace-fresh-");
		try {
			graceTemplate.instantiate(fresh, "fresh-uncovered-file");
			expect(
				execFileSync("git", ["log", "--oneline"], {
					cwd: fresh,
					encoding: "utf8",
				}),
			).not.toContain("only in this grace copy");
		} finally {
			fs.rmSync(fresh, { recursive: true, force: true });
		}
	});
});

describe("check-doc-map mid-merge", () => {
	const conflict = () => {
		git("commit", "-qm", "base");
		git("checkout", "-qb", "other");
		write("docs/contested.md", "theirs\n");
		git("commit", "-qm", "theirs", "--", "docs/contested.md");
		git("checkout", "-q", "-");
		write("docs/contested.md", "ours\n");
		git("commit", "-qm", "ours", "--", "docs/contested.md");
		ignoreFailure(() => git("merge", "other"));
		expect(git("ls-files", "--unmerged")).not.toBe("");
	};

	const setup = () => {
		track("docs/contested.md", "base\n");
		writeMap([...baselineRows, row("docs/contested.md")], "");
		conflict();
	};

	it("skips rather than counting, naming the conflicted path", () => {
		setup();
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("SKIP");
		expect(r.out).toContain("conflicted path(s)");
		expect(r.out).toContain("docs/contested.md");
	});

	it("raises no coverage failure while the conflict stands", () => {
		track("docs/unregistered.md");
		setup();
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("SKIP");
		expect(r.out).not.toContain("docs/unregistered.md");
	});

	it("counts the committed tree once the conflict is resolved", () => {
		setup();
		write("docs/contested.md", "resolved\n");
		git("add", "--", "docs/contested.md");
		git("commit", "-qm", "resolved");
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("OK: doc map covers all 4 tracked files");
	});
});

describe("the restatement data file", () => {
	const data = "docs/doc-map-restatements.json";
	const sectionB = (restated: string) =>
		[
			"### B7 · a figure",
			"",
			"- **Owner:** `docs/notes.md`",
			`- **Restated in:** \`${restated}\``,
			"",
		].join("\n");

	it("reads the paths from the data file, keeping the entry association", () => {
		writeMap(baselineRows, sectionB("docs/notes.md"));
		write(data, JSON.stringify({ B7: { paths: [{ path: "docs/gone.md" }] } }));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("B7 → docs/gone.md");
	});

	it("is BROKEN on the superseded array-per-entry shape, calling it a non-object item", () => {
		writeMap(baselineRows, sectionB("docs/notes.md"));
		write(data, JSON.stringify({ B7: [{ path: "docs/notes.md" }] }));
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("non-object item");
		expect(r.out).not.toContain("every §B restatement path live");
	});

	it("checks a path carrying a gloss, beside an entry note and a marker date", () => {
		writeMap(baselineRows, sectionB("docs/notes.md"));
		write(
			data,
			JSON.stringify({
				B7: {
					paths: [
						{
							path: "docs/gone.md",
							locator: "§2",
							gloss: "the launch-gate paragraph",
						},
					],
					note: "Not a restatement: `CLAUDE.md` — it carries no figure.",
					knownIncomplete: "2026-08-19",
				},
			}),
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("B7 → docs/gone.md");
	});

	it("is BROKEN where a marker date is not an ISO date", () => {
		writeMap(baselineRows, sectionB("docs/notes.md"));
		write(
			data,
			JSON.stringify({
				B7: {
					paths: [{ path: "docs/notes.md" }],
					knownIncomplete: "19 August 2026",
				},
			}),
		);
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("not an ISO YYYY-MM-DD date");
	});

	it("ignores the entry's own prose, which is not read at all", () => {
		writeMap(baselineRows, sectionB("docs/gone.md"));
		write(
			data,
			JSON.stringify({
				B7: { paths: [{ path: "docs/notes.md", locator: "§3" }] },
			}),
		);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("1 restatement path(s) across 1 of 1 §B entries");
	});

	it("is BROKEN where the data file is missing — never a silent clean scan", () => {
		writeMap(baselineRows, sectionB("docs/gone.md"));
		fs.rmSync(path.join(repo, data));
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("is missing");
		expect(r.out).not.toContain("every §B restatement path live");
	});

	it("is BROKEN on a data file holding no entries at all", () => {
		writeMap(baselineRows, sectionB("docs/notes.md"));
		write(data, "{}");
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("holds no entries");
	});

	it("accepts a data file holding no entries where §B holds none either", () => {
		writeMap(baselineRows);
		track(MAP, mapDoc(baselineRows, ""));
		write(data, "{}");
		const r = check();
		expect(r.status).not.toBe(2);
		expect(r.out).not.toContain("holds no entries");
		expect(r.out).toContain("0 restatement path(s) across 0 of 0 §B entries");
	});

	it("is BROKEN on a data file that exists but will not load, naming it — never a fallback", () => {
		writeMap(baselineRows, sectionB("docs/notes.md"));
		write(data, "{ not json");
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("doc-map-restatements.json");
	});

	it("falls back to the tracked sidecar, saying which bytes it read", () => {
		writeMap(baselineRows);
		write(
			"elsewhere/doc-map-restatements.json",
			JSON.stringify({ B1: { paths: [{ path: "docs/notes.md" }] } }),
		);
		write("elsewhere/doc-map-high-water.json", '{"highWaterMark":0}');
		write("elsewhere/doc-map-superseded.json", "{}");
		const r = check({}, "--data-dir", "elsewhere");
		expect(r.status).toBe(0);
		expect(r.out).toContain("no class sidecar in elsewhere");
		expect(r.out).toContain("the working tree's bytes, not this commit's");
	});

	it("reads the --data-dir sidecar over the tracked one when both exist", () => {
		writeMap(baselineRows);
		writeClasses(classesFor(baselineRows));
		write(
			"elsewhere/doc-map-restatements.json",
			JSON.stringify({ B1: { paths: [{ path: "docs/notes.md" }] } }),
		);
		write("elsewhere/doc-map-high-water.json", '{"highWaterMark":0}');
		write("elsewhere/doc-map-superseded.json", "{}");
		const short = classesFor(baselineRows) as Record<string, unknown>;
		delete short["docs/notes.md"];
		write("elsewhere/doc-map-classes.json", JSON.stringify(short));
		const r = check({}, "--data-dir", "elsewhere");
		expect(r.status).toBe(1);
		expect(r.out).toContain("docs/notes.md");
		expect(r.out).not.toContain("no class sidecar in elsewhere");
	});

	it("takes the data directory from --data-dir", () => {
		writeMap(baselineRows, sectionB("docs/notes.md"));
		write(
			"elsewhere/doc-map-restatements.json",
			JSON.stringify({ B7: { paths: [{ path: "docs/gone.md" }] } }),
		);
		write("elsewhere/doc-map-high-water.json", '{"highWaterMark":0}');
		write(
			"elsewhere/doc-map-classes.json",
			JSON.stringify(classesFor(baselineRows)),
		);
		const r = check({}, "--data-dir", "elsewhere");
		expect(r.status).toBe(1);
		expect(r.out).toContain("B7 → docs/gone.md");
	});

	it("is BROKEN where the map holds no §B entries at all, naming the entry the data file keys", () => {
		const rows = baselineRows;
		track(MAP, mapDoc(rows, ""));
		writeHighWater();
		writeRestatements({ B1: { paths: [{ path: "docs/notes.md" }] } });
		writeClasses(classesFor(rows));
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("B1");
	});

	it("is BROKEN where the data file keys an entry the map lacks, naming it", () => {
		writeMap(baselineRows, sectionB("docs/notes.md"));
		write(
			data,
			JSON.stringify({ B99: { paths: [{ path: "docs/notes.md" }] } }),
		);
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("B99");
	});
});
