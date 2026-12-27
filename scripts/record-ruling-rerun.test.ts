// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	expectWhole,
	git,
	oweRound,
	recordOnce,
	SUPERSEDING,
	setUpSuperseding,
} from "./lib/record-ruling-rerun-testkit.ts";
import {
	buildRuling,
	readCalls,
	readEntries,
	refuseCommits,
	refuseGh,
	run,
} from "./lib/record-ruling-testkit.ts";

describe("a second run of the same command (#8589)", () => {
	const restoreDone = recordOnce();

	it("finishes a recording whose commit was refused", () => {
		setUpSuperseding();
		const allow = refuseCommits();
		const first = run(SUPERSEDING);
		expect(first.status).toBe(1);
		expect(first.stderr).toContain("HALF DONE: the register (R12-1)");
		expect(first.stderr).toContain("run the same command again");
		expect(first.stderr).not.toContain("by hand");
		allow();
		const second = run(SUPERSEDING);
		expect(second.status, second.stderr).toBe(0);
		expect(second.stdout).toContain("R12-1 is in the register already");
		expect(second.stdout).toContain("Committed: Record R12-1");
		expectWhole();
	});

	it("posts a notice GitHub refused, then files the ticket it refused", () => {
		setUpSuperseding();
		const allowComments = refuseGh("issue comment 41");
		const first = run(SUPERSEDING);
		expect(first.status).toBe(1);
		expect(first.stderr).toContain("#41 cites R1-1, but was not told");
		expect(first.stderr).toContain("run the same command again");
		allowComments();
		const second = run(SUPERSEDING);
		expect(second.status, second.stderr).toBe(0);
		expectWhole();
	});

	it("writes nothing where every step is done, and says so", () => {
		restoreDone();
		const head = git("rev-parse", "HEAD");
		const calls = readCalls().filter((c) => !c.read);
		const again = run(SUPERSEDING);
		expect(again.status, again.stderr).toBe(0);
		expect(again.stdout).toContain(
			"R12-1 is recorded in full: nothing was left to do",
		);
		for (const told of ["#40", "#41"])
			expect(again.stdout).toContain(
				`Done already: ${told} was told of R12-1.`,
			);
		expect(git("rev-parse", "HEAD")).toBe(head);
		expect(readCalls().filter((c) => !c.read)).toEqual(calls);
		expectWhole();
	});

	it("gives another statement on the same issue its own id", () => {
		restoreDone();
		oweRound();
		const other = run([
			...buildRuling("Every clip carries captions."),
			"--question",
			"1",
		]);
		expect(other.status, other.stderr).toBe(0);
		expect(readEntries().map((e) => e.id)).toEqual(["R2", "R12-1", "R12-2"]);
	});

	it("refuses the same ruling with another field, naming the one held", () => {
		restoreDone();
		const before = readEntries();
		const r = run([...SUPERSEDING, "--governs", "guides/move.html"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("with --governs nothing, not guides/move.html");
		expect(readEntries()).toEqual(before);
	});
});
