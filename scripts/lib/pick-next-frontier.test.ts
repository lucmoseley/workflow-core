import { describe, expect, it } from "vitest";
import { frontierTickets } from "./pick-next-frontier.mts";

describe("frontierTickets", () => {
	it("gives its pick-next.js child 300 s, the time pick-next.js takes under load", () => {
		const timeouts: number[] = [];
		frontierTickets("/", (_file, _args, opts) => {
			timeouts.push(opts.timeout);
			return JSON.stringify({
				frontier: [],
				bodiesDumped: { dir: "d", count: 0, error: null },
			});
		});
		expect(timeouts).toEqual([300_000]);
	});
});
