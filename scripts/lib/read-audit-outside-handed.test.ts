// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	audited,
	checkout,
	childLinks,
	doubtOf,
	outsideDir,
	quoted,
	SETTINGS_FILE,
	spawns,
	spawnsNode,
	TEST_FILE,
	untraced,
} from "./read-audit-testkit.ts";

describe("a child outside the checkout that is handed it (#4982)", () => {
	describe("with no tracer", () => {
		const handedTo = (spawner: (report: string) => string) => {
			const out = path.join(outsideDir(), "handed.json");
			const report = `const fs = require("node:fs"); const f = process.env.WFC_READ_AUDIT_SETTLED; fs.writeFileSync(${quoted(out)}, f ? fs.readFileSync(f, "utf8") : "[]");`;
			const body = [spawns("cat", [], outsideDir()), spawner(report)].join(
				"\n",
			);
			audited(checkout(), TEST_FILE, body, {
				env: { RULES: `/bin${path.delimiter}${outsideDir()}` },
				trace: false,
			});
			return new Map<string, string | null>(
				JSON.parse(fs.readFileSync(out, "utf8")),
			);
		};
		const dropsAll = `try { require("node:fs").unlinkSync("/"); } catch {}`;

		it("hands a Node child its spawner's lookup of a path no test may write (#5160)", () => {
			const handed = handedTo(spawnsNode);
			expect(handed.get("/bin")).toBe(fs.realpathSync("/bin"));
			expect([...handed.keys()].some((k) => k.startsWith(os.tmpdir()))).toBe(
				false,
			);
		});

		it("hands a Node child none of the lookups its spawner dropped (#5160)", () => {
			const handed = handedTo((report) =>
				[dropsAll, spawnsNode(report)].join("\n"),
			);
			expect([...handed.keys()]).toEqual([]);
		});

		it("passes on none of the lookups a Node child dropped, though it was handed them (#5160)", () => {
			const handed = handedTo((report) =>
				spawnsNode([dropsAll, spawnsNode(report)].join("\n")),
			);
			expect([...handed.keys()]).toEqual([]);
		});

		it("doubts a child whose sync input names a checkout path", () => {
			const root = checkout();
			const body = spawns("cat", [], outsideDir(), {
				input: `{"file_path":${quoted(path.join(root, SETTINGS_FILE))}}`,
			});
			expect(doubtOf(untraced(root, body))).toMatch(
				/was handed a path in the checkout on its standard input/,
			);
		});

		it("doubts a child handed a checkout path spelt relatively, as a word or an option's value", () => {
			const root = checkout();
			const cwd = outsideDir();
			const spelt = path.relative(cwd, path.join(root, SETTINGS_FILE));
			expect(spelt.startsWith("..")).toBe(true);
			for (const word of [spelt, `--from=${spelt}`])
				expect(doubtOf(untraced(root, spawns("cat", [word], cwd)))).toMatch(
					/a child \(cat .*\) was handed a path in the checkout$/,
				);
		});

		it("doubts a child handed a checkout path through a link, in an argument or a variable", () => {
			const root = checkout();
			const cwd = outsideDir();
			fs.symlinkSync(root, path.join(cwd, "in"));
			const byArg = spawns("cat", [`in/${SETTINGS_FILE}`], cwd);
			expect(doubtOf(untraced(root, byArg))).toMatch(
				/was handed a path in the checkout$/,
			);
			const bare = spawns("ls", ["in"], cwd);
			expect(doubtOf(untraced(root, bare))).toMatch(
				/was handed a path in the checkout$/,
			);
			const byEnv = spawns("cat", [], cwd, {
				env: { RULES: path.join(cwd, "in/.claude") },
			});
			expect(doubtOf(untraced(root, byEnv))).toMatch(/by its environment/);
		});

		it("doubts a child handed a link's bare name in a variable, a link glued to an option, one on its input, or a link to stand in", () => {
			const root = checkout();
			const cwd = outsideDir();
			fs.symlinkSync(root, path.join(cwd, "in"));
			const doubtOfBody = (body: string) => doubtOf(untraced(root, body));
			expect(
				doubtOfBody(spawns("cat", [], cwd, { env: { RULES: "in" } })),
			).toMatch(/by its environment \(RULES\)/);
			expect(
				doubtOfBody(spawns("ls", [`-I${path.join(cwd, "in")}`], cwd)),
			).toMatch(/was handed a path in the checkout$/);
			expect(
				doubtOfBody(
					spawns("cat", [], cwd, {
						input: path.join(cwd, "in", SETTINGS_FILE),
					}),
				),
			).toMatch(/on its standard input/);
			expect(doubtOfBody(spawns("ls", [], path.join(cwd, "in")))).toMatch(
				/ran in the checkout/,
			);
		});

		it("weighs afresh a variable's bare name a child linked since an earlier spawn under the same environment (#7786)", () => {
			const root = checkout();
			const cwd = outsideDir();
			const env = { RULES: "in" };
			const first = spawns("cat", [], cwd, { env });
			expect(doubtOf(untraced(root, first)) ?? "").not.toMatch(
				/by its environment \(RULES\)/,
			);
			const body = [
				first,
				childLinks(root, path.join(cwd, "in")),
				spawns("cat", [], cwd, { env }),
			].join("\n");
			expect(doubtOf(untraced(root, body))).toMatch(
				/by its environment \(RULES\)/,
			);
		});
	});
});
