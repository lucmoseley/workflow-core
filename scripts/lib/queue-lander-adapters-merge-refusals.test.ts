// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	commitWithoutCheckout,
	git,
	landerSandbox,
	stubHooks,
	tmp,
	work,
} from "./lander-testkit.ts";
import { queueGit } from "./queue-lander-adapters.js";
import { onBatchPass, stubGatedGit } from "./queue-lander-adapters-testkit.ts";
import { restoreStderr, spyStderr } from "./write-fd-testkit.ts";

const isLive = (pid: string) => {
	try {
		return !/\) [ZX] /.test(fs.readFileSync(`/proc/${pid}/stat`, "utf8"));
	} catch {
		return false;
	}
};

landerSandbox({ coreHost: true });

describe("merging a batch", () => {
	it("ends gates that trap SIGTERM at their limit, the processes they started with them, and refuses the merge with that reason rather than retrying it (#5308)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const lone = {
			name: "a",
			sha: commitWithoutCheckout("a", seed),
			pushedAt: 1,
		};
		const pids = path.join(tmp, "gate.pids");
		stubHooks(
			["pre-commit"],
			onBatchPass(
				`trap '' TERM; echo $$ >> '${pids}'; sh -c 'echo $$ >> "$0"; sleep 60' '${pids}'`,
			),
		);
		const stderr = spyStderr();
		let merged: unknown;
		try {
			// #4485 guess
			merged = queueGit(work, {
				mergeTimeoutMs: 2000,
				gateGraceMs: 500,
			}).mergeMembers(seed, [lone], { fresh: true }).result;
		} finally {
			restoreStderr();
		}
		expect(merged).toMatchObject({
			kind: "refused",
			name: "a",
			reason: expect.stringMatching(
				/^its gates ran past their 2 s limit and were ended, every process they started with them/,
			),
		});
		const started = fs.readFileSync(pids, "utf8").trim().split("\n");
		expect(started).toHaveLength(2);
		expect(started.filter(isLive)).toEqual([]);
		expect(stderr.mock.calls.join("")).toContain(
			"queue-lander: queue/a's merge refused: its gates ran past their 2 s limit",
		);
	});

	it("names the member the batch's gates refuse alone, not the last one the refusal fell on (#4545)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const members = [
			{ name: "b", sha: commitWithoutCheckout("b", seed), pushedAt: 1 },
			{ name: "a", sha: commitWithoutCheckout("a", seed), pushedAt: 2 },
		];
		stubHooks(["pre-commit"], onBatchPass("[ -f b.txt ] && exit 1"));

		expect(queueGit(work).mergeMembers(seed, members).result).toMatchObject({
			kind: "refused",
			name: "b",
		});
	});

	it("names the member its own merge gates refuse on the stack, merging none again alone as a batch refusal does (#7050)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const members = ["p", "q", "r"].map((name, i) => ({
			name,
			sha: commitWithoutCheckout(name, seed),
			pushedAt: i,
		}));
		const calls = stubHooks(
			["pre-commit"],
			'case "$*" in --gates=merge) [ -f p.txt ] && [ -f q.txt ] && exit 1 ;; esac\nexit 0\n',
		);

		expect(stubGatedGit().mergeMembers(seed, members).result).toMatchObject({
			kind: "refused",
			name: "q",
		});
		expect(calls()).toEqual([
			"pre-commit --gates=merge",
			"pre-commit --gates=merge",
		]);
	});
});
