// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	anchor,
	commit,
	git,
	installAnchorRepo,
	logged,
	seed,
	write,
} from "./lib/ruling-anchor-commit-testkit.ts";
import { buildEntry } from "./lib/rulings-testkit.ts";

installAnchorRepo();

describe("the ruling-anchor commit-msg row (#8175)", () => {
	describe("a split of a line stating several rulings (#8374)", () => {
		const tag = (...ids: string[]) =>
			` <!-- ${ids.map((id) => anchor(id)).join(" ")} -->`;
		const seedRule = () =>
			seed([buildEntry("R1"), buildEntry("R2"), buildEntry("R3")], {
				"rules.md": `# Rules\n\n3. **Protein** (#39). A palm of meat. All three run now.${tag("R1", "R2", "R3")}\n`,
			});
		const split = (one: string, two: string, three = "All three run now.") =>
			`# Rules\n\n3. **Protein** (#39).${one}\n   A palm of meat.${two}\n   ${three}\n`;

		it("passes a split keeping every id, logs it, then passes an edit to the unanchored line", () => {
			seedRule();
			write("rules.md", split(tag("R1"), tag("R2", "R3")));
			expect(commit("Split rule 3").status).toBe(0);
			expect(logged()).toEqual([
				{ check: "anchor", ids: ["R1", "R2", "R3"], outcome: "split" },
			]);
			write(
				"rules.md",
				split(tag("R1"), tag("R2", "R3"), "All three run today."),
			);
			expect(commit("Reword the unanchored sentence").status).toBe(0);
			expect(logged()).toHaveLength(1);
		});

		it("refuses a split dropping an id, naming it, and a split changing a word", () => {
			seedRule();
			write("rules.md", split(tag("R1"), tag("R2")));
			const dropped = commit("Split rule 3");
			expect(dropped.status).toBe(1);
			expect(dropped.out).toContain("governed by R3, it was split");
			expect(logged()).toEqual([
				{ check: "anchor", ids: ["R1", "R2"], outcome: "split" },
				{ check: "anchor", ids: ["R3"], outcome: "refused" },
			]);
			git(["reset", "-q", "--hard"]);
			write(
				"rules.md",
				split(tag("R1"), tag("R2", "R3"), "All three run today."),
			);
			const reworded = commit("Split and reword rule 3");
			expect(reworded.status).toBe(1);
			expect(reworded.out).toContain(
				"governed by R1, R2, R3, it has no unchanged twin",
			);
		});

		it("refuses a split whose parts an unchanged line separates", () => {
			seedRule();
			write(
				"rules.md",
				`3. **Protein** (#39). A palm of meat.${tag("R1", "R2")}\n# Rules\n\n   All three run now.${tag("R3")}\n`,
			);
			const apart = commit("Split rule 3 around the heading");
			expect(apart.status).toBe(1);
			expect(apart.out).toContain("governed by R1, R2, R3");
		});
	});
});
