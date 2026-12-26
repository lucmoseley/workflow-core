import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect, vi } from "vitest";
import { settleRulingsConflicts } from "./rulings-merge.mts";
import type { Row } from "./rulings-testkit.ts";

export const jsonl = (rows: readonly Row[]) =>
	rows.map((r) => `${JSON.stringify(r)}\n`).join("");

export const buildPaidRow = (session: string): Row => ({
	source: "acme/widgets#10 Q1",
	why: "ledgered",
	session,
	at: "2026-12-20T10:00:00.000Z",
});

export const buildDelegatedRow = (id: string): Row => ({
	id,
	issue: 9,
	comment: `https://example.test/9#${id}`,
	governs: ["docs/a.md#Rules, with a comma"],
});

export function mergingRepo(at: () => string) {
	const run = (args: string[]) =>
		spawnSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
			cwd: at(),
			encoding: "utf8",
		});
	const git = (args: string[]) => {
		const r = run(args);
		if (r.status !== 0)
			throw Object.assign(new Error(`git ${args.join(" ")}: ${r.stderr}`), {
				status: r.status,
			});
		return r.stdout;
	};
	const readRel = (rel: string) =>
		fs.readFileSync(path.join(at(), rel), "utf8");
	const settle = (
		conflicted: readonly string[],
		trunk: "ours" | "theirs" = "ours",
	) => settleRulingsConflicts({ root: at(), git }, conflicted, trunk);

	function mergeInto(into: string, from: string): string[] {
		git(["checkout", "-q", into]);
		expect(run(["merge", "--no-ff", "--no-commit", from]).status).not.toBe(0);
		return git(["diff", "--name-only", "--diff-filter=U"])
			.split("\n")
			.filter(Boolean);
	}

	function settleCapturingStderr(conflicted: readonly string[]) {
		const writeSync = fs.writeSync;
		const stderr = vi
			.spyOn(fs, "writeSync")
			.mockImplementation((...args) =>
				args[0] === 2
					? String(args[1]).length
					: Reflect.apply(writeSync, fs, args),
			);
		try {
			const left = settle(conflicted);
			const said = stderr.mock.calls
				.filter(([fd]) => fd === 2)
				.map(([, bytes]) => String(bytes))
				.join("");
			return { left, said };
		} finally {
			stderr.mockRestore();
		}
	}

	return { git, readRel, settle, mergeInto, settleCapturingStderr };
}
