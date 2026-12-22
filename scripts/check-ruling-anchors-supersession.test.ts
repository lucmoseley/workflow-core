// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	commit,
	DOSE,
	dir,
	git,
	installAnchorRepo,
	ledger,
	logged,
	seed,
	seedDose,
	write,
} from "./lib/ruling-anchor-commit-testkit.ts";
import {
	buildDelegatedRow,
	buildEntry,
	writeRegister,
} from "./lib/rulings-testkit.ts";

installAnchorRepo();

describe("the ruling-anchor commit-msg row (#8175)", () => {
	it("passes a supersession with its trailer and staged register, and logs it", () => {
		seedDose();
		writeRegister(dir, [buildEntry("R2", { supersedes: ["R1"] })], {});
		write("a.js", `const A = 1;\n${DOSE(10, "R2")}const B = 2;\n`);
		expect(commit("Halve the dose\n\nSupersedes: R1 -> R2\n").status).toBe(0);
		expect(logged()).toEqual([
			{ check: "anchor", ids: ["R1"], outcome: "superseded" },
		]);
	});

	it("refuses a supersession missing its trailer or its staged register change", () => {
		seedDose();
		writeRegister(dir, [buildEntry("R2", { supersedes: ["R1"] })], {});
		write("a.js", `const A = 1;\n${DOSE(10, "R2")}const B = 2;\n`);
		const bare = commit("Halve the dose");
		expect(bare.status).toBe(1);
		expect(bare.out).toContain("governed by R1");
		writeRegister(dir, [buildEntry("R1"), buildEntry("R2")], {});
		const r = commit("Halve the dose\n\nSupersedes: R1 -> R2\n");
		expect(r.status).toBe(1);
		expect(r.out).toContain("still holds R1");
	});

	it("passes the founder's reversal of a delegated decision, its register entry naming the decision's id", () => {
		ledger(buildDelegatedRow("R5-1"));
		seed([], { "a.js": DOSE(20, "R5-1") });
		write("a.js", DOSE(10, "R9-1"));
		writeRegister(dir, [buildEntry("R9-1", { supersedes: ["R5-1"] })], {});
		expect(commit("Halve the dose\n\nSupersedes: R5-1 -> R9-1\n").status).toBe(
			0,
		);
	});

	it("passes a delegated supersession only where the new id's row names the old id (#8369)", () => {
		ledger(buildDelegatedRow("R5-1"));
		seed([], { "a.js": DOSE(20, "R5-1") });
		write("a.js", DOSE(10, "R5-2"));
		const msg = "Halve the dose\n\nSupersedes: R5-1 -> R5-2\n";
		ledger(buildDelegatedRow("R5-1"), buildDelegatedRow("R5-2"));
		const r = commit(msg);
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"neither the staged .claude/rulings/delegated.jsonl nor the staged .claude/rulings/register.jsonl holds a R5-2 naming it in supersedes",
		);
		ledger(buildDelegatedRow("R5-1"), buildDelegatedRow("R5-2", ["R5-1"]));
		expect(commit(msg).status).toBe(0);
	});

	it("passes a means departure only from an entry binding on its goal", () => {
		const msg =
			"Halve the dose\n\nRulings: R1 departed from its means — modified: keeps the daily-dose goal\n";
		seedDose([buildEntry("R1")]);
		write("a.js", `const A = 1;\n${DOSE(10)}const B = 2;\n`);
		const binding = commit(msg);
		expect(binding.status).toBe(1);
		expect(binding.out).toContain("governed by R1");
		writeRegister(
			dir,
			[buildEntry("R1", { wordsKind: "accepted-option", pick: "recommended" })],
			{},
		);
		git(["commit", "-q", "-m", "Mark R1 recommended", "--", ".claude"]);
		expect(commit(msg).status).toBe(0);
		expect(logged().at(-1)).toEqual({
			check: "anchor",
			ids: ["R1"],
			outcome: "departed",
		});
	});

	it("passes a Stands: edit and logs it, its refusal offering the route first (#8464)", () => {
		seedDose([
			buildEntry("R1", { wordsKind: "accepted-option", pick: "recommended" }),
		]);
		write("a.js", `const A = 1;\n${DOSE(20).replace("DOSE", "LIMIT")}`);
		const bare = commit("Rename the dose");
		expect(bare.status).toBe(1);
		expect(bare.out).toMatch(
			/Stands: <id> — <what changed>.*supersede it.*depart from its means/,
		);
		expect(
			commit("Rename the dose\n\nStands: R1 — the constant is renamed\n")
				.status,
		).toBe(0);
		expect(logged().at(-1)).toEqual({
			check: "anchor",
			ids: ["R1"],
			outcome: "stands",
		});
	});
});
