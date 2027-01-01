// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	anchor,
	commit,
	DOSE,
	dir,
	git,
	installAnchorRepo,
	logged,
	seed,
	seedDose,
	write,
} from "./lib/ruling-anchor-commit-testkit.ts";
import { buildEntry } from "./lib/rulings-testkit.ts";

installAnchorRepo();

describe("the ruling-anchor commit-msg row (#8175)", () => {
	it("passes a JSON change in a repo with no register, before and after its first commit", () => {
		write("a.json", '{"a":1}\n');
		const first = commit("Seed");
		expect([first.status, first.out]).toEqual([
			0,
			expect.not.stringMatching(/BROKEN/),
		]);
		write("a.json", '{"a":2}\n');
		const next = commit("Change a");
		expect([next.status, next.out]).toEqual([
			0,
			expect.not.stringMatching(/BROKEN/),
		]);
	});

	it("passes a moved, a re-indented and a renamed anchored line", () => {
		seedDose();
		write("a.js", `${DOSE(20)}const A = 1;\nconst B = 2;\n`);
		expect(commit("Move the dose").status).toBe(0);
		write("a.js", `if (x) {\n\t\t${DOSE(20)}}\n`);
		expect(commit("Indent the dose").status).toBe(0);
		expect(git(["mv", "a.js", "b.js"]).status).toBe(0);
		expect(commit("Rename the file").status).toBe(0);
		expect(logged()).toEqual([]);
	});

	it("refuses a changed value with the anchor kept, and logs it", () => {
		seedDose();
		write("a.js", `const A = 1;\n${DOSE(10)}const B = 2;\n`);
		const r = commit("Halve the dose");
		expect(r.status).toBe(1);
		expect(r.out).toContain("a.js: `const DOSE = 20;");
		expect(r.out).toContain("governed by R1");
		expect(r.out).toContain("Supersedes: <old> -> <new>");
		expect(logged()).toEqual([
			{ check: "anchor", ids: ["R1"], outcome: "refused" },
		]);
	});

	it("hands a ruling change over as a round the session lands, the escape only as the founder's override (#8349)", () => {
		seedDose();
		write("a.js", `const A = 1;\n${DOSE(10)}const B = 2;\n`);
		const { status, out } = commit("Halve the dose");
		expect(status).toBe(1);
		const route = out.indexOf(
			"record-ruling <n> --question <q> --source <his answer's comment link> --supersedes <old>",
		);
		expect(route).toBeGreaterThan(-1);
		expect(route).toBeLessThan(out.indexOf("WFC_RULING_EDIT"));
		expect(out).toContain("options are rulings, never commands");
		expect(out).toContain(
			"WFC_RULING_EDIT=<id>[,<id>…] is the founder's own override",
		);
	});

	it("passes a second anchor added to an anchored line, and refuses only the id a line drops (#8250)", () => {
		seedDose([buildEntry("R1"), buildEntry("R2")]);
		const both = `const DOSE = 20; // ${anchor("R1")} ${anchor("R2")}\n`;
		write("a.js", `const A = 1;\n${both}const B = 2;\n`);
		expect(commit("Anchor R2 too").status).toBe(0);
		write("a.js", `const A = 1;\n${DOSE(20, "R2")}const B = 2;\n`);
		const r = commit("Drop R1");
		expect(r.status).toBe(1);
		expect(logged()).toEqual([
			{ check: "anchor", ids: ["R1"], outcome: "refused" },
		]);
	});

	it("passes a reorder of lines differing only in their anchors (#8250)", () => {
		const one = `echo x # ${anchor("R1")}\n`;
		const two = `echo x # ${anchor("R1")} ${anchor("R2")}\n`;
		seed([buildEntry("R1"), buildEntry("R2")], {
			"a.sh": `A\n${one}B\n${two}C\n`,
		});
		write("a.sh", `C\n${two}B\n${one}A\n`);
		expect(commit("Reorder").status).toBe(0);
		expect(logged()).toEqual([]);
	});

	it("refuses a dropped anchor and a deleted file", () => {
		seedDose();
		write("a.js", "const A = 1;\nconst DOSE = 20;\nconst B = 2;\n");
		const dropped = commit("Drop the anchor");
		expect(dropped.status).toBe(1);
		expect(dropped.out).toContain("a.js: `const DOSE = 20;");
		expect(dropped.out).toContain("Supersedes: <old> -> <new>");
		git(["reset", "-q", "--hard"]);
		fs.rmSync(path.join(dir, "a.js"));
		const deleted = commit("Delete the file");
		expect(deleted.status).toBe(1);
		expect(deleted.out).toContain("governed by R1");
	});

	it("passes the founder's override and logs it", () => {
		seedDose();
		write("a.js", `const A = 1;\n${DOSE(10)}const B = 2;\n`);
		expect(commit("Halve the dose", { WFC_RULING_EDIT: "R1" }).status).toBe(0);
		expect(logged()).toEqual([
			{ check: "anchor", ids: ["R1"], outcome: "override" },
		]);
	});
});

describe("a helper core copies into an adopter (#8732)", () => {
	it("is judged in core, where the register holds its anchors", () => {
		const asCore = { WFC_SCRIPT_ROOT: dir };
		write("package.json", "{}\n");
		seed([buildEntry("R1")], {
			"scripts/browse.py": `TIMEOUT = 1  # ${anchor("R1")}\n`,
		});
		write("scripts/browse.py", `TIMEOUT = 2  # ${anchor("R1")}\n`);
		const refused = commit("Change the helper", asCore);
		expect([refused.status, refused.out]).toEqual([
			1,
			expect.stringMatching(/scripts\/browse\.py.*governed by R1/),
		]);
	});

	it("keeps core's own anchors without a register row there", () => {
		write("scripts/browse.py", `TIMEOUT = 1  # ${anchor("R9999-1")}\n`);
		expect(commit("Refresh the core helpers").status).toBe(0);
		write("scripts/browse.py", `TIMEOUT = 2  # ${anchor("R9999-1")}\n`);
		expect(commit("Refresh the core helpers again").status).toBe(0);
	});
});
