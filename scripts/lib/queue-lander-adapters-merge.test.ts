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
import { queueGit } from "./queue-lander-adapters.js";
import { mergedSha, stubGatedGit } from "./queue-lander-adapters-testkit.ts";
import {
	buildDelegatedRow,
	buildEntry,
	type Row,
	writeDelegated,
	writeRegister,
} from "./rulings-testkit.ts";
import { restoreStderr, spyStderr } from "./write-fd-testkit.ts";

landerSandbox({ coreHost: true });

describe("merging a batch", () => {
	it("merges two members that each record a ruling from one register state, conflict-free and keeping both entries (#7822)", () => {
		const record = (rows: readonly Row[]) => () =>
			writeRegister(work, rows, {});
		const base = commitAt(
			"register",
			git(work, "rev-parse", "HEAD"),
			record([buildEntry("R1")]),
		);
		const members = [
			{
				name: "a",
				sha: commitAt(
					"a",
					base,
					record([buildEntry("R1"), buildEntry("R10-1")]),
				),
				pushedAt: 1,
			},
			{
				name: "b",
				sha: commitAt(
					"b",
					base,
					record([buildEntry("R1"), buildEntry("R11-1")]),
				),
				pushedAt: 2,
			},
		];
		const sha = mergedSha(stubGatedGit().mergeMembers(base, members).result);
		const register = git(work, "show", `${sha}:.claude/rulings/register.jsonl`);
		expect(
			register
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l).id),
		).toEqual(["R1", "R10-1", "R11-1"]);
	});

	it("keeps one copy of a ledger row that a union merge doubled, and both of two rows under one id (#8663)", () => {
		const ledger = ".claude/rulings/delegated.jsonl";
		const reminted = buildDelegatedRow("R4-1", ["R1-1"]);
		const record = (rows: readonly string[]) => () => {
			fs.writeFileSync(
				path.join(work, ".gitattributes"),
				`${ledger} merge=union\n`,
			);
			writeDelegated(work, rows);
		};
		const seed = commitAt(
			"ledger",
			git(work, "rev-parse", "HEAD"),
			record([buildDelegatedRow("R1-1")]),
		);
		const base = commitAt(
			"main-ahead",
			seed,
			record([
				buildDelegatedRow("R1-1"),
				buildDelegatedRow("R2-1"),
				buildDelegatedRow("R3-1"),
				buildDelegatedRow("R4-1"),
			]),
		);
		const sha = commitAt(
			"a",
			seed,
			record([
				buildDelegatedRow("R1-1"),
				buildDelegatedRow("R3-1"),
				buildDelegatedRow("R5-1"),
				reminted,
			]),
		);
		const merged = mergedSha(
			stubGatedGit().mergeMembers(base, [{ name: "a", sha, pushedAt: 1 }])
				.result,
		);
		expect(
			git(work, "show", `${merged}:${ledger}`).trim().split("\n").sort(),
		).toEqual(
			[
				buildDelegatedRow("R1-1"),
				buildDelegatedRow("R2-1"),
				buildDelegatedRow("R3-1"),
				buildDelegatedRow("R4-1"),
				reminted,
				buildDelegatedRow("R5-1"),
			].sort(),
		);
	});

	it("merges past a pre-commit hook it cannot execute, as git commits past one, saying no gate ran (#4545)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const members = ["a", "b"].map((name, i) => ({
			name,
			sha: commitWithoutCheckout(name, seed),
			pushedAt: i,
		}));
		stubHooks(["pre-commit"], "exit 1\n");
		const hooks = path.resolve(
			work,
			git(work, "rev-parse", "--git-common-dir"),
			"hooks",
		);
		fs.chmodSync(path.join(hooks, "pre-commit"), 0o644);
		const stderr = spyStderr();
		try {
			expect(stubGatedGit().mergeMembers(seed, members).result.kind).toBe(
				"merged",
			);
		} finally {
			restoreStderr();
		}
		expect(stderr.mock.calls.join("")).toMatch(
			/pre-commit is not executable, so no gate ran on this merge/,
		);
		expect(fs.existsSync(path.join(hooks, "calls.log"))).toBe(false);
	});

	it("beats before each of a merge's gates, so a beat falls between every two of them (#5644)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const members = ["a", "b"].map((name, i) => ({
			name,
			sha: commitWithoutCheckout(name, seed),
			pushedAt: i,
		}));
		const calls = stubHooks(["pre-commit"]);
		const ranAtBeat: number[] = [];
		const log = path.resolve(
			work,
			git(work, "rev-parse", "--git-common-dir"),
			"hooks",
			"calls.log",
		);
		const beat = () => {
			ranAtBeat.push(fs.existsSync(log) ? calls().length : 0);
		};
		expect(stubGatedGit({ beat }).mergeMembers(seed, members).result.kind).toBe(
			"merged",
		);
		const gates = calls().length;
		expect(gates).toBe(3);
		for (let ran = 0; ran < gates; ran++) expect(ranAtBeat).toContain(ran);
	});

	it("runs the batch gate set where the Actions run repeats the rest, the tested set where the local tester repeats the suite, and every gate, asked for by name, where neither does (#4545, #5308, #8106)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const members = [
			{ name: "a", sha: commitWithoutCheckout("a", seed), pushedAt: 1 },
			{ name: "b", sha: commitWithoutCheckout("b", seed), pushedAt: 2 },
		];
		const route = path.join(work, "..", "hook-route");
		const calls = stubHooks(
			["pre-commit"],
			`echo "$WFC_HOOK_ROUTE" > '${route}'\n`,
		);

		queueGit(work, { ciRepeats: true }).mergeMembers(seed, members);
		expect(calls().at(-1)).toBe("pre-commit --gates=batch");
		expect(fs.readFileSync(route, "utf8")).toBe("lander\n");
		queueGit(work, { suiteRepeats: true }).mergeMembers(seed, members);
		expect(calls().at(-1)).toBe("pre-commit --gates=tested");
		queueGit(work).mergeMembers(seed, members);
		expect(calls().at(-1)).toBe("pre-commit --gates=all");
	});
});
