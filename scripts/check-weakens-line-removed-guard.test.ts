// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	commit,
	config,
	dir,
	expectRefused,
	git,
	seed,
	weakensLineSandbox,
	write,
} from "./lib/weakens-line-testkit.ts";

weakensLineSandbox();

describe("check-weakens-line (#2235)", () => {
	describe("a removed guard (#5378)", () => {
		const manifest = "scripts/lib/guard-cores.json";
		const buildRow = (name: string, core: string) => ({
			name,
			core,
			tools: "Bash",
			failure: "closed",
			tree: "host",
		});
		const cores = (...rows: object[]) => config({ PreToolUse: rows });
		const kept = buildRow("guard-kept", "kept.js");

		it("refuses a row dropped from guard-cores.json until a Weakens: line names its id", () => {
			write(
				manifest,
				cores(kept, buildRow("guard-last30days", "last30days.js")),
			);
			seed();
			write(manifest, cores(kept));
			const r = commit("drop it");
			expectRefused(r, "guard-last30days");
			expect(r.out).toContain(`guard-last30days dropped from ${manifest}`);
			expect(
				commit("drop it\n\nWeakens: guard-last30days — ruled at #1\n").status,
			).toBe(0);
		});

		it("refuses a row dropped from one event while its name stays on another", () => {
			const x = buildRow("guard-x", "x.js");
			write(manifest, config({ PreToolUse: [kept, x], PostToolUse: [x] }));
			seed();
			write(manifest, config({ PreToolUse: [kept], PostToolUse: [x] }));
			const r = commit("narrow it");
			expectRefused(r, "guard-x");
			expect(r.out).toContain(`guard-x dropped from ${manifest}'s PreToolUse`);
		});

		it.each([
			[
				"its name, on the same core module",
				buildRow("guard-recency", "last30days.js"),
			],
			[
				"its core module, under the same name",
				buildRow("guard-last30days", "recency.js"),
			],
		])("passes a row renamed in %s", (_, renamed) => {
			write(
				manifest,
				cores(kept, buildRow("guard-last30days", "last30days.js")),
			);
			seed();
			write(manifest, cores(kept, renamed));
			expect(commit("rename it").status).toBe(0);
		});

		describe("a row renamed with its core file (#7801)", () => {
			const seedRewrite = () => {
				write("scripts/lib/rewrite.js", "// rewrite core\n");
				write(
					manifest,
					config({
						PreToolUse: [kept, buildRow("guard-rewrite", "rewrite.js")],
					}),
				);
				seed();
			};
			const moveCore = () =>
				expect(
					git("mv", "scripts/lib/rewrite.js", "scripts/lib/gate.js").status,
				).toBe(0);

			it("passes with no Weakens: line where git pairs the core file as a rename", () => {
				seedRewrite();
				moveCore();
				write(manifest, cores(kept, buildRow("guard-gate", "gate.js")));
				const r = commit("rename it");
				expect(r.status, r.out).toBe(0);
			});

			it.each<[string, () => void, object]>([
				[
					"its core file deleted and another added",
					() => {
						fs.rmSync(path.join(dir, "scripts/lib/rewrite.js"));
						write("scripts/lib/gate.js", "export const other = 1;\n");
					},
					{ PreToolUse: [kept, buildRow("guard-gate", "gate.js")] },
				],
				[
					"its matcher narrowed",
					moveCore,
					{
						PreToolUse: [
							kept,
							{ ...buildRow("guard-gate", "gate.js"), tools: "Write" },
						],
					},
				],
				[
					"its matcher narrowed on the same core",
					() => undefined,
					{
						PreToolUse: [
							kept,
							{ ...buildRow("guard-gate", "rewrite.js"), tools: "Write" },
						],
					},
				],
				[
					"an if filter added",
					moveCore,
					{
						PreToolUse: [
							kept,
							{ ...buildRow("guard-gate", "gate.js"), if: ["Bash(git *)"] },
						],
					},
				],
				[
					"a launches filter added",
					moveCore,
					{
						PreToolUse: [
							kept,
							{ ...buildRow("guard-gate", "gate.js"), launches: ["wrapper"] },
						],
					},
				],
				[
					"its event changed",
					moveCore,
					{
						PreToolUse: [kept],
						PostToolUse: [buildRow("guard-gate", "gate.js")],
					},
				],
			])("refuses a dropped row with %s", (_, move, after) => {
				seedRewrite();
				move();
				write(manifest, config(after));
				expectRefused(commit("rename it"), "guard-rewrite");
			});

			it("refuses the second of two rows on one core merged into one renamed row", () => {
				write(
					manifest,
					cores(
						kept,
						buildRow("guard-a", "shared.js"),
						buildRow("guard-b", "shared.js"),
					),
				);
				seed();
				write(manifest, cores(kept, buildRow("guard-ab", "shared.js")));
				expectRefused(commit("merge them"), "guard-b");
			});
		});

		it("refuses a deleted scripts/guard-*.js, naming its id, and passes one git pairs as a rename", () => {
			const body = Array.from({ length: 6 }, (_, i) => `// line ${i}\n`).join(
				"",
			);
			write("scripts/guard-foo.js", body);
			write("scripts/guard-bar.js", body);
			seed();
			fs.rmSync(path.join(dir, "scripts/guard-foo.js"));
			expectRefused(commit("drop foo"), "guard-foo");
			expect(commit("drop foo\n\nWeakens: guard-foo — #1\n").status).toBe(0);
			fs.rmSync(path.join(dir, "scripts/guard-bar.js"));
			write("scripts/guard-baz.js", body);
			expect(commit("rename bar").status).toBe(0);
		});

		it("refuses a deleted scripts/guard-*.mts, and passes a deleted guard-named fixture (#6266)", () => {
			write("scripts/guard-qux.mts", "export const x = 1;\n");
			write("scripts/guard-x-fixture.ts", "export const y = 2;\n");
			seed();
			fs.rmSync(path.join(dir, "scripts/guard-x-fixture.ts"));
			expect(commit("drop fixture").status).toBe(0);
			fs.rmSync(path.join(dir, "scripts/guard-qux.mts"));
			expectRefused(commit("drop qux"), "guard-qux");
		});
	});
});
