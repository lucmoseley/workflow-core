// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	commit,
	commitAt,
	commitWithoutCheckout,
	git,
	landerSandbox,
	OWN_CORE,
	stubHooks,
	tmp,
	work,
} from "./lander-testkit.ts";
import {
	mergedSha,
	onBatchPass,
	stubGatedGit,
} from "./queue-lander-adapters-testkit.ts";
import { copyRequireClosure } from "./require-closure-testkit.ts";

landerSandbox({ coreHost: true });

describe("merging a batch", () => {
	describe("merging the same stack again (#7253)", () => {
		const merges = (sha: string) => {
			git(work, "fetch", "-q", work, sha);
			return git(work, "log", "--format=%H %s", `${sha}`)
				.split("\n")
				.filter((l) => / Merge queue\//.test(l));
		};
		const mergeOf = (sha: string, name: string) =>
			merges(sha).find((l) => l.includes(` Merge queue/${name} `));
		it("re-merges only from a retaken member, keeping the merges before it", () => {
			const seed = git(work, "rev-parse", "HEAD");
			const [a, b, c] = ["a", "b", "c"].map((name, i) => ({
				name,
				sha: commitWithoutCheckout(name, seed),
				pushedAt: i,
			}));
			if (!a || !b || !c) throw new Error("three members");
			const calls = stubHooks(["pre-commit"]);
			const g = stubGatedGit();
			const first = mergedSha(g.mergeMembers(seed, [a, b, c]).result);
			const moved = {
				...b,
				sha: commitAt("b", b.sha, () =>
					fs.writeFileSync(path.join(work, "b2.txt"), "b2"),
				),
			};
			const ran = calls().length;

			const again = mergedSha(g.mergeMembers(seed, [a, moved, c]).result);

			expect(
				calls()
					.slice(ran)
					.map((l) => l.trimEnd()),
			).toEqual([
				"pre-commit --gates=merge",
				"pre-commit --gates=merge",
				"pre-commit --gates=all",
			]);
			expect(mergeOf(again, "a")).toBe(mergeOf(first, "a"));
			expect(mergeOf(again, "b")).not.toBe(mergeOf(first, "b"));
			expect(git(work, "show", `${again}:b2.txt`)).toBe("b2");
		});

		it("re-merges only the members after one dropped mid-stack, onto the last good merge", () => {
			const seed = git(work, "rev-parse", "HEAD");
			const clash = (body: string) => () =>
				fs.writeFileSync(path.join(work, "clash.md"), body);
			const a = {
				name: "a",
				sha: commitAt("a", seed, clash("one")),
				pushedAt: 1,
			};
			const b = {
				name: "b",
				sha: commitAt("b", seed, clash("two")),
				pushedAt: 2,
			};
			const c = {
				name: "c",
				sha: commitWithoutCheckout("c", seed),
				pushedAt: 3,
			};
			const calls = stubHooks(["pre-commit"]);
			const g = stubGatedGit();
			expect(g.mergeMembers(seed, [a, b, c]).result).toMatchObject({
				kind: "conflict",
				name: "b",
			});
			const ran = calls().length;

			const merged = mergedSha(g.mergeMembers(seed, [a, c]).result);

			expect(
				calls()
					.slice(ran)
					.map((l) => l.trimEnd()),
			).toEqual(["pre-commit --gates=merge", "pre-commit --gates=all"]);
			expect(merges(merged)).toHaveLength(2);
		});

		it("defers a member after a kept prefix as it would after that prefix merged anew", () => {
			const seed = git(work, "rev-parse", "HEAD");
			const main = commitWithoutCheckout("main", seed);
			const p = {
				name: "p",
				sha: commitWithoutCheckout("p", seed),
				pushedAt: 1,
			};
			const q = {
				name: "q",
				sha: commitWithoutCheckout("q", seed),
				pushedAt: 2,
			};
			stubHooks(
				["pre-commit"],
				'case "$*" in --gates=merge) [ -f p.txt ] && [ -f q.txt ] && exit 1 ;; esac\nexit 0\n',
			);
			const g = stubGatedGit();
			mergedSha(g.mergeMembers(main, [p]).result);

			const { result, deferred } = g.mergeMembers(main, [p, q], {
				defer: { onto: main, names: ["q"] },
			});

			expect(deferred).toEqual(["q"]);
			expect(merges(mergedSha(result))).toHaveLength(1);
		});
	});

	it("commits what the batch's gates stage on top of the merges, as a member's commit took its hook's edits (#4545)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const members = [
			{ name: "a", sha: commitWithoutCheckout("a", seed), pushedAt: 1 },
			{ name: "b", sha: commitWithoutCheckout("b", seed), pushedAt: 2 },
		];
		stubHooks(
			["pre-commit"],
			onBatchPass("echo fixed > fix.txt && git add fix.txt"),
		);

		const merged = stubGatedGit().mergeMembers(seed, members).result;

		expect(merged.kind).toBe("merged");
		const sha = merged.kind === "merged" ? merged.sha : "";
		git(work, "fetch", "-q", work, sha);
		expect(git(work, "log", "-1", "--format=%s", sha)).toBe(
			"Take the batch's gate fixes",
		);
		expect(git(work, "show", `${sha}:fix.txt`)).toBe("fixed");
		expect(git(work, "log", "-1", "--format=%s", `${sha}^`)).toMatch(
			/^Merge queue\/b /,
		);
	});

	it("gates a batch member staging a shell path in a merge tree linking the checkout's node_modules and worktreeLinks, so the format gate's loadShfmt finds shfmt (#5451)", () => {
		fs.writeFileSync(path.join(work, ".gitignore"), "node_modules\n.fmt\n");
		fs.mkdirSync(path.join(work, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(work, ".claude/workflow-core.json"),
			JSON.stringify({ worktreeLinks: [".fmt"] }),
		);
		const seed = commit("declare links");
		const core = path.join(tmp, "core");
		copyRequireClosure(core, OWN_CORE, ["scripts/lib/formatters.js"]);
		fs.mkdirSync(path.join(work, "node_modules", "@wasm-fmt"), {
			recursive: true,
		});
		fs.symlinkSync(
			path.join(OWN_CORE, "node_modules", "@wasm-fmt", "shfmt"),
			path.join(work, "node_modules", "@wasm-fmt", "shfmt"),
		);
		fs.mkdirSync(path.join(work, ".fmt"));
		fs.writeFileSync(path.join(work, ".fmt", "rules"), "");
		const members = [
			{
				name: "a",
				sha: commitAt("a", seed, () =>
					fs.writeFileSync(path.join(work, "a.sh"), "echo a\n"),
				),
				pushedAt: 1,
			},
			{ name: "b", sha: commitWithoutCheckout("b", seed), pushedAt: 2 },
		];
		vi.stubEnv("WFC_SHFMT", undefined);
		stubHooks(
			["pre-commit"],
			`node -e 'process.exit(require(${JSON.stringify(path.join(core, "scripts/lib/formatters.js"))}).loadShfmt() ? 0 : 1)' && [ -f .fmt/rules ] || exit 1\n`,
		);

		const merged = stubGatedGit().mergeMembers(seed, members).result;
		expect(merged.kind, JSON.stringify(merged)).toBe("merged");
		expect(
			fs.existsSync(path.join(work, "node_modules", "@wasm-fmt", "shfmt")),
		).toBe(true);
		expect(fs.existsSync(path.join(work, ".fmt", "rules"))).toBe(true);
	});

	it("throws, merging nothing, where node_modules cannot be linked into the merge tree, as onto tracking its own copy is a setup fault (#5451)", () => {
		fs.mkdirSync(path.join(work, "node_modules"));
		fs.writeFileSync(path.join(work, "node_modules", "tracked.js"), "");
		const seed = commit("track node_modules");
		const members = [
			{ name: "a", sha: commitWithoutCheckout("a", seed), pushedAt: 1 },
			{ name: "b", sha: commitWithoutCheckout("b", seed), pushedAt: 2 },
		];

		expect(() => stubGatedGit().mergeMembers(seed, members)).toThrow(
			/could not link node_modules into/,
		);
	});
});
