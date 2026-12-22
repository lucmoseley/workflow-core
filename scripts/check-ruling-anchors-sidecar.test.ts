// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	commit,
	dir,
	git,
	installAnchorRepo,
	seed,
	write,
} from "./lib/ruling-anchor-commit-testkit.ts";
import { buildEntry, writeRegister } from "./lib/rulings-testkit.ts";

installAnchorRepo();

describe("the ruling-anchor sidecar's trigger (#8219)", () => {
	const line = "Dose is **20** a day.";
	const row = { path: "rules.md", text: line, ids: ["R1"] };
	const seedTie = () => {
		write(".claude/rulings/anchors.jsonl", `${JSON.stringify(row)}\n`);
		seed([buildEntry("R1")], { "rules.md": `# Rules\n\n${line}\n` });
	};

	it("judges only the rows a commit adds, so a register edit passes beside an untouched row (#8369)", () => {
		write(
			".claude/rulings/anchors.jsonl",
			`${JSON.stringify({ ...row, ids: ["R5-1"] })}\n`,
		);
		seed([buildEntry("R1"), buildEntry("R5-1")], {
			"rules.md": `# Rules\n\n${line}\n`,
		});
		writeRegister(dir, [buildEntry("R1")], {});
		const r = commit("Drop an entry");
		expect([r.status, r.out]).toEqual([0, expect.not.stringContaining("R5-1")]);
	});

	it("reads a commit staging only a tied path, and passes a rename whose row follows", () => {
		seedTie();
		write("rules.md", "# Rules\n\nDose is **10** a day.\n");
		const r = commit("Halve the dose");
		expect(r.status).toBe(1);
		expect(r.out).toContain("rules.md: `Dose is **20** a day.`");
		expect(r.out).toContain("Supersedes: <old> -> <new>");
		git(["reset", "-q", "--hard"]);
		expect(git(["mv", "rules.md", "law.md"]).status).toBe(0);
		write(
			".claude/rulings/anchors.jsonl",
			`${JSON.stringify({ ...row, path: "law.md" })}\n`,
		);
		expect(commit("Rename the rules").status).toBe(0);
	});

	it("refuses an override that leaves its row behind, and only reports a row already stale (#8334)", () => {
		seedTie();
		write("rules.md", "# Rules\n\nDose is **10** a day.\n");
		const left = commit("Halve the dose", { WFC_RULING_EDIT: "R1" });
		expect([left.status, left.out]).toEqual([
			1,
			expect.stringContaining("set the row's text"),
		]);
		git(["reset", "-q", "--hard"]);
		write("rules.md", "# Rules\n\nDose is **10** a day.\n");
		expect(
			git(["commit", "-qa", "--no-verify", "-m", "Stale the row"]).status,
		).toBe(0);
		write("rules.md", "# Rules\n\nDose is **10** a day.\n\nMore.\n");
		const later = commit("Add more");
		expect([later.status, later.out]).toEqual([
			0,
			expect.stringMatching(
				/Stale ruling anchor: rules\.md: .*set its text to the line it anchors/,
			),
		]);
	});

	it("leaves a commit touching no tied path unread", () => {
		seedTie();
		write("other.md", "Other.\n");
		const r = commit("Add other");
		expect([r.status, r.out]).toEqual([
			0,
			expect.not.stringMatching(/RULING-ANCHOR/),
		]);
	});
});
