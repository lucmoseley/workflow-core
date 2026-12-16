// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	baselineRows,
	check,
	classesFor,
	repo,
	repoPerCase,
	row,
	track,
	write,
	writeClasses,
	writeMap,
} from "./lib/check-doc-map-testkit.ts";

repoPerCase();

describe("check-doc-map", () => {
	describe("Section C routes", () => {
		const route = (id: string, read: string, not = "") =>
			[
				`### ${id} · A question?`,
				`- **Read:** ${read}`,
				`- **Not:** ${not}`,
			].join("\n");

		it("fails on a route path matching no tracked file, naming route and path", () => {
			writeMap(baselineRows, route("C1", "`docs/renamed-away.md` for this"));
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain("Section C route path(s)");
			expect(r.out).toContain("C1 → docs/renamed-away.md");
			expect(r.out).toContain("renamed or removed");
		});

		it("passes a route path citing a document by its bare filename", () => {
			writeMap(baselineRows, route("C1", "`notes.md` for the notes"));
			expect(check().status).toBe(0);
		});

		it("warns, not fails, on a route path naming a present but untracked file", () => {
			write("docs/pending.md", "pending\n");
			writeMap(baselineRows, route("C1", "`docs/pending.md` for this"));
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain("WARN");
			expect(r.out).toContain(
				"name a file present on disk but not yet tracked by git",
			);
			expect(r.out).toContain("C1 → docs/pending.md");
			expect(r.out).not.toContain("renamed or removed");
		});

		it("warns on an untracked route target cited by its bare filename", () => {
			write("docs/pending.md", "pending\n");
			writeMap(baselineRows, route("C1", "`pending.md` for this"));
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain("C1 → pending.md");
		});

		it("still fails when the untracked route target is deleted, not just uncommitted, naming the route and its target as renamed or removed", () => {
			write("docs/pending.md", "pending\n");
			writeMap(baselineRows, route("C1", "`docs/pending.md` for this"));
			fs.rmSync(path.join(repo, "docs/pending.md"));
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain("point at no tracked file");
			expect(r.out).toContain("C1 → docs/pending.md");
			expect(r.out).toContain("renamed or removed");
		});

		it("still fails on a route path naming a gitignored file", () => {
			track(".gitignore", "docs/ignored.md\n");
			write("docs/ignored.md", "ignored\n");
			writeMap(baselineRows, route("C1", "`docs/ignored.md` for this"));
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain("C1 → docs/ignored.md");
			expect(r.out).toContain("renamed or removed");
		});

		it("reports an untracked route and a dead route as separate findings", () => {
			write("docs/pending.md", "pending\n");
			writeMap(
				baselineRows,
				[
					route("C1", "`docs/pending.md` for this"),
					route("C2", "`docs/renamed-away.md` for that"),
				].join("\n"),
			);
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain("C1 → docs/pending.md");
			expect(r.out).toContain(
				"name a file present on disk but not yet tracked by git",
			);
			expect(r.out).toContain("C2 → docs/renamed-away.md");
			expect(r.out).toContain("point at no tracked file");
		});

		it("carries the untracked route in the --json envelope under its own tag", () => {
			write("docs/pending.md", "pending\n");
			writeMap(baselineRows, route("C1", "`docs/pending.md` for this"));
			const r = check({}, "--json");
			expect(r.status).toBe(0);
			const envelope = JSON.parse(r.stdout);
			const finding = envelope.findings.find(
				(f: { tag: string }) => f.tag === "UNTRACKED-ROUTE",
			);
			expect(finding.severity).toBe("WARN");
			expect(finding.routes).toContainEqual({
				route: "C1",
				path: "docs/pending.md",
			});
		});

		it("does not match a suffix that breaks mid-segment", () => {
			writeMap(baselineRows, route("C1", "`otes.md`"));
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain("C1 → otes.md");
		});

		it("resolves a trailing-slash route path against the directory's files", () => {
			track("docs/adr/0001-thing.md");
			writeMap(
				[...baselineRows, row("docs/adr/*")],
				route("C1", "`docs/adr/`"),
			);
			expect(check().status).toBe(0);
		});

		it("resolves a wildcard route path against the directory's files", () => {
			track("docs/adr/0001-thing.md");
			writeMap(
				[...baselineRows, row("docs/adr/*")],
				route("C1", "`docs/adr/*`"),
			);
			expect(check().status).toBe(0);
		});

		it("fails on a trailing-slash route path whose directory is empty, naming the route and its path", () => {
			writeMap(baselineRows, route("C1", "`docs/gone/`"));
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain("C1 → docs/gone/");
		});

		it("resolves a route path to a tracked file outside the mapped scope", () => {
			track("README.md");
			writeMap(baselineRows, route("C1", "`README.md` for the overview"));
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain("all 3 tracked files");
		});

		it("checks a Not-line path for existence too", () => {
			writeMap(
				baselineRows,
				route("C1", "`notes.md`", "`docs/gone.md` — stale"),
			);
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain("C1 → docs/gone.md");
		});

		it("reports a dead route in the same run as an uncovered file", () => {
			track("docs/unregistered.md");
			writeMap(baselineRows, route("C1", "`docs/gone.md`"));
			const r = check();
			expect(r.status).toBe(1);
			expect(r.out).toContain("docs/unregistered.md");
			expect(r.out).toContain("C1 → docs/gone.md");
			expect(r.out).toContain("FAIL: 2 doc-map problem(s)");
		});

		it("annotates a dead route under GITHUB_ACTIONS", () => {
			writeMap(baselineRows, route("C1", "`docs/gone.md`"));
			const r = check({ GITHUB_ACTIONS: "true" });
			expect(r.stdout).toContain("::error::");
			expect(r.stdout).toContain("Section C route path(s)");
		});

		it("does not read a version or a clause number as a path", () => {
			writeMap(
				baselineRows,
				route("C1", "`notes.md` at `v1.89`, under clause `6.1`"),
			);
			expect(check().status).toBe(0);
		});

		it("treats an unlabelled route's paths as destinations", () => {
			writeMap(
				baselineRows,
				["### C1 · A question?", "Read `notes.md` for this."].join("\n"),
			);
			const r = check();
			expect(r.status).toBe(0);
			expect(r.out).toContain("(2 of 3 in-scope files");
		});

		it("resolves a trailing-slash route path written without its parent", () => {
			track("docs/adr/0001-thing.md");
			writeMap([...baselineRows, row("docs/adr/*")], route("C1", "`adr/`"));
			expect(check().status).toBe(0);
		});

		it("ends a route at a deeper sub-heading", () => {
			writeMap(
				baselineRows,
				[
					"### C1 · A question?",
					"- **Read:** `notes.md`",
					"#### An aside",
					"- **Read:** `docs/gone.md`",
				].join("\n"),
			);
			expect(check().status).toBe(0);
		});

		it("ignores inline code that is not a path", () => {
			writeMap(
				baselineRows,
				route(
					"C1",
					"`/pick-next` via `concision-pass`, never `git status` or `derived`",
				),
			);
			expect(check().status).toBe(0);
		});

		describe("the unreached list", () => {
			it("lists an in-scope file no route reaches, without failing", () => {
				writeMap(baselineRows, route("C1", "`notes.md`"));
				const r = check();
				expect(r.status).toBe(0);
				expect(r.out).toContain("Reached by no Section C route");
				expect(r.out).toContain("CLAUDE.md");
				expect(r.out).not.toContain("  docs/notes.md\n");
			});

			it("grows when a route is deleted, and CI stays green", () => {
				writeMap(baselineRows, route("C1", "`notes.md`"));
				const before = check();
				expect(before.out).toContain("(2 of 3 in-scope files");

				writeMap(baselineRows);
				const after = check();
				expect(after.status).toBe(0);
				expect(after.out).toContain("(3 of 3 in-scope files");
			});

			it("does not count a Not-line path as reached", () => {
				writeMap(
					baselineRows,
					route("C1", "`CLAUDE.md`", "`notes.md` — lossy"),
				);
				const r = check();
				expect(r.status).toBe(0);
				expect(r.out).toContain("docs/notes.md");
				expect(r.out).toContain("(2 of 3 in-scope files");
			});

			it("says nothing when every in-scope file is reached", () => {
				writeMap(
					baselineRows,
					route("C1", "`notes.md`, `CLAUDE.md` and `doc-map.md`"),
				);
				const r = check();
				expect(r.status).toBe(0);
				expect(r.out).not.toContain("Reached by no Section C route");
			});
		});
	});
});

describe("dense Section C route ids", () => {
	const route = (id: string, read = "`notes.md`") =>
		[`### ${id} \u00b7 A question?`, `- **Read:** ${read}`].join("\n");

	const routes = (...ids: string[]) => ids.map((id) => route(id)).join("\n\n");

	it("passes on the dense run C1..Cn", () => {
		writeMap(baselineRows, routes("C1", "C2", "C3"));
		expect(check().status).toBe(0);
	});

	it("passes when the headings sit in reading order, not numeric order", () => {
		writeMap(baselineRows, routes("C1", "C3", "C2"));
		expect(check().status).toBe(0);
	});

	it("passes on a map with no routes at all", () => {
		writeMap(baselineRows);
		expect(check().status).toBe(0);
	});

	it("fails naming the absent id when a middle route is deleted", () => {
		writeMap(baselineRows, routes("C1", "C2", "C4"));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("dense run C1-C4");
		expect(r.out).toContain("\n  C3 — no route carries this id");
		expect(r.out).toContain("FAIL: 1 doc-map problem(s)");
	});

	it("does not accuse the route above the gap", () => {
		writeMap(baselineRows, routes("C1", "C2", "C4"));
		expect(check().out).not.toContain("C4 —");
	});

	it("fails on two routes sharing an id, saying so", () => {
		writeMap(baselineRows, routes("C1", "C2", "C2"));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("C2 — heads more than one route");
	});

	it("fails on a leading-zero id, naming the id and the rule it breaks", () => {
		writeMap(baselineRows, routes("C01", "C2", "C3"));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("C01 — ids run from C1 and carry no leading zero");
	});

	it("fails on a C0 heading", () => {
		writeMap(baselineRows, routes("C0", "C1", "C2"));
		expect(check().status).toBe(1);
	});

	it("ignores a route heading inside a fenced block", () => {
		writeMap(
			baselineRows,
			[
				routes("C1", "C2"),
				"```",
				"### C40 \u00b7 a quoted example",
				"```",
			].join("\n\n"),
		);
		expect(check().status).toBe(0);
	});

	it("routes the fix to repointing rather than renumbering", () => {
		writeMap(baselineRows, routes("C1", "C3"));
		const r = check();
		expect(r.out).toContain("repointed, never deleted");
		expect(r.out).toContain("renumbering breaks those citers");
	});

	it("annotates the gap under GITHUB_ACTIONS", () => {
		writeMap(baselineRows, routes("C1", "C3"));
		const r = check({ GITHUB_ACTIONS: "true" });
		expect(r.stdout).toContain("::error::");
		expect(r.stdout).toContain("dense run");
	});

	it("carries the ROUTE-ID-GAP tag and its ids in --json", () => {
		writeMap(baselineRows, routes("C1", "C3"));
		const r = check({}, "--json");
		const findings = JSON.parse(r.stdout).findings as {
			tag: string;
			ids?: { id: string; why: string }[];
		}[];
		const gap = findings.find((f) => f.tag === "ROUTE-ID-GAP");
		expect(gap?.ids).toEqual([{ id: "C2", why: "no route carries this id" }]);
	});

	it("does not catch the highest-numbered routes being deleted", () => {
		writeMap(baselineRows, routes("C1", "C2"));
		expect(check().status).toBe(0);
	});
});

describe("live section references (#805)", () => {
	it("fails a reference to a section the map does not carry, naming the file", () => {
		writeMap(baselineRows);
		track("CLAUDE.md", "Read `docs/doc-map.md` §The propagation pass first.\n");
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"1 reference(s) to a docs/doc-map.md section that does not exist:",
		);
		expect(r.out).toContain("CLAUDE.md: §The propagation pass first.");
		expect(r.out).toContain("Point the reference at a heading the map carries");
		const envelope = JSON.parse(check({}, "--json").stdout);
		expect(envelope.sectionRefs).toEqual([
			{ file: "CLAUDE.md", ref: "§The propagation pass first." },
		]);
	});

	it("passes a reference that names a section, and skips a test file and a binary asset", () => {
		writeMap(baselineRows);
		track("CLAUDE.md", "Read `docs/doc-map.md` §B before writing one.\n");
		track("scripts/x.test.ts", "// docs/doc-map.md §Nope\n");
		track("docs/old.svg", "docs/doc-map.md §Nope\n");
		writeMap([...baselineRows, row("docs/old.svg")]);
		const classes = classesFor([...baselineRows, row("docs/old.svg")]);
		(classes["docs/old.svg"] as { class: string }).class = "binary-asset";
		writeClasses(classes);
		const r = check();
		expect(r.out).not.toContain("DEAD-SECTION-REF");
		expect(r.out).toContain("every doc-map section reference live");
	});
});

describe("live assertion citations (#5551)", () => {
	it("fails a citation of a number no assertion carries, naming the file", () => {
		writeMap(baselineRows);
		track("CLAUDE.md", "`check-doc-map.js` refuses it (assertion 3).\n");
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"1 citation(s) of a check-doc-map assertion number no assertion carries:",
		);
		expect(r.out).toContain("CLAUDE.md: assertion 3");
		const envelope = JSON.parse(check({}, "--json").stdout);
		expect(envelope.assertionCitations).toEqual([
			{ file: "CLAUDE.md", assertion: 3 },
		]);
		expect(
			envelope.findings.find(
				(f: { tag: string }) => f.tag === "DEAD-ASSERTION-CITATION",
			).assertion,
		).toBe(34);
	});

	it("passes a carried number, and skips a test file", () => {
		writeMap(baselineRows);
		track("CLAUDE.md", "`check-doc-map.js` assertions 12 and 13 refuse it.\n");
		track("scripts/x.test.ts", "// check-doc-map assertion 3\n");
		const r = check();
		expect(r.out).not.toContain("DEAD-ASSERTION-CITATION");
		expect(r.out).toContain("every assertion citation live");
	});
});
