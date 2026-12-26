// @vitest-environment node
import { describe, expect, it } from "vitest";
import { BASELINE } from "./check-instruction-surface-testkit.ts";
import { commitAt, git, work } from "./lander-testkit.ts";
import {
	installCensusSandbox,
	label,
	mergeLone,
	readSeedSha,
	rowAt,
} from "./queue-lander-census-testkit.ts";

installCensusSandbox();

describe("the census re-anchor on a lone branch already on main's tip (#8571)", () => {
	it.each([
		["replay", "printing the same", '["List what you tried, ", word].join("")'],
		["reworded", "reworded", '"Say what you tried, " + word'],
	])(
		"lands a %s re-anchor of a row whose payloads its lib change left %s",
		(source, _left, expr) => {
			const seed = readSeedSha();
			const was = rowAt(seed);
			const a = commitAt("a", seed, () => label(expr));

			const sha = mergeLone(seed, a);

			expect(git(work, "rev-parse", `${sha}^`)).toBe(a);
			expect(git(work, "diff", "--name-only", a, sha)).toBe(BASELINE);
			const now = rowAt(sha);
			expect(now.digest).not.toBe(was.digest);
			expect(now.anchoredAt).toBe(a);
			expect(now.source).toBe(`${source} @${a.slice(0, 9)}`);
			expect(now.verdict).toBe(was.verdict);
		},
	);

	it("lands the branch's own commit where a row's outcome moved, leaving the row for its owner", () => {
		const seed = readSeedSha();
		const filed: string[] = [];
		const a = commitAt("a", seed, () => label('""'));

		const sha = mergeLone(seed, a, {
			failsOpen: (found) => {
				filed.push(...found.map((f) => f.rel));
				return [];
			},
		});

		expect(sha).toBe(a);
		expect(rowAt(sha)).toEqual(rowAt(seed));
		expect(filed).toHaveLength(1);
	});

	it("lands the branch's own commit where no row is stale", () => {
		const seed = readSeedSha();
		const a = commitAt("a", seed);

		expect(mergeLone(seed, a)).toBe(a);
	});
});
