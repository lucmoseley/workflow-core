// @vitest-environment node

import { describe, expect, it } from "vitest";
import { git, run, write } from "./lib/release-plugin-testkit.ts";

describe("release-plugin", () => {
	describe("the standards base's line pins (#961)", () => {
		const base = (body: string) => {
			write("docs/code-standards-base.md", body);
			git("add", "--all");
			git("commit", "-qm", "write a base");
		};

		it("refuses a base line pin into each kind of file the release leaves behind, naming every pin", () => {
			write("scripts/release-plugin.js", "a\nb\nc\n");
			write("scripts/fixtures/case.json", "{}\n");
			write("lib/core-only.js", "a\nb\n");
			base(
				[
					"# Base",
					"",
					"Left behind — `scripts/release-plugin.js:2-3`.",
					"A test — `scripts/guard.test.ts:1`.",
					"A fixture — `scripts/fixtures/case.json:1`.",
					"Never copied — `lib/core-only.js:2`.",
					"Absent — `scripts/gone.js:1`.",
					"No path on its line — `:4`.",
					"Shipped — `scripts/guard.sh:2`.",
					"",
				].join("\n"),
			);

			const r = run();
			expect(r.status).toBe(1);
			for (const pin of [
				"`scripts/release-plugin.js:2-3` (line 3)",
				"`scripts/guard.test.ts:1` (line 4)",
				"`scripts/fixtures/case.json:1` (line 5)",
				"`lib/core-only.js:2` (line 6)",
				"`scripts/gone.js:1` (line 7)",
				"`:4` (line 8)",
			]) {
				expect(r.stderr).toContain(pin);
			}
			expect(r.stderr).not.toContain("scripts/guard.sh:2");
			expect(r.stderr).toMatch(/write the example into the text/);
			expect(git("tag", "--list")).toBe("");
		});

		it("refuses a base line pin into a directory, which opens no line, saying why (#1259)", () => {
			base("A directory — `scripts:1`.\nShipped — `scripts/guard.sh:2`.\n");
			const r = run();
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				"`scripts:1` (line 1), as no file opens at scripts",
			);
			expect(r.stderr).not.toContain("scripts/guard.sh:2");
			expect(git("tag", "--list")).toBe("");
		});

		it("passes a base whose every line pin is into a shipped file", () => {
			base(
				"Shipped — `scripts/guard.sh:2` and `.claude/skills/s/SKILL.md:1`.\n",
			);
			const r = run();
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(git("tag", "--list")).toBe("v2.3.4");
		});

		it("releases a tree with no base, refusing nothing", () => {
			const r = run();
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(git("tag", "--list")).toBe("v2.3.4");
		});
	});
});
