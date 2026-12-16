// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	BASELINE_ENTRY,
	bareGenerator,
	baselineRows,
	check,
	classesFor,
	commit,
	git,
	MAP,
	mapDoc,
	repo,
	repoPerCase,
	track,
	words,
	write,
	writeClasses,
	writeHighWater,
	writeMap,
	writeRestatements,
} from "./lib/check-doc-map-testkit.ts";
import {
	cutWorktree,
	defineTemplate,
	mkScratchDir,
	scratchBase,
} from "./lib/git-fixture.ts";

repoPerCase();

describe("check-doc-map", () => {
	describe("derived counts", () => {
		it("counts every ### C<n> route heading", () => {
			writeMap(
				baselineRows,
				["### C1 · One?", "", "### C2 · Two?", "", "### C3 · Three?"].join(
					"\n",
				),
			);
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain("3 question routes");
		});

		it("does not count a ### heading that merely starts with C", () => {
			writeMap(baselineRows, "### Caching policy\n\n### Cutting prose");
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain("0 question routes");
		});

		it("rounds §B's word count to the nearest 1,000, up", () => {
			writeMap(baselineRows, ["### B1 · A figure", words(1500)].join("\n\n"));
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain("§B ~2,000 words");
		});

		it("rounds down below the halfway mark", () => {
			writeMap(baselineRows, ["### B1 · A figure", words(1400)].join("\n\n"));
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain("§B ~1,000 words");
		});

		it("counts §B alone, not the rest of the map", () => {
			const fat = [BASELINE_ENTRY, words(1400)].join("\n\n");
			track(
				MAP,
				`${mapDoc(baselineRows, fat)}\n## Section C\n\n${words(1000)}`,
			);
			writeRestatements({ B1: { paths: [{ path: "docs/notes.md" }] } });
			writeHighWater();
			writeClasses(classesFor(baselineRows));
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain("§B ~1,000 words");
		});
	});

	describe("a path only the plugin ships", () => {
		const pluginOnly = [
			"docs/agents/guide.md",
			".claude/skills/pick/SKILL.md",
			"scripts/check-thing.js",
		];
		const checkoutCore = defineTemplate((dir) => {
			for (const f of [...pluginOnly, "package.json"]) {
				fs.mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
				fs.writeFileSync(path.join(dir, f), "x\n");
			}
			execFileSync("git", ["init", "-q"], { cwd: dir });
		});
		let plugin: string;
		beforeEach(() => {
			plugin = fs.mkdtempSync(path.join(scratchBase(), "plugin-"));
			for (const f of pluginOnly) {
				fs.mkdirSync(path.join(plugin, path.dirname(f)), { recursive: true });
				fs.writeFileSync(path.join(plugin, f), "x\n");
			}
			writeMap(
				baselineRows,
				[
					"### B1 · A figure",
					"- **Restated in:** `.claude/skills/pick/SKILL.md` §1",
					"",
					"## Section C — question routes",
					"",
					"### C1 · Where does X live?",
					"- **Read:** `docs/agents/guide.md`",
				].join("\n"),
			);
			writeRestatements({
				B1: {
					paths: [{ path: ".claude/skills/pick/SKILL.md", locator: "§1" }],
				},
			});
			const data = classesFor(baselineRows) as Record<
				string,
				Record<string, unknown>
			>;
			data["docs/notes.md"].consumes = [
				{ kind: "path", ref: "scripts/check-thing.js" },
			];
			writeClasses(data);
		});
		afterEach(() => fs.rmSync(plugin, { recursive: true, force: true }));

		it("resolves a route, a restatement and a consumes there in a plugin install", () => {
			const r = check({ WFC_SCRIPT_ROOT: plugin });
			expect(r.out).not.toContain("point at no tracked file");
			expect(r.out).not.toContain("resolve to nothing");
			expect(r.status).toBe(0);
		});

		it("resolves all three against a source checkout of the core outside the adopter (#5581)", () => {
			const core = mkScratchDir("checkout-core-");
			checkoutCore.instantiate(core);
			const r = check({ WFC_SCRIPT_ROOT: core });
			expect(r.out).not.toContain("point at no tracked file");
			expect(r.out).not.toContain("resolve to nothing");
			expect(r.status).toBe(0);
		});

		it("resolves all three in a linked worktree's commit hook, which exports GIT_DIR (#5581)", () => {
			const r = check({
				WFC_SCRIPT_ROOT: plugin,
				GIT_DIR: path.join(repo, ".git"),
			});
			expect(r.out).not.toContain("point at no tracked file");
			expect(r.out).not.toContain("resolve to nothing");
			expect(r.status).toBe(0);
		});

		it("still fails all three where the core is a worktree of the checked repo holding them, tagging each DEAD-ROUTE, DEAD-RESTATEMENT or DEAD-CONSUMES (#5581)", () => {
			commit("base");
			const core = cutWorktree(repo);
			for (const f of [...pluginOnly, "package.json"]) {
				fs.mkdirSync(path.join(core, path.dirname(f)), { recursive: true });
				fs.writeFileSync(path.join(core, f), "x\n");
			}
			const r = check({ WFC_SCRIPT_ROOT: core }, "--json");
			expect(r.status).toBe(1);
			const byTag = Object.fromEntries(
				JSON.parse(r.stdout).findings.map((f: { tag: string }) => [f.tag, f]),
			);
			expect(byTag["DEAD-ROUTE"].routes).toContainEqual({
				route: "C1",
				path: "docs/agents/guide.md",
			});
			expect(
				Object.keys(byTag)
					.filter((t) => t.startsWith("DEAD-"))
					.sort(),
			).toEqual(["DEAD-CONSUMES", "DEAD-RESTATEMENT", "DEAD-ROUTE"]);
		});
	});
});

describe("typed Consumes references", () => {
	const withConsumes = (refs: unknown, key = "docs/notes.md") => {
		const data = classesFor(baselineRows) as Record<
			string,
			Record<string, unknown>
		>;
		data[key].consumes = refs;
		writeClasses(data);
	};

	it("passes a reference list every element of which resolves", () => {
		writeMap(baselineRows);
		withConsumes([
			{ kind: "path", ref: "CLAUDE.md", gloss: "the contract it applies" },
			{ kind: "figure", ref: "B1" },
			{ kind: "issue", ref: "2419" },
			{ kind: "external", ref: "~/.claude/settings.json" },
			{ kind: "note", ref: "process.execPath" },
		]);
		expect(check().status).toBe(0);
	});

	it("fails an entry holding a string, naming the doc, and stands the sidecar loader down rather than aborting", () => {
		writeMap(baselineRows);
		withConsumes("`docs/gone.md` (a note deleted three weeks ago)");
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("are not typed references at all");
		expect(r.out).toContain("docs/notes.md →");
		expect(r.out).toContain("is not a list of typed references");
		expect(r.out).toContain("The sidecar will not load until");
		expect(r.out).toContain("malformed `consumes` reference(s) in");
	});

	it("fails a dead `path`, naming the document and the reference", () => {
		writeMap(baselineRows);
		withConsumes([{ kind: "path", ref: "docs/gone.md" }]);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("resolve to nothing");
		expect(r.out).toContain("docs/notes.md → docs/gone.md");
		expect(r.out).toContain("names no tracked file and nothing on disk");
		expect(r.out).toContain(bareGenerator);
	});

	it("WARNs at exit 0 on a `path` present on disk but untracked, naming the reference and saying to commit the file", () => {
		writeMap(baselineRows);
		write("docs/pending.md", "pending\n");
		withConsumes([{ kind: "path", ref: "docs/pending.md" }]);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN");
		expect(r.out).toContain("docs/notes.md → docs/pending.md");
		expect(r.out).toContain("present on disk but not yet tracked");
		expect(r.out).toContain("Commit the file");
	});

	it("fails a `glob` matching no tracked file, naming the glob", () => {
		writeMap(baselineRows);
		withConsumes([{ kind: "glob", ref: "docs/nothing/*" }]);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("docs/nothing/* — matches no tracked file");
	});

	it("passes a `glob` matching at least one tracked file", () => {
		writeMap(baselineRows);
		withConsumes([{ kind: "glob", ref: "docs/*" }]);
		expect(check().status).toBe(0);
	});

	it("fails a `figure` naming no live entry", () => {
		writeMap(baselineRows);
		withConsumes([{ kind: "figure", ref: "B99" }]);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("§B99 heads no Section B entry");
	});

	it("fails a malformed `issue`, whose shape is all that is checked, saying it is not a bare issue number", () => {
		writeMap(baselineRows);
		withConsumes([{ kind: "issue", ref: "#457" }]);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("is not a bare issue number");
	});

	it("passes an issue number no repository need hold", () => {
		writeMap(baselineRows);
		withConsumes([{ kind: "issue", ref: "999999" }]);
		expect(check().status).toBe(0);
	});

	it("never fails `external` or `note`, however unresolvable", () => {
		writeMap(baselineRows);
		withConsumes([
			{ kind: "external", ref: "~/.claude/nothing-here.sh" },
			{ kind: "note", ref: "process.execPath" },
		]);
		expect(check().status).toBe(0);
	});

	it("fails an unknown `kind`, keeping the vocabulary closed, naming the reference and its kind, and stands the sidecar loader down rather than aborting", () => {
		writeMap(baselineRows);
		withConsumes([{ kind: "card", ref: "search-results" }]);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("docs/notes.md → search-results");
		expect(r.out).toContain('carries kind "card"');
		expect(r.out).toContain("are not typed references at all");
		expect(r.out).toContain("malformed `consumes` reference(s) in");
	});

	it("fails an element that is not a reference object at all", () => {
		writeMap(baselineRows);
		withConsumes(["docs/notes.md"]);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("is not a { kind, ref } reference object");
	});

	it("softens the whole block to WARN while the map is dirty, saying to land the edit", () => {
		writeMap(baselineRows);
		withConsumes([{ kind: "path", ref: "docs/gone.md" }]);
		git("commit", "-qm", "base");
		write(MAP, `${fs.readFileSync(path.join(repo, MAP), "utf8")}\nedited\n`);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN");
		expect(r.out).toContain("resolve to nothing");
		expect(r.out).toContain("Land the edit");
	});

	it("softens on the --map-dirty flag over a clean map, warning that the reference resolves to nothing", () => {
		writeMap(baselineRows);
		withConsumes([{ kind: "path", ref: "docs/gone.md" }]);
		git("commit", "-qm", "base");
		const r = check({}, "--map-dirty");
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN");
		expect(r.out).toContain("resolve to nothing");
	});

	it("does not soften a MALFORMED reference while the map is dirty", () => {
		writeMap(baselineRows);
		withConsumes([{ kind: "card", ref: "search-results" }]);
		git("commit", "-qm", "base");
		write(MAP, `${fs.readFileSync(path.join(repo, MAP), "utf8")}\nedited\n`);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("are not typed references at all");
	});

	it("is BROKEN on a `consumes` present but empty, asking for a non-empty array, and passes a null one", () => {
		writeMap(baselineRows);
		withConsumes([]);
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("non-empty array");

		writeMap(baselineRows);
		withConsumes(null);
		expect(check().status).toBe(0);
	});

	it("fails a pair-scope prefix naming the wrong neighbour", () => {
		writeMap(baselineRows);
		withConsumes([
			{ kind: "figure", ref: "B1" },
			{ kind: "issue", ref: "2419" },
			{ kind: "path", ref: "CLAUDE.md", gloss: "with §B1: the pair" },
		]);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("naming the wrong neighbour");
		expect(r.out).toContain("the reference before it is #2419");
	});

	it("passes a pair-scope prefix naming the reference beside it", () => {
		writeMap(baselineRows);
		withConsumes([
			{ kind: "figure", ref: "B1" },
			{ kind: "path", ref: "CLAUDE.md", gloss: "with §B1: the pair" },
		]);
		expect(check().status).toBe(0);
	});

	it("names the way out, not just the fault", () => {
		writeMap(baselineRows);
		withConsumes([
			{ kind: "figure", ref: "B1" },
			{ kind: "issue", ref: "2419" },
			{ kind: "path", ref: "CLAUDE.md", gloss: "with §B1: the pair" },
		]);
		const r = check();
		expect(r.out).toContain("Repoint the prefix");
		expect(r.out).toContain(bareGenerator);
	});

	it("does not soften a pair-scope fault while the map is dirty", () => {
		writeMap(baselineRows);
		withConsumes([
			{ kind: "figure", ref: "B1" },
			{ kind: "issue", ref: "2419" },
			{ kind: "path", ref: "CLAUDE.md", gloss: "with §B1: the pair" },
		]);
		git("commit", "-qm", "base");
		write(MAP, `${fs.readFileSync(path.join(repo, MAP), "utf8")}\nedited\n`);
		expect(check().status).toBe(1);
	});

	it("does not soften a pair-scope fault on the --map-dirty flag", () => {
		writeMap(baselineRows);
		withConsumes([
			{ kind: "figure", ref: "B1" },
			{ kind: "issue", ref: "2419" },
			{ kind: "path", ref: "CLAUDE.md", gloss: "with §B1: the pair" },
		]);
		git("commit", "-qm", "base");
		expect(check({}, "--map-dirty").status).toBe(1);
	});

	it("carries the PAIR-SCOPE tag and its items in --json", () => {
		writeMap(baselineRows);
		withConsumes([
			{ kind: "figure", ref: "B1" },
			{ kind: "issue", ref: "2419" },
			{ kind: "path", ref: "CLAUDE.md", gloss: "with §B1: the pair" },
		]);
		const r = check({}, "--json");
		const finding = JSON.parse(r.stdout).findings.find(
			(f: { tag: string }) => f.tag === "PAIR-SCOPE",
		);
		expect(finding.references).toEqual([
			{
				doc: "docs/notes.md",
				ref: "`CLAUDE.md`",
				why: "scopes back to §B1, but the reference before it is #2419",
			},
		]);
	});

	it("carries the DEAD-CONSUMES tag and its items in --json", () => {
		writeMap(baselineRows);
		withConsumes([{ kind: "path", ref: "docs/gone.md" }]);
		const r = check({}, "--json");
		const finding = JSON.parse(r.stdout).findings.find(
			(f: { tag: string }) => f.tag === "DEAD-CONSUMES",
		);
		expect(finding.references).toEqual([
			{
				doc: "docs/notes.md",
				ref: "docs/gone.md",
				why: "names no tracked file and nothing on disk",
			},
		]);
	});
});
