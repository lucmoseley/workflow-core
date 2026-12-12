// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	commitAt,
	commitWithoutCheckout,
	git,
	landerSandbox,
	stubHooks,
	work,
} from "./lander-testkit.ts";
import { stubGatedGit } from "./queue-lander-adapters-testkit.ts";

landerSandbox({ coreHost: true });

describe("merging a batch", () => {
	it("leaves out each member its own gates refuse on the stack but pass alone, merging the rest in the same pass (#7080)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const main = commitWithoutCheckout("main", seed);
		const members = ["p", "q", "r", "s"].map((name, i) => ({
			name,
			sha: commitWithoutCheckout(name, seed),
			pushedAt: i,
		}));
		stubHooks(
			["pre-commit"],
			'case "$*" in --gates=merge) [ -f p.txt ] && { [ -f q.txt ] || [ -f s.txt ]; } && exit 1 ;; esac\nexit 0\n',
		);

		const { result, deferred } = stubGatedGit().mergeMembers(main, members, {
			defer: { onto: main, names: ["q", "r", "s"] },
		});

		expect(deferred).toEqual(["q", "s"]);
		const sha = result.kind === "merged" ? result.sha : "";
		git(work, "fetch", "-q", work, sha);
		expect(
			git(work, "ls-tree", "--name-only", sha)
				.split("\n")
				.filter((f) => /^[pqrs]\.txt$/.test(f)),
		).toEqual(["p.txt", "r.txt"]);
	});

	it("returns the refusal of a member that fails alone as well, carrying the members left out before it (#7080)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const main = commitWithoutCheckout("main", seed);
		const members = ["p", "q", "r"].map((name, i) => ({
			name,
			sha: commitWithoutCheckout(name, seed),
			pushedAt: i,
		}));
		stubHooks(
			["pre-commit"],
			'case "$*" in --gates=merge) [ -f r.txt ] && exit 1; [ -f p.txt ] && [ -f q.txt ] && exit 1 ;; esac\nexit 0\n',
		);

		expect(
			stubGatedGit().mergeMembers(main, members, {
				defer: { onto: main, names: ["q", "r"] },
			}),
		).toMatchObject({
			result: { kind: "refused", name: "r" },
			deferred: ["q"],
			alone: { kind: "refused", name: "r" },
		});
	});

	it("returns the first member's refusal, with its merge alone, where every member is left out, deferring the rest (#7080)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const base = commitWithoutCheckout("x", seed);
		const main = commitWithoutCheckout("main", seed);
		const members = ["p", "q"].map((name, i) => ({
			name,
			sha: commitWithoutCheckout(name, seed),
			pushedAt: i,
		}));
		stubHooks(
			["pre-commit"],
			'case "$*" in --gates=merge) [ -f x.txt ] && exit 1 ;; esac\nexit 0\n',
		);

		expect(
			stubGatedGit().mergeMembers(base, members, {
				defer: { onto: main, names: ["p", "q"] },
			}),
		).toMatchObject({
			result: { kind: "refused", name: "p" },
			deferred: ["q"],
			alone: { kind: "merged" },
		});
	});

	it("keeps the linked node_modules through the reset past a member left out, where .gitignore matches directories only (#7080)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const main = commitAt("main", seed, () =>
			fs.writeFileSync(path.join(work, ".gitignore"), "node_modules/\n"),
		);
		const members = ["p", "q", "r"].map((name, i) => ({
			name,
			sha: commitWithoutCheckout(name, seed),
			pushedAt: i,
		}));
		fs.mkdirSync(path.join(work, "node_modules"));
		fs.writeFileSync(path.join(work, "node_modules", "marker"), "");
		stubHooks(
			["pre-commit"],
			'case "$*" in --gates=merge) [ -e node_modules/marker ] || exit 1; [ -f p.txt ] && [ -f q.txt ] && exit 1 ;; esac\nexit 0\n',
		);

		expect(
			stubGatedGit().mergeMembers(main, members, {
				defer: { onto: main, names: ["q", "r"] },
			}),
		).toMatchObject({ result: { kind: "merged" }, deferred: ["q"] });
	});
});
