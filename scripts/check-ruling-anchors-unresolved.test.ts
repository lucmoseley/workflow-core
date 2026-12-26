// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	anchor,
	commit,
	dir,
	installAnchorRepo,
	LEDGER,
	ledger,
	seed,
	seedDose,
	write,
} from "./lib/ruling-anchor-commit-testkit.ts";
import { buildDelegatedRow, buildEntry } from "./lib/rulings-testkit.ts";

installAnchorRepo();

describe("the ruling-anchor commit-msg row (#8175)", () => {
	it("refuses adding or deleting an anchor that resolves nowhere, naming its id, and holds one the tracked ledger names (#8369)", () => {
		seedDose();
		write("fixture.txt", `alpha <!-- ${anchor("R7-1")} -->\n`);
		const added = commit("Add a fixture");
		expect(added.status).toBe(1);
		expect(added.out).toContain(
			`\`${anchor("R7-1")}\` is added, and the staged .claude/rulings/register.jsonl and .claude/rulings/delegated.jsonl hold no R7-1`,
		);
		expect(commit("Add a fixture", { WFC_RULING_EDIT: "R7-1" }).status).toBe(0);
		fs.rmSync(path.join(dir, "fixture.txt"));
		const stray = commit("Delete the fixture");
		expect(stray.status).toBe(1);
		expect(stray.out).toContain(
			"R7-1 resolves in neither .claude/rulings/register.jsonl nor .claude/rulings/delegated.jsonl",
		);
		expect(
			commit("Delete the fixture", { WFC_RULING_EDIT: "R7-1" }).status,
		).toBe(0);
		ledger(buildDelegatedRow("R7-2"));
		write("fixture.txt", `alpha <!-- ${anchor("R7-2")} -->\n`);
		expect(commit("Add a decided fixture").status).toBe(0);
		expect(fs.existsSync(path.join(dir, ".claude", "tmp"))).toBe(false);
		fs.rmSync(path.join(dir, "fixture.txt"));
		const decided = commit("Delete the decided fixture");
		expect(decided.status).toBe(1);
		expect(decided.out).toContain("governed by R7-2");
	});

	it("passes re-indenting a line whose anchor resolves nowhere, but refuses a second copy added beside it, as adding one alone is refused (#8173)", () => {
		seedDose();
		write("fixture.txt", `alpha <!-- ${anchor("R7-1")} -->\n`);
		expect(commit("Add a fixture", { WFC_RULING_EDIT: "R7-1" }).status).toBe(0);
		write("fixture.txt", `\talpha <!-- ${anchor("R7-1")} -->\n`);
		write("other.txt", `beta <!-- ${anchor("R7-1")} -->\n`);
		const copied = commit("Re-indent and copy the fixture");
		expect(copied.status).toBe(1);
		expect(copied.out).toContain(`\`${anchor("R7-1")}\` is added`);
		fs.rmSync(path.join(dir, "other.txt"));
		const moved = commit("Re-indent the fixture");
		expect(moved.out).toContain("OK: every anchored line staged keeps a twin");
		expect(moved.status).toBe(0);
	});

	it("passes an anchor in a copy the plugin renders, which governs the plugin's line (#8369)", () => {
		seedDose();
		write(
			".claude/workflow-core.doc-map.md",
			`Pooled bytes. <!-- ${anchor("R8222-1")} -->\n`,
		);
		expect(commit("Bump the plugin's copies").status).toBe(0);
	});

	it("refuses a malformed tracked ledger row, naming its line and field", () => {
		seedDose();
		write(LEDGER, `${JSON.stringify({ id: "R7-2", issue: 7 })}\n`);
		const r = commit("Track a decision");
		expect(r.status).toBe(1);
		expect(r.out).toContain(".claude/rulings/delegated.jsonl line 1: comment");
	});

	it("reads an anchor mentioned in prose up to its id, never its punctuation", () => {
		seed([buildEntry("R1"), buildEntry("R12-3")], {});
		write(
			"how.md",
			`Tag it \`${["ruling", "R12-3"].join(":")}\`, then commit.\n`,
		);
		expect(commit("Explain the tag").status).toBe(0);
	});

	it("refuses an added malformed anchor and passes a well-formed one", () => {
		seedDose();
		write("c.js", `const C = 3; // ${anchor("R0")}\n`);
		const r = commit("Add c");
		expect(r.status).toBe(1);
		expect(r.out).toContain("is not an anchor");
		ledger(buildDelegatedRow("R9-1"));
		write("c.js", `const C = 3; // ${anchor("R9-1")}\n`);
		expect(commit("Add c").status).toBe(0);
	});
});
