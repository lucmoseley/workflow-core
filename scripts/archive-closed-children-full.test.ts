// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	type Kid,
	readCalls,
	readState,
	run,
	setUpArchiveDir,
} from "./lib/archive-closed-children-testkit.ts";

setUpArchiveDir();

describe("a full container (#8327)", () => {
	const buildFull = (state: "open" | "closed" = "closed"): Kid => ({
		number: 50,
		id: 5,
		title: "Archive: closed children of #8",
		state,
		parent: 8,
		subIssuesTotal: 100,
	});
	const closedKids: Kid[] = [
		{ number: 11, id: 3, state: "closed", parent: 8 },
		{ number: 12, id: 4, state: "closed", parent: 8 },
	];
	const nextContainer = () =>
		readState().kids.find(
			(k: Kid) => k.title === "Archive 2: closed children of #8",
		);
	const parentOf = (n: number) =>
		readState().kids.find((k: Kid) => k.number === n).parent;

	it("rolls into a new numbered container, linked and closed, never trying the full one", () => {
		const r = run({ map: 8, kids: [buildFull(), ...closedKids] });
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("FAIL");
		const next = nextContainer();
		expect(next).toMatchObject({ parent: 8, state: "closed" });
		expect([parentOf(11), parentOf(12)]).toEqual([next.number, next.number]);
		expect(
			readCalls().filter(
				(c) => c.includes("issues/50/sub_issues") && c.includes("--method"),
			),
		).toEqual([]);
	});

	it("rolls on when GitHub refuses a move at the cap the count did not show", () => {
		const r = run({
			map: 8,
			kids: [{ ...buildFull(), subIssuesTotal: 99 }, ...closedKids],
			full: [50],
		});
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("FAIL");
		expect(r.out).toContain(
			"#50 is at GitHub's 100-sub-issue cap — rolling the rest into the next container",
		);
		const next = nextContainer();
		expect(r.out).toContain(`into #50, #${next.number}`);
		expect(next).toMatchObject({ parent: 8, state: "closed" });
		expect([parentOf(11), parentOf(12)]).toEqual([next.number, next.number]);
	});

	it("reuses a numbered container found by title rather than opening another", () => {
		const r = run({
			map: 8,
			kids: [
				buildFull(),
				{
					number: 60,
					id: 6,
					title: "Archive 2: closed children of #8",
					state: "open",
					parent: null,
				},
				...closedKids,
			],
		});
		expect(r.status).toBe(0);
		expect(r.out).toContain("reusing it");
		expect(r.out).toContain("moved 2 closed child(ren) of #8 into #60.");
		expect(readCalls().some((c) => c.startsWith("issue create"))).toBe(false);
		expect(nextContainer()).toMatchObject({ parent: 8, state: "closed" });
		expect(parentOf(11)).toBe(60);
	});

	it("still closes a full container left open", () => {
		const r = run({ map: 8, kids: [buildFull("open")] });
		expect(r.status).toBe(0);
		expect(r.out).toContain("moved 0 closed child(ren) of #8 into #50.");
		expect(readState().kids.find((k: Kid) => k.number === 50).state).toBe(
			"closed",
		);
	});

	it("FAILs with ARCHIVE-MOVE-FAILED, opening no third, when even a new container refuses at the cap", () => {
		const r = run({ map: 8, kids: [buildFull(), ...closedKids], full: [9000] });
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"ARCHIVE-MOVE-FAILED  #11 could not be moved into #9000: GitHub refused even a new container at the 100-sub-issue cap",
		);
		expect(r.out).toContain("#12 could not be moved into #9000");
		expect(
			readCalls().filter((c) => c.startsWith("issue create")),
		).toHaveLength(1);
	});
});
