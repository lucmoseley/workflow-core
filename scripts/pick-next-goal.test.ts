// @vitest-environment node
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeAdopterCheckout } from "./lib/claim-store-testkit.ts";
import { installPickNextHarness, kit, run } from "./lib/pick-next-testkit.ts";

installPickNextHarness();

describe("a goal the script works out itself (#3866)", () => {
	const members = (r: {
		json: () => { goalSet: { members: { repo: string; number: number }[] } };
	}) => r.json().goalSet.members.map((m) => `${m.repo}#${m.number}`);
	const map = {
		issues: [
			{ number: 1 },
			{ number: 2, parent: 1 },
			{ number: 3, parent: 2 },
			{ number: 4 },
			{ number: 5, parent: 4 },
		],
	};

	it("unblocks a ref through its blockers, across repos and through its children", async () => {
		const r = await run(
			{
				issues: [
					{ number: 1 },
					{ number: 2, parent: 1 },
					{ number: 3 },
					{ number: 4 },
				],
				deps: {
					1: [
						{ number: 3, state: "open" as const },
						{ number: 10, state: "open" as const, repo: "o/y" },
						{ number: 11, state: "closed" as const, repo: "o/y" },
					],
				},
				foreignDeps: {
					"o/y#10": [{ number: 20, state: "open" as const, repo: "o/z" }],
				},
			},
			["--json", "--goal", "unblock #1"],
		);
		expect(members(r)).toEqual(["o/r#1", "o/r#2", "o/r#3", "o/y#10", "o/z#20"]);
		expect(r.json().pulledIn).toEqual([
			expect.objectContaining({ repo: "o/z", number: 20, goal: true }),
		]);
		const row = (n: number) =>
			r.json().frontier.find((f: { number: number }) => f.number === n);
		expect(row(3).goal).toBe(true);
		expect(row(4).goal).toBe(false);
	});

	it("prints the set it worked out before the ranking", async () => {
		const r = await run(map, ["--goal", "drain #1"]);
		expect(r.out).toMatch(/GOAL SET \(2\): #2, #3/);
		const none = await run(map, ["--goal", "drain #3"]);
		expect(none.out).toMatch(/GOAL SET \(0\): none open/);
	});

	it("finds nothing open for a ref closed since, so the run ranks bare", async () => {
		for (const goal of ["unblock #99", "99", "drain #99"]) {
			const r = await run(map, ["--json", "--goal", goal]);
			expect(members(r)).toEqual([]);
			expect(r.json().frontier.some((row: { goal: boolean }) => row.goal)).toBe(
				false,
			);
		}
	});

	it("reports the open issues a live session holds, for the goal's running count", async () => {
		const r = await run(
			{
				issues: [{ number: 1, assignees: ["me"] }, { number: 2 }],
				claims: { 1: "self" },
			},
			["--json"],
		);
		expect(r.json().running).toEqual([1]);
		expect(r.json().goalSet).toBeNull();
	});

	it.each(["drain", "drain #1 #2", "soon"])(
		"refuses %j, naming it",
		async (goal) => {
			const r = await run(map, ["--goal", goal]);
			expect(r.status).toBe(2);
			expect(r.out).toContain("--goal takes issue refs");
			expect(r.out).toContain(goal);
		},
	);

	it("ranks nothing for a checkout gone from the machine, keeping its shortlist", async () => {
		const r = await run(map, ["--json", "--goal", "drain ghost#5"]);
		expect(r.status).toBe(0);
		expect(r.out).toContain("--goal names ghost#5: no checkout named ghost");
		expect(members(r)).toEqual([]);
		expect(
			r.json().frontier.map((row: { number: number }) => row.number),
		).toEqual([3, 5]);
	});

	it("refuses an unblock in another repo: that repo's run walks it", async () => {
		const home = path.join(kit.dir, "adopters");
		writeAdopterCheckout(path.join(home, "manta"), "o/manta");
		const r = await run(map, ["--goal", "unblock manta#40"], {
			env: { HOME: home },
		});
		expect(r.status).toBe(2);
		expect(r.out).toContain("o/manta#40, another repo's: run it there");
	});
});
