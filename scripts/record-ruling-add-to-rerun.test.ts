// @vitest-environment node

import { describe, expect, it } from "vitest";
import { lastCommitMessage } from "./lib/git-fixture.ts";
import { git } from "./lib/record-ruling-rerun-testkit.ts";
import {
	dir,
	readCalls,
	refuseCommits,
	run,
	seed,
	writeFile,
} from "./lib/record-ruling-testkit.ts";
import { buildEntry } from "./lib/rulings-testkit.ts";

const seedAdditions = (count: number) => {
	const ids = Array.from(
		{ length: count },
		(_, i) => `R1000${i % 10}-1${i % 10}`,
	);
	seed([
		...ids.map((id) => buildEntry(id, { governs: ["guides/move.html"] })),
		buildEntry("R10000-99", {
			source: "acme/widgets#10000",
			date: "2026-12-13",
		}),
	]);
	writeFile(
		".claude/rulings/paid.jsonl",
		`${JSON.stringify({ source: "ask 0a1b", check: "round", why: "R10000-99", session: "s0", issue: 10_000, at: "2026-12-13T10:00:00Z" })}\n`,
	);
	git("add", ".");
	git("commit", "-qm", "paid");
	return ids;
};

const buildAddArgs = (ids: string[]) => [
	"--add-to",
	"R10000-99",
	"--supersedes",
	ids.join(","),
];

describe("--add-to (#8589)", () => {
	it.each([
		[1, "supersedes an entry"],
		[10, "supersedes 10 entries"],
	])("commits %i ids of 9 characters on a 5-digit issue", (count, says) => {
		const ids = seedAdditions(count);
		const r = run(buildAddArgs(ids), "s1", dir, 10_000);
		expect(r.status, r.stderr).toBe(0);
		const [subject = "", ...body] = lastCommitMessage(dir).split("\n");
		expect(subject).toBe(`Record that R10000-99 ${says} (#10000)`);
		expect(subject.length).toBeLessThanOrEqual(72);
		for (const id of ids) expect(body.join("\n")).toContain(id);
	});

	it("is finished by a second run, and refuses a third", () => {
		const ids = seedAdditions(2);
		const allow = refuseCommits();
		const first = run(buildAddArgs(ids), "s1", dir, 10_000);
		expect(first.status).toBe(1);
		expect(first.stderr).toContain("run the same command again");
		allow();
		const second = run(buildAddArgs(ids), "s1", dir, 10_000);
		expect(second.status, second.stderr).toBe(0);
		expect(git("status", "--porcelain", "--", ".claude/rulings")).toBe("");
		expect(readCalls().filter((c) => c.create)).toHaveLength(1);
		const third = run(buildAddArgs(ids), "s1", dir, 10_000);
		expect(third.status).toBe(2);
		expect(third.stderr).toContain("nothing is left to do");
		expect(readCalls().filter((c) => c.create)).toHaveLength(1);
	});
});
