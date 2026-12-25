// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	commit,
	commitAt,
	git,
	landerSandbox,
	tmp,
	work,
} from "./lander-testkit.ts";
import { mergedSha, stubGatedGit } from "./queue-lander-adapters-testkit.ts";
import { runInProcess } from "./run-in-process.js";

landerSandbox({ coreHost: true });

describe("the adapters", () => {
	describe("a generated-only file (#4541)", () => {
		const genFile = "gen.list";
		const generated = new Map([[genFile, { generator: "gen.js" }]]);
		const txtsAt = (sha: string) =>
			git(work, "ls-tree", "-r", "--name-only", sha)
				.split("\n")
				.filter((f) => f.endsWith(".txt"));
		const tracked = `require("node:child_process").execFileSync("git", ["ls-files", "*.txt"], { encoding: "utf8" }).split("\\n").filter(Boolean).sort()`;
		const listing = `require("node:fs").writeFileSync("${genFile}", ${tracked}.join("\\n") + "\\n");`;
		const counting = `require("node:fs").writeFileSync("${genFile}", ${tracked}.length + "\\n");`;
		const runGen = () =>
			expect(
				runInProcess(path.join(work, "gen.js"), [], { cwd: work }).status,
			).toBe(0);
		const seeded = (body: string) => {
			fs.writeFileSync(path.join(work, "gen.js"), body);
			fs.writeFileSync(path.join(work, "seed-gen.txt"), "seed-gen");
			git(work, "add", "-A");
			runGen();
			return commit("seed-gen");
		};
		const pushGenerated = (name: string, from: string, extra?: () => void) =>
			commitAt(name, from, () => {
				extra?.();
				fs.writeFileSync(path.join(work, `${name}.txt`), name);
				git(work, "add", "-A");
				runGen();
			});
		const clash = (body: string) => () =>
			fs.writeFileSync(path.join(work, "clash.md"), body);
		const members = (a: string, b: string) => [
			{ name: "a", sha: a, pushedAt: 1 },
			{ name: "b", sha: b, pushedAt: 2 },
		];
		const genAt = (sha: string) =>
			`${git(work, "show", `${sha}:${genFile}`)}\n`;
		const merge = (
			seed: string,
			a: string,
			b: string,
			{
				ciRepeats = false,
				started,
			}: { ciRepeats?: boolean; started?: (sha: string) => void } = {},
		) => {
			const g = stubGatedGit({ regenerated: generated, ciRepeats });
			g.refs();
			return g.mergeMembers(seed, members(a, b), { started }).result;
		};
		it("lands a merge whose text-merged copy is clean but stale", () => {
			const seed = seeded(counting);
			const a = pushGenerated("a", seed);
			const b = pushGenerated("b", seed);
			expect(genAt(a)).toBe(genAt(b));

			const sha = mergedSha(merge(seed, a, b));

			expect(genAt(sha)).toBe(`${Number(genAt(a)) + 1}\n`);
		});

		it("lands a merge whose only conflict is the generated file", () => {
			const seed = seeded(listing);
			const a = pushGenerated("a", seed);
			const b = pushGenerated("b", seed);

			const sha = mergedSha(merge(seed, a, b));

			expect(genAt(sha)).toBe(`${txtsAt(sha).sort().join("\n")}\n`);
			expect(txtsAt(sha)).toEqual(expect.arrayContaining(["a.txt", "b.txt"]));
		});

		it("renders with the merged tree's generator, a member's change to it included", () => {
			const seed = seeded(listing);
			const a = pushGenerated("a", seed, () =>
				fs.writeFileSync(path.join(work, "gen.js"), counting),
			);
			const b = pushGenerated("b", seed);

			const sha = mergedSha(merge(seed, a, b));

			expect(genAt(sha)).toBe(`${txtsAt(sha).length}\n`);
		});

		it("renders once per stack, in a commit the sha given to `started` carries (#7253)", () => {
			const runs = path.join(tmp, "gen.runs");
			const seed = seeded(
				`require("node:fs").appendFileSync(${JSON.stringify(runs)}, "run\\n");${listing}`,
			);
			const a = pushGenerated("a", seed);
			const b = pushGenerated("b", seed);
			fs.rmSync(runs, { force: true });
			const started: string[] = [];

			const sha = mergedSha(
				merge(seed, a, b, {
					ciRepeats: true,
					started: (at) => started.push(at),
				}),
			);

			expect(fs.readFileSync(runs, "utf8")).toBe("run\n");
			expect(started).toEqual([sha]);
			expect(git(work, "log", "-1", "--format=%s", sha)).toBe(
				"Regenerate the batch's derived files",
			);
			expect(genAt(sha)).toBe(`${txtsAt(sha).sort().join("\n")}\n`);
		});

		it("renders nothing where every member is already on the base, its stale copy left as it is (#7253)", () => {
			const seed = seeded(listing);
			const a = pushGenerated("a", seed);
			git(work, "checkout", "-q", "--detach", a);
			fs.writeFileSync(path.join(work, "late.txt"), "late");
			git(work, "add", "-A");
			const onto = commit("late, unrendered");

			expect(mergedSha(merge(onto, a, seed))).toBe(onto);
		});

		it("renders a lone branch's stale copy in a commit on top of it, and lands its own commit where the copy is current (#8571)", () => {
			const seed = seeded(listing);
			const current = pushGenerated("a", seed);
			const stale = commitAt("b", seed);
			const g = stubGatedGit({ regenerated: generated });
			g.refs();
			const lone = (name: string, tip: string) =>
				mergedSha(
					g.mergeMembers(seed, [{ name, sha: tip, pushedAt: 1 }]).result,
				);

			expect(lone("a", current)).toBe(current);
			const sha = lone("b", stale);

			expect(git(work, "rev-parse", `${sha}^`)).toBe(stale);
			expect(genAt(sha)).toBe(`${txtsAt(sha).sort().join("\n")}\n`);
		});

		it("still drops a merge conflicting in any other file, naming that file", () => {
			const seed = seeded(listing);
			const a = commitAt("a", seed, clash("one"));
			const b = commitAt("b", seed, clash("two"));

			expect(merge(seed, a, b)).toEqual({
				kind: "conflict",
				name: "b",
				files: ["clash.md"],
			});
		});

		it("drops a merge conflicting in the generated file and another, naming both", () => {
			const seed = seeded(listing);
			const a = pushGenerated("a", seed, clash("one"));
			const b = pushGenerated("b", seed, clash("two"));

			expect(merge(seed, a, b)).toEqual({
				kind: "conflict",
				name: "b",
				files: ["clash.md", genFile],
			});
		});

		it("drops a merge whose member deleted the generated file, rather than render it back", () => {
			const seed = seeded(listing);
			const a = pushGenerated("a", seed);
			const b = commitAt("b", seed, () => fs.rmSync(path.join(work, genFile)));

			expect(merge(seed, a, b)).toEqual({
				kind: "conflict",
				name: "b",
				files: [genFile],
			});
		});
	});
});
