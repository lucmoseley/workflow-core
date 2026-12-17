// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BASELINE_ENTRY,
	baselineRows,
	check,
	classesFor,
	MAP,
	mapDoc,
	repo,
	repoPerCase,
	row,
	track,
	write,
	writeClasses,
	writeHighWater,
	writeMap,
	writeRestatements,
} from "./lib/check-doc-map-testkit.ts";
import { scratchBase } from "./lib/git-fixture.ts";

repoPerCase();

describe("check-doc-map", () => {
	it("passes when every tracked in-scope file is registered", () => {
		writeMap(baselineRows);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("OK: doc map covers all 3 tracked files");
		expect(r.out).toContain("3 register entries");
		expect(r.out).toContain("v1.0");
		expect(r.out).not.toContain("5 August 2026");
	});

	it("fails on a tracked file with no register entry, naming it", () => {
		track("docs/unregistered.md");
		writeMap(baselineRows);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("1 tracked file(s) in scope have no doc-map");
		expect(r.out).toContain("docs/unregistered.md");
		expect(r.out).toContain("node scripts/register-doc.js");
	});

	it("fails a file §A carries a row for and the sidecar does not key", () => {
		track("docs/unregistered.md");
		writeMap([...baselineRows, row("docs/unregistered.md")]);
		writeClasses(classesFor(baselineRows));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("docs/unregistered.md");
		expect(r.out).toContain("node scripts/register-doc.js");
	});

	it("covers a file the sidecar keys, §A row or no §A row", () => {
		track("docs/registered.md");
		writeMap(baselineRows);
		writeClasses(classesFor([...baselineRows, row("docs/registered.md")]));
		expect(check().status).toBe(0);
	});

	it("fails on a register entry matching no tracked file, naming it", () => {
		writeMap([...baselineRows, row("docs/deleted.md")]);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("register entr(ies) match no tracked file");
		expect(r.out).toContain("docs/deleted.md");
		expect(r.out).toContain("renamed or removed");
	});

	it("reports an uncovered file and a dead entry in the same run", () => {
		track("docs/unregistered.md");
		writeMap([...baselineRows, row("docs/deleted.md")]);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("docs/unregistered.md");
		expect(r.out).toContain("docs/deleted.md");
	});

	it("warns, not fails, on a register entry naming a present but untracked file", () => {
		write("docs/pending.md", "pending\n");
		writeMap([...baselineRows, row("docs/pending.md")]);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN");
		expect(r.out).toContain(
			"register entr(ies) name a file present on disk but not yet tracked",
		);
		expect(r.out).toContain("docs/pending.md");
		expect(r.out).not.toContain("renamed or removed");
	});

	it("still fails when the untracked file is later deleted, not just uncommitted, naming the file as renamed or removed", () => {
		write("docs/pending.md", "pending\n");
		writeMap([...baselineRows, row("docs/pending.md")]);
		fs.rmSync(path.join(repo, "docs/pending.md"));
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("register entr(ies) match no tracked file");
		expect(r.out).toContain("docs/pending.md");
		expect(r.out).toContain("renamed or removed");
	});

	it("warns on an uncommitted self-plugin row, naming it and not the tracked one (#2584)", () => {
		track("self-plugin/hooks/hooks.json");
		write("self-plugin/pending.json", "{}\n");
		writeMap([
			...baselineRows,
			row("self-plugin/hooks/hooks.json"),
			row("self-plugin/pending.json"),
		]);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN");
		const untrackedBlock = r.out
			.slice(r.out.indexOf("name a file present on disk but not yet tracked"))
			.split("\n\n")[0];
		expect(untrackedBlock).toContain("self-plugin/pending.json");
		expect(untrackedBlock).not.toContain("self-plugin/hooks/hooks.json");
	});

	it("reports a tracked self-plugin file with no register row as uncovered", () => {
		track("self-plugin/.claude-plugin/marketplace.json");
		writeMap(baselineRows);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("have no doc-map register entry");
		expect(r.out).toContain("self-plugin/.claude-plugin/marketplace.json");
		expect(r.out).toContain("node scripts/register-doc.js");
	});

	it("reports an untracked entry and a dead entry as separate findings", () => {
		write("docs/pending.md", "pending\n");
		writeMap([...baselineRows, row("docs/pending.md"), row("docs/deleted.md")]);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("docs/pending.md");
		expect(r.out).toContain(
			"register entr(ies) name a file present on disk but not yet tracked",
		);
		expect(r.out).toContain("docs/deleted.md");
		expect(r.out).toContain("register entr(ies) match no tracked file");
	});

	it("covers a whole directory from a trailing /* entry", () => {
		track("docs/research/a.md");
		track("docs/research/nested/b.md");
		writeMap([...baselineRows, row("docs/research/*")]);
		expect(check().status).toBe(0);
	});

	it("covers a whole directory from a trailing /** entry", () => {
		track("docs/research/a.md");
		writeMap([...baselineRows, row("docs/research/**")]);
		expect(check().status).toBe(0);
	});

	it("covers a filename prefix from a bare * entry", () => {
		track("docs/adr-0001.md");
		track("docs/adr-0002.md");
		writeMap([...baselineRows, row("docs/adr-*")]);
		expect(check().status).toBe(0);
	});

	it("does not let a literal entry cover a longer path sharing its prefix", () => {
		track("docs/notes.md.bak");
		writeMap(baselineRows);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("docs/notes.md.bak");
	});

	it("ignores tracked files outside the mapped scope", () => {
		track("app/page.tsx");
		track("scripts/thing.js");
		track("package.json");
		writeMap(baselineRows);
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).toContain("all 3 tracked files");
	});

	it("covers .claude/ and AGENTS.md, which are in scope", () => {
		track(".claude/settings.json");
		track("AGENTS.md");
		writeMap([...baselineRows, row(".claude/*"), row("AGENTS.md")]);
		expect(check().status).toBe(0);
	});

	it("fails on an unregistered file under .claude/, naming it", () => {
		track(".claude/skills/thing/SKILL.md");
		writeMap(baselineRows);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain(".claude/skills/thing/SKILL.md");
	});

	it("ignores an untracked file in scope", () => {
		write("docs/scratch.md", "scratch\n");
		writeMap(baselineRows);
		expect(check().status).toBe(0);
	});

	it("does not treat a path quoted in Section B as a register entry", () => {
		track("docs/pricing.md");
		writeMap(baselineRows, "§B1 — the take rate lives in `docs/pricing.md`.");
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("docs/pricing.md");
		expect(r.out).toContain("no doc-map register entry");
	});

	it("does not report a Section B path as a dead entry", () => {
		writeMap(baselineRows, "§B2 — restated in `docs/long-gone.md`.");
		const r = check();
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("docs/long-gone.md");
	});

	it("does not read a Section B table row as a register entry", () => {
		track("docs/pricing.md");
		writeMap(
			baselineRows,
			[
				"| Figure | Owner | Restated in |",
				"| --- | --- | --- |",
				"| `docs/pricing.md` | the take rate | `docs/long-gone.md` |",
			].join("\n"),
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("docs/pricing.md");
		expect(r.out).toContain("no doc-map register entry");
		expect(r.out).not.toContain("docs/long-gone.md");
	});

	it("reads only the first cell of a row", () => {
		track("docs/pricing.md");
		track("docs/other.md");
		writeMap([
			...baselineRows,
			"| `docs/other.md` | derived from `docs/pricing.md` | `derived` |",
		]);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("docs/pricing.md");
		expect(r.out).toContain("no doc-map register entry");
		expect(r.out).not.toContain("match no tracked file");
	});

	it("does not read a non-path inline code span as an entry", () => {
		writeMap([...baselineRows, "| `generated-only` | a class | `derived` |"]);
		expect(check().status).toBe(0);
	});

	it("tolerates whitespace inside a backticked entry", () => {
		track("docs/padded.md");
		writeMap([...baselineRows, "| ` docs/padded.md ` | a doc | `stable` |"]);
		expect(check().status).toBe(0);
	});

	it("registers every path in a multi-path first cell", () => {
		track("docs/a.md");
		track("docs/b.md");
		writeMap([...baselineRows, row("docs/a.md", "docs/b.md")]);
		expect(check().status).toBe(0);
	});

	it("ignores lines that are not table rows", () => {
		writeMap([...baselineRows, "Prose mentioning `docs/nowhere.md` inline."]);
		expect(check().status).toBe(0);
	});

	it("reads paths git would otherwise quote", () => {
		track("docs/café notes.md");
		writeMap([...baselineRows, row("docs/café notes.md")]);
		expect(check().status).toBe(0);
	});

	it("reports a wildcard entry whose directory no longer exists", () => {
		writeMap([...baselineRows, row("docs/removed/*")]);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.out).toContain("match no tracked file");
		expect(r.out).toContain("docs/removed/*");
	});

	it("reports BROKEN, not a clean scan, when git cannot list the tree", () => {
		writeMap(baselineRows);
		fs.rmSync(path.join(repo, ".git"), { recursive: true, force: true });
		const r = check({ GIT_CEILING_DIRECTORIES: scratchBase() });
		expect(r.status).toBe(2);
		expect(r.out).toContain("BROKEN");
		expect(r.out).toContain("git ls-files failed");
		expect(r.out).not.toContain("OK:");
	});

	it("is BROKEN when the map file is missing", () => {
		const r = check({}, "docs/absent.md");
		expect(r.status).toBe(2);
		expect(r.out).toContain("cannot read doc map");
	});

	it("is BROKEN when the map carries no version stamp", () => {
		track(MAP, "# Doc map\n\n## Section A\n\n| `CLAUDE.md` | a doc | `x` |\n");
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("no version stamp");
		expect(r.out).toContain('("vN.N · <date>")');
	});

	it("is BROKEN when Section A yields no register entries", () => {
		track(MAP, "# Doc map\n\nv1.0 · 5 August 2026 · 0 registered paths\n");
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("no register entries parsed");
	});

	it("emits a GitHub Actions annotation for each fault under GITHUB_ACTIONS", () => {
		track("docs/unregistered.md");
		writeMap([...baselineRows, row("docs/deleted.md")]);
		const r = check({ GITHUB_ACTIONS: "true" });
		expect(r.status).toBe(1);
		expect(r.stdout).toContain("::error::");
		expect(r.stdout).toContain("no doc-map register entry");
		expect(r.stdout).toContain("match no tracked file");
	});

	it("emits no annotation when not running under GitHub Actions", () => {
		track("docs/unregistered.md");
		writeMap(baselineRows);
		const r = check({ GITHUB_ACTIONS: "" });
		expect(r.status).toBe(1);
		expect(r.stdout).not.toContain("::error::");
	});

	it("gives every fault kind its own tag and payload key in --json", () => {
		track("docs/unregistered.md");
		writeMap(
			[...baselineRows, row("docs/deleted.md")],
			[
				"### B1 · A figure",
				"- **Restated in:** `docs/vanished.md` §1",
				"",
				"## Section C — question routes",
				"",
				"### C1 · Where does X live?",
				"- **Read:** `docs/no-such-route.md`",
			].join("\n"),
		);
		writeRestatements({
			B1: { paths: [{ path: "docs/vanished.md", locator: "§1" }] },
		});
		const r = check({}, "--json");
		expect(r.status).toBe(1);

		const envelope = JSON.parse(r.stdout);
		const byTag = Object.fromEntries(
			envelope.findings.map((f: { tag: string }) => [f.tag, f]),
		);
		expect(Object.keys(byTag).sort()).toEqual([
			"DEAD-ENTRY",
			"DEAD-RESTATEMENT",
			"DEAD-ROUTE",
			"UNCOVERED",
		]);
		expect(byTag.UNCOVERED.files).toContain("docs/unregistered.md");
		expect(byTag["DEAD-ENTRY"].entries).toContain("docs/deleted.md");
		expect(byTag["DEAD-ROUTE"].routes).toContainEqual({
			route: "C1",
			path: "docs/no-such-route.md",
		});
		expect(byTag["DEAD-RESTATEMENT"].restatements).toContainEqual({
			entry: "B1",
			path: "docs/vanished.md",
		});
	});

	it("reads the map from an explicit path argument", () => {
		const rows = [
			row("docs/notes.md"),
			row("CLAUDE.md"),
			row("docs/alt-map.md"),
		];
		track("docs/alt-map.md", mapDoc(rows, BASELINE_ENTRY));
		writeRestatements({ B1: { paths: [{ path: "docs/notes.md" }] } });
		writeHighWater();
		writeClasses(classesFor(rows));
		expect(check({}, "docs/alt-map.md").status).toBe(0);
	});
});
